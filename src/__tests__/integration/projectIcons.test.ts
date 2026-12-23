import { describe, test, expect, vi } from 'vitest';
import * as os from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import { squareProjectIcon } from '../../projectIconImage';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An RGBA PNG carrying `tag` as text. */
function png(width: number, height: number, tag = ''): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 255)]);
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
    app: { isReady: () => false, getPath: () => os.tmpdir() },
    nativeImage: {
      createFromBuffer: (bytes: Buffer) => {
        const isPng = bytes.length >= 24 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
        return image(isPng ? { ...pngSize(bytes), tag: tagOf(bytes) } : null);
      },
    },
  };
});

describe("a project's image", () => {
  test('is squared from the middle of the picture to 256 pixels a side, and nothing for what cannot be decoded', () => {
    const square = (bytes: Buffer) => {
      const out = squareProjectIcon(new Uint8Array(bytes), 1);
      return out && { ...pngSize(Buffer.from(out)), tag: tagOf(Buffer.from(out)) };
    };
    expect(square(png(300, 200, 'wide'))).toEqual({ width: 256, height: 256, tag: 'wide@50,0' });
    expect(square(png(100, 400, 'tall'))).toEqual({ width: 256, height: 256, tag: 'tall@0,150' });
    expect(square(Buffer.from('<svg/>'))).toBeNull();
  });
});
