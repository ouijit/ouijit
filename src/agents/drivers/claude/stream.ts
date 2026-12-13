import type { PermissionMode, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { DriverSink } from '../../driver';
import type { ChatBackgroundTask, ChatSessionInfo, SubagentNode } from '../../model';
import { ClaudeTranscript, str, type Json } from './transcript';

/** What the stream learns about the conversation that starting, resuming and rewinding it depend on. */
export interface ClaudeConversation {
  sessionId: string | null;
  mode: PermissionMode | null;
  lastAssistantUuid: string | null;
  /** For a rewind: the last assistant message uuid before each user message we sent. */
  readonly before: Map<string, string | null>;
  /** Our id for each user message, by the uuid it was sent with, which a reply names once it has read it. */
  readonly sent: Map<string, string>;
  /** The user stopped this turn, so it ending early is not an error. */
  stopping: boolean;
}

/** The user messages a reply has read so far; older Claude Code names only the one its turn answers. */
function readUuids(message: Json): string[] {
  if (Array.isArray(message.user_message_uuids)) return message.user_message_uuids.map(String);
  return typeof message.user_message_uuid === 'string' ? [message.user_message_uuid] : [];
}

function runOf(task: Json): string {
  return str(task.run_id) ?? String(task.task_id);
}

function contextOf(message: Json): { tokens: number; model: string | undefined } {
  const usage = (message.usage ?? {}) as Json;
  const tokens =
    Number(usage.input_tokens ?? 0) +
    Number(usage.cache_creation_input_tokens ?? 0) +
    Number(usage.cache_read_input_tokens ?? 0) +
    Number(usage.output_tokens ?? 0);
  return { tokens, model: str(message.model) };
}

type ListedModel = { value: string; resolvedModel?: string };

/** Claude's own rule: a `[1m]` tag is ignored, and a dated id is the undated one. */
function sameModel(id: string): string {
  return id.replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '');
}

export class ClaudeStream {
  private readonly transcript: ClaudeTranscript;
  private readonly messageIds = new Map<string | null, string>();
  /**
   * Claude reports the model it resolved (`claude-opus-5-5`); the menu lists
   * aliases that resolve to them, and which row stands for a model can change
   * from one launch to the next (`fable`, then `claude-fable-5-2[1m]`).
   */
  private models: ListedModel[] = [];
  /** A subagent outlives its Agent call when Claude runs it in the background, so it finishes on its own report. */
  private readonly subagents = new Map<string, SubagentNode>();
  /** Background shells, from when each started, for its time and the line that marks its end. */
  private readonly shells = new Map<string, Omit<ChatBackgroundTask, 'id' | 'kind'>>();
  /** By run: Claude resumes an agent under the id it ended with, as a new run. */
  private readonly agentRuns = new Map<string, Omit<ChatBackgroundTask, 'id' | 'kind'>>();
  /** The list as Claude last reported it. */
  private backgroundTasks: Json[] = [];
  /**
   * Shells that were ever in that list. Claude starts and ends a task for
   * every shell, in the foreground too; only these were background work.
   */
  private readonly listed = new Set<string>();
  private runningModel: string | undefined;
  private limited = false;
  /** Between a turn's first output and its result, whoever started it. */
  private inTurn = false;
  /** From the last limit event: Claude's reply saying the limit is reached comes before the event that does. */
  private resetsAt: number | undefined;
  private lastContext: { tokens: number; model: string | undefined } | null = null;
  private lastWindow: number | undefined;

  constructor(
    private readonly sink: DriverSink,
    private readonly conversation: ClaudeConversation,
  ) {
    this.transcript = new ClaudeTranscript(sink);
  }

  /** Claude reports background work per process and says nothing at startup. */
  restarted(): void {
    this.backgroundTasks = [];
    this.sink.session({ background: [] });
  }

