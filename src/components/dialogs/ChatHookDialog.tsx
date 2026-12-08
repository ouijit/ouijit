import { useCallback, useEffect, useRef, useState } from 'react';
import { useProjectStore } from '../../stores/projectStore';
import { getProjectConfig, loadProjectConfig, saveTaskOpening } from '../../stores/projectDataStore';
import { CHAT_HOOK_LABELS, parseTaskOpening, type ChatHook, type ChatHookType } from '../../chat/preferences';
import { fillHookVars, taskHookVars } from '../../utils/hookEnvVars';
import { useAutoResize } from '../../hooks/useAutoResize';
import { DialogOverlay } from './DialogOverlay';
import { HookEnvVars } from './HookEnvVars';

const FIELD_CLASS =
  'w-full px-3 py-2 font-mono text-sm leading-snug text-text-primary bg-background border border-border rounded-md outline-none resize-none overflow-hidden focus:border-accent focus:ring-3 focus:ring-accent-light placeholder:text-text-tertiary';

const SAMPLE_TASK = {
  taskNumber: 12,
  name: 'Add a dark mode toggle',
  prompt: 'Add a switch to Settings that changes between the light and dark themes.',
  status: 'todo' as const,
  order: 0,
  createdAt: '',
};

const SCRIPT_DESCRIPTIONS: Record<ChatHookType, string> = {
  start: "Runs on the task's new chat, before the message",
  continue: "Runs on the task's chat, before the message",
  review: "Runs on the task's chat, before the message",
  done: "Runs in the task's worktree as its chats close",
};

function Field({
  id,
  label,
  description,
  value,
  onChange,
  rows = 1,
  autoFocus = false,
}: {
  id: string;
  label: string;
  description: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  autoFocus?: boolean;
}) {
  const autoResize = useAutoResize();
  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium text-text-secondary" htmlFor={id}>
        {label}
      </label>
      <p className="text-sm text-text-secondary leading-snug -mt-2 mb-4">{description}</p>
      <textarea
        id={id}
        className={FIELD_CLASS}
        style={{ transition: 'border-color 150ms ease-out, box-shadow 150ms ease-out' }}
        placeholder="None"
        value={value}
        rows={rows}
        autoFocus={autoFocus}
        onChange={(e) => {
          onChange(e.target.value);
          autoResize(e);
        }}
      />
    </div>
  );
}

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
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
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

  const dismiss = useCallback(() => {
    setVisible(false);
    setTimeout(onClose, 200);
  }, [onClose]);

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

  const sample = fillHookVars(
    values.message,
    taskHookVars({
      projectPath,
      worktree: { path: `${projectPath}-worktrees/T-12`, branch: 'add-dark-mode-toggle-12' },
      name: SAMPLE_TASK.name,
      task: SAMPLE_TASK,
    }),
  ).trim();

  return (
    <DialogOverlay visible={visible} onDismiss={dismiss}>
      <h2 className="text-lg font-semibold text-text-primary mb-4 text-center">{CHAT_HOOK_LABELS[hookType]} Hook</h2>

      <div className="mb-6 flex flex-col gap-4">
        <Field
          id="chat-hook-script"
          label="Script"
          description={SCRIPT_DESCRIPTIONS[hookType]}
          value={values.script}
          onChange={(script) => set({ script })}
          autoFocus
        />
        {hookType !== 'done' && (
          <div className="flex flex-col gap-1">
            <Field
              id="chat-hook-message"
              label="Message"
              description="Sent to the task's chat once the script succeeds"
              value={values.message}
              onChange={(message) => set({ message })}
              rows={3}
            />
            <div
              data-testid="chat-hook-message-preview"
              className="mt-1.5 rounded-md bg-ink/[0.04] px-3 py-2 text-[13px] text-text-secondary whitespace-pre-wrap break-words"
            >
              {sample || <span className="text-text-tertiary">Nothing is sent.</span>}
            </div>
          </div>
        )}
        <HookEnvVars />
      </div>

      <div className="flex gap-2 justify-end">
        <button className="btn-secondary" onClick={dismiss}>
          Cancel
        </button>
        <button className="btn-primary" onClick={() => void save()}>
          Save
        </button>
      </div>
    </DialogOverlay>
  );
}
