import { binaryVersion, probeAgentBinary, resolveAgentBinary, runStatus, shellWord, UNSEEN } from '../binaries';
import type { AgentClient, AgentDriver } from '../driver';
import { startAcpSession, type SystemPromptMeta } from './acp';

const systemPromptMeta: SystemPromptMeta = (agentMeta, instructions) => {
  const offered = agentMeta.antigravity as { systemPrompt?: { append?: boolean } } | undefined;
  return offered?.systemPrompt?.append ? { antigravity: { systemPrompt: { append: instructions } } } : undefined;
};

export function antigravityDriver(client: AgentClient): AgentDriver {
  return {
    id: 'antigravity',

    async probe() {
      const binary = probeAgentBinary('agy', client);
      if (!binary) {
        return { installed: false, problem: 'Antigravity is not installed. Install it from antigravity.google.' };
      }
      if (binary === UNSEEN) return { installed: true };
      // `agy login --status` exits 0 only when signed in.
      const [version, status] = await Promise.all([binaryVersion(binary), runStatus(binary, ['login', '--status'])]);
      return {
        installed: true,
        version,
        ...(status && { loggedIn: status.ok }),
        login: `${shellWord(binary)} login`,
      };
    },

    async start(context) {
      const binary = resolveAgentBinary('agy', client);
      if (!binary) throw new Error('Antigravity is not installed');
      return startAcpSession(client, context, binary, ['acp'], 'agy', 'Antigravity', systemPromptMeta);
    },
  };
}