  /** A model the menu does not list would show as no model at all, so the shown one is left as it was. */
  modelPatch(models: ListedModel[] | null, running?: string): { model?: string } {
    if (models) this.models = models;
    if (running) this.runningModel = running;
    if (!this.runningModel) {
      // A new conversation runs the model Claude lists first, its default; a resumed one runs the one it had.
      return models?.[0] && !this.conversation.sessionId ? { model: models[0].value } : {};
    }
    const id = sameModel(this.runningModel);
    const listed =
      this.models.find((model) => sameModel(model.value) === id) ??
      this.models.find((model) => model.resolvedModel && sameModel(model.resolvedModel) === id);
    return listed ? { model: listed.value } : {};
  }

  /** By a value the menu lists or an id Claude resolved. */
  runs(model: string): void {
    this.runningModel = this.models.find((listed) => listed.value === model)?.resolvedModel ?? model;
  }

  /** Frames of a turn, system ones first, name the user messages it has read, before the reply that answers them. */
  private read(message: Json): void {
    for (const uuid of readUuids(message)) {
      const id = this.conversation.sent.get(uuid);
      if (id) this.sink.read(id);
    }
  }

  handle(message: SDKMessage): void {
    this.read(message as unknown as Json);
    if ((message.type === 'stream_event' || message.type === 'assistant') && !message.parent_tool_use_id) {
      this.turnStarted();
    }
    switch (message.type) {
      case 'system':
        this.system(message as unknown as Json);
        return;
      case 'stream_event':
        this.transcript.streamEvent(message.event as unknown as Json, message.parent_tool_use_id, this.messageIds);
        return;
      case 'assistant':
        // Claude writes the limit as a reply of its own, once per agent it stops, background ones too.
        if (message.error === 'rate_limit') return this.limitReached(this.resetsAt);
        this.transcript.assistant(message.message as unknown as Json, message.parent_tool_use_id);
        if (!message.parent_tool_use_id) {
          this.conversation.lastAssistantUuid = message.uuid;
          this.lastContext = contextOf(message.message as unknown as Json);
        }
        if (message.error) this.notice('error', `Claude: ${message.error}`);
        return;
      case 'user':
        this.transcript.user(
          message.message as unknown as Json,
          message.tool_use_result,
          message.parent_tool_use_id,
          message.isSynthetic ? undefined : (message as { uuid?: string }).uuid,
        );
        return;
      case 'result': {
        const result = message as unknown as Json;
        this.inTurn = false;
        this.sink.session({ status: 'idle', ...this.usage(result) });
        const stopped = this.conversation.stopping;
        this.conversation.stopping = false;
        if (result.subtype !== 'success' && !stopped) {
          const errors = Array.isArray(result.errors) ? result.errors.join('\n') : '';
          if (result.subtype !== 'error_during_execution' || errors) {
            this.notice('error', errors || `The turn ended: ${String(result.subtype)}`);
          }
        }
        return;
      }
      case 'conversation_reset': {
        const reset = message as unknown as Json;
        this.conversation.sessionId = String(reset.new_conversation_id);
        this.conversation.lastAssistantUuid = null;
        this.lastContext = null;
        this.conversation.before.clear();
        this.sink.reset();
        this.sink.session({ agentSessionId: this.conversation.sessionId });
        return;
      }
      case 'rate_limit_event': {
        const info = (message as unknown as Json).rate_limit_info as Json | undefined;
        if (typeof info?.resetsAt === 'number') this.resetsAt = info.resetsAt;
        if (info?.status === 'rejected') this.limitReached(Number(info.resetsAt));
        else if (info?.status === 'allowed') this.limited = false;
        return;
      }
    }
  }

  /** A result's own usage is summed over every request in the turn, so the context is the last request's. */
  private usage(result: Json): Pick<ChatSessionInfo, 'usage'> {
    if (!this.lastContext) return {};
    const models = (result.modelUsage ?? {}) as Record<string, Json>;
    const window = this.lastContext.model ? models[this.lastContext.model]?.contextWindow : undefined;
    this.lastWindow = typeof window === 'number' ? window : undefined;
    return { usage: { contextTokens: this.lastContext.tokens, contextWindow: this.lastWindow } };
  }

