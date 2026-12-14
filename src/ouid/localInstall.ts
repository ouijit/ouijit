import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GENERATION } from './wire';

export interface LocalInstall {
  root: string;
  program: string[];
  version: string;
  generation: number;
  upgraded: boolean;
}

function node(): string {
  const found = process.env.OUIJIT_OUID_NODE ?? process.env.npm_node_execpath;
  if (found) return found;
  try {
    return execFileSync('/bin/sh', ['-lc', 'command -v node'], { encoding: 'utf8' }).trim() || 'node';
  } catch {
    return 'node';
  }
}

export async function ensureLocalInstall({
  payloadDir,
  version,
}: {
  userData: string;
  payloadDir: string;
  version: string;
}): Promise<LocalInstall> {
  const stamp = path.join(payloadDir, 'version');
  const was = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
  if (was !== version) fs.writeFileSync(stamp, version);
  return {
    root: payloadDir,
    program: [node(), path.join(payloadDir, 'ouid.cjs')],
    version,
    generation: GENERATION,
    upgraded: was !== version,
  };
}

export async function uninstallLocal(_userData: string): Promise<void> {}
