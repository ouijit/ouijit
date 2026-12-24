/** Lints or format-checks the files it is sent, in a worker thread. */
import * as fs from 'node:fs';
import { enableCompileCache } from 'node:module';
import * as path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { CACHE, hashOf, ROOT } from './files.mjs';
import { importsRule } from './imports.mjs';

enableCompileCache(path.join(CACHE, 'compiled'));

const tools = {
  async eslint() {
    const { ESLint } = await import('eslint');
    const imports = new Map();
    const eslint = new ESLint({
      cwd: ROOT,
      overrideConfig: [
        {
          files: ['**/*.{ts,tsx}'],
          plugins: { check: { rules: { imports: importsRule((file, names) => imports.set(file, names)) } } },
          rules: { 'check/imports': 'error' },
        },
      ],
    });
    return async (file, full, text) => {
      const [result] = await eslint.lintText(text, { filePath: full, warnIgnored: false });
      const messages = (result?.messages ?? []).map(
        ({ line = 0, column = 0, severity, message, ruleId }) =>
          `${file}:${line}:${column}  ${severity === 2 ? 'error' : 'warning'}  ${message}  ${ruleId ?? ''}`,
      );
      return { messages, failed: (result?.errorCount ?? 0) > 0, imports: imports.get(full) ?? [] };
    };
  },
  async prettier() {
    const prettier = await import('prettier');
    const ignorePath = [path.join(ROOT, '.gitignore'), path.join(ROOT, '.prettierignore')];
    return async (file, full, text) => {
      const { ignored, inferredParser } = await prettier.getFileInfo(full, { ignorePath });
      if (ignored || !inferredParser) return { messages: [], failed: false };
      const options = { ...(await prettier.resolveConfig(full, { editorconfig: true })), filepath: full };
      try {
        if (await prettier.check(text, options)) return { messages: [], failed: false };
        return { messages: [`${file}  is not formatted`], failed: true };
      } catch (error) {
        return { messages: [`${file}  ${error.message}`], failed: true };
      }
    };
  },
};

const check = tools[workerData]();
parentPort.on('message', async (files) => {
  try {
    const run = await check;
    const results = [];
    for (const file of files) {
      const full = path.join(ROOT, file);
      const content = fs.readFileSync(full);
      // Under the hash of what was read, which a write since the scan may have changed.
      results.push([file, { hash: hashOf(content), ...(await run(file, full, content.toString())) }]);
    }
    parentPort.postMessage({ results });
  } catch (error) {
    parentPort.postMessage({ error: String(error?.stack ?? error) });
  }
});
