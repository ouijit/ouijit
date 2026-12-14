import type { CSSProperties } from 'react';
import { HERO, SPAWN } from '../../demo/heroStories';
import { HotspotTip, type Signal } from '../../demo/MockAnalysis';
import { Icon } from '../../../ouijit-ui/components/terminal/Icon';
import { Slab } from './Material';

type DiffFile = NonNullable<(typeof HERO.tasks)[number]['diff']>['files'][number];
type DiffLine = DiffFile['hunks'][number]['lines'][number];

/** One syntax token: its text and its color in each theme. */
export type SheetToken = { c: string; l?: string; d?: string };
/** Tokens per file, per hunk, per line, in the order the sheet draws them. */
export type SheetTokens = SheetToken[][][][];

export const sheetFiles = () => HERO.tasks[SPAWN].diff!.files;

/** The file the fix lands in, as the app's analysis would read it. */
const HOT_PATH = 'src/services/taskStartService.ts';
const HOT: Signal = {
  path: HOT_PATH,
  commits: 47,
  monthly: [2, 3, 2, 4, 3, 5, 4, 4, 6, 5, 7, 6],
  trend: { direction: 'rising', recent: 18 },
  freqRank: 0.96,
  cxRank: 0.88,
  loc: 524,
  changed: 2260,
  nesting: 'nests 6 deep, 2.2 on average',
  authors: [
    { name: 'prentice', share: 0.72 },
    { name: 'mara-oduya', share: 0.19 },
  ],
  partner: { path: 'src/hooks/useTaskStart.ts', degree: 0.7 },
  levers: [
    { icon: 'square-split-horizontal', text: 'Large and still changing · worth splitting' },
    { icon: 'tree-structure', text: 'Nests deeply · worth flattening the worst path' },
  ],
};

function SheetLine({ line, tokens }: { line: DiffLine; tokens?: SheetToken[] }) {
  const kind = line.type === 'addition' ? 'add' : line.type === 'deletion' ? 'del' : 'ctx';
  return (
    <div className={`ct-line ct-line--${kind}`}>
      <span className="ct-line-no">{line.oldNo ?? ''}</span>
      <span className="ct-line-no">{line.newNo ?? ''}</span>
      <span className="ct-line-sign">{kind === 'add' ? '+' : kind === 'del' ? '−' : ''}</span>
      <span className="ct-line-text">
        {tokens
          ? tokens.map((t, i) => (
              <span key={i} className="ct-tok" style={{ '--tl': t.l, '--td': t.d } as CSSProperties}>
                {t.c}
              </span>
            ))
          : line.content}
      </span>
    </div>
  );
}

function SheetFile({ file, tokens }: { file: DiffFile; tokens?: SheetToken[][][] }) {
  const cut = file.path.lastIndexOf('/');
  return (
    <div className="ct-sheet-file">
      <div className="ct-sheet-path">
        <span className="text-ink/35">{file.path.slice(0, cut + 1)}</span>
        <span className="text-ink/90">{file.path.slice(cut + 1)}</span>
        {/* Beside the name in the app; at the right here, so it sits over its card. */}
        {file.path === HOT_PATH && (
          <span className="ml-auto shrink-0 flex items-center gap-1 font-sans text-[10px] px-1 py-px rounded font-medium bg-git-light text-git">
            <Icon name="flame" className="!w-3 !h-3" />
            hotspot
          </span>
        )}
        <span className={file.path === HOT_PATH ? 'ml-3' : 'ml-auto'}>
          <span className="text-diff-added">+{file.additions}</span>
          {file.deletions > 0 && <span className="text-diff-removed"> −{file.deletions}</span>}
        </span>
      </div>
      {file.hunks.map((hunk, i) => (
        <div key={i}>
          <div className="ct-hunk">{hunk.header}</div>
          {hunk.lines.map((line, j) => (
            <SheetLine key={j} line={line} tokens={tokens?.[i]?.[j]} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The lens the sheet is read through, and the parts it made of the change. */
const LENS_NAME = 'Decision first';
const PARTS: { title: string; summary: string; files: number[] }[] = [
  {
    title: 'The decision',
    summary: 'A start that finds the task already has a terminal stops there, so two starts open one.',
    files: [0],
  },
  {
    title: 'The test that reproduces it',
    summary: 'Starts a task from the CLI while the board is starting it, and expects a single terminal.',
    files: [1],
  },
  {
    title: 'Mechanical churn',
    summary: 'Log lines and test setup the fix dragged along.',
    files: [0, 1],
  },
];

/**
 * The double-spawn fix as one long sheet, read through a lens: the change
 * regrouped into named parts, each with the summary an agent wrote for it.
 * Three things are lifted off it: what the analysis says about the hotspot
 * file, a note left on a line, and the bar that sends the notes to the agent.
 */
export function DiffSheet({ tokens }: { tokens?: SheetTokens }) {
  const files = sheetFiles();
  return (
    <div className="ct-review-sheet">
      <Slab depth={3} side={[0.4, 1]} radius={14} cast={[22, 30, 46]} className="ct-sheet">
        <div className="ct-lens-bar">
          <Icon name="aperture" />
          <span className="text-ink/80">{LENS_NAME}</span>
          <Icon name="caret-down" className="ct-lens-caret" />
          <span className="ml-auto font-mono text-[11px] text-ink/35">{PARTS.length} parts</span>
        </div>
        {PARTS.map((part) => (
          <div key={part.title} className="ct-part">
            <div className="ct-part-head">
              <Icon name="caret-down" />
              {part.title}
            </div>
            <p className="ct-part-sum">{part.summary}</p>
            {part.files.map((n) => (
              <SheetFile key={n} file={files[n]} tokens={tokens?.[n]} />
            ))}
          </div>
        ))}
      </Slab>
      <div className="ct-pinned ct-pinned--hot">
        <Slab depth={2} side={[0.4, 1]} radius={10} cast={[26, 38, 40]} className="ct-hot">
          <HotspotTip signal={HOT} />
        </Slab>
      </div>
      <div className="ct-pinned ct-pinned--note">
        <Slab depth={2} side={[0.4, 1]} radius={14} cast={[30, 44, 40]} className="ct-note">
          <span className="block text-[11px] text-accent mb-0.5">Your note · line 403</span>
          Log which start won, so the next race shows up in the logs.
        </Slab>
      </div>
      <div className="ct-pinned ct-pinned--send">
        <span className="ct-send-tip">Send to the agent</span>
        <Slab depth={2} side={[0.4, 1]} radius={11} cast={[26, 38, 36]} className="ct-send">
          <span className="ct-send-count">
            <i />2 notes
          </span>
          <span className="ct-send-seg">
            <Icon name="copy" />
          </span>
          <span className="ct-send-seg ct-send-seg--on">
            <Icon name="terminal" />
          </span>
        </Slab>
      </div>
    </div>
  );
}
