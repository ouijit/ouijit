import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DriverContext, DriverMcp } from '../driver';
import type { McpServer, McpServerSpec, McpState } from '../model';
import { exited } from '../process';
import { runAgentCommand, runOnHost } from '../cli';

type Json = Record<string, unknown>;

const STATES: Record<string, McpState> = {
  connected: 'connected',
  'needs-auth': 'needs-auth',
  failed: 'failed',
};

/** Pi's own lock on its trust store: proper-lockfile's, a directory beside the file. */
const LOCK_TRIES = 50;

/**
 * Pi's servers. Its RPC mode reports none of them, so `pi mcp list` is asked,
 * in the session's own sandbox since it starts the servers to check them. Pi
 * reads its config only when it starts, so a change relaunches the session.
 */
export class PiMcp implements DriverMcp {
  constructor(
    private readonly context: DriverContext,
    private readonly binary: string,
  ) {}

  private get agentDir(): string {
    return process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.pi', 'agent');
  }

  async refresh(): Promise<void> {
    const { sink, cwd } = this.context;
    try {
      const proc = await this.context.spawn({ command: this.binary, args: ['mcp', 'list', '--json'], cwd });
      let out = '';
      proc.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      await exited(proc);
      const listed = JSON.parse(out) as { servers?: Json[] };
      const servers: McpServer[] = (listed.servers ?? []).map((server) => {
        const state = server.enabled === false ? 'disabled' : (STATES[String(server.state)] ?? 'failed');
        const error = state === 'failed' && typeof server.error === 'string' ? server.error : undefined;
        return {
          name: String(server.name),
          scope: server.scope === 'global' ? 'user' : 'project',
          state,
          ...(error && { error }),
        };
      });
      const listedNames = new Set(servers.map((server) => server.name));
      for (const name of await this.untrusted()) {
        if (!listedNames.has(name)) servers.push({ name, scope: 'project', state: 'needs-approval' });
      }
      sink.session({ mcp: { servers } });
    } catch (error) {
      sink.log('pi mcp list failed', { error: String(error) });
    }
  }

  /** A project's servers, while Pi does not trust the project and so loads none of them. */
  private async untrusted(): Promise<string[]> {
    if (await this.decision(this.context.cwd)) return [];
    try {
      const text = await fs.readFile(path.join(this.context.cwd, '.pi', 'mcp.json'), 'utf8');
      return Object.keys(((JSON.parse(text) as Json).mcpServers ?? {}) as Json);
    } catch {
      return [];
    }
  }

  /** As Pi decides it: the nearest folder at or above this one with a decision. */
  private async decision(folder: string): Promise<boolean | undefined> {
    const store = await readTrust(path.join(this.agentDir, 'trust.json'));
    let dir = await fs.realpath(folder);
    for (;;) {
      if (dir in store && store[dir] !== null) return store[dir] === true;
      const parent = path.dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
  }

  /**
   * Pi knows nothing of worktrees, so before it starts in one with no decision
   * of its own, the project's trust is copied to it.
   */
  async inheritTrust(): Promise<void> {
    const { cwd, projectPath } = this.context;
    if ((await this.decision(cwd)) === undefined && (await this.decision(projectPath)) === true) {
      await this.trust(cwd);
    }
  }

  async add(spec: McpServerSpec, scope: 'user' | 'project'): Promise<void> {
    const target = spec.url ? ['--url', spec.url] : ['--', spec.command ?? '', ...(spec.args ?? [])];
    await runAgentCommand(
      this.context.spawn,
      this.binary,
      ['mcp', 'add', spec.name, ...(scope === 'project' ? ['-l'] : []), ...target],
      this.context.cwd,
    );
    if (scope === 'project') await this.trust(this.context.projectPath);
    this.context.sink.relaunch();
  }

  async remove(name: string, scope: 'user' | 'project'): Promise<void> {
    await runAgentCommand(
      this.context.spawn,
      this.binary,
      ['mcp', 'remove', name, ...(scope === 'project' ? ['-l'] : [])],
      this.context.cwd,
    );
    this.context.sink.relaunch();
  }

  /** Pi trusts a project whole: its settings, extensions and skills as well as its servers. */
  async approve(): Promise<void> {
    await this.trust(this.context.projectPath);
    this.context.sink.relaunch();
  }

  /** Pi opens the page itself and waits for the browser, so there is none to return. */
  async signIn(name: string): Promise<null> {
    const scope = (await this.scopeOf(name)) === 'project' ? ['-l'] : [];
    void runOnHost(this.binary, ['mcp', 'login', name, ...scope], this.context.cwd, 10 * 60_000)
      .then(() => this.context.sink.relaunch())
      .catch((error: unknown) => this.context.sink.log('pi mcp sign-in failed', { error: String(error) }));
    return null;
  }

  private async scopeOf(name: string): Promise<'user' | 'project'> {
    try {
      const text = await fs.readFile(path.join(this.context.cwd, '.pi', 'mcp.json'), 'utf8');
      return name in (((JSON.parse(text) as Json).mcpServers ?? {}) as Json) ? 'project' : 'user';
    } catch {
      return 'user';
    }
  }

  private async trust(folder: string): Promise<void> {
    const file = path.join(this.agentDir, 'trust.json');
    const key = await fs.realpath(folder);
    const lock = `${file}.lock`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    for (let tries = 0; ; tries++) {
      try {
        await fs.mkdir(lock);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || tries >= LOCK_TRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    try {
      const store = await readTrust(file);
      store[key] = true;
      const sorted = Object.fromEntries(Object.entries(store).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      await fs.writeFile(file, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
    } finally {
      await fs.rmdir(lock);
    }
  }
}

async function readTrust(file: string): Promise<Record<string, boolean | null>> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, boolean | null>;
  } catch {
    return {};
  }
}
