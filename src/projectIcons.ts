import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeImage, net, protocol, type NativeImage } from 'electron';
import { getDatabase } from './db/database';
import { ProjectRepo } from './db/repos/projectRepo';
import { getLogger } from './logger';
import { describeError } from './utils/describeError';
import { getUserDataPath } from './paths';
import type { ProjectIconResult } from './types';
import {
  MAX_PROJECT_ICON_BYTES,
  MAX_PROJECT_ICON_PIXELS,
  PROJECT_ICON_TOO_LARGE,
  PROJECT_ICON_TOO_MANY_PIXELS,
} from './utils/projectIcon';

const iconLog = getLogger().scope('projectIcons');

const SCHEME = 'ouijit-icon';
const ICON_SIDE = 256;
/** The source sent as base64 in a JSON body. */
export const MAX_ICON_REQUEST_BYTES = Math.ceil((MAX_PROJECT_ICON_BYTES * 4) / 3) + 1024;
const ICON_FILE = /^[0-9a-f]{64}\.png$/;

const NOT_AN_IMAGE: ProjectIconResult = { success: false, problem: 'format', error: 'Not a PNG or JPEG image' };

function iconsDir(): string {
  return path.join(getUserDataPath(), 'project-icons');
}

type ImageFormat = 'png' | 'jpeg';

function formatOf(bytes: Uint8Array): ImageFormat | null {
  const startsWith = (magic: number[]) => magic.every((byte, i) => bytes[i] === byte);
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'jpeg';
  return null;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The JPEG's segments before its image data, as the offset of each marker; stops at the first malformed one. */
function jpegSegments(bytes: Uint8Array): number[] {
  const view = viewOf(bytes);
  const segments: number[] = [];
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
    // JPEG allows any number of 0xFF fill bytes before a marker.
    if (bytes[at + 1] === 0xff) {
      at++;
      continue;
    }
    segments.push(at);
    at += 2 + view.getUint16(at + 2);
  }
  return segments;
}

function jpegOrientation(bytes: Uint8Array): number {
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0];
  const app1 = jpegSegments(bytes).find(
    (at) => bytes[at + 1] === 0xe1 && exif.every((byte, i) => bytes[at + 4 + i] === byte),
  );
  return app1 === undefined ? 1 : exifOrientation(bytes, app1 + 10);
}

// Chromium reads a PNG's eXIf only from before its image data.
function pngOrientation(bytes: Uint8Array): number {
  const view = viewOf(bytes);
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (type === 'eXIf') return exifOrientation(bytes, at + 8);
    if (type === 'IDAT') break;
  }
  return 1;
}

function exifOrientation(bytes: Uint8Array, tiff: number): number {
  const view = viewOf(bytes);
  try {
    const little = view.getUint16(tiff) === 0x4949;
    const ifd = tiff + view.getUint32(tiff + 4, little);
    for (let i = 0; i < view.getUint16(ifd, little); i++) {
      const entry = ifd + 2 + i * 12;
      if (view.getUint16(entry, little) !== 0x0112) continue;
      const orientation = view.getUint16(entry + 8, little);
      return orientation >= 1 && orientation <= 8 ? orientation : 1;
    }
  } catch {
    return 1;
  }
  return 1;
}

/** Width times height as the file's header declares them, read before decoding anything. */
function declaredPixels(bytes: Uint8Array, format: ImageFormat): number | null {
  const view = viewOf(bytes);
  if (format === 'png') return bytes.length >= 24 ? view.getUint32(16) * view.getUint32(20) || null : null;
  const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
  const frame = jpegSegments(bytes).find((at) => isFrame(bytes[at + 1]) && at + 9 <= bytes.length);
  return frame === undefined ? null : view.getUint16(frame + 5) * view.getUint16(frame + 7) || null;
}

/** Where pixel (x, y) of the upright square comes from in the stored one, by EXIF orientation. */
const STORED_PIXEL: Record<number, (x: number, y: number, last: number) => [number, number]> = {
  2: (x, y, last) => [last - x, y],
  3: (x, y, last) => [last - x, last - y],
  4: (x, y, last) => [x, last - y],
  5: (x, y) => [y, x],
  6: (x, y, last) => [y, last - x],
  7: (x, y, last) => [last - y, last - x],
  8: (x, y, last) => [last - y, x],
};

// nativeImage decodes an image without applying its EXIF orientation, which
// Chromium applies everywhere else the user sees it.
function upright(square: NativeImage, orientation: number): NativeImage {
  const stored = STORED_PIXEL[orientation];
  if (!stored) return square;
  const side = square.getSize().width;
  const pixels = square.toBitmap();
  const turned = Buffer.alloc(pixels.length);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [sx, sy] = stored(x, y, side - 1);
      const from = (sy * side + sx) * 4;
      pixels.copy(turned, (y * side + x) * 4, from, from + 4);
    }
  }
  return nativeImage.createFromBitmap(turned, { width: side, height: side });
}

