import { randomUUID } from 'node:crypto';
import { chatHost } from '../chat/host';
import { onHomeChatChange } from '../chat/homeChat';
import { onPrNews, pullRequestsOf, pullRequestTrouble, trunkOf } from '../github/prNews';
import { tapPushes, typedPush } from '../ipc/helpers';
import { getLogger } from '../logger';
import { machineLinks, machineNews, type MachineLink } from '../ouid/machines';
import { ouidId } from '../ouid/identity';
import { buildLocalPart, ChatActivity, projectsWithPrs } from './local';
import { applyToPart, diffPart, emptyPart } from './patch';
import type { OrchestrationMessage, OrchestrationPart, OrchestrationPatch, OrchestrationSnapshot } from './types';

const log = getLogger().scope('orchestration');

/** A lease not renewed for this long has a holder that went away without saying. */
export const LEASE_MS = 30_000;
/** After the last lease goes, so a tab switched away and back does not start everything over. */
const GRACE_MS = 10_000;
const COALESCE_MS = 250;
/** What no push announces, such as a task renamed, still shows within this. */
const REFRESH_MS = 15_000;
const RENEW_MS = 10_000;

const REBUILT_ON = /^(agent-hook-status|pty:exit:|automations:changed|task:status|cli-change|cli:task-)/;

interface Lease {
  expires: number;
  /** Only this machine's part: another machine's Overview watching this one. */
  own: boolean;
}

interface Remote {
  link: MachineLink;
  part: OrchestrationPart;
  renew: NodeJS.Timeout | null;
  /** Its snapshot is on the way; patches before it are already in it. */
  pending: boolean;
}

const leases = new Map<string, Lease>();
let running: Running | null = null;
let stopping: NodeJS.Timeout | null = null;
let sweeping: NodeJS.Timeout | null = null;

/** Another machine's automation is named for it, so one there cannot be taken for one here with the same id. */
function qualify(host: string, key: string): string {
  return key.startsWith('automation:') ? `automation:${host}:${key.slice('automation:'.length)}` : key;
}

function qualifyPart(host: string, name: string, part: OrchestrationPart): OrchestrationPart {
  return {
    ...part,
    host,
    name,
    chats: part.chats.map((chat) => ({ ...chat, automation: chat.automation && qualify(host, chat.automation) })),
    automations: part.automations.map((automation) => ({ ...automation, key: qualify(host, automation.key) })),
    follows: part.follows.map((follow) => ({ ...follow, subject: qualify(host, follow.subject) })),
  };
}

function qualifyPatch(host: string, name: string, patch: OrchestrationPatch): OrchestrationPatch {
  const q = (key: string) => qualify(host, key);
  return {
    ...patch,
    host,
    ...(patch.reset && { reset: qualifyPart(host, name, patch.reset) }),
    ...(patch.chats && {
      chats: {
        ...patch.chats,
        set: patch.chats.set?.map((chat) => ({ ...chat, automation: chat.automation && q(chat.automation) })),
      },
    }),
    ...(patch.automations && {
      automations: {
        set: patch.automations.set?.map((automation) => ({ ...automation, key: q(automation.key) })),
        remove: patch.automations.remove?.map(q),
      },
    }),
    ...(patch.follows && { follows: patch.follows.map((follow) => ({ ...follow, subject: q(follow.subject) })) }),
  };
}

class Running {
  readonly activity = new ChatActivity();
  local: OrchestrationPart = emptyPart('local', '');
  readonly ready: Promise<void>;
  private readonly remotes = new Map<string, Remote>();
  private readonly stops: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private building = false;
  private again = false;
  private machines = false;

  constructor() {
    for (const info of chatHost.list()) this.activity.learn(info.id, chatHost.snapshot(info.id)?.nodes ?? []);
    this.stops.push(
      chatHost.subscribe((id, event) => {
        if (this.activity.hear(id, event, (message) => this.message(message))) this.soon();
      }),
      tapPushes((channel) => {
        if (REBUILT_ON.test(channel)) this.soon();
      }),
      onHomeChatChange(() => this.soon()),
      onPrNews(
        () => projectsWithPrs().catch(() => []),
        () => {},
        () => this.soon(),
      ),
    );
    const refresh = setInterval(() => this.soon(), REFRESH_MS);
    refresh.unref?.();
    this.stops.push(() => clearInterval(refresh));
    this.ready = this.rebuild();
  }

  message(message: OrchestrationMessage): void {
    typedPush('orchestration:message', message);
  }

  snapshot(own: boolean): OrchestrationSnapshot {
    return { parts: own ? [this.local] : [this.local, ...[...this.remotes.values()].map((remote) => remote.part)] };
  }

