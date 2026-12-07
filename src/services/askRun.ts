import { startRunner, startShell } from '../components/terminal/terminalActions';
import { terminalInstances } from '../components/terminal/terminalRegistry';
import { homePanelHost } from '../components/chat/homeChatPanels';
import { isHomeChat } from '../stores/homeChatStore';
import { bufferText } from '../components/terminal/terminalText';
import { useTerminalStore } from '../stores/terminalStore';
import type { AskRunEnd, CliAskOp, CliAskResponse } from '../types';
import { ASK_OUTPUT_LINES, NO_PAGER } from '../askOutput';

/** Resolves once the runner's command has finished, or its panel has closed, which ends it. */
function runEnd(ptyId: string, panelId: string): Promise<AskRunEnd> {
  return new Promise((resolve) => {
    let stop = () => {};
    const check = () => {
      const panel = useTerminalStore.getState().displayStates[ptyId]?.panels.find((p) => p.id === panelId);
      if (panel?.kind !== 'runner') {
        stop();
        resolve({ exitCode: null, output: '' });
      } else if (panel.status === 'success' || panel.status === 'error') {
        stop();
        const child = terminalInstances.get(ptyId)?.runnerChildren.get(panelId);
        resolve({
          exitCode: panel.exitCode ?? null,
          output: child && !panel.private ? bufferText(child.xterm, ASK_OUTPUT_LINES) : '',
        });
      }
    };
    stop = useTerminalStore.subscribe(check);
    check();
  });
}

/**
 * Start an ask the user approved in a runner on the card that asked, and
 * report its end once it comes. A shell opens beside the card instead.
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
  const panelId = await startRunner(
    fromPtyId,
    {
      name: ask.scriptName ?? ask.command,
      command: ask.runCommand ?? ask.command,
      env: NO_PAGER,
      private: privately,
    },
    ask.sandbox ?? 'none',
  );
  if (!panelId) return { ok: false, error: 'No card to run it on' };
  void runEnd(fromPtyId, panelId).then((run) => window.api.cliAsks.ended(askId, run));
  return { ok: true, started: 'running' };
}
