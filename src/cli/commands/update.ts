import type { Command } from 'commander';
import { applyUpdate, checkForUpdate, findInstall } from '../../selfUpdate';
import { printError, printJson } from '../output';

export function registerUpdateCommand(parent: Command) {
  parent
    .command('update')
    .description('Install the latest Ouijit release over this one (Linux installs from the install script)')
    .option('--check', 'only report whether an update is available')
    .addHelpText(
      'after',
      `
Works without the app running. The app keeps running on its own version until
it restarts; the previous version is kept for rollback.

Examples:
  ouijit update
  ouijit update --check`,
    )
    .action(async (opts: { check?: boolean }) => {
      const install = findInstall(__filename);
      if ('reason' in install) printError(install.reason);

      const check = await checkForUpdate(install);
      if (!check.available) {
        printJson({ ...check, message: `Ouijit ${check.current} is the latest version.` });
        return;
      }
      if (opts.check) {
        printJson({ ...check, message: `Ouijit ${check.latest} is available. Run ouijit update to install it.` });
        return;
      }

      const applied = await applyUpdate(install, check.latest, {
        onProgress: (message) => process.stderr.write(`${message}\n`),
      });
      printJson({
        ...applied,
        message: `Updated Ouijit ${applied.from} to ${applied.to}. Restart Ouijit to use it, if it is open.`,
      });
    });
}
