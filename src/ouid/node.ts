/**
 * ouid under plain Node, as `ouid.cjs`: how it runs on another machine. Its
 * native modules, holder and CLI sit beside the bundle.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseOuidArgs, runBridge, runOuid } from './main';
import { spawnDetached } from './launch';
import { payloadBeside } from './machines';

const here = __dirname;
const args = parseOuidArgs(process.argv);
const options = {
  ...args,
  userData: args.userData || path.join(os.homedir(), '.ouijit', 'data'),
  cliPath:
    args.cliPath ??
    [path.join(here, 'cli', 'ouijit.js'), path.join(here, 'dist-cli', 'ouijit.js')].find((file) => fs.existsSync(file)),
  resourcesRoot:
    args.resourcesRoot ??
    [here, path.join(here, '..', 'resources')].find((dir) => fs.existsSync(path.join(dir, 'bin', 'ouijit-holder'))),
};

function version(): string {
  try {
    return fs.readFileSync(path.join(here, 'version'), 'utf8').trim();
  } catch {
    return 'dev';
  }
}

const fail = (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
};

if (args.bridge) {
  void runBridge(options, () => {
    fs.mkdirSync(options.userData, { recursive: true, mode: 0o700 });
    spawnDetached({
      program: process.execPath,
      args: [__filename, `--user-data=${options.userData}`],
      logPath: path.join(options.userData, 'ouid.out.log'),
    });
  }).catch(fail);
} else {
  void runOuid({ ...options, version: version(), payload: payloadBeside(here, version()) }).catch(fail);
}
