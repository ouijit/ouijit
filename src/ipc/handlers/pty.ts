import { typedHandle, typedOn } from '../helpers';
import { spawnPty, reconnectPty, getActiveSessions, writeToPty, resizePty, setPtyLabel } from '../../ptyManager';
import { resolveSandbox } from '../../sandbox/resolve';
import { chatHost } from '../../chat/host';
import { requireTask } from '../../sessions';
import { endSessions } from '../../ouid/sessions';

export function registerPtyHandlers(): void {
  typedHandle('pty:spawn', async ({ sandbox, ...options }) => {
    const spec = await resolveSandbox({
      projectPath: options.projectPath || options.cwd,
      placement: sandbox ?? 'none',
    });
    await requireTask(options.projectPath, options.taskId);
    return await spawnPty(options, spec);
  });

  typedOn('pty:write', (ptyId, data) => writeToPty(ptyId, data));
  typedOn('pty:resize', (ptyId, cols, rows) => resizePty(ptyId, cols, rows));
  typedOn('pty:kill', (ptyId) => void endSessions({ sessionId: ptyId }));
  typedHandle('pty:get-active-sessions', () => getActiveSessions());
  typedHandle('pty:reconnect', (ptyId) => reconnectPty(ptyId));
  typedOn('pty:set-label', (ptyId, label) => {
    setPtyLabel(ptyId, label);
    // A chat keeps its own name, which is what it reopens with.
    chatHost.setLabel(ptyId, label);
  });
}
