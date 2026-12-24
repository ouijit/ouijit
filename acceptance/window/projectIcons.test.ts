import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid, type Ouid } from '../harness/ouid';
import { exifOrientation, png, withoutWindow } from './board';

interface Project {
  path: string;
  iconUrl?: string;
  iconColor?: string;
  iconTransparent?: boolean;
}

interface SquareRequest {
  id: number;
  image: Buffer;
  orientation: number;
}

/**
 * Squaring needs Chromium's decoder, so ouid pushes each image to the app and
 * keeps the PNG it answers with; this window answers with `squares` in turn,
 * or an opaque 256px square.
 */
function squareInWindow(ouid: Ouid) {
  const requests: SquareRequest[] = [];
  const squares: Array<Buffer | null> = [];
  ouid.onPush((channel, args) => {
    if (channel !== 'project-icon:square') return;
    const request = args[0] as SquareRequest;
    requests.push(request);
    const answer = squares.length > 0 ? squares.shift()! : png(256, 256);
    void ouid.call('project-icon:squared', request.id, answer).catch(() => undefined);
  });
  return { requests, squares };
}

async function projects(ouid: Ouid): Promise<Record<string, Project>> {
  const list = await ouid.run<Project[]>(['project', 'list']);
  return Object.fromEntries(list.map((p) => [p.path, p]));
}

