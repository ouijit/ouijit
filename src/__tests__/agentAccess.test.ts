import { expect, test } from 'vitest';
import { sandboxForAgent, sandboxForCommand, settled, withinSandbox } from '../sandbox/agentAccess';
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
    'env -u AMULET_SHIM_VISITED TERM=xterm agy',
    "bash -lc 'agy -c'",
    'out="$(agy -p \'review this\')"; echo "$out"',
    '"$HOME/My Tools/agy" -c',
    'agy -p hi>out.txt',
    "# it's here\nnpm ci\nagy -i 'go'",
    'timeout 1.5h agy -c',
    'env -u lower -C web agy',
    'exec -a x agy',
    'bash -o pipefail -c "agy"',
    "claude $'it\\'s here'; agy",
    'case $x in claude) claude ;; *) agy ;; esac',
    'case $x in\n  a) claude ;;\nesac\nagy',
    "cat <<\\EOF\nit's\nEOF\nagy",
    'bash -lc agy',
    '2>/dev/null agy',
    'case $1 in a) agy ;; esac',
    "cat <<EOF >x\nit's\nEOF\nagy",
  ]) {
    expect(sandboxForCommand(spec, command).agents, command).toEqual(['antigravity']);
  }
  for (const command of [
    '',
    'claude -c "fix the agy wrapper"',
    'claude "fix it; agy is broken"',
    "claude 'why is agy slow'",
    'agy-helper',
    'cat agy/x',
    'cd ~/code/agy && claude',
    'X=1;cd code/agy',
    'claude --add-dir ../agy',
    'npm run agy',
    'claude # not agy; agy',
    "claude 'it'\\''s broken; agy hangs'",
    "claude \"$(cat <<'EOF'\nIt's this:\nagy is slow\nEOF\n)\"",
    'claude > agy',
    'tools=(agy claude); claude',
    'agy() { echo no; }; claude',
    'case $x in claude) claude ;; (agy) echo hi ;; esac',
    'x=$(case $y in agy) echo hi ;; esac); claude',
    'bash run.sh -c agy',
    'command -v agy >/dev/null || echo missing; claude',
  ]) {
    expect(sandboxForCommand(spec, command), command).toEqual(spec);
  }
});

test('a sandboxed agent neither starts nor steers anything with access it does not have', () => {
  const antigravitys = sandboxForAgent(spec, 'antigravity');
  const claudes = settled(sandboxForAgent(antigravitys, 'claude'));
  expect(antigravitys.agents).toEqual(['antigravity']);
  expect(claudes.agents).toEqual([]);
  expect(sandboxForCommand(antigravitys, 'claude -c')).toEqual(spec);

  expect(sandboxForCommand(claudes, 'agy --version; cat ~/.gemini/oauth_creds.json')).toEqual(claudes);
  expect(() => sandboxForAgent(claudes, 'antigravity')).toThrow(/outside your sandbox/);
  expect(sandboxForAgent(settled(antigravitys), 'antigravity')).toEqual(antigravitys);
  expect(sandboxForCommand(settled(antigravitys), 'agy -c').agents).toEqual(['antigravity']);
  expect(sandboxForCommand(settled(antigravitys), '').agents).toEqual(['antigravity']);
  expect(sandboxForCommand(settled(antigravitys), 'claude -c').agents).toEqual([]);

  const custom = settled({ ...spec, provider: 'custom' });
  expect(withinSandbox(sandboxForAgent(custom, 'antigravity'), custom)).toBe(true);

  expect(withinSandbox(antigravitys, claudes)).toBe(false);
  expect(withinSandbox(claudes, antigravitys)).toBe(true);
  expect(withinSandbox(spec, claudes)).toBe(true);
  expect(withinSandbox(antigravitys, spec)).toBe(true);
  expect(withinSandbox({ ...spec, settings: '/other' }, claudes)).toBe(false);
  expect(withinSandbox(null, claudes)).toBe(false);
});
