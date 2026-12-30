import { typedHandle } from '../helpers';
import { allSessions, endSessions, localSessions, stopLocalSessions, stopSessions } from '../../ouid/sessions';
import { keepAwakeStatus } from '../../ouid/power';

export function registerSessionHandlers(): void {
  typedHandle('sessions:local', () => localSessions());
  typedHandle('sessions:summary', () => allSessions());
  typedHandle('sessions:end', (sessionId) => endSessions({ sessionId }));
  typedHandle('sessions:end-task', (projectPath, taskNumber, keep) => endSessions({ projectPath, taskNumber }, keep));
  typedHandle('sessions:stop-local', () => stopLocalSessions());
  typedHandle('sessions:stop-all', (host) => stopSessions(host));
  typedHandle('power:status', () => keepAwakeStatus());
}
