import { useEffect, useRef, useState } from 'react';
import { useProjectStore } from '../../stores/projectStore';
import { getProjectConfig, loadProjectConfig, saveTaskOpening } from '../../stores/projectDataStore';
import { CHAT_HOOK_LABELS, parseTaskOpening, type ChatHook, type ChatHookType } from '../../chat/preferences';
import { taskHookVars } from '../../utils/hookEnvVars';
import { HookFields, HookForm, hookDescription, useHookDialogFade } from './HookForm';
import { HookSandboxPicker } from '../ui/SandboxPicker';

const SAMPLE_TASK = {
  taskNumber: 12,
  name: 'Add a dark mode toggle',
  prompt: 'Add a switch to Settings that changes between the light and dark themes.',
  status: 'todo' as const,
  order: 0,
  createdAt: '',
};

/** One of a project's chat hooks: a script, then a message, except done, which has a script only. */
export function ChatHookDialog({
  projectPath,
  hookType,
  onClose,
}: {
  projectPath: string;
  hookType: ChatHookType;
  onClose: () => void;
}) {
  const opening = () => getProjectConfig(projectPath)?.taskOpening ?? parseTaskOpening(null);
  const [values, setValues] = useState<ChatHook>(() => opening().chatHooks[hookType]);
  const edited = useRef(false);
  const { visible, fadeOut } = useHookDialogFade();

  useEffect(() => {
    if (getProjectConfig(projectPath)) return;
    void loadProjectConfig(projectPath).then(() => {
      const loaded = getProjectConfig(projectPath)?.taskOpening.chatHooks[hookType];
      if (loaded && !edited.current) setValues(loaded);
    });
  }, [projectPath, hookType]);

  const set = (patch: Partial<ChatHook>) => {
    edited.current = true;
    setValues((current) => ({ ...current, ...patch }));
  };

  const dismiss = () => fadeOut(onClose);

  const save = async () => {
    const current = opening();
    const saved = await saveTaskOpening(projectPath, {
      ...current,
      chatHooks: { ...current.chatHooks, [hookType]: values },
    });
    if (!saved) {
      useProjectStore.getState().addToast('Could not save', 'error');
      return;
    }
    useProjectStore.getState().addToast(`${CHAT_HOOK_LABELS[hookType]} Hook saved`, 'success');
    dismiss();
  };

  return (
    <HookForm
      visible={visible}
      onDismiss={dismiss}
      title={`${CHAT_HOOK_LABELS[hookType]} Hook`}
      description={hookDescription(hookType, true)}
      actions={
        <>
          <button className="btn-secondary" onClick={dismiss}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => void save()}>
            Save
          </button>
        </>
      }
    >
      <HookFields
        scriptLabel="Script"
        script={{ value: values.script, onChange: (script) => set({ script }), placeholder: 'None' }}
        message={
          hookType === 'done'
            ? undefined
            : { value: values.message, onChange: (message) => set({ message }), placeholder: 'None' }
        }
        previewVars={taskHookVars({
          projectPath,
          worktree: { path: `${projectPath}-worktrees/T-12`, branch: 'add-dark-mode-toggle-12' },
          name: SAMPLE_TASK.name,
          task: SAMPLE_TASK,
        })}
        runIn={
          <HookSandboxPicker
            projectPath={projectPath}
            value={values.sandbox}
            onChange={(sandbox) => set({ sandbox })}
          />
        }
      />
    </HookForm>
  );
}
