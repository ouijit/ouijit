import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { applyEdits, modify, parse } from 'jsonc-parser';
import type { DriverContext, DriverMcp, DriverSink } from '../driver';
import type { McpServer, McpServerSpec, McpState } from '../model';
import { runAgentCommand } from '../cli';

type Json = Record<string, unknown>;
type Call = <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;

interface ConfigDocument {
  type: 'document' | 'directory';
  path?: string;
  info?: Json;
}

const STATES: Record<string, McpState> = {
  connected: 'connected',
  pending: 'pending',
  disabled: 'disabled',
  failed: 'failed',
  needs_auth: 'needs-auth',
};

/** How long a sign-in waits for the browser before giving up, as opencode's own attempt does. */
const SIGN_IN_MS = 10 * 60_000;

/** Where opencode reads a folder's own config. */
const PROJECT_CONFIGS = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'];

/**
 * opencode starts a project's servers without asking, and keeps no record of
 * an approval, so Ouijit keeps one: the servers each folder may run.
 */
function approvalsFile(dataDir: string): string {
  return path.join(dataDir, 'opencode-mcp-approvals.json');
}

async function readApprovals(dataDir: string): Promise<Record<string, string[]>> {
  try {
    return JSON.parse(await fs.readFile(approvalsFile(dataDir), 'utf8')) as Record<string, string[]>;
  } catch {
    return {};
  }
}

async function projectServers(cwd: string): Promise<Json> {
  const found: Json = {};
  for (const file of PROJECT_CONFIGS) {
    const text = await fs.readFile(path.join(cwd, file), 'utf8').catch(() => null);
    if (text) Object.assign(found, serversIn(parse(text) as Json));
  }
  return found;
}

/**
 * The folder's servers not yet approved, and the inline config that keeps them
 * from starting: `OPENCODE_CONFIG_CONTENT` outranks a project's own file.
 * Approvals are the project's, so a worktree of it has them too.
 */
export async function heldServers(
  cwd: string,
  projectPath: string,
  dataDir: string,
  inline: string | undefined,
): Promise<{ held: string[]; content?: string }> {
  const servers = await projectServers(cwd);
  const approved = new Set((await readApprovals(dataDir))[await fs.realpath(projectPath)] ?? []);
  const held = Object.keys(servers).filter((name) => !approved.has(name));
  if (held.length === 0) return { held };
  let base: Json = {};
  try {
    base = inline ? (JSON.parse(inline) as Json) : {};
  } catch {
    base = {};
  }
  const mcp = { ...((base.mcp ?? {}) as Json) };
  for (const name of held) mcp[name] = { ...(servers[name] as Json), enabled: false };
  return { held, content: JSON.stringify({ ...base, mcp }) };
}

async function recordApproval(projectPath: string, dataDir: string, name: string): Promise<void> {
  const approvals = await readApprovals(dataDir);
  const key = await fs.realpath(projectPath);
  approvals[key] = [...new Set([...(approvals[key] ?? []), name])];
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(approvalsFile(dataDir), `${JSON.stringify(approvals, null, 2)}\n`);
}

/**
 * opencode's servers. Its config documents say where each server is set, and
 * it reloads them on its own when one changes, so an add or remove only has to
 * reach the file. It starts them at the first turn, so until then they are
 * listed as starting.
 */
export class OpencodeMcp implements DriverMcp {
  constructor(
    private readonly call: Call,
    private readonly sink: DriverSink,
    private readonly cwd: string,
    private readonly projectPath: string,
    private readonly spawn: DriverContext['spawn'],
    private readonly binary: string,
    private readonly dataDir: string,
    private readonly held: string[],
  ) {}

  private get location(): string {
    // Slashes kept as they are, so the path reads the same in a log or a recording as anywhere else.
    return `location[directory]=${encodeURIComponent(this.cwd).replace(/%2F/g, '/')}`;
  }

