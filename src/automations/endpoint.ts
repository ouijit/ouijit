import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import * as os from 'node:os';
import { timingSafeEqual } from 'node:crypto';
import { getAutomationRepo } from '../db';
import { getLogger } from '../logger';
import type { UrlListen } from './definition';
import { listDefinitions } from './folder';
import { MAX_PAYLOAD_BYTES } from './intake';
import { trigger } from './api';
import { AutomationError, hashSecret, provideLive } from './service';
import type { DeliveryStatus } from './types';

const log = getLogger().scope('automations');

let port = 7591;

export function setEndpointPort(value: number): void {
  port = value;
}

/** This machine's address on a Tailscale tailnet, in its 100.64.0.0/10 range. */
export function tailnetAddress(): string | null {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      const [a, b] = address.address.split('.').map(Number);
      if (a === 100 && b >= 64 && b < 128) return address.address;
    }
  }
  return null;
}

function addressOf(id: string, listen: UrlListen): string {
  const host = listen === 'tailnet' ? (tailnetAddress() ?? 'no-tailnet') : '127.0.0.1';
  return `http://${host}:${port}/automations/${id}`;
}

const STATUS_CODE: Record<DeliveryStatus, number> = {
  accepted: 202,
  duplicate: 200,
  capped: 429,
  refused: 429,
  paused: 409,
  skipped: 503,
};

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function secretMatches(id: string, header: string | undefined): boolean {
  const stored = getAutomationRepo().state(id).secret_hash;
  const given = /^Bearer\s+(.+)$/i.exec(header ?? '')?.[1];
  if (!stored || !given) return false;
  const a = Buffer.from(hashSecret(given.trim()));
  const b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The body, or null once it passes the limit; the rest is read and dropped, so the caller still gets its 413. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_PAYLOAD_BYTES) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > MAX_PAYLOAD_BYTES ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handle(req: IncomingMessage, res: ServerResponse, from: UrlListen): Promise<void> {
  const id = /^\/automations\/([a-z0-9-]+)\/?$/.exec(req.url?.split('?')[0] ?? '')?.[1];
  if (req.method !== 'POST' || !id) return send(res, 404, { error: 'Not found' });
  const def = listDefinitions().find((d) => d.id === id);
  const endpoint = def?.triggers.find((t) => t.kind === 'endpoint');
  // An automation listening on this machine alone is not there to the tailnet.
  const url = endpoint?.kind === 'endpoint' ? endpoint.url : undefined;
  if (!def || !url || (from === 'tailnet' && url !== 'tailnet')) return send(res, 404, { error: 'Not found' });
  if (!secretMatches(id, req.headers.authorization)) return send(res, 401, { error: 'Unauthorized' });
  const body = await readBody(req);
  if (body === null) return send(res, 413, { error: `A payload is at most ${MAX_PAYLOAD_BYTES / 1024} KB` });
  const key = req.headers['idempotency-key'];
  try {
    const result = trigger(id, body ? { payload: body } : {}, 'url', typeof key === 'string' ? key : undefined);
    send(res, STATUS_CODE[result.status], result);
  } catch (error) {
    if (error instanceof AutomationError) return send(res, error.status, { error: error.message });
    throw error;
  }
}

const servers = new Map<string, Server>();

function listenOn(host: string, from: UrlListen): void {
  if (servers.has(host)) return;
  const server = createServer((req, res) => {
    handle(req, res, from).catch((error: unknown) => {
      log.warn('endpoint request failed', { error: String(error) });
      if (!res.headersSent) send(res, 500, { error: 'Internal error' });
    });
  });
  server.on('error', (error) => {
    log.warn('endpoint not listening', { host, port, error: String(error) });
    servers.delete(host);
  });
  server.listen(port, host);
  servers.set(host, server);
}

export function syncEndpoints(): void {
  const wanted = new Set<UrlListen>();
  for (const def of listDefinitions()) {
    if (def.state !== 'active' && def.state !== 'paused' && def.state !== 'failed') continue;
    for (const t of def.triggers) if (t.kind === 'endpoint' && t.url) wanted.add(t.url);
  }
  const hosts = new Map<string, UrlListen>();
  if (wanted.size) hosts.set('127.0.0.1', 'machine');
  const tailnet = wanted.has('tailnet') ? tailnetAddress() : null;
  if (tailnet) hosts.set(tailnet, 'tailnet');
  for (const [host, server] of servers) {
    if (!hosts.has(host)) {
      server.close();
      servers.delete(host);
    }
  }
  for (const [host, from] of hosts) listenOn(host, from);
}

export function startEndpoints(): void {
  provideLive({ address: addressOf });
  syncEndpoints();
}

export function stopEndpoints(): Promise<void> {
  const closing = [...servers.values()].map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
  servers.clear();
  return Promise.all(closing).then(() => undefined);
}
