import { crc32, deflateSync } from 'node:zlib';
import { sleep, socketPathFor, type Ouid } from '../harness/ouid';
import { Connection } from '../harness/wire';
import type { Op, OpKind, TestWindow } from '../harness/window';

/** Tags as the window keeps them: on its open terminals, at most once each whatever the case. */
export function keepTags(window: TestWindow): Map<string, string[]> {
  const tags = new Map<string, string[]>();
  window.handle('tag', (op) => {
    if (op.action === 'list') {
      const names = [...new Map([...tags.values()].flat().map((t) => [t.toLowerCase(), t])).values()];
      return {
        ok: true,
        listing: names.map((name) => ({
          name,
          sessions: [...tags]
            .filter(([, own]) => own.some((t) => t.toLowerCase() === name.toLowerCase()))
            .map(([sessionId]) => ({ sessionId, label: sessionId, projectPath: '' })),
        })),
      };
    }
    const ptyId = op.ptyId as string;
    const current = tags.get(ptyId) ?? [];
    const tag = (op.tag as string | undefined)?.trim();
    const same = (t: string) => t.toLowerCase() === tag?.toLowerCase();
    if (op.action === 'add' && !current.some(same)) tags.set(ptyId, [...current, tag!]);
    if (op.action === 'remove')
      tags.set(
        ptyId,
        current.filter((t) => !same(t)),
      );
    if (op.action === 'clear') tags.set(ptyId, []);
    return { ok: true, tags: tags.get(ptyId) ?? [] };
  });
  return tags;
}

export function opsOf(window: TestWindow, kind: OpKind, from = 0): Array<Omit<Op, 'requestId'>> {
  return window.ops
    .slice(from)
    .filter((entry) => entry.kind === kind)
    .map(({ op: { requestId: _, ...rest } }) => rest);
}

/**
 * Runs `during` with no client connected, which is all ouid knows of a window,
 * then shuts that ouid down over a connection of its own: the test's is gone.
 */
export async function withoutWindow<T>(ouid: Ouid, during: () => Promise<T>): Promise<T> {
  ouid.connection.close();
  await ouid.connection.closed;
  await sleep(200);
  try {
    return await during();
  } finally {
    const connection = await Connection.connect(socketPathFor(ouid.world.userData));
    await connection.call('ouid:shutdown').catch(() => undefined);
    connection.close();
    await ouid.exited;
  }
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export function png(width: number, height: number, options: { clear?: boolean; extra?: Buffer[] } = {}): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, options.clear ? 0 : 255)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(options.extra ?? []),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A PNG `eXIf` chunk carrying an EXIF orientation, 1 to 8. */
export function exifOrientation(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orientation, 18);
  return chunk('eXIf', tiff);
}
