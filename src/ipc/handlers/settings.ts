import { KEEP_AWAKE_KEY, updateKeepAwake } from '../../ouid/power';
import { typedHandle } from '../helpers';
import { getGlobalSetting, setGlobalSetting } from '../../db';

export function isAllowedKey(key: string): boolean {
  return (
    key === 'lastActiveView' ||
    key === 'disableUpdates' ||
    key === 'disableReadyAudio' ||
    key === 'hasSeenWelcome' ||
    key === 'lastSeenVersion' ||
    key.startsWith('canvas:') ||
    key.startsWith('experimental:') ||
    key.startsWith('terminal:') ||
    key.startsWith('lastSession:') ||
    key.startsWith('ui:') ||
    key.startsWith('worktree:') ||
    key.startsWith('onboarding:') ||
    key.startsWith('defaultSandbox:') ||
    key.startsWith('runnerSandbox:') ||
    key.startsWith('sandboxCliAccess:') ||
    key.startsWith('chat:') ||
    key.startsWith('power:') ||
    key.startsWith('homeChat:') ||
    key === 'menuBar:show' ||
    key === 'quitSheet:hide' ||
    key === 'ouid:startAtLogin'
  );
}

/** Maximum value length (bytes) to prevent abuse */
const MAX_VALUE_LENGTH = 65536;

export function registerSettingsHandlers(): void {
  typedHandle('settings:get-global', (key) => {
    if (!isAllowedKey(key)) return undefined;
    return getGlobalSetting(key);
  });
  typedHandle('settings:set-global', (key, value) => {
    if (!isAllowedKey(key)) return { success: false };
    if (value.length > MAX_VALUE_LENGTH) return { success: false };
    const result = setGlobalSetting(key, value);
    if (key === KEEP_AWAKE_KEY) void Promise.resolve(result).then(() => updateKeepAwake());
    return result;
  });
}
