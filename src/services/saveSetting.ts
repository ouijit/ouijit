import log from 'electron-log/renderer';
import { useProjectStore } from '../stores/projectStore';

const settingsLog = log.scope('globalSettings');

/** Saves a setting the user chose. False, having told them, when it was not saved: the control then shows what is stored. */
export async function saveSetting(key: string, value: string): Promise<boolean> {
  let error = 'refused';
  try {
    if ((await window.api.globalSettings.set(key, value)).success) return true;
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  }
  settingsLog.error('setting not saved', { key, error });
  useProjectStore.getState().addToast('Could not save that setting', 'error');
  return false;
}
