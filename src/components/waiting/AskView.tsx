import { useEffect, useState } from 'react';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { useTerminalStore, type AskRunView } from '../../stores/terminalStore';
import { useIsHomeChat } from '../../stores/homeChatStore';
import { terminalInstances } from '../terminal/terminalRegistry';
import { bufferText } from '../terminal/terminalText';
import { askRunTerminal, dismissAskRun, openAskRunInTab, stopAskRun } from '../../services/askRun';
import { DecisionCard, OutputBlock, SettledLine } from '../chat/ChatRequest';
import { formatSpan, useNow } from '../chat/elapsed';
import { ReviewDialog, useAsker } from './WaitingDialog';
import { askHeadline, moveTitle, useTaskName, useWaitingNote, waitingActions } from './waitingCopy';
import type { AskNode } from '../../chat/model';

const TAIL_LINES = 5;
/** SIGINT, SIGKILL and SIGTERM, as a shell reports a command they ended. */
const STOPPED_BY_SIGNAL = new Set([130, 137, 143]);
export const STRIP_SUCCESS_MS = 3000;

function Command({ text }: { text: string }) {
  return (
    <pre className="m-0 px-2.5 py-2 rounded-[8px] bg-ink/[0.05] font-mono text-[12px] leading-[18px] text-text-primary whitespace-pre-wrap break-all">
      {text}
    </pre>
  );
}

export function WaitingCard({ item, at }: { item: Waiting; at: string }) {
  const asker = useAsker(item.from);
  const ownHome = useIsHomeChat(item.from) && item.from === at;
  const taskName = useTaskName(item);
  const { note, risks } = useWaitingNote(item);
  const [reviewing, setReviewing] = useState(false);
  const actions = waitingActions(item);
  const title =
    item.kind === 'move' ? moveTitle(item, taskName) : `${ownHome ? 'Chat' : asker.name} ${askHeadline(item.ask)}`;
  return (
    <DecisionCard
      data-chat-decision
      title={title}
      actions={
        <>
          {actions.map((action, index) => (
            <button
              key={action.key}
              type="button"
              className={index === actions.length - 1 ? 'btn-primary btn-compact' : 'btn-secondary btn-compact'}
              onClick={action.act}
            >
              {action.label}
            </button>
          ))}
        </>
      }
    >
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
      {item.kind === 'ask' && item.ask.file && (
        <button
          type="button"
          className="self-start text-[12px] text-text-tertiary hover:text-text-primary transition-colors duration-100"
          onClick={() => setReviewing(true)}
        >
          Review script
        </button>
      )}
      {reviewing && <ReviewDialog item={item} onClose={() => setReviewing(false)} />}
    </DecisionCard>
  );
}

function useTail(from: string, askId: string): string {
  const [tail, setTail] = useState('');
  useEffect(() => {
    const runner = askRunTerminal(from, askId);
    if (!runner) return;
    const read = () => setTail(bufferText(runner.xterm, TAIL_LINES));
    read();
    const listening = runner.xterm.onWriteParsed(read);
    return () => listening.dispose();
  }, [from, askId]);
  return tail;
}

function Spinner() {
  return (
    <span role="img" aria-label="Running" className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
      <span
        className="w-2.5 h-2.5 rounded-full border-[1.5px] border-ink/25 border-t-ink/70"
        style={{ animation: 'loading-dot-spin 0.8s linear infinite' }}
      />
    </span>
  );
}