function squarePng(source: Uint8Array, format: ImageFormat): Buffer | null {
  const image = nativeImage.createFromBuffer(Buffer.from(source.buffer, source.byteOffset, source.byteLength));
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const side = Math.min(width, height);
  const square = image
    .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
    .resize({ width: ICON_SIDE, height: ICON_SIDE, quality: 'best' });
  return upright(square, format === 'jpeg' ? jpegOrientation(source) : pngOrientation(source)).toPNG();
}

export function projectIconUrl(file: string): string {
  return `${SCHEME}://project/${file}`;
}

const transparentIcons = new Map<string, boolean>();

/**
 * Whether the stored icon is a shape on transparency rather than a full square, judged by its
 * edge pixels. A file is named by its content's hash, so the answer is kept for good.
 */
export async function iconIsTransparent(file: string): Promise<boolean> {
  const known = transparentIcons.get(file);
  if (known !== undefined) return known;
  const bytes = await fs.readFile(path.join(iconsDir(), file)).catch(() => null);
  const image = bytes && nativeImage.createFromBuffer(bytes);
  if (!image || image.isEmpty()) return false;
  const { width, height } = image.getSize();
  const pixels = image.toBitmap();
  const seeThrough = (x: number, y: number) => pixels[(y * width + x) * 4 + 3] < 250;
  let transparent = false;
  for (let x = 0; x < width && !transparent; x++) transparent = seeThrough(x, 0) || seeThrough(x, height - 1);
  for (let y = 0; y < height && !transparent; y++) transparent = seeThrough(0, y) || seeThrough(width - 1, y);
  transparentIcons.set(file, transparent);
  return transparent;
}

function noProject(projectPath: string): ProjectIconResult {
  return { success: false, problem: 'project', error: `No project at ${projectPath}` };
}

async function deleteIfUnused(repo: ProjectRepo, file: string | null): Promise<void> {
  if (!file || repo.isIconImageUsed(file)) return;
  await fs.rm(path.join(iconsDir(), file), { force: true }).catch((error) =>
    iconLog.warn('old project icon not deleted', {
      file,
      error: describeError(error),
    }),
  );
}

let iconChanges: Promise<unknown> = Promise.resolve();

// Projects given the same picture share its file, so a change that deletes it
// must not run while another is about to point a project at it.
function oneAtATime<T>(change: () => Promise<T>): Promise<T> {
  const run = iconChanges.then(change);
  iconChanges = run.catch(() => undefined);
  return run;
}

async function writeIcon(png: Buffer): Promise<string> {
  const file = `${createHash('sha256').update(png).digest('hex')}.png`;
  await fs.mkdir(iconsDir(), { recursive: true });
  const iconPath = path.join(iconsDir(), file);
  // The file may already be another project's icon, so it is never left half written.
  await fs.writeFile(`${iconPath}.tmp`, png);
  await fs.rename(`${iconPath}.tmp`, iconPath);
  return file;
}

function pointIconAt(projectPath: string, icon: () => Promise<string | null>): Promise<ProjectIconResult> {
  return oneAtATime(async () => {
    const repo = new ProjectRepo(getDatabase());
    const project = repo.getByPath(projectPath);
    if (!project) return noProject(projectPath);
    repo.setIconImage(projectPath, await icon());
    await deleteIfUnused(repo, project.icon_image);
    return { success: true };
  });
}

export async function setProjectIcon(projectPath: string, source: Uint8Array): Promise<ProjectIconResult> {
  if (source.byteLength > MAX_PROJECT_ICON_BYTES) {
    return { success: false, problem: 'size', error: PROJECT_ICON_TOO_LARGE };
  }
  const format = formatOf(source);
  const pixels = format && declaredPixels(source, format);
  if (!format || pixels === null) return NOT_AN_IMAGE;
  if (pixels > MAX_PROJECT_ICON_PIXELS) {
    return { success: false, problem: 'pixels', error: PROJECT_ICON_TOO_MANY_PIXELS };
  }
  const png = squarePng(source, format);
  if (!png) return NOT_AN_IMAGE;
  return pointIconAt(projectPath, () => writeIcon(png));
}

export function clearProjectIcon(projectPath: string): Promise<ProjectIconResult> {
  return pointIconAt(projectPath, async () => null);
}

/** Has to run before the app is ready. */
export function registerProjectIconScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
}

export function serveProjectIcons(): void {
  protocol.handle(SCHEME, (request) => {
    const file = path.posix.basename(new URL(request.url).pathname);
    if (!ICON_FILE.test(file)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(path.join(iconsDir(), file)).toString());
  });
}
