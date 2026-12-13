import { useState, useCallback } from 'react';
import type { ScriptHook, HookType, SandboxProviderId } from '../../types';
import { SANDBOXABLE_HOOK_TYPES } from '../../types';
import { useProjectStore } from '../../stores/projectStore';
import { deleteHook, saveHook } from '../../stores/projectDataStore';
import { useHookCommandDefault } from '../../utils/hookDefaults';
import { HookFields, HookForm, hookDescription, useHookDialogFade } from './HookForm';
import { Checkbox } from '../ui/Checkbox';
import { HookSandboxPicker } from '../ui/SandboxPicker';

const HOOK_TITLES: Record<HookType, string> = {
  start: 'Start Hook',
  continue: 'Continue Hook',
  run: 'Run',
  review: 'Review Hook',
  done: 'Done Hook',
  editor: 'Editor',
};

interface HookConfigDialogProps {
  projectPath: string;
  hookType: HookType;
  existingHook?: ScriptHook;
  /** The saved hook, or null when cancelled or the hook was deleted. */
  onClose: (hook: ScriptHook | null) => void;
}

export function HookConfigDialog({ projectPath, hookType, existingHook, onClose }: HookConfigDialogProps) {
  const title = HOOK_TITLES[hookType];
  const placeholder = useHookCommandDefault(hookType);
  const isRunHook = hookType === 'run';
  const sandboxable = SANDBOXABLE_HOOK_TYPES.includes(hookType);

  const [command, setCommand] = useState(existingHook?.command ?? '');
  const [restartIfRunning, setRestartIfRunning] = useState(existingHook?.restartIfRunning ?? false);
  const [sandbox, setSandbox] = useState<SandboxProviderId | undefined>(existingHook?.sandbox);
  const { visible, fadeOut } = useHookDialogFade();

  const dismiss = useCallback((hook: ScriptHook | null) => fadeOut(() => onClose(hook)), [fadeOut, onClose]);

  const handleSave = useCallback(async () => {
    const trimmed = command.trim();

    if (!trimmed) {
      // Empty command = delete hook
      await deleteHook(projectPath, hookType);
      dismiss(null);
      return;
    }

    const hook: ScriptHook = {
      id: existingHook?.id ?? `hook-${Date.now()}`,
      type: hookType,
      name: title,
      command: trimmed,
      ...(isRunHook && { restartIfRunning }),
      ...(sandboxable && sandbox && { sandbox }),
    };

    await saveHook(projectPath, hook);

    useProjectStore.getState().addToast(`${title} saved`, 'success');
    dismiss(hook);
  }, [command, projectPath, hookType, existingHook, title, isRunHook, restartIfRunning, sandboxable, sandbox, dismiss]);

  return (
    <HookForm
      visible={visible}
      onDismiss={() => dismiss(null)}
      title={title}
      description={hookDescription(hookType, false)}
      envVars={hookType !== 'editor'}
      actions={
        <>
          <button className="btn-secondary" onClick={() => dismiss(null)}>
            Cancel
          </button>
          <button className="btn-primary" onClick={handleSave}>
            Save
          </button>
        </>
      }
    >
      <HookFields
        scriptLabel="Command"
        script={{ value: command, onChange: setCommand, placeholder }}
        afterScript={
          isRunHook && (
            <Checkbox
              checked={restartIfRunning}
              onChange={setRestartIfRunning}
              label="Restart if it's already running in the task"
            />
          )
        }
        runIn={sandboxable && <HookSandboxPicker projectPath={projectPath} value={sandbox} onChange={setSandbox} />}
      />
    </HookForm>
  );
}
