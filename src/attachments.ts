import * as fs from 'node:fs';
import * as path from 'node:path';
import { getUserDataPath } from './paths';
import { generateId } from './utils/ids';
import { decodeAttachmentPath, MAX_ATTACHMENT_BYTES } from './utils/descriptionAttachments';
import { getLogger } from './logger';
import { readImageDataUrl } from './markdownImages';

const attachmentsLog = getLogger().scope('attachments');

export interface SaveAttachmentResult {
  success: boolean;
  /** Absolute path to the written file, present on success. */
  path?: string;
  error?: string;
}

export function getAttachmentsDir(): string {
  return path.join(getUserDataPath(), 'attachments');
}

/** Markdown image markers `![](path)` — pulls out the absolute path tokens. */
const ATTACHMENT_PATH_REGEX = /!\[\]\(([^)]+)\)/g;

/** Extract the set of unique attachment paths referenced by a description.
 *  Paths are decoded from the storage format so the returned values match the
 *  chip's `data-attachment-path` and the on-disk file name. */
export function extractAttachmentPaths(text: string | null | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  for (const match of text.matchAll(ATTACHMENT_PATH_REGEX)) seen.add(decodeAttachmentPath(match[1]));
  return [...seen];
}

/**
 * Best-effort delete of attachment files no longer referenced. Paths outside
 * the managed attachments directory are skipped — this only sweeps files we
 * placed ourselves. Failures are logged but never thrown; an orphan that
 * survives a crash will be re-cleaned the next time the description changes.
 */
export async function deleteOrphanedAttachments(orphans: readonly string[]): Promise<void> {
  if (orphans.length === 0) return;
  const dir = getAttachmentsDir();
  const dirWithSep = dir.endsWith(path.sep) ? dir : dir + path.sep;
  for (const filePath of orphans) {
    if (!path.resolve(filePath).startsWith(dirWithSep)) continue;
    try {
      await fs.promises.unlink(filePath);
      attachmentsLog.info('deleted orphan attachment', { filePath });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      const message = error instanceof Error ? error.message : String(error);
      attachmentsLog.warn('failed to delete orphan attachment', { filePath, error: message });
    }
  }
}

export function isStoredAttachment(file: string): boolean {
  return path.dirname(path.resolve(file)) === getAttachmentsDir();
}

export async function attachmentSize(file: string): Promise<number | null> {
  const stat = await fs.promises.stat(file).catch(() => null);
  return stat?.isFile() ? stat.size : null;
}

export interface AttachmentReads {
  preview(file: string): Promise<string | null>;
  size(file: string): Promise<number | null>;
}

/**
 * The window's process reads a file the user attached from elsewhere, which
 * ouid may not be let into; ouid reads its own store.
 */
export function appAttachmentReads(ouid: AttachmentReads): AttachmentReads {
  return {
    preview: (file) => (isStoredAttachment(file) ? ouid.preview(file) : readImageDataUrl(file)),
    size: (file) => (isStoredAttachment(file) ? ouid.size(file) : attachmentSize(file)),
  };
}

export async function saveAttachment(data: Uint8Array, name: string): Promise<SaveAttachmentResult> {
  try {
    if (data.byteLength === 0) {
      return { success: false, error: 'Attachment is empty' };
    }
    if (data.byteLength > MAX_ATTACHMENT_BYTES) {
      return { success: false, error: 'Attachment exceeds the 25 MB limit' };
    }

    const dir = getAttachmentsDir();
    await fs.promises.mkdir(dir, { recursive: true });

    const base = path.basename(name.replace(/\\/g, '/')).replace(/^\.+/, '') || 'attachment';
    const filePath = path.join(dir, `${generateId('att')}-${base}`);
    await fs.promises.writeFile(filePath, Buffer.from(data));

    attachmentsLog.info('saved attachment', { filePath, bytes: data.byteLength });
    return { success: true, path: filePath };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    attachmentsLog.error('failed to save attachment', { error: message });
    return { success: false, error: message };
  }
}
