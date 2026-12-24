import * as fs from 'node:fs';
import * as path from 'node:path';
import { imageMime } from './utils/imageMime';

export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

export function markdownImageFile(markdownPath: string, src: string): string {
  return path.resolve(path.dirname(markdownPath), decodeSrc(src.replace(/[?#].*$/, '')));
}

export async function readMarkdownImage(markdownPath: string, src: string): Promise<string | null> {
  return readImageDataUrl(markdownImageFile(markdownPath, src));
}

export async function readImageDataUrl(file: string): Promise<string | null> {
  const mime = imageMime(file);
  if (!mime) return null;
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
    const data = await fs.promises.readFile(file);
    return `data:${mime};base64,${data.toString('base64')}`;
  } catch {
    return null;
  }
}

function decodeSrc(src: string): string {
  try {
    return decodeURIComponent(src);
  } catch {
    return src;
  }
}
