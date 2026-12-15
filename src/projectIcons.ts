import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeImage, net, protocol } from 'electron';
import { getDatabase } from './db/database';
import { ProjectRepo } from './db/repos/projectRepo';
import { getUserDataPath } from './paths';
import type { ProjectIconResult } from './types';

const SCHEME = 'ouijit-icon';
const ICON_SIDE = 256;
export const MAX_ICON_SOURCE_BYTES = 10 * 1024 * 1024;
const ICON_FILE = /^[0-9a-f]{64}\.png$/;

export type ProjectIconProblem = Extract<ProjectIconResult, { success: false }>['problem'];

export class ProjectIconError extends Error {
  constructor(
    readonly problem: ProjectIconProblem,
    message: string,
  ) {
    super(message);
  }
}

function iconsDir(): string {
  return path.join(getUserDataPath(), 'project-icons');
}

function isPngOrJpeg(bytes: Uint8Array): boolean {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const jpeg = [0xff, 0xd8, 0xff];
  const startsWith = (magic: number[]) => magic.every((byte, i) => bytes[i] === byte);
  return startsWith(png) || startsWith(jpeg);
}

function squarePng(source: Buffer): Buffer {
  const image = nativeImage.createFromBuffer(source);
  if (image.isEmpty()) throw new ProjectIconError('format', 'Not a PNG or JPEG image');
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

async function deleteIfUnused(repo: ProjectRepo, file: string | null | undefined): Promise<void> {
  if (!file || repo.isIconImageUsed(file)) return;
  await fs.rm(path.join(iconsDir(), file), { force: true });
}

export async function setProjectIcon(projectPath: string, source: Uint8Array): Promise<void> {
  if (source.byteLength > MAX_ICON_SOURCE_BYTES) throw new ProjectIconError('size', 'The image is over 10 MB');
  if (!isPngOrJpeg(source)) throw new ProjectIconError('format', 'Not a PNG or JPEG image');
  const repo = new ProjectRepo(getDatabase());
  const project = repo.getByPath(projectPath);
  if (!project) throw new ProjectIconError('project', `No project at ${projectPath}`);

  const png = squarePng(Buffer.from(source));
  const file = `${createHash('sha256').update(png).digest('hex')}.png`;
  await fs.mkdir(iconsDir(), { recursive: true });
  await fs.writeFile(path.join(iconsDir(), file), png);
  repo.setIconImage(projectPath, file);
  await deleteIfUnused(repo, project.icon_image);
}

export async function clearProjectIcon(projectPath: string): Promise<void> {
  const repo = new ProjectRepo(getDatabase());
  const project = repo.getByPath(projectPath);
  if (!project) throw new ProjectIconError('project', `No project at ${projectPath}`);
  repo.setIconImage(projectPath, null);
  await deleteIfUnused(repo, project.icon_image);
}

/** Deletes the icon a removed project left behind. Call after its row is gone. */
export async function deleteOrphanedProjectIcon(file: string | null | undefined): Promise<void> {
  await deleteIfUnused(new ProjectRepo(getDatabase()), file);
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
