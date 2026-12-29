import { hasFullDiskAccess } from '../../fullDiskAccess';
import { answerSquare } from '../../ouid/iconRelay';
import { retireFor, setOwner } from '../../ouid/owner';
import { typedHandle, typedOn } from '../helpers';
import { getApiPort } from '../../apiPort';
import { forwardedCaller, runApi } from '../../api/router';
import { answerRelay } from '../../ouid/linearRelay';
import { adoptLegacyCredential, legacyCredentials } from '../../linear/credentials';
import { issueCommandToken, issueToken } from '../../apiAuth';
import { onPtyExit } from '../../ptyManager';
import { cardStates, forgetCard, setCardState } from '../../ouid/cards';
import {
  addMachine,
  cancelAddMachine,
  cancelMachineUpdate,
  connectMachine,
  installMachine,
  machineList,
  refreshMachineAgents,
  machineLoginCommand,
  machineSshHosts,
  removeMachine,
  retryMachineSandbox,
  setMachineEnabled,
  setMachineOption,
  trustMachine,
} from '../../ouid/machines';
import { linger, startAtBoot } from '../../ouid/hostSetup';
import { registerAgentSocket } from '../../sshAgent';
import { getProjectList } from '../../projectList';
import { getWorktreesRoot } from '../../paths';
import * as os from 'node:os';
import { cancelRestart, isDraining, restartOuid, shutdownOuid, stopForUpdate } from '../../ouid/drain';

let version = '';

export function setOuidVersion(value: string): void {
  version = value;
}

export function registerOuidHandlers(): void {
  typedHandle('ouid:status', () => ({ version, pid: process.pid, apiPort: getApiPort(), draining: isDraining() }));
  typedHandle('ouid:full-disk-access', () => hasFullDiskAccess());
  typedHandle('ouid:owner', (resources) => setOwner(resources));
  typedHandle('ouid:retire', (resources) => retireFor(resources));
  // Answers at once; ouid goes once no chat has a turn running.
  typedHandle('ouid:restart', () => {
    void restartOuid();
  });
  typedHandle('ouid:stop-for-update', () => stopForUpdate());
  typedHandle('card:states', () => cardStates());
  typedHandle('ouid:roots', async () => [
    os.homedir(),
    getWorktreesRoot(),
    ...(await getProjectList()).map((project) => project.path),
  ]);
  typedHandle(
    'ouid:api',
    (call) =>
      new Promise((resolve) => {
        const { query, ...rest } = call;
        void runApi({ ...rest, query: new URLSearchParams(query) }, forwardedCaller(call), (status, data) =>
          resolve({ status, data }),
        );
      }),
  );
  typedHandle('linear:relay-answer', (id, answer) => answerRelay(id, answer));
  typedHandle('project-icon:squared', (id, png) => answerSquare(id, png));
  typedHandle('linear:legacy-keys', () => legacyCredentials());
  typedHandle('linear:adopt-key', (key, apiKey) => adoptLegacyCredential(key, apiKey));
  typedHandle('machines:list', () => machineList());
  typedHandle('machines:refresh-agents', () => refreshMachineAgents());
  typedHandle('machines:set-enabled', setMachineEnabled);
  typedHandle('machines:add', addMachine);
  typedHandle('machines:install', installMachine);
  typedHandle('machines:trust', trustMachine);
  typedHandle('machines:connect', connectMachine);
  typedHandle('machines:login-command', machineLoginCommand);
  typedHandle('machines:set-option', setMachineOption);
  typedHandle('machines:cancel-add', cancelAddMachine);
  typedHandle('machines:remove', removeMachine);
  typedHandle('machines:ssh-hosts', () => machineSshHosts());
  typedHandle('machines:cancel-update', cancelMachineUpdate);
  typedHandle('machines:retry-sandbox', retryMachineSandbox);
  typedHandle('ouid:cancel-restart', () => cancelRestart());
  typedHandle('ouid:linger', linger);
  typedHandle('ouid:start-at-boot', startAtBoot);
  typedHandle('ouid:agent-socket', registerAgentSocket);
  typedOn('card:set-state', (id, state) => setCardState(id, state));
  onPtyExit((ptyId) => forgetCard(ptyId));
  if (process.env.OUIJIT_E2E === '1') {
    typedHandle('e2e:api', () => ({
      url: `http://127.0.0.1:${getApiPort()}`,
      token: issueToken('e2e-driver', 'host'),
    }));
    typedHandle('e2e:token-for', (ptyId, host) => (host ? issueToken(ptyId, 'host') : issueCommandToken(ptyId)));
    typedHandle('ouid:shutdown', () => {
      void shutdownOuid();
    });
  }
}
