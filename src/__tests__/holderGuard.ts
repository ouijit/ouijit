import { guardRun } from './holderLeaks';

export default function setup(): () => Promise<void> {
  return guardRun('ouijit-vitest-run-').teardown;
}
