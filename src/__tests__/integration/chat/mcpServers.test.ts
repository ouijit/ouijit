/**
 * Each agent's MCP servers, through the real chat host, against a cassette of
 * that agent's stdio. Each agent's config lives in a folder of the test's own,
 * so recording never touches the user's. Re-record with `RECORD_CASSETTES=1`
 * and the agents installed; Pi needs 1.0 or newer.
 */

import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChatHost } from '../../../chat/host';
import { CLI_REFERENCE } from '../../../hookServer';
import { getCliReferencePath } from '../../../cliReferencePath';
import { getDriver } from '../../../chat/drivers';
import { _resetCacheForTesting } from '../../../db';
import type { ChatAgentId, ChatSnapshot, McpServer } from '../../../chat/model';
import { cassettePath, loadCassette, loadCassettes, recording, recordingSpawn, replayingSpawn } from './cassette';

/** A stdio MCP server with one tool, needing nothing installed, that leaves a mark beside itself when it starts. */
const FIXTURE = `
import { writeFileSync } from 'node:fs';
writeFileSync(new URL('./' + process.argv[2] + '.started', import.meta.url), '');
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\\n')) !== -1) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!line.trim()) continue;
    const { id, method } = JSON.parse(line);
    if (id === undefined) continue;
    const result =
      method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } }
        : method === 'tools/list'
          ? { tools: [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } }] }
          : {};
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
  }
});
`;

const AGENTS = ['claude', 'codex', 'opencode', 'pi'] as const;
const timeout = recording ? 120_000 : 20_000;
const saved: Record<string, string | undefined> = {};
const ISOLATED = ['PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'PI_CODING_AGENT_DIR'];

beforeAll(() => {
  _resetCacheForTesting();
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  for (const key of ISOLATED) saved[key] = process.env[key];
  if (recording) return;
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  for (const agent of AGENTS) {
    if (!fs.existsSync(cassettePath(`mcp-${agent}`))) continue;
    const { version } = loadCassette(`mcp-${agent}`);
    fs.writeFileSync(path.join(bin, agent), `#!/bin/sh\necho "${version ?? '99.0.0'}"\n`, { mode: 0o755 });
  }
  process.env.PATH = `${bin}:${process.env.PATH}`;
});

afterAll(() => {
  for (const key of ISOLATED) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const temp = (prefix: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

/** The agent's user config, in a folder of the test's own, with one working server and one that cannot start. */
function userConfig(agent: ChatAgentId, server: (name: string) => { command: string; args: string[] }): string {
  const home = temp(`ouijit-mcp-${agent}-`);
  const fixture = server('fixture');
  const broken = { command: path.join(home, 'missing-server'), args: [] };
  switch (agent) {
    case 'claude':
      process.env.CLAUDE_CONFIG_DIR = home;
      fs.writeFileSync(
        path.join(home, '.claude.json'),
        JSON.stringify({
          mcpServers: { fixture: { type: 'stdio', ...fixture }, broken: { type: 'stdio', ...broken } },
        }),
      );
      return home;
    case 'codex': {
      process.env.CODEX_HOME = home;
      const table = (name: string, s: { command: string; args: string[] }) =>
        `[mcp_servers.${name}]\ncommand = ${JSON.stringify(s.command)}\nargs = ${JSON.stringify(s.args)}\n`;
      fs.writeFileSync(path.join(home, 'config.toml'), table('fixture', fixture) + table('broken', broken));
      return home;
    }
    case 'opencode': {
      process.env.XDG_CONFIG_HOME = path.join(home, 'config');
      process.env.XDG_DATA_HOME = path.join(home, 'data');
      fs.mkdirSync(path.join(home, 'config', 'opencode'), { recursive: true });
      const local = (s: { command: string; args: string[] }) => ({ type: 'local', command: [s.command, ...s.args] });
      fs.writeFileSync(
        path.join(home, 'config', 'opencode', 'opencode.json'),
        JSON.stringify({ mcp: { fixture: local(fixture), broken: local(broken) } }),
      );
      return home;
    }
    case 'pi':
      process.env.PI_CODING_AGENT_DIR = home;
      fs.writeFileSync(path.join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture, broken } }));
      return home;
  }
}

/** The project's own server, in the file each agent reads for one. */
function projectConfig(agent: ChatAgentId, cwd: string, server: { command: string; args: string[] }): void {
  switch (agent) {
    case 'claude':
      fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { repo: server } }));
      return;
    case 'codex':
      fs.mkdirSync(path.join(cwd, '.codex'));
      fs.writeFileSync(
        path.join(cwd, '.codex', 'config.toml'),
        `[mcp_servers.repo]\ncommand = ${JSON.stringify(server.command)}\nargs = ${JSON.stringify(server.args)}\n`,
      );
      return;
    case 'opencode':
      fs.writeFileSync(
        path.join(cwd, 'opencode.json'),
        JSON.stringify({ mcp: { repo: { type: 'local', command: [server.command, ...server.args] } } }),
      );
      return;
    case 'pi':
      fs.mkdirSync(path.join(cwd, '.pi'));
      fs.writeFileSync(path.join(cwd, '.pi', 'mcp.json'), JSON.stringify({ mcpServers: { repo: server } }));
      return;
  }
}

