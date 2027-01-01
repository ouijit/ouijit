import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { Command } from 'commander';
import { registerProjectCommands } from '../../cli/commands/project';
import { requireProject } from '../../cli/detect';
import { startHookServer, stopHookServer } from '../../hookServer';
import { getApiPort } from '../../apiPort';
import { issueToken, revokeAllTokens } from '../../apiAuth';
import { addProject, setGlobalSetting, setProjectIconColor, _resetCacheForTesting } from '../../db';
import { sandboxCliAccessSettingKey } from '../../sandbox/types';
import { registerProjectHandlers } from '../../ipc/handlers/project';
import { getUserDataPath } from '../../paths';
import { invoke, onPush } from '../../ipc/helpers';
import { answerSquare, type SquareRequest } from '../../ouid/iconRelay';
import { squareProjectIcon } from '../../projectIconImage';
import type { Project, ProjectIconResult } from '../../types';
import { tokenFile } from '../tokenFile';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An RGBA PNG carrying `tag` as text; a tag containing "cutout" makes every pixel clear. */
function png(width: number, height: number, tag = ''): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const alpha = tag.includes('cutout') ? 0 : 255;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, alpha)]);
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from(`tag\0${tag}`, 'latin1')),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const tagOf = (bytes: Buffer) => /tag\0([^\0]*?)[\s\S]{8}IDAT/.exec(bytes.toString('latin1'))?.[1] ?? '';

const pngSize = (bytes: Buffer) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

// No Chromium decoder outside Electron. This one keeps nativeImage's contract:
// an empty image for bytes it cannot decode, and crop/resize returning new images
// that keep the source's pixels.
vi.mock('electron', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('electron').catch(() => ({}));
  type Fake = { width: number; height: number; tag: string };
  const image = (fake: Fake | null) => ({
    isEmpty: () => !fake,
    getSize: () => ({ width: fake?.width ?? 0, height: fake?.height ?? 0 }),
    crop: (r: { x: number; y: number; width: number; height: number }) =>
      image(
        fake && r.x >= 0 && r.y >= 0 && r.x + r.width <= fake.width && r.y + r.height <= fake.height
          ? { ...fake, width: r.width, height: r.height, tag: `${fake.tag}@${r.x},${r.y}` }
          : null,
      ),
    resize: (s: { width: number; height: number }) => image(fake && { ...fake, width: s.width, height: s.height }),
    toPNG: () => (fake ? png(fake.width, fake.height, fake.tag) : Buffer.alloc(0)),
  });
  return {
    ...actual,
    shell: {},
    dialog: {},
    BrowserWindow: { getAllWindows: () => [] },
    app: { isReady: () => false, getPath: () => os.tmpdir() },
    nativeImage: {
      createFromBuffer: (bytes: Buffer) => {
        const isPng = bytes.length >= 24 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
        return image(isPng ? { ...pngSize(bytes), tag: tagOf(bytes) } : null);
      },
    },
  };
});

let tmpDir: string;
let stopApp: () => void;
let alpha: string;
let beta: string;

async function ouijit(...args: string[]): Promise<unknown> {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((data) => {
    chunks.push(String(data));
    return true;
  });
  const program = new Command();
  program.exitOverride().option('--project <path>');
  registerProjectCommands(program, () => requireProject(program.opts<{ project?: string }>().project));
  try {
    await program.parseAsync(args, { from: 'user' });
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(chunks.join(''));
}

function ipc<T>(channel: string, ...args: unknown[]): Promise<T> {
  return invoke(channel, args) as Promise<T>;
}

async function projects(): Promise<Record<string, Project>> {
  const list = (await ouijit('project', 'list')) as Project[];
  return Object.fromEntries(list.map((p) => [p.path, p]));
}

/** What the icon protocol would serve for a URL, or null. */
async function served(url: string | undefined): Promise<Buffer | null> {
  if (!url) return null;
  return fs.readFile(path.join(getUserDataPath(), 'project-icons', path.posix.basename(url))).catch(() => null);
}

beforeEach(async () => {
  _resetCacheForTesting();
  revokeAllTokens();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-project-icons-'));
  alpha = path.join(tmpDir, 'alpha');
  beta = path.join(tmpDir, 'beta');
  for (const dir of [alpha, beta]) {
    await fs.mkdir(dir);
    await addProject(dir);
  }
  stopApp = onPush((channel, args) => {
    if (channel !== 'project-icon:square') return;
    const request = args[0] as SquareRequest;
    answerSquare(request.id, squareProjectIcon(request.image, request.orientation));
  });
  registerProjectHandlers();
  await startHookServer();
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
  vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken('pty-host', 'host')));
});

