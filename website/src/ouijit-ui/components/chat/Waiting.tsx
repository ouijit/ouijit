import type { ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { CommandBlock, DecisionCard, OutputBlock, SettledLine } from './ChatRequest';
import { formatSpan } from './elapsed';
import type { AskPhase, WaitingFixture } from './types';

function askLineText(phase: AskPhase, name: string, url?: string, shell?: boolean): string {
  switch (phase) {
    case 'pending':
      return url ? `Asked to open ${name}` : shell ? 'Asked to open a shell' : `Asked to run ${name}`;
    case 'declined':
      return `Declined ${name}`;
    case 'running':
      return `Running ${name}`;
    case 'in-tab':
      return `Running ${name} in a tab`;
    case 'ran':
      return `Ran ${name}`;
    case 'failed':
      return `${name} failed`;
    case 'stopped':
      return `Stopped ${name}`;
  }
}

const asideButton = 'shrink-0 text-[12px] text-text-tertiary hover:text-text-primary transition-colors duration-100';

function Dot() {
  return <span className="text-[12px] text-text-tertiary">·</span>;
}

/** An ask as one line, from asked to ended. */
export function AskLine({
  command,
  phase = 'pending',
  waiting = false,
  url,
  shell,
  ms,
  output,
  exitCode,
  open,
}: {
  command: string;
  phase?: AskPhase;
  waiting?: boolean;
  url?: string;
  shell?: boolean;
  ms?: number;
  output?: string;
  exitCode?: number;
  open?: boolean;
}) {
  const name = (url ?? command).trim().split('\n')[0];
  const span = ms === undefined ? '' : formatSpan(ms);
  let label: string | null = null;
  let aside: ReactNode = null;
  let expanded: ReactNode;
  switch (phase) {
    case 'pending':
      label = waiting ? 'Waiting on you' : null;
      if (!url && !shell) expanded = <CommandBlock command={command} />;
      break;
    case 'running':
      label = span || null;
      aside = (
        <>
          {label && <Dot />}
          <button type="button" className={asideButton}>
            Stop
          </button>
        </>
      );
      expanded = (
        <pre className="font-mono text-[12px] leading-[1.45] text-text-secondary whitespace-pre-wrap break-words h-40 overflow-y-auto rounded-[8px] bg-ink/[0.04] px-3 py-2">
          {output}
        </pre>
      );
      break;
    case 'in-tab':
      aside = (
        <>
          <button type="button" className={asideButton}>
            Show
          </button>
          <Dot />
          <button type="button" className={asideButton}>
            Stop
          </button>
        </>
      );
      break;
    case 'ran':
    case 'failed':
    case 'stopped':
      label = span || null;
      expanded = (
        <div className="flex flex-col gap-1.5">
          {output && <OutputBlock text={output} />}
          {exitCode != null && <div className="text-[12px] text-text-tertiary">exit {exitCode}</div>}
        </div>
      );
      break;
  }
  return (
    <SettledLine
      summary={askLineText(phase, name, url, shell)}
      label={label}
      tone={phase === 'failed' ? 'error' : undefined}
      aside={aside && <span className="shrink-0 flex items-center gap-1.5">{aside}</span>}
      open={open ?? phase === 'failed'}
    >
      {expanded}
    </SettledLine>
  );
}

const stepButton =
  'flex items-center justify-center w-5 h-5 rounded-full text-text-tertiary enabled:hover:text-text-primary enabled:hover:bg-ink/[0.06] disabled:opacity-40 transition-colors duration-100';

/** "2 of 3", with the arrows that step between them. */
export function Stepper({ at, count, onStep }: { at: number; count: number; onStep?: (index: number) => void }) {
  return (
    <span className="flex items-center gap-0.5 text-[12px] text-text-tertiary tabular-nums">
      <button
        type="button"
        className={stepButton}
        aria-label="Previous"
        disabled={at === 0}
        onClick={() => onStep?.(at - 1)}
      >
        <Icon name="caret-left" className="w-3 h-3" />
      </button>
      <span>
        {at + 1} of {count}
      </span>
      <button
        type="button"
        className={stepButton}
        aria-label="Next"
        disabled={at === count - 1}
        onClick={() => onStep?.(at + 1)}
      >
        <Icon name="caret-right" className="w-3 h-3" />
      </button>
    </span>
  );
}

function Command({ text }: { text: string }) {
  return (
    <pre className="m-0 px-2.5 py-2 rounded-[8px] bg-ink/[0.05] font-mono text-[12px] leading-[18px] text-text-primary whitespace-pre-wrap break-all">
      {text}
    </pre>
  );
}

function headline(item: WaitingFixture): string {
  if (item.move) return `${item.move.verb} ${item.move.task}`;
  if (item.url) return `${item.asker} asks to open this page`;
  return item.shell ? `${item.asker} asks to open a shell` : `${item.asker} asks to run this`;
}

function noteOf(item: WaitingFixture): string | null {
  if (item.note !== undefined) return item.note;
  if (item.move) return item.move.outsideSandbox ? 'Runs on your computer, outside the sandbox.' : null;
  if (item.url) return 'Opens in a preview, outside its sandbox.';
  const what = item.shell ? 'Opens a shell on your computer' : 'Runs on your computer';
  return [
    item.sandboxed ? `${what}, outside its sandbox.` : `${what}.`,
    item.shell
      ? 'Open privately and the agent cannot read it.'
      : 'Run privately and the agent learns only whether it succeeded.',
  ].join(' ');
}

function actionsOf(item: WaitingFixture): string[] {
  if (item.move) return ['Skip', 'Run'];
  const verb = item.url || item.shell ? 'Open' : 'Run';
  return ['Decline', ...(item.url ? [] : [`${verb} privately`]), verb];
}

export function WaitingCard({
  item,
  stepper,
  onAnswer,
}: {
  item: WaitingFixture;
  stepper?: ReactNode;
  onAnswer?: (action: string) => void;
}) {
  const actions = actionsOf(item);
  const note = noteOf(item);
  const command = item.url ?? item.command;
  return (
    <DecisionCard
      data-chat-decision
      title={headline(item)}
      actions={stepper || undefined}
    >
      {command && <Command text={command} />}
      {item.message && <div className="text-text-secondary">{item.message}</div>}
      {note && <div className="text-[12px] text-text-tertiary">{note}</div>}
      <div className="flex flex-wrap items-center gap-2">
        {[...actions].reverse().map((action, index) => (
          <button
            key={action}
            type="button"
            className={index === 0 ? 'btn-primary btn-compact' : 'btn-secondary btn-compact'}
            onClick={() => onAnswer?.(action)}
          >
            {action}
          </button>
        ))}
      </div>
    </DecisionCard>
  );
}

/** What a chat is waiting on the user for, one card at a time between its transcript and its composer. */
export function WaitingArea({
  items,
  index = 0,
  onStep,
  onAnswer,
}: {
  items: WaitingFixture[];
  index?: number;
  onStep?: (index: number) => void;
  onAnswer?: (item: WaitingFixture, action: string) => void;
}) {
  const shown = Math.max(0, Math.min(index, items.length - 1));
  const item = items[shown];
  if (!item) return null;
  return (
    <div data-waiting-area className="grid transition-[grid-template-rows,opacity] duration-150 grid-rows-[1fr]">
      <div className="min-h-0 overflow-hidden">
        <div className="mx-4 mb-1.5 max-h-[50vh] overflow-y-auto">
          <WaitingCard
            key={item.id}
            item={item}
            stepper={items.length > 1 && <Stepper at={shown} count={items.length} onStep={onStep} />}
            onAnswer={(action) => onAnswer?.(item, action)}
          />
        </div>
      </div>
    </div>
  );
}
