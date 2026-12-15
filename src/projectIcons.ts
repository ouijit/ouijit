import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeImage, net, protocol } from 'electron';
import { getDatabase } from './db/database';
import { ProjectRepo } from './db/repos/projectRepo';
import { getUserDataPath } from './paths';
import type { ProjectIconResult } from './types';
import { MAX_PROJECT_ICON_BYTES, PROJECT_ICON_TOO_LARGE } from './utils/projectIcon';

const SCHEME = 'ouijit-icon';
const ICON_SIDE = 256;
/** The source sent as base64 in a JSON body. */
export const MAX_ICON_REQUEST_BYTES = Math.ceil((MAX_PROJECT_ICON_BYTES * 4) / 3) + 1024;
const ICON_FILE = /^[0-9a-f]{64}\.png$/;

const NOT_AN_IMAGE: ProjectIconResult = { success: false, problem: 'format', error: 'Not a PNG or JPEG image' };

function iconsDir(): string {
  return path.join(getUserDataPath(), 'project-icons');
}

function isPngOrJpeg(bytes: Uint8Array): boolean {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const jpeg = [0xff, 0xd8, 0xff];
  const startsWith = (magic: number[]) => magic.every((byte, i) => bytes[i] === byte);
  return startsWith(png) || startsWith(jpeg);
}

function squarePng(source: Uint8Array): Buffer | null {
  const image = nativeImage.createFromBuffer(Buffer.from(source.buffer, source.byteOffset, source.byteLength));
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const side = Math.min(width, height);
  return image
    .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
    .resize({ width: ICON_SIDE, height: ICON_SIDE, quality: 'best' })
    .toPNG();
}

export function projectIconUrl(file: string): string {
  return `${SCHEME}://project/${file}`;
}

function noProject(projectPath: string): ProjectIconResult {
  return { success: false, problem: 'project', error: `No project at ${projectPath}` };
}

async function deleteIfUnused(repo: ProjectRepo, file: string | null): Promise<void> {
  if (!file || repo.isIconImageUsed(file)) return;
  await fs.rm(path.join(iconsDir(), file), { force: true });
}

export async function setProjectIcon(projectPath: string, source: Uint8Array): Promise<ProjectIconResult> {
  if (source.byteLength > MAX_PROJECT_ICON_BYTES) {
    return { success: false, problem: 'size', error: PROJECT_ICON_TOO_LARGE };
  }
  if (!isPngOrJpeg(source)) return NOT_AN_IMAGE;
  const repo = new ProjectRepo(getDatabase());
  const project = repo.getByPath(projectPath);
  if (!project) return noProject(projectPath);

  const png = squarePng(source);
  if (!png) return NOT_AN_IMAGE;
  const file = `${createHash('sha256').update(png).digest('hex')}.png`;
  await fs.mkdir(iconsDir(), { recursive: true });
  await fs.writeFile(path.join(iconsDir(), file), png);
  repo.setIconImage(projectPath, file);
  await deleteIfUnused(repo, project.icon_image);
  return { success: true };
}

export async function clearProjectIcon(projectPath: string): Promise<ProjectIconResult> {
  const repo = new ProjectRepo(getDatabase());
  const project = repo.getByPath(projectPath);
  if (!project) return noProject(projectPath);
  repo.setIconImage(projectPath, null);
  await deleteIfUnused(repo, project.icon_image);
  return { success: true };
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
