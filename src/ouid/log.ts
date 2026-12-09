import * as fs from 'node:fs';
import { formatLogEntry, type Logger } from '../logger';

const MAX_BYTES = 5 * 1024 * 1024;

/** ouid's log, beside its state: electron-log's file transport needs the app around it. */
export function createFileLogger(file: string, scopeName?: string): Logger {
  const write = (level: string, msg: string, meta?: Record<string, unknown>) => {
    try {
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) fs.renameSync(file, `${file}.old`);
      fs.appendFileSync(file, `${formatLogEntry(meta ? [msg, meta] : [msg], level, scopeName)}\n`, { mode: 0o600 });
    } catch {
      // Logging never takes ouid down.
    }
    if (process.env.OUID_LOG_STDERR === '1') process.stderr.write(`[${scopeName ?? 'ouid'}] ${msg}\n`);
  };
  return {
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta),
    scope: (name) => createFileLogger(file, scopeName ? `${scopeName}:${name}` : name),
  };
}
