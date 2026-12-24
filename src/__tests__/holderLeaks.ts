import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const holderBinary = path.resolve(__dirname, '..', '..', 'resources', 'bin', 'ouijit-holder');

interface Holder {
  pid: number;
  socket: string;
  cwd: string;
}

/** Every running holder from this checkout: `ouijit-holder <socket> <cols> <rows> <cwd> -- <file> [args...]`. */
function holders(): Holder[] {
  const ps = execFileSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8' });
  return ps.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || !match[2].startsWith(`${holderBinary} `)) return [];
    const args = match[2].slice(holderBinary.length + 1);
    const [socket, , , ...rest] = args.split(' -- ')[0].split(' ');
    return [{ pid: Number(match[1]), socket, cwd: rest.join(' ') }];
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Global setup for a suite: the run's temporary directories go in one of its
 * own, and a holder still running at the end for a terminal there fails the
 * run. Other runs and the app may have holders running meanwhile, so only
 * this run's count.
 */
export function guardHolders(prefix: string): { runDir: string; teardown: () => Promise<void> } {
  // Under /tmp rather than macOS's per-user temp folder, whose length leaves sockets beneath it over sun_path's 104 bytes.
  const runDir = fs.realpathSync(fs.mkdtempSync(path.join('/tmp', prefix)));
  process.env.TMPDIR = runDir;
  const ours = (holder: Holder) => [holder.socket, holder.cwd].some((p) => p.startsWith(runDir + path.sep));
  return {
    runDir,
    async teardown() {
      const deadline = Date.now() + 5000;
      let leaked = holders().filter(ours);
      while (leaked.length > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        leaked = leaked.filter((holder) => alive(holder.pid));
      }
      for (const holder of leaked) process.kill(holder.pid, 'SIGTERM');
      fs.rmSync(runDir, { recursive: true, force: true });
      if (leaked.length > 0) {
        const list = leaked.map((holder) => `  ${holder.pid} ${holder.cwd} (${holder.socket})`).join('\n');
        throw new Error(`The run left terminal holders running; they have been ended:\n${list}`);
      }
    },
  };
}
