import { useProjectStore } from '../stores/projectStore';
import { MAX_ATTACHMENT_BYTES } from './descriptionAttachments';

/**
 * Copies a file handed to the window into ouid's attachment store and returns
 * the copy's path, or null having said why in a toast. The bytes are read
 * here because macOS lets only the app a file was dropped, pasted or picked in
 * open it, and ouid is a different app.
 */
export async function resolveAttachmentPath(file: File): Promise<string | null> {
  const toast = (message: string) => useProjectStore.getState().addToast(message, 'error');
  if (file.size > MAX_ATTACHMENT_BYTES) {
    toast(`${file.name} is over the 25 MB limit`);
    return null;
  }
  const name = file.name || `pasted.${file.type.split('/')[1] || 'png'}`;
  const data = await file.arrayBuffer().catch(() => null);
  if (!data) {
    toast(`Could not read ${name}`);
    return null;
  }
  const result = await window.api.task.saveAttachment(new Uint8Array(data), name);
  if (result.success && result.path) return result.path;
  toast(result.error || `Could not attach ${name}`);
  return null;
}