afterEach(async () => {
  stopApp();
  vi.unstubAllEnvs();
  await stopHookServer();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("a project's image", () => {
  test('is a square copy kept by Ouijit, set and cleared from the CLI, and its color survives it', async () => {
    await setProjectIconColor(alpha, '#123456');
    const wide = path.join(tmpDir, 'wide.png');
    await fs.writeFile(wide, png(300, 200, 'wide'));

    expect(await ouijit('--project', alpha, 'project', 'icon', 'set', wide)).toEqual({ success: true });
    await fs.rm(wide);
    const set = (await projects())[alpha];
    const icon = await served(set.iconUrl);
    expect(icon && pngSize(icon)).toEqual({ width: 256, height: 256 });
    expect(icon?.toString()).toContain('wide@50,0');
    expect(set.iconColor).toBe('#123456');
    expect(set.iconTransparent).toBe(false);
    expect((await projects())[beta].iconUrl).toBeUndefined();

    const tall = path.join(tmpDir, 'tall.png');
    await fs.writeFile(tall, png(100, 400, 'cutout'));
    await ouijit('--project', alpha, 'project', 'icon', 'set', tall);
    const replaced = (await projects())[alpha];
    expect(replaced.iconUrl).not.toBe(set.iconUrl);
    expect((await served(replaced.iconUrl))?.toString()).toContain('cutout@0,150');
    expect(replaced.iconTransparent).toBe(true);
    expect(await served(set.iconUrl)).toBeNull();

    expect(await ouijit('--project', alpha, 'project', 'icon', 'clear')).toEqual({ success: true });
    const cleared = (await projects())[alpha];
    expect(cleared.iconUrl).toBeUndefined();
    expect(cleared.iconColor).toBe('#123456');
    expect(await served(replaced.iconUrl)).toBeNull();
  });

  test('refuses what is not a PNG or JPEG it can read, or is over 10 MB or 50 megapixels, and keeps the image it had', async () => {
    const logo = png(64, 64, 'logo');
    expect(await ipc<ProjectIconResult>('project:set-icon', alpha, new Uint8Array(logo))).toEqual({ success: true });
    const before = (await projects())[alpha].iconUrl;

    const notAnImage = { success: false, problem: 'format', error: 'Not a PNG or JPEG image' };
    for (const bytes of [new TextEncoder().encode('<svg/>'), new Uint8Array([0xff, 0xd8, 0xff, 0, 0])]) {
      expect(await ipc('project:set-icon', alpha, bytes)).toEqual(notAnImage);
    }
    expect(await ipc('project:set-icon', alpha, new Uint8Array(10 * 1024 * 1024 + 1))).toEqual({
      success: false,
      problem: 'size',
      error: 'The image is over 10 MB',
    });
    const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x27, 0x10, 0x17, 0x70]);
    const tall = png(8000, 1);
    tall.writeUInt32BE(8000, 20);
    for (const bytes of [new Uint8Array(tall), jpegHeader]) {
      expect(await ipc('project:set-icon', alpha, bytes)).toEqual({
        success: false,
        problem: 'pixels',
        error: 'The image is over 50 megapixels',
      });
    }
    expect((await projects())[alpha].iconUrl).toBe(before);

    const text = path.join(tmpDir, 'notes.txt');
    await fs.writeFile(text, 'hello');
    await expect(ouijit('--project', alpha, 'project', 'icon', 'set', text)).rejects.toThrow('Not a PNG or JPEG image');
    const unregistered = path.join(tmpDir, 'unregistered');
    await fs.mkdir(unregistered);
    await expect(ouijit('--project', unregistered, 'project', 'icon', 'clear')).rejects.toThrow('No project at');
  });

  test('is shared by projects given the same picture, and goes when the last one is removed', async () => {
    const logo = new Uint8Array(png(64, 64, 'shared'));
    await ipc('project:set-icon', alpha, logo);
    await ipc('project:set-icon', beta, logo);
    const url = (await projects())[alpha].iconUrl;
    expect((await projects())[beta].iconUrl).toBe(url);

    await ipc('project:clear-icon', alpha);
    expect(await served(url)).not.toBeNull();
    await ipc('remove-project', beta);
    expect(await served(url)).toBeNull();
  });

  test('is not changed from a sandbox that can only view the board', async () => {
    await setGlobalSetting(sandboxCliAccessSettingKey(alpha), 'read');
    vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken('pty-sbx', 'sandbox')));
    const logo = path.join(tmpDir, 'logo.png');
    await fs.writeFile(logo, png(64, 64, 'x'.repeat(100_000)));
    await expect(ouijit('--project', alpha, 'project', 'icon', 'set', logo)).rejects.toThrow('Forbidden');
    await expect(ouijit('--project', alpha, 'project', 'icon', 'clear')).rejects.toThrow('Forbidden');
  });
});
