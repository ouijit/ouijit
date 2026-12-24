/**
 * Vitest's own workers, kept between runs. One that shares its process gives
 * each file a context of its own and is used again; one that does not serves a
 * single file, so the next is started before it is wanted.
 */

import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { ForksPoolWorker, VmForksPoolWorker } from 'vitest/node';

const MAX_HEAP = 700 * 1024 * 1024;
const KEEPABLE = pathToFileURL(`${import.meta.dirname}/keepable.mjs`).href;
const KEPT = { shared: 2, single: 2 };
const idle = new Map();
let closing = false;

class Held {
  constructor(worker) {
    this.worker = worker;
    this.usable = true;
    this.owner = null;
    this.started = null;
    this.ready = new Promise((resolve) => (this.setReady = resolve));
  }

  async spawn() {
    await this.worker.start();
    this.worker.on('message', (message) => {
      if (message?.type === 'started') this.setReady(message);
      if (message?.type === 'testfileFinished') this.finished(message);
      this.owner?.emit('message', message);
    });
    for (const event of ['error', 'exit']) {
      this.worker.on(event, (...args) => {
        this.usable = false;
        this.owner?.emit(event, ...args);
      });
    }
    return this;
  }

  finished({ usedMemory = 0, error }) {
    if (error || usedMemory > MAX_HEAP) this.usable = false;
  }
}

const answer = (type) => ({ __vitest_worker_response__: true, type });

function warm(Base, name, reuse) {
  return {
    name,
    createPoolWorker(options) {
      const key = `${name} ${options.project.name}`;
      const events = new EventEmitter();
      let held;
      const make = () => {
        const execArgv = reuse ? ['--import', KEEPABLE, ...options.execArgv] : options.execArgv;
        return new Held(new Base({ ...options, execArgv })).spawn();
      };
      return {
        name,
        reportMemory: true,
        cacheFs: true,
        canReuse: () => reuse,
        on: (event, listener) => events.on(event, listener),
        off: (event, listener) => events.off(event, listener),
        deserialize: (data) => data,
        async start() {
          let waiting = idle.get(key)?.pop();
          while (waiting && !(await waiting).usable) waiting = idle.get(key)?.pop();
          held = await (waiting ?? make());
          held.owner = events;
        },
        send(message) {
          if (message.type === 'start') {
            if (held.started) return void held.ready.then((message) => events.emit('message', message));
            held.started = message;
          }
          if (message.type === 'stop') return void queueMicrotask(() => events.emit('message', answer('stopped')));
          held.worker.send(message);
        },
        async stop() {
          held.owner = null;
          const waiting = idle.get(key) ?? [];
          idle.set(key, waiting);
          if (reuse && held.usable && !closing) {
            waiting.push(Promise.resolve(held));
            return;
          }
          void held.worker.stop();
          if (reuse || closing || waiting.length >= KEPT.single) return;
          const { started } = held;
          waiting.push(
            make().then((next) => {
              next.started = started;
              next.worker.send(started);
              return next;
            }),
          );
        },
      };
    },
  };
}

export const sharedWorkers = warm(VmForksPoolWorker, 'vmForks-warm', true);
export const singleWorkers = warm(ForksPoolWorker, 'forks-warm', false);

/** Between runs only a few of the workers that a large one took are worth their memory. */
export function keepFew() {
  for (const waiting of idle.values()) {
    for (const held of waiting.splice(KEPT.shared)) void held.then(({ worker }) => worker.stop());
  }
}

/** Ends every waiting worker, for when what they hold in memory is no longer so. */
export async function endWaiting({ forGood = false } = {}) {
  closing ||= forGood;
  const all = [...idle.values()].flat();
  idle.clear();
  await Promise.all(all.map(async (held) => (await held).worker.stop()));
}