  /** No assistant message follows a compaction, so until the next one its size comes from the boundary or is unknown. */
  private compacted(postTokens: unknown): void {
    if (typeof postTokens === 'number' && this.lastContext) {
      this.lastContext = { ...this.lastContext, tokens: postTokens };
      this.sink.session({ usage: { contextTokens: postTokens, contextWindow: this.lastWindow } });
    } else {
      this.lastContext = null;
      this.sink.session({ usage: undefined });
    }
  }

  private system(message: Json): void {
    switch (message.subtype) {
      case 'init':
        this.conversation.sessionId = String(message.session_id);
        if (str(message.permissionMode)) this.conversation.mode = message.permissionMode as PermissionMode;
        this.sink.session({
          agentSessionId: this.conversation.sessionId,
          ...this.modelPatch(null, str(message.model)),
          mode: str(message.permissionMode),
          agentVersion: str(message.claude_code_version),
        });
        return;
      case 'api_retry':
        this.sink.session({
          retrying: {
            reason: String(message.error ?? 'error').replace(/_/g, ' '),
            attempt: typeof message.attempt === 'number' ? message.attempt : undefined,
            since: Date.now(),
          },
        });
        return;
      case 'status':
        if (str(message.permissionMode)) {
          this.conversation.mode = message.permissionMode as PermissionMode;
          this.sink.session({ mode: this.conversation.mode });
        }
        return;
      case 'session_state_changed':
        if (message.state === 'idle') {
          this.inTurn = false;
          this.sink.session({ status: 'idle' });
        } else if (message.state === 'running') this.turnStarted();
        return;
      case 'local_command_output':
        this.sink.node({
          id: `claude-local-${String(message.uuid)}`,
          kind: 'assistant_message',
          parentId: null,
          createdAt: Date.now(),
          text: String(message.content ?? ''),
          status: 'completed',
        });
        return;
      case 'background_tasks_changed':
        this.backgroundTasks = (message.tasks ?? []) as Json[];
        this.reportBackground();
        return;
      case 'compact_boundary': {
        const metadata = (message.compact_metadata ?? {}) as Json;
        this.transcript.compaction(String(message.uuid), metadata.trigger === 'manual' ? 'manual' : 'auto');
        this.compacted(metadata.post_tokens);
        return;
      }
      case 'commands_changed': {
        const commands = Array.isArray(message.commands) ? (message.commands as Json[]) : [];
        this.sink.session({
          commands: commands.map((command) => ({
            name: String(command.name),
            description: str(command.description),
            argumentHint: str(command.argumentHint) || undefined,
          })),
        });
        return;
      }
      case 'task_started':
        if (message.task_type === 'local_bash') {
          const id = String(message.task_id);
          this.shells.set(id, {
            description: this.shellTitle(String(message.description ?? ''), str(message.tool_use_id)),
            startedAt: this.shells.get(id)?.startedAt ?? Date.now(),
            ...(str(message.tool_use_id) && { toolCallId: `claude-tool-${String(message.tool_use_id)}` }),
          });
          // The list can name a task before its start does.
          if (this.backgroundTasks.some((task) => String(task.task_id) === id)) this.reportBackground();
        } else {
          const toolUseId = str(message.tool_use_id);
          // A resumed agent keeps the description it was first given; the message resuming it names the new work.
          const title =
            (toolUseId && this.transcript.sentSummaryOf(toolUseId)) || String(message.description ?? 'Subagent');
          const run = runOf(message);
          this.agentRuns.set(run, { description: title, startedAt: this.agentRuns.get(run)?.startedAt ?? Date.now() });
          if (toolUseId) {
            this.transcript.startedAgent(toolUseId);
            const node: SubagentNode = {
              id: `claude-task-${String(message.task_id)}`,
              kind: 'subagent',
              parentId: `claude-tool-${toolUseId}`,
              createdAt: Date.now(),
              title,
              agentType: str(message.subagent_type),
              status: 'running',
            };
            this.subagents.set(String(message.task_id), node);
            this.sink.node(node);
          }
          if (this.backgroundTasks.some((task) => runOf(task) === run)) this.reportBackground();
        }
        return;
      case 'task_notification': {
        const shell = this.shells.get(String(message.task_id));
        if (shell) {
          this.shells.delete(String(message.task_id));
          if (!this.listed.delete(String(message.task_id)) || message.ambient || message.skip_transcript) return;
          const status =
            message.status === 'completed' ? 'completed' : message.status === 'failed' ? 'failed' : 'stopped';
          this.sink.node({
            id: `claude-ended-${String(message.task_id)}`,
            kind: 'notice',
            parentId: null,
            createdAt: Date.now(),
            level: status === 'failed' ? 'error' : 'info',
            text: shell.description,
            ended: { taskId: String(message.task_id), status, ms: Date.now() - shell.startedAt },
          });
          return;
        }
        const node = this.subagents.get(String(message.task_id));
        if (!node) return;
        this.subagents.delete(String(message.task_id));
        const status =
          message.status === 'completed' ? 'completed' : message.status === 'failed' ? 'failed' : 'interrupted';
        this.sink.node({ ...node, status });
        return;
      }
      case 'notification':
      case 'informational':
        if (str(message.text) ?? str(message.message)) this.notice('info', String(message.text ?? message.message));
        return;
    }
  }

