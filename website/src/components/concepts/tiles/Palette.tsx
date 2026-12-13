import type { ReactNode } from 'react';
import { Icon } from '../../../ouijit-ui/components/terminal/Icon';
import { PaletteBranchRow, PaletteFooter, PaletteHeader, PaletteRow } from '../../demo/paletteParts';

const id = (text: string) => <span className="font-mono text-[11px] text-text-tertiary tabular-nums">{text}</span>;
const glyph = (name: string) => (
  <span className="text-text-tertiary [&>svg]:w-4 [&>svg]:h-4">
    <Icon name={name} />
  </span>
);

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="px-3 pt-3 pb-1 text-[11px] text-ink/40">{label}</div>
      {children}
    </>
  );
}

export function PaletteWide() {
  return (
    <div
      className="glass-bevel relative flex flex-col rounded-[14px] border border-bezel-panel overflow-hidden w-full"
      style={{ background: 'var(--color-terminal-bg)', boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)' }}
    >
      <PaletteHeader placeholder="Search tasks, chats, projects and pull requests" />
      <Group label="Tasks">
        <PaletteRow selected leading={id('T-12')} title="Cut cold start time" context="ouijit" meta="in progress · 2h" />
        <PaletteBranchRow title="Editing src/main.ts…" status="thinking" last />
        <PaletteRow leading={id('T-14')} title="Fix the flaky worktree cleanup test" context="ouijit" meta="in progress · 5h" />
        <PaletteBranchRow title="Running npx vitest run worktree" status="thinking" last />
        <PaletteRow leading={id('T-13')} title="Fix the double spawn when a task is started twice" context="ouijit" meta="in review · 1d" />
      </Group>
      <Group label="Chats">
        <PaletteRow leading={glyph('chat-circle')} title="Plan the 1.12 release" context="Chat" meta="20m" />
        <PaletteRow leading={glyph('chat-circle')} title="Why does the second start spawn twice?" context="ouijit" meta="1d" />
      </Group>
      <Group label="Pull requests">
        <PaletteRow leading={glyph('git-pull-request')} title="Fix the double spawn when a task is started twice" context="ouijit/ouijit" meta="#418" />
        <PaletteRow leading={glyph('git-pull-request')} title="Pin Node in CI" context="ouijit/ouijit" meta="#415" />
      </Group>
      <Group label="Projects">
        <PaletteRow leading={glyph('folder-open')} title="ouijit" context="~/dev/ouijit" meta="6 tasks" />
        <PaletteRow leading={glyph('folder-open')} title="homebrew-ouijit" context="~/dev/homebrew-ouijit" meta="1 task" />
      </Group>
      <PaletteFooter action="Focus terminal" />
    </div>
  );
}