  soon(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.rebuild();
    }, COALESCE_MS);
    this.timer.unref?.();
  }

  private async rebuild(): Promise<void> {
    if (this.building) {
      this.again = true;
      return;
    }
    this.building = true;
    try {
      const next = await buildLocalPart(this.activity, pullRequestsOf, trunkOf, pullRequestTrouble);
      if (running !== this) return;
      const patch = diffPart(this.local, next);
      if (patch) {
        this.local = { ...next, version: patch.version };
        typedPush('orchestration:patch', patch);
      }
    } catch (error) {
      log.warn('not rebuilt', { error: String(error) });
    } finally {
      this.building = false;
      if (this.again) {
        this.again = false;
        this.soon();
      }
    }
  }

  /** Other machines' parts are wanted only by a watcher of the whole picture, not by another machine. */
  followMachines(wanted: boolean): void {
    if (wanted === this.machines) return;
    this.machines = wanted;
    if (!wanted) {
      for (const host of [...this.remotes.keys()]) this.drop(host);
      return;
    }
    for (const link of machineLinks()) void this.link(link);
  }

  linked(link: MachineLink): void {
    if (this.machines) void this.link(link);
  }

  unlinked(host: string): void {
    const remote = this.remotes.get(host);
    if (!remote) return;
    if (remote.renew) clearInterval(remote.renew);
    remote.renew = null;
    this.replace(host, { ...remote.part, state: 'unreachable', version: remote.part.version + 1 }, 'state');
  }

  heard(host: string, channel: string, args: unknown[]): void {
    const remote = this.remotes.get(host);
    if (!remote || remote.pending || remote.part.state !== 'live') return;
    if (channel === 'orchestration:message') {
      const message = args[0] as OrchestrationMessage;
      this.message({ ...message, from: qualify(host, message.from) });
      return;
    }
    if (channel !== 'orchestration:patch') return;
    const patch = args[0] as OrchestrationPatch;
    if (patch.host !== 'local') return;
    const ours = qualifyPatch(host, remote.link.name, patch);
    const part = applyToPart(remote.part, ours);
    if (!part) return void this.link(remote.link);
    remote.part = part;
    typedPush('orchestration:patch', ours);
  }

  private async link(link: MachineLink): Promise<void> {
    const had = this.remotes.get(link.host);
    if (had?.pending) return;
    if (had?.renew) clearInterval(had.renew);
    const remote: Remote = { link, part: had?.part ?? emptyPart(link.host, link.name), renew: null, pending: true };
    this.remotes.set(link.host, remote);
    if (!link.overview) {
      remote.pending = false;
      this.replace(link.host, { ...emptyPart(link.host, link.name, 'older'), version: remote.part.version + 1 });
      return;
    }
    const lease = machineLease();
    try {
      const snapshot = (await link.call('orchestration:watch', [lease, true])) as OrchestrationSnapshot;
      if (this.remotes.get(link.host) !== remote) return;
      remote.pending = false;
      const theirs = snapshot.parts.find((part) => part.host === 'local');
      if (!theirs) return;
      this.replace(link.host, qualifyPart(link.host, link.name, theirs));
      remote.renew = setInterval(() => {
        link.call('orchestration:renew', [lease]).then(
          (held) => {
            if (!held && this.remotes.get(link.host) === remote) void this.link(link);
          },
          () => {},
        );
      }, RENEW_MS);
      remote.renew.unref?.();
    } catch (error) {
      remote.pending = false;
      log.info('machine not watched', { host: link.host, error: String(error) });
    }
  }

  private replace(host: string, part: OrchestrationPart, only?: 'state'): void {
    const remote = this.remotes.get(host);
    if (!remote) return;
    remote.part = part;
    typedPush(
      'orchestration:patch',
      only === 'state'
        ? { host, version: part.version, state: part.state }
        : { host, version: part.version, reset: part },
    );
  }

  private drop(host: string): void {
    const remote = this.remotes.get(host);
    if (!remote) return;
    if (remote.renew) clearInterval(remote.renew);
    this.remotes.delete(host);
    if (remote.link.overview) void remote.link.call('orchestration:unwatch', [machineLease()]).catch(() => {});
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const stop of this.stops) stop();
    this.followMachines(false);
  }
}

const machineLease = () => `machine:${ouidId()}`;

machineNews.on('linked', (link) => running?.linked(link));
machineNews.on('unlinked', (host) => running?.unlinked(host));
machineNews.on('orchestration', (host, channel, args) => running?.heard(host, channel, args));

function sweep(): void {
  const now = Date.now();
  for (const [id, lease] of leases) if (lease.expires <= now) leases.delete(id);
  settle();
}

/** Start, stop, or reach for other machines, as the leases held now call for. */
function settle(): void {
  if (leases.size === 0) {
    if (sweeping) clearInterval(sweeping);
    sweeping = null;
    if (running && !stopping) {
      stopping = setTimeout(() => {
        stopping = null;
        if (leases.size) return;
        running?.stop();
        running = null;
      }, GRACE_MS);
      stopping.unref?.();
    }
    return;
  }
  if (stopping) clearTimeout(stopping);
  stopping = null;
  if (!sweeping) {
    sweeping = setInterval(sweep, RENEW_MS / 2);
    sweeping.unref?.();
  }
  running ??= new Running();
  running.followMachines([...leases.values()].some((lease) => !lease.own));
}

export async function watch(lease: string, own = false): Promise<OrchestrationSnapshot> {
  leases.set(lease, { expires: Date.now() + LEASE_MS, own });
  settle();
  const current = running!;
  await current.ready;
  return current.snapshot(own);
}

export function renew(lease: string): boolean {
  const held = leases.get(lease);
  if (!held) return false;
  held.expires = Date.now() + LEASE_MS;
  return true;
}

export function unwatch(lease: string): void {
  if (leases.delete(lease)) settle();
}

/**
 * A message sent from here to a chat on another machine. That machine is
 * never told who sent it, so the packet is drawn from this side.
 */
export function sentElsewhere(from: string, to: string): void {
  running?.message({ id: randomUUID(), from, to, at: Date.now() });
}

export function _resetOrchestrationForTesting(): void {
  leases.clear();
  if (stopping) clearTimeout(stopping);
  if (sweeping) clearInterval(sweeping);
  stopping = null;
  sweeping = null;
  running?.stop();
  running = null;
}
