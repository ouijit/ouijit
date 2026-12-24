import { expect, test } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { _resetCacheForTesting } from '../../db';
import { invoke } from '../../ipc/helpers';
import { registerSettingsHandlers } from '../../ipc/handlers/settings';

const SRC = path.resolve(__dirname, '../..');
const CALL =
  /(?<!function )(?:\bglobalSettings\s*\.\s*(?:get|set)|(?<![\w.])settings\s*\.\s*(?:get|set)|\boptions\.(?:getSetting|setSetting)|\bsaveSetting|\buseSwitch|\buseSetting(?:<[^(]*>)?)\(/g;

/** Where a key is passed on from elsewhere, and the keys it can be. None where the caller is itself a call found here. */
const PASSED_ON: Record<string, string[]> = {
  'main.ts': [],
  'services/saveSetting.ts': [],
  'components/settings/AppSettingsSections.tsx': [],
  'services/chatSettings.ts': ['CHAT_SETTING_KEYS.all'],
  'components/chat/MainChatSettings.tsx': ['HOME_CHAT_SETTING_KEYS.all'],
  'components/kanban/OnboardingPanel.tsx': ['ONBOARDING_STATE_KEY'],
};

const files = fs
  .readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !file.startsWith('__tests__'))
  .map((file) => ({ file, text: fs.readFileSync(path.join(SRC, file), 'utf8') }));

function firstArgument(text: string, from: number): string {
  let depth = 0;
  for (let i = from; ; i++) {
    if ('([{'.includes(text[i])) depth++;
    else if (depth === 0 && ',)'.includes(text[i])) return text.slice(from, i).trim();
    else if (')]}'.includes(text[i])) depth--;
  }
}

/** The definition in the file that uses it, else wherever it is exported. */
function definition(pattern: string, inText: string): string | undefined {
  const found = inText.match(new RegExp(pattern));
  if (found) return found[1];
  return files.map(({ text }) => text.match(new RegExp(`export ${pattern}`))?.[1]).find(Boolean);
}

/** The keys an expression names, with a stand-in for what is only known as the app runs. */
function keysOf(expression: string, { file, text }: { file: string; text: string }): string[] {
  const literal = expression.match(/^'([^']*)'(\s*\+)?/) ?? expression.match(/^`([^`$]*)(\$)?/);
  if (literal) return [literal[2] ? `${literal[1]}/p/alpha` : literal[1]];
  const call = expression.match(/^(\w+)\(/);
  const member = expression.match(/^([A-Z_]+)[.[]/);
  const constant = expression.match(/^[A-Z_]+$/);
  if (call) {
    const returned = definition(`function ${call[1]}\\([^)]*\\)[^{]*\\{\\s*return ([^;]+);`, text);
    if (returned) return keysOf(returned, { file, text });
  } else if (member) {
    const body = definition(`const ${member[1]} = \\{([^}]*)\\}`, text);
    if (body) return [...body.matchAll(/: '([^']+)'/g)].map((match) => match[1]);
  } else if (constant) {
    const value = definition(`const ${expression} = ('[^']+')`, text);
    if (value) return keysOf(value, { file, text });
  } else if (expression === 'key' && PASSED_ON[file]) {
    return PASSED_ON[file].flatMap((named) => keysOf(named, { file, text }));
  }
  throw new Error(`${file}: cannot tell which setting \`${expression}\` is. Name it, or add it to PASSED_ON.`);
}

test('every setting the app reads or writes is saved and read back by the handler that answers it', async () => {
  const used = new Map<string, string>();
  for (const source of files) {
    for (const call of source.text.matchAll(CALL)) {
      const expression = firstArgument(source.text, call.index + call[0].length);
      for (const key of keysOf(expression, source)) used.set(key, source.file);
    }
  }
  expect([...used.keys()]).toEqual(
    expect.arrayContaining(['menuBar:show', 'ouid:startAtLogin', 'quitSheet:hide', 'ui:theme', 'chat:enabled']),
  );

  _resetCacheForTesting();
  registerSettingsHandlers();
  const refused: string[] = [];
  for (const [key, file] of used) {
    const saved = (await invoke('settings:set-global', [key, 'stored'])) as { success: boolean };
    if (!saved.success || (await invoke('settings:get-global', [key])) !== 'stored') refused.push(`${key} (${file})`);
  }
  expect(refused).toEqual([]);
  expect(await invoke('settings:set-global', ['diff:base:/p/alpha', 'stored'])).toEqual({ success: false });
});
