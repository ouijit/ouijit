import { guardRun } from './holderLeaks';

export default function setup(): () => Promise<void> {
  return guardRun('vitest-').teardown;
}
