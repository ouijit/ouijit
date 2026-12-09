import { typedHandle, typedOn } from '../helpers';
import { getApiPort } from '../../apiPort';
import { issueCommandToken, issueToken } from '../../apiAuth';
import { onPtyExit } from '../../ptyManager';
import { cardStates, forgetCard, setCardState } from '../../ouid/cards';
import { machineList, MACHINES_KEY, syncMachines } from '../../ouid/machines';
import { getProjectList } from '../../projectList';
import { getWorktreesRoot } from '../../paths';
import { getGlobalSetting, setGlobalSetting } from '../../db';
import * as os from 'node:os';
import { isDraining, restartOuid, shutdownOuid } from '../../ouid/drain';

let version = '';

export function setOuidVersion(value: string): void {
  version = value;
}

export function registerOuidHandlers(): void {
  typedHandle('ouid:status', () => ({ version, pid: process.pid, apiPort: getApiPort(), draining: isDraining() }));
  // Answers at once; ouid goes once no chat has a turn running.
  typedHandle('ouid:restart', () => {
    void restartOuid();
  });
  typedHandle('card:states', () => cardStates());
  typedHandle('ouid:roots', async () => [
    os.homedir(),
    getWorktreesRoot(),
    ...(await getProjectList()).map((project) => project.path),
  ]);
  typedHandle('machines:list', () => machineList());
  typedHandle('machines:set-enabled', async (host, enabled) => {
    const current = JSON.parse((await getGlobalSetting(MACHINES_KEY)) || '[]') as string[];
    const next = enabled ? [...new Set([...current, host])] : current.filter((name) => name !== host);
    await setGlobalSetting(MACHINES_KEY, JSON.stringify(next));
    await syncMachines();
    return machineList();
  });
  typedOn('card:set-state', (id, state) => setCardState(id, state));
  onPtyExit((ptyId) => forgetCard(ptyId));
  if (process.env.OUIJIT_E2E === '1') {
    typedHandle('e2e:api', () => ({
      url: `http://127.0.0.1:${getApiPort()}`,
      token: issueToken('e2e-driver', 'host'),
    }));
    typedHandle('e2e:token-for', (ptyId) => issueCommandToken(ptyId));
    typedHandle('ouid:shutdown', () => {
      void shutdownOuid();
    });
  }
}
