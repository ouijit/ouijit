import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyEdits, modify, parse } from 'jsonc-parser';
import {
  resolveSettings,
  type McpServerConfig,
  type McpServerStatus,
  type Query,
  type SettingSource,
} from '@anthropic-ai/claude-agent-sdk';
import type { DriverMcp, DriverSink } from '../../driver';
import type { McpServer, McpServerSpec } from '../../model';

type Json = Record<string, unknown>;

/** The SDK reports no change in a server's state, so a list with a server starting or signing in is asked for again. */
const POLL_MS = 1000;
/** A server that is quick to start is shown sooner. */
const FIRST_POLLS_MS = [50, 100, 250, 600];
const START_POLLS = 63;
const SIGN_IN_POLLS = 600;

/** At runtime the query has these, though the SDK's types leave them out. */
type SignInQuery = Query & {
  mcpAuthenticate?(name: string): Promise<{ authUrl?: string }>;
};

/**
 * Claude Code's servers. A session from the SDK starts a project's `.mcp.json`
 * servers without the approval Claude's terminal asks for, so those not yet
 * approved there are held back here, and approving one records it where the
 * terminal does.
 */
export class ClaudeMcp implements DriverMcp {
  /** A project's servers not yet approved: kept from starting, listed as waiting. */
  held: string[] = [];
  /**
   * Approved or added since launch. The session reads its config only when it
   * starts, so these run as servers the app hands it, until the next launch
   * finds them in the config.
   */
  private readonly started: Record<string, McpServerConfig> = {};
  private readonly startedInProject = new Set<string>();
  private readonly removed = new Set<string>();

  constructor(
    private readonly query: () => Query | null,
    private readonly sink: DriverSink,
    private readonly cwd: string,
    private readonly projectPath: string,
    /** Claude's own CLI, run where the session runs. */
    private readonly run: (args: string[]) => Promise<string>,
    private readonly sources: SettingSource[],
  ) {}

  /** Read before the session starts, for its `disabledMcpjsonServers`. Approvals it cannot read hold every one. */
  async hold(): Promise<void> {
    const project = Object.keys(await this.projectServers());
    this.held = project;
    if (project.length === 0) return;
    try {
      const ok = new Set<string>();
      for (const dir of new Set([this.cwd, this.projectPath])) {
        const { effective } = await resolveSettings({ cwd: dir, settingSources: this.sources });
        const local = await this.localApprovals(dir);
        if (effective.enableAllProjectMcpServers || local.enableAllProjectMcpServers) {
          this.held = [];
          return;
        }
        for (const name of [
          ...(effective.enabledMcpjsonServers ?? []),
          ...((local.enabledMcpjsonServers ?? []) as string[]),
        ]) {
          ok.add(name);
        }
      }
      this.held = project.filter((name) => !ok.has(name));
    } catch (error) {
      this.sink.log('claude mcp approvals unread', { error: String(error) });
    }
  }

  refresh(): Promise<void> {
    return this.watch(START_POLLS, (statuses) => !statuses.some((status) => status.status === 'pending'));
  }

  /** Publish the query's servers until `until` holds or the query is replaced. */
  private async watch(polls: number, until: (statuses: McpServerStatus[]) => boolean): Promise<void> {
    const q = this.query();
    if (!q) return;
    for (let i = 0; i < polls && this.query() === q; i++) {
      let statuses: McpServerStatus[];
      try {
        statuses = await q.mcpServerStatus();
      } catch (error) {
        this.sink.log('claude mcp status failed', { error: String(error) });
        return;
      }
      if (this.query() !== q) return;
      this.publish(statuses);
      if (until(statuses)) return;
      await new Promise((resolve) => setTimeout(resolve, FIRST_POLLS_MS[i] ?? POLL_MS));
    }
  }

