import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { useTerminalStore, type AskRunView } from '../../stores/terminalStore';
import { useIsHomeChat } from '../../stores/homeChatStore';
import { terminalInstances } from '../terminal/terminalRegistry';
import { bufferText } from '../terminal/terminalText';
import { askRunTerminal, dismissAskRun, stopAskRun } from '../../services/askRun';
import { CommandBlock, DecisionCard, OutputBlock, SettledLine } from '../chat/ChatRequest';
import { formatSpan, useNow } from '../chat/elapsed';
import { ReviewDialog, useAsker } from './WaitingDialog';
import { askHeadline, moveTitle, useTaskName, useWaitingNote, waitingActions } from './waitingCopy';
import { askLineText, askPhase, endedPhase, type AskPhase } from '../../askLine';
import { ASK_OUTPUT_LINES } from '../../askOutput';
import type { AskNode } from '../../chat/model';
import { PRODUCT_NAME } from '../../appIdentity';

export const STRIP_SUCCESS_MS = 3000;
/** Shorter than this, a run never reads as Running: its line goes from asked to ended in one change. */
export const SHOW_RUNNING_AFTER_MS = 400;

function Command({ text }: { text: string }) {
  return (
    <pre className="m-0 px-2.5 py-2 rounded-[8px] bg-ink/[0.05] font-mono text-[12px] leading-[18px] text-text-primary whitespace-pre-wrap break-all">
      {text}
    </pre>
  );
}