/** What the app's icon protocol serves for a URL: the file of that name in ouid's `project-icons`, which the app reads. */
function served(ouid: Ouid, url: string | undefined): Buffer | null {
  if (!url) return null;
  const file = path.join(ouid.world.userData, 'project-icons', path.posix.basename(url));
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

async function iconWorld() {
  const ouid = await startOuid();
  const alpha = await addProject(ouid, 'alpha');
  const beta = await addProject(ouid, 'beta');
  return { ouid, alpha, beta, window: squareInWindow(ouid) };
}

describe("a project's image", () => {
  test('is the square the window makes of it, kept by ouid, set and cleared from the CLI, and its color survives it', async () => {
    const { ouid, alpha, beta, window } = await iconWorld();
    await ouid.call('settings:set-project-icon-color', alpha, '#123456');
    const wide = png(300, 200);
    const widePath = path.join(ouid.world.root, 'wide.png');
    fs.writeFileSync(widePath, wide);
    const opaque = png(256, 256);
    window.squares.push(opaque);

    expect(await ouid.run(['project', 'icon', 'set', widePath, '--project', alpha])).toEqual({ success: true });
    expect(window.requests).toEqual([{ id: expect.any(Number), image: wide, orientation: 1 }]);
    fs.rmSync(widePath);
    const set = (await projects(ouid))[alpha];
    expect(served(ouid, set.iconUrl)).toEqual(opaque);
    expect(set).toMatchObject({ iconColor: '#123456', iconTransparent: false });
    expect((await projects(ouid))[beta].iconUrl).toBeUndefined();

    const turned = png(100, 400, { extra: [exifOrientation(6)] });
    const turnedPath = path.join(ouid.world.root, 'tall.png');
    fs.writeFileSync(turnedPath, turned);
    const cutout = png(256, 256, { clear: true });
    window.squares.push(cutout);
    await ouid.run(['project', 'icon', 'set', turnedPath, '--project', alpha]);
    expect(window.requests[1]).toMatchObject({ orientation: 6 });
    const replaced = (await projects(ouid))[alpha];
    expect(replaced.iconUrl).not.toBe(set.iconUrl);
    expect(served(ouid, replaced.iconUrl)).toEqual(cutout);
    expect(replaced.iconTransparent).toBe(true);
    expect(served(ouid, set.iconUrl)).toBeNull();

    expect(await ouid.run(['project', 'icon', 'clear', '--project', alpha])).toEqual({ success: true });
    const cleared = (await projects(ouid))[alpha];
    expect(cleared.iconUrl).toBeUndefined();
    expect(cleared.iconColor).toBe('#123456');
    expect(served(ouid, replaced.iconUrl)).toBeNull();
  });

  test('refuses what is not a PNG or JPEG it can read, or is over 10 MB or 50 megapixels, without asking the window, and keeps the image it had', async () => {
    const { ouid, alpha, window } = await iconWorld();
    expect(await ouid.call('project:set-icon', alpha, png(64, 64))).toEqual({ success: true });
    const before = (await projects(ouid))[alpha].iconUrl;
    expect(before).toBeDefined();

    const notAnImage = { success: false, problem: 'format', error: 'Not a PNG or JPEG image' };
    for (const bytes of [Buffer.from('<svg/>'), Buffer.from([0xff, 0xd8, 0xff, 0, 0])]) {
      expect(await ouid.call('project:set-icon', alpha, bytes)).toEqual(notAnImage);
    }
    expect(await ouid.call('project:set-icon', alpha, Buffer.alloc(10 * 1024 * 1024 + 1))).toEqual({
      success: false,
      problem: 'size',
      error: 'The image is over 10 MB',
    });
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x27, 0x10, 0x17, 0x70]);
    for (const bytes of [png(8000, 8000), jpegHeader]) {
      expect(await ouid.call('project:set-icon', alpha, bytes)).toEqual({
        success: false,
        problem: 'pixels',
        error: 'The image is over 50 megapixels',
      });
    }
    expect(window.requests).toHaveLength(1);

    window.squares.push(null);
    expect(await ouid.call('project:set-icon', alpha, png(32, 32))).toEqual(notAnImage);
    expect((await projects(ouid))[alpha].iconUrl).toBe(before);

    const text = path.join(ouid.world.root, 'notes.txt');
    fs.writeFileSync(text, 'hello');
    const refused = await ouid.cli(['project', 'icon', 'set', text, '--project', alpha]);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain('Not a PNG or JPEG image');
    const unregistered = path.join(ouid.world.root, 'unregistered');
    fs.mkdirSync(unregistered);
    expect((await ouid.cli(['project', 'icon', 'clear', '--project', unregistered])).stderr).toContain('No project at');

    const logo = path.join(ouid.world.root, 'logo.png');
    fs.writeFileSync(logo, png(64, 64));
    await ouid.api();
    await withoutWindow(ouid, async () => {
      const alone = await ouid.cli(['project', 'icon', 'set', logo, '--project', alpha]);
      expect(alone.code).not.toBe(0);
      expect(alone.stderr).toContain('Ouijit has to be open to set a project image');
    });
  });

  test('is shared by projects given the same picture, and goes when the last one is removed', async () => {
    const { ouid, alpha, beta } = await iconWorld();
    const logo = png(64, 64);
    await ouid.call('project:set-icon', alpha, logo);
    await ouid.call('project:set-icon', beta, logo);
    const url = (await projects(ouid))[alpha].iconUrl;
    expect((await projects(ouid))[beta].iconUrl).toBe(url);

    await ouid.call('project:clear-icon', alpha);
    expect(served(ouid, url)).not.toBeNull();
    await ouid.call('remove-project', beta);
    expect(served(ouid, url)).toBeNull();
  });

  test('is not changed from a sandbox that can only view the board', async () => {
    const { ouid, alpha, window } = await iconWorld();
    await ouid.call('settings:set-global', `sandboxCliAccess:${alpha}`, 'read');
    const logo = path.join(ouid.world.root, 'logo.png');
    fs.writeFileSync(logo, png(64, 64));
    const asSandbox = { session: 'pty-sbx', sandboxed: true };
    expect((await ouid.cli(['project', 'icon', 'set', logo, '--project', alpha], asSandbox)).stderr).toMatch(
      /Forbidden/,
    );
    expect((await ouid.cli(['project', 'icon', 'clear', '--project', alpha], asSandbox)).stderr).toMatch(/Forbidden/);
    expect(window.requests).toEqual([]);
  });
});
