import { typedHandle, typedOn } from '../helpers';
import { dropHeldMoves } from '../../ouid/heldMoves';
import {
  allSessions,
  endDoneTask,
  endSessions,
  localSessions,
  stopLocalSessions,
  stopSessions,
} from '../../ouid/sessions';
import { keepAwakeStatus } from '../../ouid/power';

export function registerSessionHandlers(): void {
  typedHandle('sessions:local', () => localSessions());
  typedHandle('sessions:summary', () => allSessions());
  typedHandle('sessions:end', (sessionId) => endSessions({ sessionId }));
  typedHandle('sessions:end-task', (projectPath, taskNumber, keep) => endDoneTask(projectPath, taskNumber, keep));
  typedOn('sessions:window-gone', () => dropHeldMoves());
  typedHandle('sessions:stop-local', () => stopLocalSessions());
  typedHandle('sessions:stop-all', (host) => stopSessions(host));
  typedHandle('power:status', () => keepAwakeStatus());
}
