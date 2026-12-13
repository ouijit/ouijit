import { useState, useCallback } from 'react';
import type { SandboxProviderId, ScriptHook } from '../../types';
import { useProjectStore } from '../../stores/projectStore';
import { deleteHook, saveHook } from '../../stores/projectDataStore';
import { useHookCommandDefault } from '../../utils/hookDefaults';
import { HookFields, HookForm, useHookDialogFade } from './HookForm';
import { HookSandboxPicker } from '../ui/SandboxPicker';

interface CombinedHookConfigDialogProps {
  projectPath: string;
  existingStart?: ScriptHook;
  existingContinue?: ScriptHook;
  onClose: () => void;
}

export function CombinedHookConfigDialog({
  projectPath,
  existingStart,
  existingContinue,
  onClose,
}: CombinedHookConfigDialogProps) {
  const startPlaceholder = useHookCommandDefault('start');
  const continuePlaceholder = useHookCommandDefault('continue');
  const [startCommand, setStartCommand] = useState(existingStart?.command ?? '');
  const [continueCommand, setContinueCommand] = useState(existingContinue?.command ?? '');
  const [startSandbox, setStartSandbox] = useState<SandboxProviderId | undefined>(existingStart?.sandbox);
  const [continueSandbox, setContinueSandbox] = useState<SandboxProviderId | undefined>(existingContinue?.sandbox);
  const { visible, fadeOut } = useHookDialogFade();

  const dismiss = useCallback(() => fadeOut(onClose), [fadeOut, onClose]);

  const handleSave = useCallback(async () => {
    const startTrimmed = startCommand.trim();
    const continueTrimmed = continueCommand.trim();

    // Save or delete start hook
    if (startTrimmed) {
      await saveHook(projectPath, {
        id: existingStart?.id ?? `hook-${Date.now()}`,
        type: 'start',
        name: 'Start Hook',
        command: startTrimmed,
        sandbox: startSandbox,
      });
    } else if (existingStart) {
      await deleteHook(projectPath, 'start');
    }

    // Save or delete continue hook
    if (continueTrimmed) {
      await saveHook(projectPath, {
        id: existingContinue?.id ?? `hook-${Date.now() + 1}`,
        type: 'continue',
        name: 'Continue Hook',
        command: continueTrimmed,
        sandbox: continueSandbox,
      });
    } else if (existingContinue) {
      await deleteHook(projectPath, 'continue');
    }

    useProjectStore.getState().addToast('Hooks saved', 'success');
    dismiss();
  }, [
    startCommand,
    continueCommand,
    startSandbox,
    continueSandbox,
    projectPath,
    existingStart,
    existingContinue,
    dismiss,
  ]);

  return (
    <HookForm
      visible={visible}
      onDismiss={dismiss}
      title="Start & Continue Hooks"
      description="Start runs when a task moves from To Do to In Progress, Continue when reopening a task that is already In Progress"
      actions={
        <>
          <button className="btn-secondary" onClick={dismiss}>
            Cancel
          </button>
          <button className="btn-primary" onClick={handleSave}>
            Save
          </button>
        </>
      }
    >
      <HookFields
        idPrefix="hook-start"
        scriptLabel="Start"
        script={{ value: startCommand, onChange: setStartCommand, placeholder: startPlaceholder }}
        runIn={<HookSandboxPicker projectPath={projectPath} value={startSandbox} onChange={setStartSandbox} />}
      />
      <HookFields
        idPrefix="hook-continue"
        scriptLabel="Continue"
        script={{ value: continueCommand, onChange: setContinueCommand, placeholder: continuePlaceholder }}
        runIn={<HookSandboxPicker projectPath={projectPath} value={continueSandbox} onChange={setContinueSandbox} />}
        autoFocus={false}
      />
    </HookForm>
  );
}
