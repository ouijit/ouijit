import { HERO, SPAWN } from '../../demo/heroStories';
import { Slab } from './Material';

type DiffFile = NonNullable<(typeof HERO.tasks)[number]['diff']>['files'][number];
type DiffLine = DiffFile['hunks'][number]['lines'][number];

function SheetLine({ line }: { line: DiffLine }) {
  const kind = line.type === 'addition' ? 'add' : line.type === 'deletion' ? 'del' : 'ctx';
  return (
    <div className={`ct-line ct-line--${kind}`}>
      <span className="ct-line-no">{line.oldNo ?? ''}</span>
      <span className="ct-line-no">{line.newNo ?? ''}</span>
      <span className="ct-line-sign">{kind === 'add' ? '+' : kind === 'del' ? '−' : ''}</span>
      <span className="ct-line-text">{line.content}</span>
    </div>
  );
}

function SheetFile({ file }: { file: DiffFile }) {
  const cut = file.path.lastIndexOf('/');
  return (
    <div className="ct-sheet-file">
      <div className="ct-sheet-path">
        <span className="text-ink/35">{file.path.slice(0, cut + 1)}</span>
        <span className="text-ink/90">{file.path.slice(cut + 1)}</span>
        <span className="ml-auto">
          <span className="text-diff-added">+{file.additions}</span>
          {file.deletions > 0 && <span className="text-diff-removed"> −{file.deletions}</span>}
        </span>
      </div>
      {file.hunks.map((hunk, i) => (
        <div key={i}>
          <div className="ct-hunk">{hunk.header}</div>
          {hunk.lines.map((line, j) => (
            <SheetLine key={j} line={line} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The double-spawn fix as one long sheet, run twice so it outlasts the frame, with a note lifted off it. */
export function DiffSheet() {
  const files = HERO.tasks[SPAWN].diff!.files;
  return (
    <div className="ct-review-sheet">
      <Slab depth={3} side={[0.4, 1]} radius={14} cast={[22, 30, 46]} className="ct-sheet">
        {[...files, ...files].map((f, i) => (
          <SheetFile key={i} file={f} />
        ))}
      </Slab>
      <div className="ct-pinned">
        <Slab depth={2} side={[0.4, 1]} radius={14} cast={[30, 44, 40]} className="ct-note">
          <span className="block text-[11px] text-accent mb-0.5">Note · 403</span>
          Log which start won, so the next race shows up in the logs.
        </Slab>
      </div>
    </div>
  );
}
