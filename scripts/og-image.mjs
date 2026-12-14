#!/usr/bin/env node
// Writes the site's default link-preview image, website/public/assets/og-image.png:
// the homepage's own hero in the light theme, 1200×630, without its buttons.
// The image is committed, so the site build never needs a browser; rerun this
// whenever the hero changes.
//
//   node scripts/og-image.mjs
//   OG_BASE=http://127.0.0.1:4361 node scripts/og-image.mjs   # a server already running

import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const website = resolve(root, 'website');
const out = resolve(website, 'public/assets/og-image.png');

let base = process.env.OG_BASE;
let server;
if (!base) {
  const build = spawnSync('npm', ['run', 'build'], { cwd: website, stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
  const port = 4398;
  server = spawn('npx', ['astro', 'preview', '--port', String(port)], { cwd: website, stdio: 'ignore' });
  base = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${base}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
}

const require = createRequire(resolve(root, 'node_modules/'));
const { chromium } = require('playwright-core');
const browser = await chromium.launch();
try {
  // The hero is at least 640px tall, so a 630px frame lets its screen run off the bottom edge.
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'light' });
  await page.addInitScript(() => localStorage.setItem('theme', 'light'));
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.addStyleTag({
    content: `
      .ct-hero-copy .ct-actions, .ct-hero-copy .ct-fine, .ct-hero-copy .ct-platforms { display: none !important; }
      .ct-hero-copy { height: 630px !important; }
      *, *::before, *::after { animation-play-state: paused !important; caret-color: transparent !important; }`,
  });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } });
  console.log(out);
} finally {
  await browser.close();
  server?.kill();
}
