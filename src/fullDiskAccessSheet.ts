import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';

export const FULL_DISK_ACCESS_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';

export interface FullDiskAccessOptions {
  appHasIt: boolean;
  serverHasIt: () => Promise<boolean>;
  /** Ouijit.app, the background server's bundle, to drag into the list. */
  serverApp: string;
  dismissed: boolean;
  dismiss(): Promise<void>;
  show(options: MessageBoxOptions): Promise<MessageBoxReturnValue>;
  openPane(url: string): Promise<void>;
  reveal(file: string): void;
}

/**
 * Agents and terminals run in the background server, which macOS treats as an
 * app of its own. When this app has Full Disk Access and the server does not,
 * say so once, rather than leave the server to raise a prompt per folder.
 */
export async function askForServerFullDiskAccess(options: FullDiskAccessOptions): Promise<void> {
  if (!options.appHasIt || options.dismissed || (await options.serverHasIt().catch(() => true))) return;
  const { response, checkboxChecked } = await options.show({
    type: 'none',
    message: 'Give Ouijit’s background server Full Disk Access',
    detail:
      'Agents and terminals now run in a background server that macOS lists separately as “Ouijit”. ' +
      'Ouijit has Full Disk Access, but the server doesn’t, so macOS would ask about each folder its agents use.\n\n' +
      'In Privacy & Security › Full Disk Access, switch on Ouijit. If it isn’t listed, click + and choose the Ouijit shown in Finder.',
    buttons: ['Open Full Disk Access', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: 'Don’t ask again',
  });
  if (checkboxChecked) await options.dismiss();
  if (response !== 0) return;
  options.reveal(options.serverApp);
  await options.openPane(FULL_DISK_ACCESS_PANE);
}
