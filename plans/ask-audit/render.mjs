// Renders swim-lane specs (lanes × time columns, boxes, arrows) to PNGs.
// node plans/ask-audit/render.mjs  → reads plans/ask-audit/diagrams.mjs, writes plans/ask-audit/*.png
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const { diagrams } = await import(path.join(here, 'diagrams.mjs'));

const COL = 200;
const LANE = 118;
const LABEL = 150;
const BOX_W = 172;
const BOX_H = 76;
const TOP = 74;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function html(d) {
  const cols = Math.max(...d.steps.map((s) => s.col)) + 1;
  const width = LABEL + cols * COL + 30;
  const height = TOP + d.lanes.length * LANE + (d.notes ? 30 + d.notes.length * 22 : 20);
  const pos = (s) => ({
    x: LABEL + s.col * COL + (COL - BOX_W) / 2,
    y: TOP + d.lanes.indexOf(s.lane) * LANE + (LANE - BOX_H) / 2,
  });
  const lanes = d.lanes
    .map(
      (l, i) =>
        `<div class="lane" style="top:${TOP + i * LANE}px;height:${LANE}px;width:${width}px"><span>${esc(l)}</span></div>`,
    )
    .join('');
  const times = (d.times ?? [])
    .map((t, i) => `<div class="time" style="left:${LABEL + i * COL}px;width:${COL}px">${esc(t)}</div>`)
    .join('');
  const boxes = d.steps
    .map((s) => {
      const p = pos(s);
      return `<div class="box ${s.tone ?? ''}" style="left:${p.x}px;top:${p.y}px">${esc(s.text)}</div>`;
    })
    .join('');
  const arrows = (d.arrows ?? [])
    .map(([a, b, label]) => {
      const A = pos(d.steps[a]);
      const B = pos(d.steps[b]);
      let x1, y1, x2, y2;
      if (d.steps[a].lane === d.steps[b].lane) {
        x1 = A.x + BOX_W;
        y1 = A.y + BOX_H / 2;
        x2 = B.x;
        y2 = B.y + BOX_H / 2;
      } else {
        const down = B.y > A.y;
        x1 = A.x + BOX_W / 2 + (B.x > A.x ? 30 : 0);
        y1 = down ? A.y + BOX_H : A.y;
        x2 = B.x + BOX_W / 2 - (B.x > A.x ? 30 : 0);
        y2 = down ? B.y : B.y + BOX_H;
      }
      const lx = (x1 + x2) / 2;
      const ly = (y1 + y2) / 2 - 6;
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#h)"/>${
        label ? `<text x="${lx}" y="${ly}">${esc(label)}</text>` : ''
      }`;
    })
    .join('');
  const notes = (d.notes ?? [])
    .map((n, i) => `<div class="note" style="top:${TOP + d.lanes.length * LANE + 18 + i * 22}px">${esc(n)}</div>`)
    .join('');
  return `<!doctype html><html><head><style>
    body{margin:0;font:13px/1.35 -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;color:#1d1d1f;background:#fff}
    .wrap{position:relative;width:${width}px;height:${height}px}
    h1{position:absolute;left:20px;top:14px;margin:0;font-size:16px;font-weight:600}
    .time{position:absolute;top:46px;text-align:center;font-size:11px;color:#86868b}
    .lane{position:absolute;left:0;border-top:1px solid #e5e5ea}
    .lane:nth-child(odd){background:#fafafa}
    .lane span{position:absolute;left:20px;top:50%;transform:translateY(-50%);width:${LABEL - 30}px;font-weight:600;font-size:12px;color:#3a3a3c}
    .box{position:absolute;width:${BOX_W - 18}px;height:${BOX_H - 14}px;padding:7px 9px;border:1px solid #d1d1d6;border-radius:9px;background:#fff;display:flex;align-items:center;font-size:12px}
    .box.bad{border-color:#ff3b30;background:#fff5f4}
    .box.good{border-color:#34c759;background:#f3fbf5}
    .box.quiet{color:#86868b;border-style:dashed}
    svg{position:absolute;left:0;top:0}
    line{stroke:#8e8e93;stroke-width:1.3}
    text{font-size:10.5px;fill:#636366;text-anchor:middle}
    .note{position:absolute;left:20px;font-size:12px;color:#3a3a3c}
  </style></head><body><div class="wrap"><h1>${esc(d.title)}</h1>${times}${lanes}
  <svg width="${width}" height="${height}"><defs><marker id="h" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#8e8e93"/></marker></defs>${arrows}</svg>
  ${boxes}${notes}</div></body></html>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 2 });
for (const d of diagrams) {
  await page.setContent(html(d));
  const el = await page.$('.wrap');
  await el.screenshot({ path: path.join(here, `${d.file}.png`) });
  console.log(d.file);
}
await browser.close();
