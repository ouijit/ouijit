/**
 * Loaded into a shared worker ahead of vitest, which keeps a module's compiled
 * script by its path alone, as its workers never outlive a run. Ours do.
 */

import { registerHooks } from 'node:module';

const BY_PATH = 'if (!script) {';
const BY_CONTENT = 'if (script?.wrappedCode !== wrappedCode) {';
const COMPILED = 'script = new vm.Script(wrappedCode, options);';

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith('/vitest/dist/module-evaluator.js')) return loaded;
    const source = loaded.source.toString();
    if (source.split(BY_PATH).length !== 2 || source.split(COMPILED).length !== 2) {
      throw new Error('vitest compiles modules differently now: scripts/tests/keepable.mjs has to follow');
    }
    return {
      ...loaded,
      source: source
        .replace(BY_PATH, BY_CONTENT)
        .replace(COMPILED, `${COMPILED}\n\t\tscript.wrappedCode = wrappedCode;`),
    };
  },
});
