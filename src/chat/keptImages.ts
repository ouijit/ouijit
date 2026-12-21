import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MAX_IMAGE_BYTES, readImageDataUrl } from '../markdownImages';
import { getUserDataPath } from '../paths';
import { imageMime } from '../utils/imageMime';
import { localImageFile, localImagePaths } from './localImages';

const KEPT_NAME = /^[0-9a-f]{64}\.[a-z0-9]+$/;

function keptDir(): string {
  return path.join(getUserDataPath(), 'chat-images');
}

function keep(file: string): string | null {
  if (!imageMime(file)) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
    const data = fs.readFileSync(file);
    const name = `${createHash('sha256').update(data).digest('hex')}${path.extname(file).toLowerCase()}`;
    const target = path.join(keptDir(), name);
    if (fs.existsSync(target)) {
      const now = new Date();
      fs.utimesSync(target, now, now);
    } else {
      fs.mkdirSync(keptDir(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${target}.tmp`, data, { mode: 0o600 });
      fs.renameSync(`${target}.tmp`, target);
    }
    return name;
  } catch {
    return null;
  }
}

/**
 * Each local image a finished reply shows, copied as it is now under a name
 * from its content, so the reply goes on showing what it showed after the file
 * at that path is overwritten.
 */
export function keepImages(text: string): Record<string, string> | undefined {
  const kept = Object.fromEntries(
    localImagePaths(text).flatMap((href) => {
      const file = localImageFile(href);
      const name = file && keep(file);
      return name ? [[href, name]] : [];
    }),
  );
  return Object.keys(kept).length ? kept : undefined;
}

/**
 * A live chat's replies reach the database a moment after they keep a copy, so
 * a copy kept again within the last minute may be shown by one it cannot see yet.
 */
const KEPT_UNSAVED_MS = 60_000;

/** Removes copies no saved reply shows any more. */
export function discardKeptImages(names: string[]): void {
  for (const name of names) {
    if (!KEPT_NAME.test(name)) continue;
    const file = path.join(keptDir(), name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs < KEPT_UNSAVED_MS) continue;
      fs.rmSync(file, { force: true });
    } catch {
      // Already gone.
    }
  }
}

export function readKeptImage(name: string): Promise<string | null> {
  return KEPT_NAME.test(name) ? readImageDataUrl(path.join(keptDir(), name)) : Promise.resolve(null);
}

/** An image a reply still streaming shows, read as the file is now. */
export function readLocalImage(href: string): Promise<string | null> {
  const file = localImageFile(href);
  return file ? readImageDataUrl(file) : Promise.resolve(null);
}