  /** Claude names a shell it was given no description for by its command, which a status line never shows. */
  private shellTitle(description: string, toolUseId: string | undefined): string {
    const command = toolUseId ? this.transcript.commandOf(toolUseId) : undefined;
    return command?.trim() === description.trim() ? 'Background command' : description;
  }

  private reportBackground(): void {
    const runs = new Set(this.backgroundTasks.map(runOf));
    for (const run of this.agentRuns.keys()) if (!runs.has(run)) this.agentRuns.delete(run);
    this.sink.session({
      background: this.backgroundTasks
        .filter((task) => !task.ambient && !task.parent_task_id)
        .map((task) => {
          const id = String(task.task_id);
          if (task.task_type !== 'local_bash') {
            const run = runOf(task);
            const known = this.agentRuns.get(run) ?? {
              description: String(task.description ?? ''),
              startedAt: Date.now(),
            };
            this.agentRuns.set(run, known);
            return { id, kind: 'agent' as const, ...known };
          }
          const toolUseId = str(task.tool_use_id) ?? this.shells.get(id)?.toolCallId?.replace(/^claude-tool-/, '');
          const description = this.shellTitle(String(task.description ?? ''), toolUseId);
          this.listed.add(id);
          const known = this.shells.get(id) ?? { description, startedAt: Date.now() };
          this.shells.set(id, { ...known, description });
          return { id, kind: 'shell' as const, ...known, description };
        }),
    });
  }

  /**
   * Claude starts turns of its own, to take what background work hands back,
   * and says nothing of it beyond the output, so the turn's first output is
   * what marks it running. Its end is only seen as a change from running.
   */
  private turnStarted(): void {
    if (this.inTurn) return;
    this.inTurn = true;
    this.sink.session({ status: 'running' });
  }

  /** Said once for as long as the limit lasts, however many turns and agents run into it. */
  private limitReached(resetsAt?: number): void {
    if (this.limited) return;
    this.limited = true;
    const resets = resetsAt && Number.isFinite(resetsAt) ? new Date(resetsAt * 1000) : null;
    const when = resets?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    this.notice(
      'warning',
      when ? `Claude's usage limit is reached. It resets at ${when}.` : "Claude's usage limit is reached.",
    );
  }

  private notice(level: 'info' | 'warning' | 'error', text: string): void {
    this.sink.node({
      id: `claude-notice-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      kind: 'notice',
      parentId: null,
      createdAt: Date.now(),
      level,
      text,
    });
  }
}
