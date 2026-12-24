import { typedHandle } from '../helpers';
import { renew, unwatch, watch } from '../../orchestration/service';
import { taskGit } from '../../orchestration/taskGit';

export function registerOrchestrationHandlers(): void {
  typedHandle('orchestration:watch', (lease, own) => watch(lease, own));
  typedHandle('orchestration:renew', (lease) => renew(lease));
  typedHandle('orchestration:unwatch', (lease) => unwatch(lease));
  typedHandle('orchestration:task-git', (projectPath, taskNumber) => taskGit(projectPath, taskNumber));
}
