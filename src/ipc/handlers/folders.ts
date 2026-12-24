import { typedHandle } from '../helpers';
import { listFolder } from '../../folders';

export function registerFolderHandlers(): void {
  typedHandle('fs:list-folder', (folder) => listFolder(folder));
}
