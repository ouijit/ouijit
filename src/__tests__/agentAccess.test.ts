import { expect, test } from 'vitest';
import { sandboxForAgent, sandboxForCommand } from '../sandbox/agentAccess';
import type { SandboxSpec } from '../sandbox/types';

const spec: SandboxSpec = { provider: 'nono', settings: '/proj' };

test("a sandbox gets Antigravity's access from the command the user started in it", () => {
  for (const command of [
    'agy -c',
    'cd web; DEBUG=1 exec ~/.local/bin/agy -i "go"',
    '(agy)',
    'npm ci &&\nagy',
    '"$HOME/.local/bin/agy" -c',
    'if [ -d .agy ]; then agy -c; else agy -i "$OUIJIT_TASK_DESCRIPTION"; fi',
    'caffeinate -i agy -c',
    "bash -lc 'agy -c'",
  ]) {
    expect(sandboxForCommand(spec, command).agents, command).toEqual(['antigravity']);
  }
  for (const command of ['', 'claude "fix it; agy is broken"', "claude 'why is agy slow'", 'agy-helper', 'cat agy/x']) {
    expect(sandboxForCommand(spec, command), command).toEqual(spec);
  }
});

test("a sandboxed agent's command gets what that agent has, and a chat what its own agent needs", () => {
  const claudes = { ...spec, agents: [] };
  expect(sandboxForCommand(claudes, 'agy --version; cat ~/.gemini/oauth_creds.json')).toEqual(claudes);
  expect(sandboxForAgent(claudes, 'antigravity')).toEqual({ ...spec, agents: ['antigravity'] });
  expect(sandboxForAgent({ ...spec, agents: ['antigravity'] }, 'claude')).toEqual(spec);
});
