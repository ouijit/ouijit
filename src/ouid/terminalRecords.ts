import * as fs from 'node:fs';
import * as path from 'node:path';
import { getOuidDir } from '../paths';
import type { KeptCredential } from '../sessionCredential';
import type { PtyId, PtySpawnOptions } from '../types';
import type { SandboxSpec } from '../sandbox/types';

/**
 * What ouid keeps on disk for each terminal it runs, so a restarted ouid can
 * reattach to its holder, and one after a reboot can start it again in the
 * same place and the same sandbox.
 */
export interface TerminalRecord extends KeptCredential {
  ptyId: PtyId;
  /** As the terminal was asked for, less its sandbox placement: `sandbox` is what that resolved to. */
  options: Omit<PtySpawnOptions, 'sandbox' | 'ptyId'>;
  sandbox: SandboxSpec | null;
  label: string;
  command: string;
  holderSocket: string;
  /** Absent for a holder started before they asked for one. */
  holderToken?: string;
  /** The secret a program in this terminal signs its OSC 7577 resume reports with. */
  resumeToken: string;
  cols: number;
  rows: number;
  createdAt: string;
}

/** A saved screen is what a fresh shell is shown under after a reboot, not a log. */
const SCREEN_BYTES = 256 * 1024;

function dir(): string {
  const terminals = path.join(getOuidDir(), 'terminals');
  fs.mkdirSync(terminals, { recursive: true, mode: 0o700 });
  return terminals;
}

function file(ptyId: PtyId, ext: string): string {
  if (!/^[\w.-]+$/.test(ptyId)) throw new Error(`Bad terminal id: ${ptyId}`);
  return path.join(dir(), `${ptyId}.${ext}`);
}

function writePrivate(target: string, data: string | Buffer): void {
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function saveRecord(record: TerminalRecord): void {
  writePrivate(file(record.ptyId, 'json'), JSON.stringify(record));
}

export function loadRecords(): TerminalRecord[] {
  return fs
    .readdirSync(dir())
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      try {
        return [JSON.parse(fs.readFileSync(path.join(dir(), name), 'utf8')) as TerminalRecord];
      } catch {
        return [];
      }
    });
}

export function saveScreen(ptyId: PtyId, output: string): void {
  const bytes = Buffer.from(output, 'utf8');
  writePrivate(file(ptyId, 'screen'), bytes.length > SCREEN_BYTES ? bytes.subarray(-SCREEN_BYTES) : bytes);
}

export function loadScreen(ptyId: PtyId): string {
  try {
    // A cut at the front can split a character; the replacement character it decodes to is harmless.
    return fs.readFileSync(file(ptyId, 'screen'), 'utf8');
  } catch {
    return '';
  }
}

export function forgetTerminal(ptyId: PtyId): void {
  for (const ext of ['json', 'screen']) fs.rmSync(file(ptyId, ext), { force: true });
}
