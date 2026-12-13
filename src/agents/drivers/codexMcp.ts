import * as path from 'node:path';
import type { DriverMcp, DriverSink } from '../driver';
import type { JsonRpcPeer } from '../jsonRpc';
import type { McpServer, McpServerSpec, McpState } from '../model';

type Json = Record<string, unknown>;

interface Layer {
  config: Json;
  disabledReason?: string | null;
  name: { type: string; file?: string; dotCodexFolder?: string };
}

const STARTUP_STATES: Record<string, McpState> = {
  starting: 'pending',
  ready: 'connected',
  failed: 'failed',
  cancelled: 'failed',
};

/**
 * Codex's servers: which there are and where each is set comes from its config
 * layers, how each is doing from the startup notifications. A project's layer
 * stays off until Codex trusts the project, which is the approval it asks for.
 */
export class CodexMcp implements DriverMcp {
  private readonly startup = new Map<string, { status: string; error?: string }>();

  constructor(
    private readonly rpc: JsonRpcPeer,
    private readonly sink: DriverSink,
    private readonly cwd: string,
    private readonly projectPath: string,
    private readonly threadId: () => string,
  ) {}

  /** `mcpServer/startupStatus/updated`. */
  startupStatus(params: Json): void {
    const error = typeof params.error === 'string' ? params.error : undefined;
    this.startup.set(String(params.name), { status: String(params.status), error });
    void this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      const [layers, auth] = await Promise.all([this.layers(), this.auth()]);
      this.sink.session({ mcp: { servers: this.servers(layers, auth) } });
    } catch (error) {
      this.sink.log('codex mcp status failed', { error: String(error) });
    }
  }

  private servers(layers: Layer[], auth: Map<string, string>): McpServer[] {
    const byName = new Map<string, McpServer>();
    for (const layer of layers) {
      const project = layer.name.type === 'project';
      for (const [name, config] of Object.entries(serversIn(layer.config))) {
        const startup = this.startup.get(name);
        let state: McpState;
        if (project && layer.disabledReason) state = 'needs-approval';
        else if (config.enabled === false) state = 'disabled';
        else if (startup?.status === 'failed' && auth.get(name) === 'notLoggedIn') state = 'needs-auth';
        else state = startup ? (STARTUP_STATES[startup.status] ?? 'pending') : 'pending';
        const error = state === 'failed' ? startup?.error : undefined;
        byName.set(name, { name, scope: project ? 'project' : 'user', state, ...(error && { error }) });
      }
    }
    return [...byName.values()];
  }

  private async layers(): Promise<Layer[]> {
    const response = await this.rpc.request<{ layers?: Layer[] | null }>('config/read', {
      cwd: this.cwd,
      includeLayers: true,
    });
    return response.layers ?? [];
  }

  private async auth(): Promise<Map<string, string>> {
    const auth = new Map<string, string>();
    let cursor: string | null = null;
    do {
      const page: { data: Json[]; nextCursor?: string | null } = await this.rpc.request('mcpServerStatus/list', {
        detail: 'toolsAndAuthOnly',
        threadId: this.threadId() || null,
        ...(cursor && { cursor }),
      });
      for (const server of page.data) auth.set(String(server.name), String(server.authStatus));
      cursor = page.nextCursor ?? null;
    } while (cursor);
    return auth;
  }

  async add(spec: McpServerSpec, scope: 'user' | 'project'): Promise<void> {
    const value = spec.url ? { url: spec.url } : { command: spec.command, args: spec.args ?? [] };
    await this.write(scope, [{ keyPath: `mcp_servers.${spec.name}`, value, mergeStrategy: 'upsert' }]);
    if (scope === 'project') await this.trust();
    await this.reload();
  }

  async remove(name: string, scope: 'user' | 'project'): Promise<void> {
    const layer = (await this.layers()).find((l) => l.name.type === scope);
    const { [name]: _removed, ...rest } = layer ? serversIn(layer.config) : {};
    await this.write(scope, [{ keyPath: 'mcp_servers', value: rest, mergeStrategy: 'replace' }]);
    this.startup.delete(name);
    await this.reload();
  }

  /** Codex trusts a project whole, not one server at a time. */
  async approve(): Promise<void> {
    await this.trust();
    await this.reload();
  }

  async signIn(name: string): Promise<string> {
    const { authorizationUrl } = await this.rpc.request<{ authorizationUrl: string }>('mcpServer/oauth/login', {
      name,
      threadId: this.threadId() || null,
    });
    return authorizationUrl;
  }

  /** `mcpServer/oauthLogin/completed`. */
  signedIn(params: Json): void {
    if (params.success) void this.reload();
    else this.sink.log('codex mcp sign-in failed', { name: params.name, error: params.error });
  }

  /** Codex looks up a worktree's trust under its main checkout. */
  private async trust(): Promise<void> {
    await this.rpc.request('config/batchWrite', {
      edits: [
        { keyPath: 'projects', value: { [this.projectPath]: { trust_level: 'trusted' } }, mergeStrategy: 'upsert' },
      ],
    });
  }

  private async write(scope: 'user' | 'project', edits: Json[]): Promise<void> {
    await this.rpc.request('config/batchWrite', {
      edits,
      ...(scope === 'project' && { filePath: path.join(this.cwd, '.codex', 'config.toml') }),
    });
  }

  private async reload(): Promise<void> {
    await this.rpc.request('config/mcpServer/reload', null);
    await this.refresh();
  }
}

function serversIn(config: Json): Record<string, Json> {
  const servers = config.mcp_servers;
  return servers && typeof servers === 'object' ? (servers as Record<string, Json>) : {};
}