async function until(host: ChatHost, id: string, done: (s: ChatSnapshot) => boolean): Promise<ChatSnapshot> {
  const started = Date.now();
  for (;;) {
    const snapshot = host.snapshot(id)!;
    if (done(snapshot)) return snapshot;
    if (Date.now() - started > timeout) {
      throw new Error(`timed out; status ${snapshot.info.status}; mcp ${JSON.stringify(snapshot.info.mcp)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const servers = (s: ChatSnapshot): McpServer[] => (s.info.mcp && 'servers' in s.info.mcp ? s.info.mcp.servers : []);
const state = (s: ChatSnapshot, name: string) => servers(s).find((server) => server.name === name)?.state;

describe.each(AGENTS)('%s MCP servers', (agent) => {
  const available = recording || fs.existsSync(cassettePath(`mcp-${agent}`));

  test.skipIf(!available)(
    'lists the servers it loaded, holds a project one back until approved, in its worktrees too, and adds and removes one',
    async () => {
      const cwd = temp('ouijit-mcp-project-');
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });
      git('init', '-q');
      fs.writeFileSync(path.join(cwd, 'server.mjs'), FIXTURE);
      const server = (name: string) => ({ command: 'node', args: [path.join(cwd, 'server.mjs'), name] });
      const home = userConfig(agent, server);
      projectConfig(agent, cwd, server('repo'));
      git('add', '-A');
      git('commit', '-qm', 'project');
      const worktree = temp('ouijit-mcp-worktree-');
      git('worktree', 'add', '-q', worktree);

      const folders = { __AGENT_CONFIG__: home, __PROJECT__: cwd, __WORKTREE__: worktree };
      const probe = recording ? await getDriver(agent).probe() : null;
      const host = new ChatHost({
        spawnProcess: recording
          ? recordingSpawn(`mcp-${agent}`, agent, probe?.version, new Set(['mcp_servers']), folders)
          : replayingSpawn(loadCassettes(`mcp-${agent}`), { folders }),
      });
      const id = `pty-mcp-${agent}`;
      const started = await host.start({ id, agent, projectPath: cwd, cwd, taskId: null });
      expect(started.info.status, started.info.statusDetail).toBe('idle');
      // opencode starts its servers at the first turn, as its own clients do; the turn's reply is no matter.
      if (agent === 'opencode') await host.prompt(id, { text: 'Reply with only: ok' });

      // Its own servers start, the broken one says why in the transcript, and the project's waits.
      const loaded = await until(
        host,
        id,
        (s) => state(s, 'fixture') === 'connected' && state(s, 'broken') === 'failed' && !!state(s, 'repo'),
      );
      expect(servers(loaded).find((s) => s.name === 'repo')).toMatchObject({
        scope: 'project',
        state: 'needs-approval',
      });
      expect(servers(loaded).find((s) => s.name === 'fixture')?.scope).toBe('user');
      expect(loaded.nodes.some((n) => n.kind === 'notice' && n.text.startsWith("broken didn't start"))).toBe(true);
      expect(fs.readdirSync(cwd)).not.toContain('repo.started');

      await host.mcp(id, { kind: 'approve', name: 'repo' });
      await until(host, id, (s) => state(s, 'repo') === 'connected');

      await host.mcp(id, { kind: 'add', spec: { name: 'added', ...server('added') }, scope: 'user' });
      await until(host, id, (s) => state(s, 'added') === 'connected');

      await host.mcp(id, { kind: 'remove', name: 'added', scope: 'user' });
      await until(host, id, (s) => servers(s).length > 0 && state(s, 'added') === undefined);

      const inWorktree = `${id}-worktree`;
      await host.start({ id: inWorktree, agent, projectPath: cwd, cwd: worktree, taskId: null });
      if (agent === 'opencode') await host.prompt(inWorktree, { text: 'Reply with only: ok' });
      await until(host, inWorktree, (s) => state(s, 'repo') === 'connected');

      await host.stopAll();
    },
    timeout * 4,
  );
});
