import { guardHolders } from './holderLeaks';

export default function setup(): () => Promise<void> {
  return guardHolders('ouijit-vitest-run-').teardown;
}