function Dot({ tone }: { tone: 'ok' | 'error' }) {
  return (
    <span
      aria-hidden="true"
      className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone === 'ok' ? 'bg-success' : 'bg-error'}`}
    />
  );
}

function Running({ from, run }: { from: string; run: AskRunView }) {
  const now = useNow();
  const tail = useTail(from, run.askId);
  const span = formatSpan(now - run.startedAt);
  return (
    <DecisionCard
      data-ask-run={run.askId}
      mark={<Spinner />}
      title={`Running ${run.name}`}
      actions={
        <>
          {span && <span className="text-[12px] text-text-tertiary tabular-nums">{span}</span>}
          <button type="button" className="btn-secondary btn-compact" onClick={() => openAskRunInTab(from, run.askId)}>
            Open in tab
          </button>
          <button type="button" className="btn-secondary btn-compact" onClick={() => stopAskRun(from, run.askId)}>
            Stop
          </button>
        </>
      }
    >
      {tail && <OutputBlock text={tail} className="max-h-none" />}
    </DecisionCard>
  );
}

function showTab(from: string, run: AskRunView): void {
  if (run.panelId) terminalInstances.get(from)?.activatePanel(run.panelId);
}

function InTab({ from, run, onCard }: { from: string; run: AskRunView; onCard: boolean }) {
  if (!onCard)
    return <SettledLine summary={`Ran ${run.name}`} label="Opened in a tab" onSelect={() => showTab(from, run)} />;
  return (
    <DecisionCard
      data-ask-run={run.askId}
      mark={<Spinner />}
      title={`${run.name} is still running, in a tab`}
      actions={
        <button type="button" className="btn-secondary btn-compact" onClick={() => showTab(from, run)}>
          Show
        </button>
      }
    />
  );
}

interface Outcome {
  summary: string;
  label: string;
  tone?: 'ok' | 'error';
}

type Ended = Pick<AskNode, 'command' | 'shell' | 'url' | 'state' | 'private' | 'exitCode' | 'startedAt' | 'endedAt'>;

export function outcomeOf(ask: Ended): Outcome {
  const ran = `Ran ${ask.command}`;
  switch (ask.state) {
    case 'declined':
      return { summary: ask.url ?? ask.command, label: 'Declined' };
    case 'opened':
      return {
        summary: ask.shell ? 'Opened a shell' : `Opened ${ask.url ?? ask.command}`,
        label: 'Opened in a tab',
      };
    case 'pending':
      return { summary: ask.url ?? ask.command, label: 'Not answered' };
    case 'running':
      return { summary: ran, label: 'Did not finish' };
    case 'exited': {
      const code = ask.exitCode;
      if (code == null) return { summary: ran, label: 'Stopped', tone: 'error' };
      if (STOPPED_BY_SIGNAL.has(code)) return { summary: ran, label: `Stopped · exit ${code}`, tone: 'error' };
      if (code !== 0) return { summary: ran, label: `Failed · exit ${code}`, tone: 'error' };
      if (ask.private) return { summary: ran, label: `Privately · exit ${code}` };
      const span = ask.startedAt && ask.endedAt ? formatSpan(ask.endedAt - ask.startedAt) : '';
      return { summary: ran, label: span ? `exit 0 · ${span}` : 'exit 0', tone: 'ok' };
    }
  }
}

function endedOf(run: AskRunView): Ended {
  return {
    command: run.name,
    state: 'exited',
    private: run.private,
    exitCode: run.exitCode ?? null,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  };
}

function EndedOnCard({ from, run }: { from: string; run: AskRunView }) {
  const failed = run.status === 'error';
  const [open, setOpen] = useState(failed);
  const outcome = outcomeOf(endedOf(run));
  return (
    <DecisionCard
      data-ask-run={run.askId}
      mark={<Dot tone={failed ? 'error' : 'ok'} />}
      title={outcome.summary}
      actions={
        <>
          <span className={`text-[12px] ${failed ? 'text-error' : 'text-success'}`}>{outcome.label}</span>
          {run.output && (
            <button type="button" className="btn-secondary btn-compact" onClick={() => setOpen(!open)}>
              {open ? 'Hide output' : 'Show output'}
            </button>
          )}
          <button type="button" className="btn-secondary btn-compact" onClick={() => dismissAskRun(from, run.askId)}>
            Close
          </button>
        </>
      }
    >
      {open && run.output && <OutputBlock text={run.output} />}
    </DecisionCard>
  );
}

export type AskShown =
  { kind: 'waiting'; item: Waiting } | { kind: 'run'; from: string; run: AskRunView } | { kind: 'node'; node: AskNode };

export function AskView({ shown, at, onCard = false }: { shown: AskShown; at: string; onCard?: boolean }) {
  if (shown.kind === 'waiting') return <WaitingCard item={shown.item} at={at} />;
  if (shown.kind === 'node') {
    const { node } = shown;
    const outcome = outcomeOf(node);
    return <SettledLine summary={outcome.summary} label={outcome.label} tone={outcome.tone} output={node.output} />;
  }
  const { from, run } = shown;
  if (run.panelId) return <InTab from={from} run={run} onCard={onCard} />;
  if (run.status === 'running') return <Running from={from} run={run} />;
  if (onCard) return <EndedOnCard from={from} run={run} />;
  const outcome = outcomeOf(endedOf(run));
  return (
    <SettledLine
      summary={outcome.summary}
      label={outcome.label}
      tone={outcome.tone}
      output={run.private ? undefined : run.output}
    />
  );
}

export function AskNodeView({ node, cardId }: { node: AskNode; cardId: string }) {
  const item = useWaitingStore((s) => s.items.find((i) => i.kind === 'ask' && i.ask.askId === node.askId));
  const run = useTerminalStore((s) => s.displayStates[cardId]?.askRuns.find((r) => r.askId === node.askId));
  if (node.state === 'pending' && item) return <AskView shown={{ kind: 'waiting', item }} at={cardId} />;
  if (node.state === 'running' && run) return <AskView shown={{ kind: 'run', from: cardId, run }} at={cardId} />;
  return <AskView shown={{ kind: 'node', node }} at={cardId} />;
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
    <div className="absolute left-3 right-3 bottom-3 z-10 flex flex-col gap-2 shadow-lg rounded-[14px]">
      {runs.map((run) => (
        <AskView key={run.askId} shown={{ kind: 'run', from: ptyId, run }} at={ptyId} onCard />
      ))}
    </div>
  );
}
