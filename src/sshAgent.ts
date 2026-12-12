/**
 * The SSH agent a connection forwards, at one path that outlives it.
 *
 * Each SSH login gets its own `SSH_AUTH_SOCK`, gone when that login ends, but a
 * terminal started under one runs on after it. So sessions are given
 * `<ouid dir>/agent.sock`, a symlink this keeps pointed at a live agent: the
 * newest connection's that still answers, else a path that does not exist, so
 * ssh in a session fails as it would with no agent rather than hanging.
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { getOuidDir } from './paths';

const registered: string[] = [];
let refreshing: Promise<void> | null = null;

export function agentSocketPath(): string {
  return path.join(getOuidDir(), 'agent.sock');
}

function owned(socket: string): boolean {
  try {
    const stat = fs.statSync(socket);
    return stat.isSocket() && stat.uid === process.getuid?.();
  } catch {
    return false;
  }
}

function answers(socket: string): Promise<boolean> {
  if (!owned(socket)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const probe = net.connect(socket);
    const done = (ok: boolean) => {
      probe.destroy();
      resolve(ok);
    };
    probe.once('connect', () => done(true));
    probe.once('error', () => done(false));
    setTimeout(() => done(false), 1000).unref();
  });
}

/** Publish the link in one rename, so a session never reads it half made. */
function publish(target: string): void {
  const link = agentSocketPath();
  let current: string | null = null;
  try {
    current = fs.readlinkSync(link);
  } catch {
    // not there yet
  }
  if (current === target) return;
  const next = `${path.dirname(link)}/.agent.${process.pid}.new`;
  fs.rmSync(next, { force: true });
  fs.symlinkSync(target, next);
  fs.renameSync(next, link);
}

export function refreshAgentSocket(): Promise<void> {
  refreshing ??= (async () => {
    try {
      for (const socket of [...registered].reverse()) {
        if (await answers(socket)) return publish(socket);
        registered.splice(registered.indexOf(socket), 1);
      }
      publish(`${agentSocketPath()}.unavailable`);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

let watching: ReturnType<typeof setInterval> | null = null;

/**
 * An agent a connection brought. sshd removes the socket when that login
 * ends, which is how it is let go: the next check finds it gone.
 */
export function registerAgentSocket(socket: string): Promise<void> {
  const at = registered.indexOf(socket);
  if (at >= 0) registered.splice(at, 1);
  registered.push(socket);
  watching ??= setInterval(() => void refreshAgentSocket(), 5000);
  watching.unref?.();
  return (refreshing ?? Promise.resolve()).then(refreshAgentSocket);
}

/** The stable path, for a session's `SSH_AUTH_SOCK`, once any connection has brought an agent. */
export function sessionAgentSocket(): string | null {
  try {
    fs.readlinkSync(agentSocketPath());
    return agentSocketPath();
  } catch {
    return null;
  }
}
