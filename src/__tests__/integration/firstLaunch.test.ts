import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { addProject, getGlobalSetting, setGlobalSetting, _resetCacheForTesting } from '../../db';
import { CHAT_SETTING_KEYS } from '../../chat/preferences';
import { enableChatOnFirstLaunch } from '../../onboarding';

let tmpDir: string;

beforeEach(async () => {
  _resetCacheForTesting();
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ouijit-first-launch-'));
});

afterEach(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true });
});

describe('a first launch', () => {
  test('starts with Chat on, while anyone who has used Ouijit keeps what they had', async () => {
    await enableChatOnFirstLaunch();
    expect(await getGlobalSetting(CHAT_SETTING_KEYS.enabled)).toBe('1');

    // Turned off, it stays off.
    await setGlobalSetting(CHAT_SETTING_KEYS.enabled, '');
    await enableChatOnFirstLaunch();
    expect(await getGlobalSetting(CHAT_SETTING_KEYS.enabled)).toBe('');

    // Someone with projects from before Chat never chose either way, and keeps it off.
    _resetCacheForTesting();
    const project = path.join(tmpDir, 'project');
    await fsp.mkdir(project);
    await addProject(project);
    await enableChatOnFirstLaunch();
    expect(await getGlobalSetting(CHAT_SETTING_KEYS.enabled)).toBeUndefined();
  });
});