  async refresh(): Promise<void> {
    try {
      const [{ data }, documents] = await Promise.all([
        this.call<{ data: Json[] }>('GET', `/api/mcp?${this.location}`),
        this.documents(),
      ]);
      const project = new Set(
        documents.filter((doc) => this.inProject(doc)).flatMap((doc) => Object.keys(serversIn(doc.info))),
      );
      const held = new Set(this.held);
      const reported = new Map(data.map((server) => [String(server.name), (server.status ?? {}) as Json]));
      const configured = documents.flatMap((doc) => Object.keys(serversIn(doc.info)));
      const servers: McpServer[] = [...new Set([...reported.keys(), ...configured])].map((name) => {
        const status = reported.get(name);
        const state = held.has(name)
          ? 'needs-approval'
          : status
            ? (STATES[String(status.status)] ?? 'pending')
            : 'pending';
        const error = state === 'failed' && typeof status?.error === 'string' ? status.error : undefined;
        return { name, scope: project.has(name) ? 'project' : 'user', state, ...(error && { error }) };
      });
      this.sink.session({ mcp: { servers } });
    } catch (error) {
      this.sink.log('opencode mcp status failed', { error: String(error) });
    }
  }

  async add(spec: McpServerSpec, scope: 'user' | 'project'): Promise<void> {
    const target = spec.url ? ['--url', spec.url] : ['--', spec.command ?? '', ...(spec.args ?? [])];
    if (scope === 'project') await recordApproval(this.projectPath, this.dataDir, spec.name);
    await runAgentCommand(
      this.spawn,
      this.binary,
      ['mcp', 'add', ...(scope === 'user' ? ['--global'] : []), spec.name, ...target],
      this.cwd,
    );
  }

  async remove(name: string, scope: 'user' | 'project'): Promise<void> {
    const documents = (await this.documents()).filter((doc) => this.inProject(doc) === (scope === 'project'));
    for (const doc of documents) {
      if (!doc.path || !(name in serversIn(doc.info))) continue;
      const text = await fs.readFile(doc.path, 'utf8');
      const tree = parse(text) as Json;
      const mcp = (tree.mcp ?? {}) as Json;
      const at =
        mcp.servers && typeof mcp.servers === 'object' && name in (mcp.servers as Json)
          ? ['mcp', 'servers', name]
          : ['mcp', name];
      await fs.writeFile(doc.path, applyEdits(text, modify(text, at, undefined, {})));
    }
  }

  async approve(name: string): Promise<void> {
    await recordApproval(this.projectPath, this.dataDir, name);
    this.sink.relaunch();
  }

  async signIn(name: string): Promise<string> {
    const { data } = await this.call<{ data: Json[] }>('GET', `/api/mcp?${this.location}`);
    const integration = data.find((server) => server.name === name)?.integrationID;
    if (typeof integration !== 'string') throw new Error(`${name} has nothing to sign in to`);
    const info = await this.call<{ data: { methods: Json[] } }>(
      'GET',
      `/api/integration/${integration}?${this.location}`,
    );
    const method = info.data.methods.find((m) => m.type === 'oauth');
    if (!method) throw new Error(`${name} has nothing to sign in to`);
    const attempt = await this.call<{ data: { attemptID: string; url: string } }>(
      'POST',
      `/api/integration/${integration}/connect/oauth?${this.location}`,
      { methodID: method.id },
    );
    void this.awaitSignIn(integration, attempt.data.attemptID);
    return attempt.data.url;
  }

  private async awaitSignIn(integration: string, attempt: string): Promise<void> {
    const deadline = Date.now() + SIGN_IN_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        const { data } = await this.call<{ data: { status: string } }>(
          'GET',
          `/api/integration/${integration}/connect/oauth/${attempt}?${this.location}`,
        );
        if (data.status === 'pending') continue;
        await this.refresh();
        return;
      } catch (error) {
        this.sink.log('opencode mcp sign-in check failed', { error: String(error) });
        return;
      }
    }
  }

  private async documents(): Promise<ConfigDocument[]> {
    return this.call<ConfigDocument[]>('GET', `/api/config?${this.location}`);
  }

  /** A file in this folder is the project's; the rest, the user's own. */
  private inProject(doc: ConfigDocument): boolean {
    return !!doc.path && doc.path.startsWith(this.cwd + path.sep);
  }
}

function serversIn(info: Json | undefined): Json {
  const mcp = (info?.mcp ?? {}) as Json;
  const { servers, ...legacy } = mcp;
  return { ...legacy, ...(servers && typeof servers === 'object' ? (servers as Json) : {}) };
}