  private publish(statuses: McpServerStatus[]): void {
    const project = new Set([...this.held, ...this.startedInProject]);
    const servers: McpServer[] = statuses
      .filter((status) => status.source !== 'sdk' && !this.removed.has(status.name))
      .map((status) => ({
        name: status.name,
        scope: status.scope === 'project' || project.has(status.name) ? 'project' : 'user',
        state: status.status,
        ...(status.status === 'failed' && status.error && { error: status.error }),
      }));
    for (const name of this.held) servers.push({ name, scope: 'project', state: 'needs-approval' });
    this.sink.session({ mcp: { servers } });
  }

  async add(spec: McpServerSpec, scope: 'user' | 'project'): Promise<void> {
    const config = spec.url
      ? { type: 'http', url: spec.url }
      : { type: 'stdio', command: spec.command, args: spec.args ?? [] };
    await this.run(['mcp', 'add-json', '-s', scope, spec.name, JSON.stringify(config)]);
    this.removed.delete(spec.name);
    if (scope === 'project') await this.recordApproval(spec.name);
    await this.start(spec.name, config as McpServerConfig, scope);
  }

  async remove(name: string, scope: 'user' | 'project'): Promise<void> {
    await this.run(['mcp', 'remove', '-s', scope, name]);
    this.removed.add(name);
    this.held = this.held.filter((held) => held !== name);
    if (name in this.started) {
      delete this.started[name];
      await this.query()?.setMcpServers({ ...this.started });
    } else {
      await this.query()
        ?.toggleMcpServer(name, false)
        .catch(() => {});
    }
    await this.refresh();
  }

  async approve(name: string): Promise<void> {
    const config = (await this.projectServers())[name];
    if (!config) throw new Error(`${name} is no longer in .mcp.json`);
    await this.recordApproval(name);
    this.held = this.held.filter((held) => held !== name);
    await this.start(name, config as McpServerConfig, 'project');
  }

  private async start(name: string, config: McpServerConfig, scope: 'user' | 'project'): Promise<void> {
    this.started[name] = config;
    if (scope === 'project') this.startedInProject.add(name);
    const result = await this.query()?.setMcpServers({ ...this.started });
    const error = (result?.errors as Record<string, string> | undefined)?.[name];
    if (error) throw new Error(error);
    await this.refresh();
  }

  async signIn(name: string): Promise<string> {
    const q = this.query() as SignInQuery | null;
    if (!q?.mcpAuthenticate) throw new Error('This version of Claude Code cannot sign in from here');
    const { authUrl } = await q.mcpAuthenticate(name);
    if (!authUrl) throw new Error(`${name} has nothing to sign in to`);
    void this.watch(SIGN_IN_POLLS, (statuses) => statuses.find((s) => s.name === name)?.status !== 'needs-auth');
    return authUrl;
  }

  private async projectServers(): Promise<Json> {
    try {
      const text = await fs.readFile(path.join(this.cwd, '.mcp.json'), 'utf8');
      return ((parse(text) as Json | undefined)?.mcpServers ?? {}) as Json;
    } catch {
      return {};
    }
  }

  private configFile(): string {
    const dir = process.env.CLAUDE_CONFIG_DIR;
    return dir ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json');
  }

  /**
   * Where Claude's terminal keeps the answer to "use this project's servers?":
   * the folder's entry in its config. It asks again in each worktree; Ouijit
   * takes the project checkout's answer for all of them.
   */
  private async localApprovals(dir: string): Promise<Json> {
    try {
      const config = parse(await fs.readFile(this.configFile(), 'utf8')) as Json;
      const projects = (config.projects ?? {}) as Record<string, Json>;
      return projects[await fs.realpath(dir)] ?? {};
    } catch {
      return {};
    }
  }

  private async recordApproval(name: string): Promise<void> {
    const file = this.configFile();
    const key = await fs.realpath(this.projectPath);
    const text = await fs.readFile(file, 'utf8').catch(() => '{}');
    const enabled = ((await this.localApprovals(this.projectPath)).enabledMcpjsonServers ?? []) as string[];
    if (enabled.includes(name)) return;
    const edits = modify(text, ['projects', key, 'enabledMcpjsonServers'], [...enabled, name], {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    });
    await fs.writeFile(file, applyEdits(text, edits));
  }
}
