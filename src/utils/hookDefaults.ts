import { NAMED_AGENT_IDS, NAMED_AGENTS } from '../agents/registry';
import type { HealthStatus } from '../healthCheck';
import { useAppStore } from '../stores/appStore';
import type { HookType } from '../types';

const START_PROMPT = 'complete the current task and move it into in review';
const REVIEW_PROMPT = 'open a pull request for the current task';

function getHookCommandDefault(hookType: HookType, health: HealthStatus | null): string {
  const examples =
    NAMED_AGENT_IDS.map((id) => (health?.[id] ? NAMED_AGENTS[id].hookExamples : null)).find(Boolean) ??
    NAMED_AGENTS.claude.hookExamples;
  const defaults: Record<HookType, string> = {
    start: examples.prompt(START_PROMPT),
    continue: examples.continue,
    run: 'npm run dev',
    review: examples.prompt(REVIEW_PROMPT),
    done: 'git push origin HEAD',
    editor: 'code',
  };
  return defaults[hookType];
}

export function useHookCommandDefault(hookType: HookType): string {
  return useAppStore((s) => getHookCommandDefault(hookType, s.health));
}
