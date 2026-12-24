#!/usr/bin/env node
/**
 * The macOS window around a capture: its shadow, rim, rounded corners and
 * traffic lights. A hidden window has none to photograph, so they are taken
 * once from native captures and put around the page's own pixels.
 *
 * Usage, when macOS changes how it draws a window:
 *   OUIJIT_CAPTURE_NATIVE=1 OUIJIT_CAPTURE_SCENES=kanban OUIJIT_CAPTURE_OUT_DIR=/tmp/native npm run capture
 *   node scripts/capture/frame.mjs /tmp/native/kanban-dark.png /tmp/native/kanban-light.png
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng } from './composite.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'frame');
const OVERLAY = path.join(DIR, 'overlay.png');
const PAGE = path.join(DIR, 'page.png');

// Where the page sits in a native capture, in pixels at 2x.
const LEFT = 112;
const TOP = 76;
const WIDTH = 2560;
const HEIGHT = 1600;
/** The rim is drawn this far in from the window's edge, round corners included. */
const RIM = 4;
/** A corner's page shows its color this far in: clear of the curve, and short of anything on the page. */
const CORNER = 26;
const CURVE = 60;
const LIGHTS = { x: 24, y: 40, w: 136, h: 56 };

const inLights = (x, y) => x >= LIGHTS.x && x < LIGHTS.x + LIGHTS.w && y >= LIGHTS.y && y < LIGHTS.y + LIGHTS.h;

/** The nearest page pixel macOS has not drawn over, which stands for what is under one it has. */
function clearOf(x, y) {
  if (inLights(x, y)) return [LIGHTS.x - 4, y];
  const corner = (x < CURVE || x >= WIDTH - CURVE) && (y < CURVE || y >= HEIGHT - CURVE);
  if (corner) return [x < CURVE ? CORNER : WIDTH - 1 - CORNER, y < CURVE ? CORNER : HEIGHT - 1 - CORNER];
  return [Math.min(WIDTH - 1 - RIM, Math.max(RIM, x)), Math.min(HEIGHT - 1 - RIM, Math.max(RIM, y))];
}

/**
 * Every pixel of a capture is `overlay + share * page`. The same scene in dark
 * and in light gives two of those with the same frame, which is enough to solve
 * for both.
 */
function cut(dark, light) {
  const { width, height } = dark;
  const seeThrough = (x, y) => dark.rgba[(y * width + x) * 4 + 3] < 255;
  const drawnOver = (x, y) => {
    if (inLights(x - LEFT, y - TOP)) return true;
    for (let dy = -RIM; dy <= RIM; dy++)
      for (let dx = -RIM; dx <= RIM; dx++) if (seeThrough(x + dx, y + dy)) return true;
    return false;
  };
  const overlay = Buffer.alloc(width * height * 4);
  const page = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const px = x - LEFT;
      const py = y - TOP;
      const outside = px < 0 || py < 0 || px >= WIDTH || py >= HEIGHT;
      const alpha = dark.rgba[at + 3];
      overlay[at + 3] = alpha;
      let share = outside ? 0 : 1;
      if (!outside && drawnOver(x, y)) {
        const [cx, cy] = clearOf(px, py);
        const under = ((cy + TOP) * width + cx + LEFT) * 4;
        const shown = (shot, c) => (shot.rgba[at + c] * alpha) / 255;
        let sum = 0;
        for (let c = 0; c < 3; c++)
          sum += (shown(light, c) - shown(dark, c)) / (light.rgba[under + c] - dark.rgba[under + c]);
        share = Math.min(1, Math.max(0, sum / 3));
        for (let c = 0; c < 3; c++)
          overlay[at + c] = Math.max(0, Math.round(shown(dark, c) - share * dark.rgba[under + c]));
      }
      page.fill(Math.round(share * 255), at, at + 3);
    }
  }
  return { overlay: { width, height, rgba: overlay }, page: { width, height, rgba: page } };
}

let kept = null;

/** Puts the window around a shot of the page alone, as a PNG. */
export function frameShot(png) {
  const shot = decodePng(png);
  if (shot.width !== WIDTH || shot.height !== HEIGHT)
    throw new Error(`the page is ${shot.width}×${shot.height}, not ${WIDTH}×${HEIGHT}`);
  kept ??= { overlay: decodePng(fs.readFileSync(OVERLAY)), page: decodePng(fs.readFileSync(PAGE)) };
  const { width, height } = kept.overlay;
  const out = Buffer.from(kept.overlay.rgba);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const at = ((y + TOP) * width + x + LEFT) * 4;
      const from = (y * WIDTH + x) * 4;
      const share = kept.page.rgba[at] / 255;
      const alpha = out[at + 3] / 255;
      if (!alpha) continue;
      for (let c = 0; c < 3; c++)
        out[at + c] = Math.min(255, Math.round((out[at + c] + share * shot.rgba[from + c]) / alpha));
    }
  }
  return encodePng({ width, height, rgba: out });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dark, light] = process.argv.slice(2).map((file) => decodePng(fs.readFileSync(file)));
  const { overlay, page } = cut(dark, light);
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(OVERLAY, encodePng(overlay));
  fs.writeFileSync(PAGE, encodePng(page));
}
