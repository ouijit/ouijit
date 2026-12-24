import { typedHandle } from '../helpers';
import { allSessions, localSessions, stopLocalSessions, stopSessions } from '../../ouid/sessions';
import { keepAwakeStatus } from '../../ouid/power';

export function registerSessionHandlers(): void {
  typedHandle('sessions:local', () => localSessions());
  typedHandle('sessions:summary', () => allSessions());
  typedHandle('sessions:stop-local', () => stopLocalSessions());
  typedHandle('sessions:stop-all', (host) => stopSessions(host));
  typedHandle('power:status', () => keepAwakeStatus());
}
