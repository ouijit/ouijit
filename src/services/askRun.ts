import { runnerPanelHandlers, spawnRunnerPty, startShell } from '../components/terminal/terminalActions';
import { endRunner, terminalInstances } from '../components/terminal/terminalRegistry';
import { oscReader } from '../components/terminal/osc133';
import { homePanelHost } from '../components/chat/homeChatPanels';
import { isHomeChat } from '../stores/homeChatStore';
import { bufferText } from '../components/terminal/terminalText';
import type { AskRunChild, RegisteredTerminal } from '../components/terminal/terminalTypes';
import type { CliAskOp, CliAskResponse } from '../types';
import { ASK_OUTPUT_LINES, NO_PAGER } from '../askOutput';
import { askName } from '../askLine';

function syncAskRuns(instance: RegisteredTerminal): void {
  instance.pushDisplayState({
    askRuns: [...instance.askRuns.values()].map(
      ({ runner: _runner, panel: _panel, sandbox: _sandbox, ...view }) => view,
    ),
  });
}

/**
 * Start an ask the user approved beside the card that asked, in no panel, and
 * report its end once it comes. A shell opens in a tab instead.
 */
export async function runApprovedAsk({
  askId,
  fromPtyId,
  ask,
  privately,
}: Omit<CliAskOp, 'requestId'>): Promise<CliAskResponse> {
  // One of Chat's conversations runs it beside itself, in its own folder.
  if (isHomeChat(fromPtyId)) await homePanelHost(fromPtyId);
  if (ask.shell) {
    const shell = await startShell(fromPtyId, ask.sandbox ?? 'none', { private: privately, askedBy: fromPtyId });
    return shell ? { ok: true, started: 'opened' } : { ok: false, error: 'No card to open a shell on' };
  }
  const instance = terminalInstances.get(fromPtyId);
  if (!instance) return { ok: false, error: 'No card to run it on' };

  const run: Omit<AskRunChild, 'runner'> = {
    askId,
    name: askName(ask),
    command: ask.runCommand ?? ask.command,
    private: privately,
    sandbox: ask.sandbox ?? 'none',
    startedAt: Date.now(),
    status: 'running',
  };
  let child: AskRunChild | null = null;
  // The first command to end is the ask's. Outside a tab nothing more runs there, so its shell goes.
  const end = (exitCode: number | null, reading: 'now' | 'once-written') => {
    const ending = child;
    if (!ending?.runner || ending.status !== 'running') return;
    const runner = ending.runner;
    ending.status = exitCode === 0 ? 'success' : 'error';
    if (exitCode != null) ending.exitCode = exitCode;
    ending.endedAt = Date.now();
    const finish = () => {
      const output = bufferText(runner.xterm, ASK_OUTPUT_LINES);
      void window.api.cliAsks.ended(askId, {
        exitCode,
        output: privately ? '' : output,
        ...(ending.stopped && { stopped: true }),
      });
      if (ending.panelId) instance.askRuns.delete(askId);
      else {
        ending.output = output;
        ending.runner = null;
        if (reading === 'once-written') endRunner(runner);
      }
      syncAskRuns(instance);
    };
    if (reading === 'now') finish();
    else runner.xterm.write('', finish);
  };
  const readOsc = oscReader();
  const runner = await spawnRunnerPty(
    instance,
    { name: run.name, command: run.command, hookType: 'script', sandbox: run.sandbox, env: NO_PAGER, askId },
    {
      onData: (data) => {
        const codes = readOsc(data).exitCodes;
        if (codes.length > 0) end(codes[codes.length - 1], 'once-written');
        child?.panel?.onData(data);
      },
      onExit: (exitCode, killed) => {
        end(exitCode, 'once-written');
        child?.panel?.onExit(exitCode, killed);
      },
      onDispose: () => end(null, 'now'),
    },
  );
  if (!runner) return { ok: false, error: 'The run did not start' };
  child = { ...run, runner };
  instance.askRuns.set(askId, child);
  syncAskRuns(instance);
  setTimeout(() => openAskRunInTab(fromPtyId, askId, false), ASK_TAB_AFTER_MS);
  return { ok: true, started: 'running' };
}

export function askRunTerminal(ptyId: string, askId: string): RegisteredTerminal | null {
  return terminalInstances.get(ptyId)?.askRuns.get(askId)?.runner ?? null;
}

/** Moves a running ask into a runner tab on its card, the same PTY, still reporting its end. The tab's id, or null. */
export function openAskRunInTab(ptyId: string, askId: string, activate = true): string | null {
  const instance = terminalInstances.get(ptyId);
  const child = instance?.askRuns.get(askId);
  if (!instance || !child?.runner || child.status !== 'running' || child.panelId) return null;
  const panelId = instance.addRunnerPanel(
    {
      name: child.name,
      command: child.command,
      sandbox: child.sandbox,
      env: NO_PAGER,
      private: child.private,
      askId,
    },
    activate,
  );
  instance.updatePanel(panelId, { status: child.status, exitCode: child.exitCode });
  instance.setRunnerChild(panelId, child.runner);
  child.panel = runnerPanelHandlers(instance, panelId);
  child.panelId = panelId;
  syncAskRuns(instance);
  return panelId;
}

export const STOP_GRACE_MS = 2000;
export const ASK_TAB_AFTER_MS = 5000;

/** Interrupts a running ask as Ctrl-C would, and ends its PTY if that does not; its record hears either way. */
export function stopAskRun(ptyId: string, askId: string): void {
  const child = terminalInstances.get(ptyId)?.askRuns.get(askId);
  const runner = child?.runner;
  if (!child || !runner) return;
  child.stopped = true;
  window.api.pty.write(runner.ptyId, '\x03');
  setTimeout(() => {
    if (terminalInstances.get(ptyId)?.askRuns.get(askId)?.status === 'running') {
      void window.api.sessions.end(runner.ptyId).catch(() => {});
    }
  }, STOP_GRACE_MS);
}

export function dismissAskRun(ptyId: string, askId: string): void {
  const instance = terminalInstances.get(ptyId);
  const child = instance?.askRuns.get(askId);
  if (!instance || !child || child.status === 'running') return;
  instance.askRuns.delete(askId);
  syncAskRuns(instance);
}
