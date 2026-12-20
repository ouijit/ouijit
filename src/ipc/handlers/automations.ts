import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { typedHandle, typedPush } from '../helpers';
import { automationsShared, getAutomationsRoot } from '../../paths';
import * as api from '../../automations/api';
import { installAutomationEvents, hookFailed, stopAutomationEvents } from '../../automations/events';
import { setEndpointPort, startEndpoints, stopEndpoints, syncEndpoints } from '../../automations/endpoint';
import { listDefinitions } from '../../automations/folder';
import { keptRestarting, keptStatus, stopAllKept, syncKept } from '../../automations/keepRunning';
import { failInterrupted, pruneTranscripts, resumePending, startRunner } from '../../automations/runner';
import { startScheduler, stopScheduler } from '../../automations/scheduler';
import {
  deleteAutomation,
  deliveriesOf,
  listAutomations,
  onAutomationsChanged,
  openRun,
  provideLive,
  requireDefinition,
  restoreNotes,
  rotateSecret,
  runsOf,
  seeAutomation,
  setNotes,
  viewOf,
} from '../../automations/service';

/** An automation's folder names it; another machine's arrives here as its path there. */
const idOf = (folder: string) => path.basename(folder);

const DEFAULT_PORT = 7591;
const HOUR_MS = 60 * 60_000;
let pruning: NodeJS.Timeout | null = null;

/** A build with its own data folder takes its own port, so the installed build's calls never reach it. */
function endpointPort(): number {
  if (automationsShared()) return DEFAULT_PORT;
  return (
    DEFAULT_PORT + 1 + (parseInt(createHash('sha256').update(getAutomationsRoot()).digest('hex').slice(0, 4), 16) % 400)
  );
}

export function registerAutomationHandlers(): void {
  provideLive({ restarting: keptRestarting, kept: keptStatus });
  setEndpointPort(endpointPort());
  startRunner();
  failInterrupted();
  startEndpoints();
  syncKept();
  startScheduler();
  installAutomationEvents();
  resumePending(listDefinitions().map((def) => def.id));
  pruneTranscripts();
  pruning = setInterval(() => pruneTranscripts(), HOUR_MS);
  pruning.unref?.();
  onAutomationsChanged(() => {
    syncKept();
    syncEndpoints();
    startScheduler();
    typedPush('automations:changed');
  });

  typedHandle('automations:list', () => listAutomations());
  typedHandle('automations:get', (folder) => viewOf(requireDefinition(idOf(folder))));
  typedHandle('automations:runs', (folder, limit) => runsOf(idOf(folder), limit));
  typedHandle('automations:deliveries', (folder, limit) => deliveriesOf(idOf(folder), limit));
  typedHandle('automations:open-run', (folder, runId) => openRun(idOf(folder), runId));
  typedHandle('automations:seen', (folder) => {
    seeAutomation(idOf(folder));
  });
  typedHandle('automations:create', (body) => api.create(body));
  typedHandle('automations:edit', (folder, body) => api.edit(idOf(folder), body));
  typedHandle('automations:confirm', (folder) => api.confirm(idOf(folder), {}));
  typedHandle('automations:pause', (folder) => api.pause(idOf(folder)));
  typedHandle('automations:resume', (folder) => api.resume(idOf(folder)));
  typedHandle('automations:run', (folder) => api.runNow(idOf(folder)));
  typedHandle('automations:delete', async (folder) => {
    await deleteAutomation(idOf(folder));
  });
  typedHandle('automations:rotate-secret', (folder) => rotateSecret(idOf(folder)));
  typedHandle('automations:set-notes', (folder, notes) => {
    setNotes(idOf(folder), notes);
  });
  typedHandle('automations:restore-notes', (folder, runId) => {
    restoreNotes(idOf(folder), runId);
  });
  typedHandle('automations:hook-failed', (projectPath, taskNumber, hook, label, exitCode) =>
    hookFailed({ projectPath, taskNumber, hook, label, exitCode }),
  );
}

export async function cleanupAutomations(): Promise<void> {
  if (pruning) clearInterval(pruning);
  stopScheduler();
  stopAutomationEvents();
  stopAllKept();
  await stopEndpoints();
}
