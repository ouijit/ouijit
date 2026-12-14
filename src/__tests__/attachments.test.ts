import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setUserDataPath } from '../paths';
import {
  saveAttachment,
  getAttachmentsDir,
  extractAttachmentPaths,
  deleteOrphanedAttachments,
  isStoredAttachment,
} from '../attachments';

describe('attachments', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-attach-'));
    setUserDataPath(tmpDir);
  });

  afterEach(() => {
    setUserDataPath('');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('stores bytes under their own name in the attachments dir, and refuses empty or oversized ones', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const a = await saveAttachment(bytes, 'Screenshot 1.png');
    const b = await saveAttachment(bytes, '../../etc/notes.txt');

    expect(path.dirname(a.path!)).toBe(getAttachmentsDir());
    expect(path.basename(a.path!)).toMatch(/-Screenshot 1\.png$/);
    expect(new Uint8Array(fs.readFileSync(a.path!))).toEqual(bytes);
    expect(isStoredAttachment(a.path!)).toBe(true);
    expect(path.dirname(b.path!)).toBe(getAttachmentsDir());
    expect(path.basename(b.path!)).toMatch(/-notes\.txt$/);
    expect(isStoredAttachment(path.join(tmpDir, 'notes.txt'))).toBe(false);

    expect(await saveAttachment(new Uint8Array([]), 'a.png')).toMatchObject({
      success: false,
      error: 'Attachment is empty',
    });
    expect((await saveAttachment(new Uint8Array(25 * 1024 * 1024 + 1), 'a.png')).error).toContain('limit');
  });
});

describe('extractAttachmentPaths', () => {
  test('returns nothing for empty or null input', () => {
    expect(extractAttachmentPaths(null)).toEqual([]);
    expect(extractAttachmentPaths('')).toEqual([]);
    expect(extractAttachmentPaths('no images here')).toEqual([]);
  });

  test('extracts every unique path in order of first appearance', () => {
    const text = 'one ![](/a.png) two ![](/b.png) one again ![](/a.png)';
    expect(extractAttachmentPaths(text)).toEqual(['/a.png', '/b.png']);
  });

  test('decodes encoded characters so backend cleanup matches the chip path', () => {
    // The renderer stores parens as `%28` / `%29`; the cleanup pass must see
    // the same path the chip's `data-attachment-path` holds.
    const text = '![](/Users/me/Doc %281%29.pdf)';
    expect(extractAttachmentPaths(text)).toEqual(['/Users/me/Doc (1).pdf']);
  });
});

describe('deleteOrphanedAttachments', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-cleanup-'));
    setUserDataPath(tmpDir);
  });

  afterEach(() => {
    setUserDataPath('');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('removes files inside the managed attachments dir', async () => {
    const saved = await saveAttachment(new Uint8Array([1, 2, 3]), 'a.png');
    expect(saved.success).toBe(true);
    await deleteOrphanedAttachments([saved.path!]);
    expect(fs.existsSync(saved.path!)).toBe(false);
  });

  test('skips paths outside the managed directory', async () => {
    const outside = path.join(tmpDir, 'outside.png');
    fs.writeFileSync(outside, 'not managed');
    await deleteOrphanedAttachments([outside]);
    expect(fs.existsSync(outside)).toBe(true);
  });

  test('tolerates missing files without throwing', async () => {
    const phantom = path.join(getAttachmentsDir(), 'never-existed.png');
    await expect(deleteOrphanedAttachments([phantom])).resolves.toBeUndefined();
  });

  test('does nothing for an empty list', async () => {
    await expect(deleteOrphanedAttachments([])).resolves.toBeUndefined();
  });
});
