import { readFile } from 'node:fs/promises';
import { JsonRpcPeer, RpcError } from '../jsonRpc';
import { exited, stderrTail, terminate, type AgentProcess } from '../process';
import { resolveAgentBinary } from '../binaries';
import type { AgentClient, AgentDriver, DriverContext, DriverSession, DriverSink, UserInput } from '../driver';
import type {
  ChatCapabilities,
  ChatNode,
  ChatCommand,
  ChatOption,
  FileChange,
  NodeStatus,
  PlanEntry,
  RequestOptionKind,
  ToolCallNode,
  ToolKind,
} from '../model';
import { stoppedNode } from '../model';

type Json = Record<string, unknown>;

const PROTOCOL_VERSION = 1;

function toolKind(kind: unknown): ToolKind {
  switch (kind) {
    case 'execute':
      return 'command';
    case 'edit':
    case 'delete':
    case 'move':
      return 'edit';
    case 'read':
      return 'read';
    case 'search':
      return 'search';
    case 'fetch':
      return 'fetch';
    default:
      return 'other';
  }
}

function toolStatus(status: unknown): NodeStatus {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'in_progress':
      return 'running';
    case 'failed':
      return 'failed';
    case 'completed':
      return 'completed';
    default:
      return 'running';
  }
}

/** ACP carries an edit as whole old and new text; this is the replacement written as a unified diff. */
function replacementDiff(path: string, oldText: string | null, newText: string): string {
  const before = oldText ? oldText.split('\n') : [];
  const after = newText.split('\n');
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const removed = before.slice(start, endBefore).map((line) => `-${line}`);
  const added = after.slice(start, endAfter).map((line) => `+${line}`);
  const header = `@@ -${start + 1},${endBefore - start} +${start + 1},${endAfter - start} @@`;
  return `--- a/${path}\n+++ b/${path}\n${header}\n${[...removed, ...added].join('\n')}`;
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((item: Json) => {
      if (item.type === 'content') {
        const inner = item.content as Json;
        return inner?.type === 'text' ? String(inner.text ?? '') : '';
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function contentFiles(content: unknown): FileChange[] {
  const files: FileChange[] = [];
  if (Array.isArray(content)) {
    for (const item of content as Json[]) {
      if (item.type !== 'diff') continue;
      const path = String(item.path);
      files.push({
        path,
        change: item.oldText == null ? 'add' : 'modify',
        diff: replacementDiff(path, (item.oldText as string | null) ?? null, String(item.newText ?? '')),
      });
    }
  }
  return files;
}

function planEntries(entries: unknown): PlanEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries.map((entry: Json) => ({
    text: String(entry.content ?? ''),
    status: entry.status === 'completed' ? 'completed' : entry.status === 'in_progress' ? 'in_progress' : 'pending',
  }));
}

function optionKind(kind: unknown): RequestOptionKind {
  switch (kind) {
    case 'allow_once':
    case 'allow_always':
    case 'reject_once':
    case 'reject_always':
      return kind;
    default:
      return 'other';
  }
}

/** An agent's own way to append to its system prompt, given the `_meta` it answers `initialize` with. Undefined if it has none. */
export type SystemPromptMeta = (agentMeta: Json, instructions: string) => Json | undefined;

type Setting = 'model' | 'effort' | 'mode';

/** The session settings Ouijit has a control for, by the category ACP gives them. */
const SETTING_CATEGORIES: Record<string, Setting> = { model: 'model', thought_level: 'effort', mode: 'mode' };

/** A select's choices, which an agent may list in named groups. */
function selectOptions(options: unknown): ChatOption[] {
  if (!Array.isArray(options)) return [];
  return (options as Json[]).flatMap((option) =>
    Array.isArray(option.options)
      ? selectOptions(option.options)
      : [
          {
            id: String(option.value),
            label: String(option.name ?? option.value),
            description: typeof option.description === 'string' ? option.description : undefined,
          },
        ],
  );
}

/**
 * ACP has no system prompt, so the instructions go to the agent as a tagged
 * block ahead of the first message, and are cut back out of history.
 */
function preamble(client: AgentClient) {
  const open = `<${client.instructionsTag}>`;
  const close = `</${client.instructionsTag}>`;
  return { open, close, pattern: new RegExp(`${open}[\\s\\S]*?${close}\\s*`, 'g') };
}

/** Split a command line on whitespace, honouring single and double quotes. */
function splitCommand(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let started = false;
  for (const char of line.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started || current) parts.push(current);
      current = '';
      started = false;
    } else {
      current += char;
    }
  }
  if (started || current) parts.push(current);
  return parts;
}

/**
 * An ACP v1 session. ACP streams message chunks without ids, so a run of
 * chunks of one kind is one node, and a tool call or a change of kind starts
 * the next.
 */
class AcpSession implements DriverSession {
  capabilities: ChatCapabilities = {
    images: false,
    steer: false,
    queue: false,
    interrupt: true,
    models: false,
    effort: false,
    modes: false,
    // Every chat has the commands Ouijit runs itself.
    commands: true,
    fork: false,
    rewind: false,
    compact: false,
  };
  private sessionId = '';
  private stream: { kind: 'assistant_message' | 'reasoning' | 'user_message'; id: string } | null = null;
  private counter = 0;
  /** Streamed replies and thoughts of the running turn, completed when it ends. */
  private readonly streaming = new Map<
    string,
    { kind: 'assistant_message' | 'reasoning'; text: string; createdAt: number }
  >();
  private readonly tools = new Map<string, ToolCallNode>();
  private turn = 0;
  /** The agent numbers its tool calls, and this session its replies, afresh each time it starts; the chat outlives both. */
  private readonly started = Date.now().toString(36);
  closing = false;
  private replaying = false;
  private readonly replayed: ChatNode[] = [];

  constructor(
    private readonly rpc: JsonRpcPeer,
    private readonly sink: DriverSink,
    private readonly proc: AgentProcess,
    private readonly prefix: string,
    private instructions: string,
    private readonly client: AgentClient,
    private readonly systemPromptMeta?: SystemPromptMeta,
  ) {
    this.initialInstructions = instructions;
    this.preamble = preamble(client);
  }

  private readonly preamble: ReturnType<typeof preamble>;

  private readonly initialInstructions: string;
  private cwd = '';
  /** The id each setting has in the agent's `configOptions`, for one that lists its settings there. */
  private readonly configIds = new Map<Setting, string>();
  /** Each setting's value now, for a cleared chat to keep. */
  private readonly current = new Map<Setting, string>();
  private commands: ChatCommand[] = [];
  /** The instructions as the agent's own `_meta`, sent with each session in place of the tagged preamble. */
  private systemPrompt: Json | undefined;

  async open({ cwd, resume, mode, model, effort }: DriverContext): Promise<void> {
    this.cwd = cwd;
    const init = await this.rpc.request<Json>('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: this.client.name, title: this.client.title, version: '1' },
    });
    const agent = (init.agentCapabilities ?? {}) as Json;
    const prompt = (agent.promptCapabilities ?? {}) as Json;
    this.capabilities = { ...this.capabilities, images: prompt.image === true };
    if (this.instructions) {
      this.systemPrompt = this.systemPromptMeta?.((agent._meta ?? {}) as Json, this.instructions);
    }
    if (resume && !resume.fork && agent.loadSession === true) {
      this.sessionId = resume.agentSessionId;
      this.replaying = true;
      await this.rpc.request<Json>(
        'session/load',
        { sessionId: this.sessionId, ...this.sessionParams() },
        this.applySettings,
      );
      this.replaying = false;
      this.sink.history(this.replayed.splice(0));
    } else {
      const response = await this.rpc.request<Json>('session/new', this.sessionParams(), this.applySettings);
      this.sessionId = String(response.sessionId);
    }
    // A loaded conversation was told already, in its first message.
    if (resume && !resume.fork) this.instructions = '';
    this.sink.session({ agentSessionId: this.sessionId });
    if (resume) await this.restoreSettings({ mode, model, effort });
  }

  /** Puts back what the chat had, over the defaults a new or loaded session starts with. */
  private async restoreSettings(before: Partial<Record<Setting, string>>): Promise<void> {
    // In this order: a mode can bring a model, and a model its efforts. An agent
    // can name those only after it answers, so once one is sent, so are the rest.
    let sent = false;
    for (const setting of ['mode', 'model', 'effort'] as const) {
      const value = before[setting];
      if (value === undefined || (!sent && value === this.current.get(setting))) continue;
      sent = true;
      await this.setConfig(setting, value).catch((error) =>
        this.sink.log('a chat could not keep a setting', { setting, error: String(error) }),
      );
    }
  }

  /** Some agents answer `session/load` with null. */
  private readonly applySettings = (response: Json | null): void => {
    this.applyModes(response?.modes as Json | undefined);
    this.applyModels(response?.models as Json | undefined);
    this.applyConfigOptions(response?.configOptions);
  };

  private sessionParams(): Json {
    return { cwd: this.cwd, mcpServers: [], ...(this.systemPrompt && { _meta: this.systemPrompt }) };
  }

  /** The whole list comes each time, since one setting can change another's choices. */
  private applyConfigOptions(configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return;
    this.configIds.clear();
    this.current.clear();
    const found: Partial<Record<Setting, { value?: string; options: ChatOption[] }>> = {};
    for (const config of configOptions as Json[]) {
      const setting = SETTING_CATEGORIES[String(config.category)];
      const options = selectOptions(config.options);
      if (!setting || found[setting] || options.length === 0) continue;
      this.configIds.set(setting, String(config.id));
      if (typeof config.currentValue === 'string') this.current.set(setting, config.currentValue);
      found[setting] = {
        value: typeof config.currentValue === 'string' ? config.currentValue : undefined,
        options,
      };
    }
    this.capabilities = {
      ...this.capabilities,
      ...(found.model && { models: true }),
      ...(found.mode && { modes: true }),
      effort: !!found.effort,
    };
    this.setEffort = found.effort && (async (effort) => void (await this.setConfig('effort', effort)));
    this.sink.session({
      capabilities: this.capabilities,
      ...(found.model && { model: found.model.value, models: found.model.options }),
      ...(found.mode && { mode: found.mode.value, modes: found.mode.options }),
      effort: found.effort?.value,
      efforts: found.effort?.options ?? [],
      // Sent again because whether `/effort` is among them may have changed.
      commands: this.commands,
    });
  }

  /** Only while the agent lists an effort, since having it is what offers `/effort`. */
  setEffort?: (effort: string) => Promise<void>;

  private async setConfig(setting: Setting, value: string): Promise<boolean> {
    const configId = this.configIds.get(setting);
    if (!configId) return false;
    await this.rpc.request<Json>(
      'session/set_config_option',
      { sessionId: this.sessionId, configId, value },
      this.applySettings,
    );
    return true;
  }

  private applyModes(modes: Json | undefined): void {
    const available = Array.isArray(modes?.availableModes) ? (modes.availableModes as Json[]) : [];
    if (available.length === 0) return;
    this.capabilities = { ...this.capabilities, modes: true };
    this.sink.session({
      capabilities: this.capabilities,
      mode: typeof modes?.currentModeId === 'string' ? modes.currentModeId : undefined,
      modes: available.map((mode) => ({
        id: String(mode.id),
        label: String(mode.name ?? mode.id),
        description: typeof mode.description === 'string' ? mode.description : undefined,
      })),
    });
  }

  private applyModels(models: Json | undefined): void {
    const available = Array.isArray(models?.availableModels) ? (models.availableModels as Json[]) : [];
    if (available.length === 0) return;
    this.capabilities = { ...this.capabilities, models: true };
    this.sink.session({
      capabilities: this.capabilities,
      model: typeof models?.currentModelId === 'string' ? models.currentModelId : undefined,
      models: available.map((model) => ({
        id: String(model.modelId),
        label: String(model.name ?? model.modelId),
        description: typeof model.description === 'string' ? model.description : undefined,
      })),
    });
  }

  /** A loaded conversation is replayed under the ids its last replay gave it, so the transcript's copy is matched. */
  private id(rest: string): string {
    return this.replaying ? `${this.prefix}-${rest}` : `${this.prefix}-${this.started}-${rest}`;
  }

  private emit(node: ChatNode): void {
    if (this.replaying) {
      const index = this.replayed.findIndex((existing) => existing.id === node.id);
      if (index === -1) this.replayed.push(node);
      else this.replayed[index] = node;
    } else {
      this.sink.node(node);
    }
  }

  private appendText(kind: 'assistant_message' | 'reasoning' | 'user_message', text: string): void {
    if (this.stream?.kind !== kind) {
      const id = this.id(`${this.turn}-${this.counter++}`);
      this.stream = { kind, id };
      const createdAt = Date.now();
      if (kind === 'user_message') {
        this.emit({ id, kind, parentId: null, createdAt, text, attachments: [], delivery: 'prompt' });
      } else {
        this.emit({ id, kind, parentId: null, createdAt, text, status: this.replaying ? 'completed' : 'running' });
        if (!this.replaying) this.streaming.set(id, { kind, text, createdAt });
      }
      return;
    }
    if (this.replaying) {
      const node = this.replayed.find((existing) => existing.id === this.stream!.id) as ChatNode & { text: string };
      if (node) node.text += text;
    } else {
      const open = this.streaming.get(this.stream.id);
      if (open) open.text += text;
      this.sink.append(this.stream.id, 'text', text);
    }
  }

  notification(method: string, params: Json): void {
    if (method !== 'session/update') return;
    const update = (params.update ?? {}) as Json;
    const chunk = (update.content ?? {}) as Json;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (chunk.type === 'text') this.appendText('assistant_message', String(chunk.text ?? ''));
        return;
      case 'agent_thought_chunk':
        if (chunk.type === 'text') this.appendText('reasoning', String(chunk.text ?? ''));
        return;
      case 'user_message_chunk':
        if (this.replaying && chunk.type === 'text') {
          const text = String(chunk.text ?? '').replace(this.preamble.pattern, '');
          if (text) this.appendText('user_message', text);
        }
        return;
      case 'tool_call':
      case 'tool_call_update':
        this.stream = null;
        this.toolCall(update);
        return;
      case 'plan':
        this.emit({
          id: `${this.prefix}-plan`,
          kind: 'plan',
          parentId: null,
          createdAt: Date.now(),
          entries: planEntries(update.entries),
        });
        return;
      case 'available_commands_update': {
        const commands = Array.isArray(update.availableCommands) ? (update.availableCommands as Json[]) : [];
        this.commands = commands.map((command) => ({
          name: String(command.name),
          description: typeof command.description === 'string' ? command.description : undefined,
          argumentHint:
            typeof (command.input as Json | undefined)?.hint === 'string'
              ? String((command.input as Json).hint)
              : undefined,
        }));
        this.sink.session({ commands: this.commands });
        return;
      }
      case 'current_mode_update':
        if (this.current.has('mode')) this.current.set('mode', String(update.currentModeId));
        this.sink.session({ mode: String(update.currentModeId) });
        return;
      case 'config_option_update':
        this.applyConfigOptions(update.configOptions);
        return;
      case 'usage_update':
        if (typeof update.used === 'number') {
          this.sink.session({
            usage: {
              contextTokens: update.used,
              contextWindow: typeof update.size === 'number' ? update.size : undefined,
            },
          });
        }
        return;
    }
  }

  private toolCall(update: Json): void {
    const toolCallId = String(update.toolCallId);
    const existing = this.tools.get(toolCallId);
    const node: ToolCallNode = existing
      ? { ...existing }
      : {
          id: this.id(`tool-${toolCallId}`),
          kind: 'tool_call',
          parentId: null,
          createdAt: Date.now(),
          tool: 'other',
          name: 'tool',
          title: 'Tool call',
          input: {},
          output: '',
          files: [],
          status: 'running',
        };
    if (typeof update.title === 'string') node.title = update.title;
    if (update.kind !== undefined) {
      node.tool = toolKind(update.kind);
      node.name = String(update.kind);
    }
    if (update.status !== undefined) node.status = toolStatus(update.status);
    if (update.rawInput !== undefined) {
      node.input = update.rawInput;
      const input = update.rawInput as Json;
      // agy names it `CommandLine`.
      const command = input.command ?? input.CommandLine;
      if (node.tool === 'command' && typeof command === 'string') node.command = command;
    }
    if (update.content !== undefined) {
      const text = contentText(update.content);
      if (text) node.output = text;
      const files = contentFiles(update.content);
      if (files.length) node.files = files;
    }
    if (update.rawOutput !== undefined && !node.output) {
      const raw = update.rawOutput as Json;
      node.output = typeof raw === 'string' ? raw : typeof raw.output === 'string' ? raw.output : JSON.stringify(raw);
    }
    this.tools.set(toolCallId, node);
    this.emit(node);
  }

  async request(method: string, params: Json): Promise<unknown> {
    if (method !== 'session/request_permission')
      throw new RpcError(-32601, `${this.client.title} does not provide ${method}`);
    const toolCall = (params.toolCall ?? {}) as Json;
    const options = Array.isArray(params.options) ? (params.options as Json[]) : [];
    const answer = await this.sink.ask({
      id: `${this.prefix}-permission-${String(toolCall.toolCallId)}-${Date.now()}`,
      parentId: null,
      request: 'approval',
      title:
        typeof toolCall.title === 'string'
          ? toolCall.title
          : (this.tools.get(String(toolCall.toolCallId))?.title ?? 'Allow this?'),
      toolCallId: this.tools.get(String(toolCall.toolCallId))?.id ?? this.id(`tool-${String(toolCall.toolCallId)}`),
      options: options.map((option) => ({
        id: String(option.optionId),
        label: String(option.name),
        kind: optionKind(option.kind),
      })),
      questions: [],
    });
    if (answer.kind === 'option') return { outcome: { outcome: 'selected', optionId: answer.optionId } };
    return { outcome: { outcome: 'cancelled' } };
  }

  private async blocks(input: UserInput): Promise<Json[]> {
    const blocks: Json[] = [];
    if (this.instructions && !this.systemPrompt) {
      blocks.push({ type: 'text', text: `${this.preamble.open}\n${this.instructions}\n${this.preamble.close}` });
      this.instructions = '';
    }
    if (input.text) blocks.push({ type: 'text', text: input.text });
    for (const attachment of input.attachments) {
      if (attachment.mimeType.startsWith('image/') && this.capabilities.images) {
        const data = await readFile(attachment.path);
        blocks.push({ type: 'image', mimeType: attachment.mimeType, data: data.toString('base64') });
      } else {
        blocks.push({
          type: 'resource_link',
          uri: `file://${attachment.path}`,
          name: attachment.name,
          mimeType: attachment.mimeType,
        });
      }
    }
    return blocks;
  }

  async prompt(input: UserInput): Promise<void> {
    this.turn++;
    this.stream = null;
    const prompt = await this.blocks(input);
    this.sink.session({ status: 'running' });
    void this.rpc
      .request<Json>('session/prompt', { sessionId: this.sessionId, prompt })
      .then((result) => {
        this.finishStreams();
        if (result.stopReason === 'cancelled') this.emit(stoppedNode(this.id(`stopped-${this.turn}`)));
        else if (result.stopReason === 'refusal') this.notice('warning', 'The agent refused this request');
        else if (result.stopReason === 'max_tokens') this.notice('warning', 'The agent hit its token limit');
        this.sink.session({ status: 'idle' });
      })
      .catch((error: unknown) => {
        if (this.closing) return;
        this.finishStreams();
        this.notice('error', error instanceof Error ? error.message : String(error));
        this.sink.session({ status: 'idle' });
      });
  }

  private finishStreams(): void {
    this.stream = null;
    for (const [id, open] of this.streaming) {
      this.sink.node({
        id,
        kind: open.kind,
        parentId: null,
        createdAt: open.createdAt,
        text: open.text,
        status: 'completed',
      });
    }
    this.streaming.clear();
  }

  async send(input: UserInput): Promise<void> {
    await this.prompt(input);
  }

  async clear(): Promise<void> {
    const before = Object.fromEntries(this.current);
    const response = await this.rpc.request<Json>('session/new', this.sessionParams(), this.applySettings);
    this.sessionId = String(response.sessionId);
    this.instructions = this.initialInstructions;
    this.stream = null;
    this.tools.clear();
    this.sink.reset();
    this.sink.session({ agentSessionId: this.sessionId });
    await this.restoreSettings(before);
  }

  async interrupt(): Promise<void> {
    this.rpc.notify('session/cancel', { sessionId: this.sessionId });
  }

  async setMode(mode: string): Promise<void> {
    if (await this.setConfig('mode', mode)) return;
    await this.rpc.request('session/set_mode', { sessionId: this.sessionId, modeId: mode });
  }

  async setModel(model: string): Promise<void> {
    if (await this.setConfig('model', model)) return;
    await this.rpc.request('session/set_model', { sessionId: this.sessionId, modelId: model });
  }

  private notice(level: 'info' | 'warning' | 'error', text: string): void {
    this.sink.node({
      id: `${this.prefix}-notice-${Date.now()}-${this.counter++}`,
      kind: 'notice',
      parentId: null,
      createdAt: Date.now(),
      level,
      text,
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.rpc.dispose();
    this.proc.stdin.end();
    await terminate(this.proc);
  }
}

/** Run any ACP agent over stdio, for `acp` and for agents whose own protocol is ACP. */
export async function startAcpSession(
  client: AgentClient,
  context: DriverContext,
  command: string,
  args: string[],
  prefix: string,
  label: string,
  systemPromptMeta?: SystemPromptMeta,
): Promise<AcpSession> {
  const proc = await context.spawn({ command, args });
  const tail = stderrTail(proc);
  let session: AcpSession | null = null;
  const rpc = new JsonRpcPeer(
    proc,
    {
      notification: (method, params) => session?.notification(method, (params ?? {}) as Json),
      request: async (method, params) => {
        if (!session) throw new RpcError(-32603, 'not ready');
        return session.request(method, (params ?? {}) as Json);
      },
    },
    { envelope: true, log: context.sink.log },
  );
  session = new AcpSession(rpc, context.sink, proc, prefix, context.instructions, client, systemPromptMeta);
  void exited(proc).then((code) => {
    if (session?.closing) return;
    context.sink.session({
      status: code === 0 ? 'exited' : 'error',
      statusDetail: tail() || `${label} exited (code ${code ?? 'signal'})`,
    });
  });
  try {
    await session.open(context);
  } catch (error) {
    await session.close();
    throw new Error(tail() || (error instanceof Error ? error.message : String(error)));
  }
  return session;
}

export function acpDriver(client: AgentClient): AgentDriver {
  return {
    id: 'acp',

    async probe() {
      return { installed: true };
    },

    async start(context) {
      const [command, ...args] = splitCommand(context.preferences.acpCommand);
      if (!command) throw new Error('Set the ACP agent command in Settings → Chat to use an ACP agent.');
      const resolved = command.includes('/') ? command : (resolveAgentBinary(command, client) ?? command);
      return startAcpSession(client, context, resolved, args, 'acp', command);
    },
  };
}
