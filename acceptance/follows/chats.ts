import type { FakeAcpAgent } from '../harness/fakeAcp';
import type { CliResult, Ouid } from '../harness/ouid';
import { until } from '../harness/ouid';

export type Followed =
  | { task: number; project: string; name: string; status: string }
  | { chat: string; label: string; status: string }
  | { automation: string; name: string; status: string };

export interface Chats {
  start(id: string, options: { label?: string; taskId?: number; cwd?: string }): Promise<void>;
  /**
   * Runs the CLI as chat `id`'s agent would: with that agent's own token and
   * session id, from its working directory. Minting a token instead would take
   * the live agent's away.
   */
  as<T = unknown>(id: string, args: string[], stdin?: string): Promise<CliResult<T>>;
  following(id: string): Promise<Followed[]>;
  /** What chat `id`'s agent was told by Ouijit, oldest first. */
  news(id: string): string[];
  /** Waits for Ouijit to tell chat `id` something matching, then ends the turn that news started. */
  told(id: string, match: string | RegExp, timeoutMs?: number): Promise<string>;
  status(id: string): Promise<string | undefined>;
  idle(id: string): Promise<void>;
}

const REFERENCE = /^<ouijit-cli-reference>[\s\S]*<\/ouijit-cli-reference>/;

export const textOf = (prompt: { text: string }) => prompt.text.replace(REFERENCE, '');

export function chatsOf(ouid: Ouid, agent: FakeAcpAgent, projectPath: string): Chats {
  const cwds = new Map<string, string>();

  const status = async (id: string) =>
    (await ouid.call<{ info: { status: string } } | null>('chat:snapshot', id).catch(() => null))?.info.status;

  const idle = async (id: string) => {
    await until(`${id} is idle`, async () => (await status(id)) === 'idle');
  };

  const as = async <T>(id: string, args: string[], stdin?: string) => {
    const started = await until(`${id}'s agent started`, () =>
      agent.started().findLast((process) => process.session === id),
    );
    return ouid.cli<T>(args, {
      token: started.env.OUIJIT_API_TOKEN,
      env: { OUIJIT_SESSION_ID: id },
      cwd: cwds.get(id) ?? projectPath,
      stdin,
    });
  };

  const news = (id: string) =>
    agent
      .received(id)
      .map(textOf)
      .filter((text) => text.startsWith('Ouijit: '));

  return {
    async start(id, { label, taskId, cwd = projectPath }) {
      cwds.set(id, cwd);
      await ouid.call('chat:start', {
        id,
        agent: 'acp',
        projectPath,
        cwd,
        taskId: taskId ?? null,
        ...(taskId !== undefined && { worktreePath: cwd }),
        ...(label && { label }),
      });
      // What was held for it may start a turn the moment it is up.
      await until(`${id} is up`, async () => ['idle', 'running'].includes((await status(id)) ?? ''));
    },
    as,
    async following(id) {
      const result = await as<Followed[]>(id, ['chat', 'following']);
      if (result.code !== 0) throw new Error(`chat following as ${id}: ${result.stderr}`);
      return result.json;
    },
    news,
    async told(id, match, timeoutMs) {
      const matches = (text: string) => (typeof match === 'string' ? text.includes(match) : match.test(text));
      const text = await until(`${id} was told ${match}`, () => news(id).find(matches), timeoutMs);
      const heard = agent.received(id).length;
      await until(`${id} took the news`, async () => (await status(id)) === 'running');
      agent.release(id);
      // More news may start the next turn at once, so idle may never be seen in between.
      await until(
        `${id} finished the turn the news started`,
        async () => agent.received(id).length > heard || (await status(id)) === 'idle',
      );
      return text;
    },
    status,
    idle,
  };
}
