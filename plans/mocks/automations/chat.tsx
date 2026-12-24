import type { ReactNode } from 'react';
import { Icon } from '../../../src/components/terminal/Icon';
import { STEP } from './mockState';
import { DRAFT } from './automations';
import { AutomationMark } from './sidebar';
import { WorkLines } from './page';

function UserMessage({ children }: { children: ReactNode }) {
  // As ChatNodes' UserMessageView.
  return (
    <div className="flex flex-col items-end">
      <div className="max-w-[85%] rounded-[12px] px-3 py-2 text-sm whitespace-pre-wrap break-words bg-ink/[0.07] text-text-primary">
        {children}
      </div>
    </div>
  );
}

function Reply({ children }: { children: ReactNode }) {
  return <p className="text-sm leading-relaxed text-text-primary">{children}</p>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="w-[5.5rem] shrink-0 text-text-tertiary">{label}</span>
      <span className="flex-1 min-w-0 text-text-secondary">{children}</span>
    </div>
  );
}

/**
 * Chat's draft, as the transcript's DecisionCard (ChatRequest.tsx): the name with its answers beside it,
 * what it would be below. The mark is the automation's own rather than the card's dot.
 */
function DraftCard() {
  const a = DRAFT;
  return (
    <div
      data-draft
      className="min-w-0 glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden bg-terminal-bg"
    >
      <div className="flex items-center justify-between gap-3 min-h-9 px-3 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <AutomationMark w={{ ...a, state: 'active' }} />
          <span className="min-w-0 text-[13px] font-medium text-text-primary">{a.title}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" className="btn-secondary btn-compact">
            Edit
          </button>
          <button type="button" className="btn-primary btn-compact">
            Create
          </button>
        </div>
      </div>
      <div className="px-3.5 pb-3 flex flex-col gap-2.5 text-[13px] leading-snug">
        <Row label="Instructions">{a.instructions}</Row>
        <Row label="Triggers">Every 5 minutes, and when a meza pull request asks for your review</Row>
        <Row label="Where">meza on This Mac, with Claude, in Sandbox (meza’s default)</Row>
        <Row label="Trial run">
          <button type="button" className="inline-flex items-center gap-1.5 hover:text-text-primary">
            Found #418 and staged 2 draft comments on it.
            <Icon name="arrow-square-out" className="w-3 h-3 text-text-tertiary" />
          </button>
        </Row>
      </div>
    </div>
  );
}

/** Once created, the card settles to one line, as a settled request does, and opens the automation. */
function Created() {
  return (
    <button
      type="button"
      className="self-start min-h-[22px] flex items-center gap-2 text-[13px] text-text-tertiary hover:text-text-primary"
    >
      <Icon name="arrow-square-out" className="w-3 h-3 shrink-0" />
      Created Review meza PRs
    </button>
  );
}

/** Asking Chat for an automation: it reads what's there, runs a trial, and drafts one to confirm. */
export function ChatFlow() {
  return (
    <div className="h-full flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="mx-auto max-w-[52rem] min-w-0 px-6 pt-10 pb-6 flex flex-col gap-3">
          <UserMessage>watch meza PRs and review the ones that need me</UserMessage>
          <div className="mt-3.5 flex flex-col gap-3">
            <WorkLines
              lines={[
                'Listed meza’s open pull requests',
                'Ran the draft once as a trial',
              ]}
            />
            <Reply>
              Here’s a draft. It wakes every 5 minutes and whenever a meza pull request asks for your review, and
              keeps its own notes between runs. It only tells you when a review is ready to send or something needs
              your answer.
            </Reply>
            {STEP === 'draft' ? <DraftCard /> : <Created />}
            {STEP === 'created' && (
              <Reply>
                Done. The first run is at 10:55.
              </Reply>
            )}
          </div>
        </div>
      </div>
      <div className="relative glass-bevel mx-4 mb-4 rounded-[14px] border border-bezel bg-terminal-surface">
        <div className="px-3.5 pt-3 pb-1 text-sm text-text-tertiary min-h-14">Send a message</div>
        <div className="h-9" />
      </div>
    </div>
  );
}
