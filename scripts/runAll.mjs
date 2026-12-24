import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run({ name, command, args, show = 'failure' }) {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env: { ...process.env, FORCE_COLOR: '1' } });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => resolve({ ok: false, output: String(error) }));
    child.on('close', (code) => resolve({ ok: code === 0, output }));
  }).then(({ ok, output }) => {
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(`${ok ? '✓' : '✗'} ${name} ${seconds}s`);
    if (output.trim() && (!ok || show === 'always')) console.log(output.trimEnd());
    return ok;
  });
}

/** Runs every command at once, printing each as it ends, and exits 1 if any failed. */
export async function runAll(commands) {
  const results = await Promise.all(commands.map(run));
  if (results.includes(false)) process.exit(1);
}