export function WaitingCard({
  item,
  at,
  onAnswer,
  stepper,
}: {
  item: Waiting;
  at: string;
  onAnswer?: () => void;
  stepper?: ReactNode;
}) {
  const asker = useAsker(item.from);
  const ownHome = useIsHomeChat(item.from) && item.from === at;
  const taskName = useTaskName(item);
  const { note, risks } = useWaitingNote(item);
  const [reviewing, setReviewing] = useState(false);
  const actions = waitingActions(item);
  const title =
    item.kind === 'move' ? moveTitle(item, taskName) : `${ownHome ? 'Chat' : asker.name} ${askHeadline(item.ask)}`;
  return (
    <DecisionCard data-chat-decision title={title} actions={stepper || undefined}>
      {(item.kind === 'ask' || item.command) && (
        <Command text={item.kind === 'ask' ? (item.ask.url ?? item.ask.command) : item.command} />
      )}
      {(item.kind === 'ask' ? item.ask.message : item.message) && (
        <div className="text-text-secondary">{item.kind === 'ask' ? item.ask.message : item.message}</div>
      )}
      {(note || risks.length > 0) && (
        <div className="text-[12px] text-text-tertiary">
          {note}
          {risks.length > 0 && <span className="text-error"> {risks.join('. ')}.</span>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {[...actions].reverse().map((action, index) => (
          <button
            key={action.key}
            type="button"
            className={index === 0 ? 'btn-primary btn-compact' : 'btn-secondary btn-compact'}
            onClick={() => {
              onAnswer?.();
              action.act();
            }}
          >
            {action.label}
          </button>
        ))}
        {item.kind === 'ask' && item.ask.file && (
          <button
            type="button"
            className="ml-auto text-[12px] text-text-tertiary hover:text-text-primary transition-colors duration-100"
            onClick={() => setReviewing(true)}
          >
            Review script
          </button>
        )}
      </div>
      {reviewing && <ReviewDialog item={item} onClose={() => setReviewing(false)} />}
    </DecisionCard>
  );
}

function useLiveOutput(from: string, askId: string): string {
  const [output, setOutput] = useState('');
  useEffect(() => {
    const runner = askRunTerminal(from, askId);
    if (!runner) return;
    const read = () => setOutput(bufferText(runner.xterm, ASK_OUTPUT_LINES));
    read();
    const listening = runner.xterm.onWriteParsed(read);
    return () => listening.dispose();
  }, [from, askId]);
  return output;
}

function LiveOutput({ from, askId }: { from: string; askId: string }) {
  const output = useLiveOutput(from, askId);
  const ref = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [output]);
  return (
    <pre
      ref={ref}
      className="font-mono text-[12px] leading-[1.45] text-text-secondary whitespace-pre-wrap break-words h-40 overflow-y-auto rounded-[8px] bg-ink/[0.04] px-3 py-2"
    >
      {output}
    </pre>
  );
}

const STAGE: Record<AskPhase, number> = {
  pending: 0,
  unanswered: 0,
  running: 1,
  'in-tab': 1,
  declined: 2,
  opened: 2,
  unfinished: 2,
  ran: 2,
  failed: 2,
  stopped: 2,
};

/** Since this window opened: a pending or running ask from before then was left behind by a restart. */
function sinceOpened(at: number | undefined): boolean {
  return at != null && at >= performance.timeOrigin;
}

function phaseOf(node: AskNode | undefined, run: AskRunView | undefined, waiting: boolean): AskPhase {
  if (node && node.state !== 'pending' && node.state !== 'running')
    return askPhase(node.state, node.exitCode, true, node.stopped);
  if (run) return run.status !== 'running' ? endedPhase(run.exitCode, run.stopped) : run.panelId ? 'in-tab' : 'running';
  if (!node) return 'pending';
  // Answered here, a run not yet started reads as still asked until it has.
  if (node.state === 'pending') return waiting || sinceOpened(node.createdAt) ? 'pending' : 'unanswered';
  return sinceOpened(node.startedAt) ? 'pending' : 'unfinished';
}

/** A run shows as running only once it has lasted long enough to read so; true until then. */
function useTooSoon(run: AskRunView | undefined): boolean {
  const due = run?.status === 'running' ? run.startedAt + SHOW_RUNNING_AFTER_MS : 0;
  const [, wake] = useState(0);
  useEffect(() => {
    const left = due - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => wake((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [due]);
  return due > Date.now();
}

const asideButton = 'shrink-0 text-[12px] text-text-tertiary hover:text-text-primary transition-colors duration-100';

/**
 * An ask as one line, the same element from asked to ended: only its words and
 * what sits beside them change, and it never goes back to a state it has left.
 */
export function AskLine({
  from,
  node,
  run,
  waiting = false,
  onClose,
}: {
  /** The card that asked, which it runs beside. */
  from: string;
  node?: AskNode;
  run?: AskRunView;
  waiting?: boolean;
  onClose?: () => void;
}) {
  const live = phaseOf(node, run, waiting);
  const tooSoon = useTooSoon(run);
  const reached = useRef<AskPhase | null>(null);
  let phase: AskPhase = live === 'running' && tooSoon ? 'pending' : live;
  if (reached.current && STAGE[phase] < STAGE[reached.current]) phase = reached.current;
  reached.current = phase;

  const [open, setOpen] = useState(false);
  const before = useRef(phase);
  useEffect(() => {
    if (phase === 'failed' && before.current !== 'failed') setOpen(true);
    before.current = phase;
  }, [phase]);

  const now = useNow(phase === 'running');
  const subject = { command: node ? (node.name ?? node.command) : run!.name, url: node?.url, shell: node?.shell };
  const askId = node?.askId ?? run!.askId;
  const ended = node && STAGE[askPhase(node.state, node.exitCode, true, node.stopped)] === 2 ? node : run;
  const span = ended?.startedAt && ended.endedAt ? formatSpan(ended.endedAt - ended.startedAt) : '';
  const startedAt = run?.startedAt ?? node?.startedAt ?? now;

  let label: string | null = null;
  let aside: ReactNode = null;
  let expanded: ReactNode;
  switch (phase) {
    case 'pending':
      label = waiting ? 'Waiting on you' : null;
      if (node && !node.url && !node.shell) expanded = <CommandBlock command={node.command} />;
      break;
    case 'unanswered':
      label = 'Not answered';
      if (node && !node.url && !node.shell) expanded = <CommandBlock command={node.command} />;
      break;
    case 'unfinished':
      label = `${PRODUCT_NAME} closed`;
      break;
    case 'running':
      label = formatSpan(now - startedAt) || null;
      aside = (
        <>
          {label && <Dot />}
          <StopButton from={from} askId={askId} />
        </>
      );
      expanded = <LiveOutput from={from} askId={askId} />;
      break;
    case 'in-tab':
      aside = (
        <>
          <button
            type="button"
            className={asideButton}
            onClick={() => run?.panelId && terminalInstances.get(from)?.activatePanel(run.panelId)}
          >
            Show
          </button>
          <Dot />
          <StopButton from={from} askId={askId} />
        </>
      );
      break;
    case 'ran':
    case 'failed':
    case 'stopped': {
      label = span || null;
      const output = (node?.state === 'exited' && node.output) || run?.output;
      const exitCode = node?.state === 'exited' ? node.exitCode : run?.exitCode;
      const privately = node?.private ?? run?.private;
      const notes = [exitCode != null && `exit ${exitCode}`, privately && 'Output stayed yours'].filter(Boolean);
      expanded = (
        <div className="flex flex-col gap-1.5">
          {output && <OutputBlock text={output} />}
          {notes.length > 0 && <div className="text-[12px] text-text-tertiary">{notes.join(' · ')}</div>}
        </div>
      );
      if (onClose)
        aside = (
          <button type="button" className={asideButton} onClick={onClose}>
            Close
          </button>
        );
      break;
    }
  }

  return (
    <SettledLine
      summary={askLineText(phase, subject)}
      label={label}
      tone={phase === 'failed' ? 'error' : undefined}
      aside={aside && <span className="shrink-0 flex items-center gap-1.5">{aside}</span>}
      open={open}
      onOpenChange={setOpen}
    >
      {expanded}
    </SettledLine>
  );
}

function Dot() {
  return <span className="text-[12px] text-text-tertiary">·</span>;
}

function StopButton({ from, askId }: { from: string; askId: string }) {
  return (
    <button type="button" className={asideButton} onClick={() => stopAskRun(from, askId)}>
      Stop
    </button>
  );
}

export function AskNodeView({ node, cardId }: { node: AskNode; cardId: string }) {
  const waiting = useWaitingStore((s) => s.items.some((i) => i.kind === 'ask' && i.ask.askId === node.askId));
  const run = useTerminalStore((s) => s.displayStates[cardId]?.askRuns.find((r) => r.askId === node.askId));
  return <AskLine from={cardId} node={node} run={run} waiting={waiting} />;
}

export function AskRunStrip({ ptyId }: { ptyId: string }) {
  const runs = useTerminalStore((s) => s.displayStates[ptyId]?.askRuns);
  const succeeded = runs?.filter((run) => run.status === 'success' && !run.panelId).map((run) => run.askId) ?? [];
  const key = succeeded.join('\n');
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => {
      for (const askId of key.split('\n')) dismissAskRun(ptyId, askId);
    }, STRIP_SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [ptyId, key]);
  if (!runs?.length) return null;
  return (
    <div className="absolute left-3 right-3 bottom-3 z-10 flex flex-col gap-1 px-3 py-1.5 glass-bevel border border-bezel-panel rounded-[14px] bg-terminal-bg shadow-lg">
      {runs.map((run) => (
        <AskLine key={run.askId} from={ptyId} run={run} onClose={() => dismissAskRun(ptyId, run.askId)} />
      ))}
    </div>
  );
}
