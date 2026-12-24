import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeImage, net, protocol, type NativeImage } from 'electron';
import { projectIconsDir } from './paths';
import { PROJECT_ICON_SCHEME } from './utils/projectIcon';

const ICON_SIDE = 256;
const ICON_FILE = /^[0-9a-f]{64}\.png$/;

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

/** Runs in the app: ouid has no image decoder. */
export function squareProjectIcon(source: Uint8Array, orientation: number): Uint8Array | null {
  const image = nativeImage.createFromBuffer(Buffer.from(source.buffer, source.byteOffset, source.byteLength));
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const side = Math.min(width, height);
  const square = image
    .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
    .resize({ width: ICON_SIDE, height: ICON_SIDE, quality: 'best' });
  return new Uint8Array(upright(square, orientation).toPNG());
}

/** Has to run before the app is ready. */
export function registerProjectIconScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PROJECT_ICON_SCHEME, privileges: { standard: true, secure: true } }]);
}

export function serveProjectIcons(): void {
  protocol.handle(PROJECT_ICON_SCHEME, (request) => {
    const file = path.posix.basename(new URL(request.url).pathname);
    if (!ICON_FILE.test(file)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(path.join(projectIconsDir(), file)).toString());
  });
}
