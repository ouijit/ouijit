import type { ReactNode } from 'react';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';
import type { PanelFixtures } from './MockPanels';

type PanelKind = 'plan' | 'preview' | 'diff';

/** Static branch chip mimicking the in-app BranchCopy without the interactive copy state. */
export function BranchLabel({ branch }: { branch: string }) {
  return (
    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-ink/45 self-start shrink-0">
      <Icon name="git-branch" className="w-3 h-3 shrink-0 text-ink/35" />
      <span className="truncate">{branch}</span>
    </span>
  );
}

/** Panel controls mirroring the app's joined beveled segmented control: a tab
 * per open panel (the markdown file, the preview host, the diff summary) plus a
 * + to add more. Each tab is controlled — clicking toggles the matching mock
 * panel for the active terminal, with the open tab highlighted. */
export function ActiveActions({
  fixtures,
  openPanel,
  onToggle,
}: {
  fixtures: PanelFixtures;
  openPanel: PanelKind | null;
  onToggle: (kind: PanelKind) => void;
}) {
  const base =
    'group/seg h-full px-2.5 flex items-center gap-1 border-none font-sans text-[13px] font-medium transition-colors duration-150 ease-out';
  const inactive = 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-background-tertiary';
  const active = 'bg-accent text-accent-ink hover:bg-accent';
  const cls = (kind: PanelKind) => `${base} ${openPanel === kind ? active : inactive}`;
  const divider = <div aria-hidden className="w-px h-3 shrink-0 bg-ink/10 self-center" />;
  const diff = fixtures.diff;
  const diffAdds = diff?.files.reduce((s, f) => s + f.additions, 0) ?? 0;
  const diffDels = diff?.files.reduce((s, f) => s + f.deletions, 0) ?? 0;
  const handle = (kind: PanelKind) => (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggle(kind);
  };
  const closeMark = (
    <span
      aria-hidden
      className="-mr-1 ml-0.5 w-4 h-4 flex items-center justify-center rounded shrink-[9999] min-w-0 overflow-hidden opacity-0 group-hover/seg:opacity-100 hover:bg-ink/15 transition-all duration-150 [&>svg]:w-3 [&>svg]:h-3"
    >
      <Icon name="x" />
    </span>
  );
  return (
    <div className="flex items-center min-w-0 h-7 bg-background-secondary glass-bevel relative border border-bezel rounded-[12px] overflow-hidden">
      {fixtures.plan && (
        <>
          <button className={cls('plan')} onClick={handle('plan')}>
            <Icon name="file-text" className="w-3.5 h-3.5" />
            <span className="truncate max-w-[120px]">{fixtures.plan.filename}</span>
            {closeMark}
          </button>
          {divider}
        </>
      )}
      {fixtures.preview && (
        <>
          <button className={cls('preview')} onClick={handle('preview')}>
            <Icon name="globe-simple" className="w-3.5 h-3.5" />
            <span className="truncate max-w-[120px]">
              {fixtures.preview.url.replace(/^https?:\/\//, '').split('/')[0]}
            </span>
            {closeMark}
          </button>
          {divider}
        </>
      )}
      {diff && diff.files.length > 0 && (
        <>
          <button className={cls('diff')} onClick={handle('diff')}>
            <span>
              {diff.files.length} {diff.files.length === 1 ? 'file' : 'files'}
            </span>
            {diffAdds > 0 && <span className={openPanel === 'diff' ? '' : 'text-status-ready'}>+{diffAdds}</span>}
            {diffDels > 0 && <span className={openPanel === 'diff' ? '' : 'text-ansi-red'}>-{diffDels}</span>}
          </button>
          {divider}
        </>
      )}
      <button className={`${base} ${inactive} shrink-0 !px-2`} aria-label="Add panel">
        <Icon name="plus" className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export const BODY_CLS =
  'flex-1 p-4 font-mono text-[11px] leading-[1.65] text-white/85 overflow-hidden min-h-0 flex flex-col';

/* ─── Claude conversation atoms ──────────────────────────────────── */

export function ClaudeUser({ children }: { children: ReactNode }) {
  return (
    <div className="text-white/70">
      <span className="text-white/35 mr-2">&gt;</span>
      {children}
    </div>
  );
}

/** Claude Code's bullet-style tool call header: green `⏺` dot, white text. */
export function ToolCall({ name, args }: { name: string; args: ReactNode }) {
  return (
    <div className="mt-2 text-white/85">
      <span className="text-[#7ee787] mr-1.5">⏺</span>
      <span>{name}</span>
      <span className="text-white/45">(</span>
      <span>{args}</span>
      <span className="text-white/45">)</span>
    </div>
  );
}

/** Indented result body line (`  ⎿ ...`). */
export function ToolResult({ children, dim = false }: { children: ReactNode; dim?: boolean }) {
  return (
    <div className={`pl-4 ${dim ? 'text-white/40' : 'text-white/55'}`}>
      <span className="text-white/30 mr-1.5">⎿</span>
      {children}
    </div>
  );
}

export function Continuation({ children, dim = true }: { children: ReactNode; dim?: boolean }) {
  return <div className={`pl-7 ${dim ? 'text-white/40' : 'text-white/55'}`}>{children}</div>;
}

/** A changed line as Claude Code prints it under an edit: number, sign, source.
 *  Shares the diff panel's tokens so the two surfaces agree on what an addition
 *  looks like. */
export type EditDiffRow = [number, '+' | '-' | ' ', string];

export function EditDiff({ rows }: { rows: EditDiffRow[] }) {
  const tone = (sign: EditDiffRow[1]) =>
    sign === '+'
      ? 'bg-diff-added/10 text-diff-added'
      : sign === '-'
        ? 'bg-diff-removed/[0.08] text-diff-removed'
        : 'text-white/40';
  return (
    <div className="pl-7 mt-0.5">
      {rows.map(([no, sign, content], i) => (
        <div key={i} className={`flex ${tone(sign)}`}>
          <span className="w-7 shrink-0 pr-2 text-right text-white/20 select-none">{no}</span>
          <span className="w-3 shrink-0 select-none">{sign === ' ' ? '' : sign}</span>
          <span className="truncate">{content}</span>
        </div>
      ))}
    </div>
  );
}

export function AssistantSay({ children }: { children: ReactNode }) {
  return (
    <div className="mt-2 text-white/85">
      <span className="text-white mr-1.5">⏺</span>
      {children}
    </div>
  );
}

/** The line Claude Code prints while a turn is still running. A busy card ends
 *  on this rather than on its last output, which reads as a session that has
 *  stopped rather than one mid-thought. */
export function WorkingLine({ verb, elapsed, tokens }: { verb: string; elapsed: string; tokens: string }) {
  return (
    <div className="mt-2 text-[#ff8c69]">
      <span className="tui-spinner mr-1.5" aria-hidden>
        <span>✻</span>
        <span>✽</span>
        <span>✳</span>
        <span>✶</span>
      </span>
      {verb}&hellip;
      <span className="ml-1.5 text-white/35">
        ({elapsed} · ↓ {tokens} tokens · esc to interrupt)
      </span>
    </div>
  );
}

/** The mode line and status row under the composer. */
export function TuiStatus({ busy }: { busy?: boolean }) {
  return (
    <div className="mt-1 flex items-center gap-1.5 text-[10px]">
      <span className="text-[#e3b341]">⏵⏵ auto mode on</span>
      {/* esc to interrupt lives in the working line while a turn is running,
          which is where the real TUI puts it. */}
      <span className="text-white/35">· Opus 5 {busy ? '' : '· ⏎ to send '}· ↓ to manage</span>
    </div>
  );
}
