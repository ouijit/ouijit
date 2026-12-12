import { useState } from 'react';
import type { MoveHook, HookType, RunHookResult, SandboxProviderId, TaskWithWorkspace } from '../../types';
import { taskHookVars } from '../../utils/hookEnvVars';
import { HookFields, HookForm, hookDescription, useHookDialogFade } from './HookForm';
import { SandboxPicker } from '../ui/SandboxPicker';

const HOOK_TITLES: Record<string, string> = {
  start: 'Start Task',
  continue: 'Continue Task',
  review: 'Review Task',
  done: 'Done',
  run: 'Run',
};

interface RunHookDialogProps {
  projectPath: string;
  /** Set when the prompt belongs to a project other than the one on screen. */
  projectName?: string;
  hookType: HookType;
  hook: MoveHook;
  sandbox: SandboxProviderId;
  task?: TaskWithWorkspace;
  /** 1-based position of this prompt in the queue (only set when queued). */
  queuePosition?: number;
  /** Total prompts in the current queue run (only set when more than one). */
  queueTotal?: number;
  onClose: (result: RunHookResult | null) => void;
  /** Run this hook with `result`, then run every remaining queued hook with defaults. */
  onRunAll?: (result: RunHookResult) => void;
  /** Skip this hook and every remaining queued hook. */
  onSkipAll?: () => void;
}

export function RunHookDialog({
  projectPath,
  projectName,
  hookType,
  hook,
  sandbox: initialSandbox,
  task,
  queuePosition,
  queueTotal,
  onClose,
  onRunAll,
  onSkipAll,
}: RunHookDialogProps) {
  const [command, setCommand] = useState(hook.command);
  const [message, setMessage] = useState(hook.message ?? '');
  const [sandbox, setSandbox] = useState(initialSandbox);
  const chat = hook.message !== undefined;
  const showsMessage = chat && hookType !== 'done';
  const { visible, fadeOut } = useHookDialogFade();

  const dismiss = (result: RunHookResult | null) => fadeOut(() => onClose(result));
  const dismissRunAll = (result: RunHookResult) => fadeOut(() => onRunAll?.(result));
  const dismissSkipAll = () => fadeOut(() => onSkipAll?.());

  const title = HOOK_TITLES[hookType] || hookType;
  const queued = queueTotal != null && queueTotal > 1;
  const runnable = !!command.trim() || !!message.trim();
  const result = (foreground: boolean): RunHookResult => ({
    command: command.trim(),
    foreground,
    sandbox,
    ...(chat && message.trim() && { message: message.trim() }),
  });

  return (
    <HookForm
      visible={visible}
      onDismiss={() => dismiss(null)}
      title={title}
      context={
        <>
          {projectName && (
            <div data-testid="hook-project" className="text-xs text-text-secondary text-center truncate mb-1">
              {projectName}
            </div>
          )}
          {queued && (
            <div data-testid="hook-queue-stepper" className="text-xs text-text-secondary text-center mb-1">
              Hook {queuePosition} of {queueTotal}
              {task ? (
                <span className="text-text-tertiary">
                  {' '}
                  {'·'} {task.name}
                </span>
              ) : null}
            </div>
          )}
        </>
      }
      description={hookDescription(hookType, chat)}
      actions={
        <>
          <button data-testid="dialog-cancel" className="btn-secondary" onClick={() => dismiss(null)}>
            {queued ? 'Skip' : 'Cancel'}
          </button>
          <button
            data-testid="dialog-run-open"
            className="btn-primary whitespace-nowrap"
            onClick={() => dismiss(result(true))}
            disabled={!runnable}
          >
            Run & Open
          </button>
          <button
            data-testid="dialog-run"
            className="btn-primary"
            onClick={() => dismiss(result(false))}
            disabled={!runnable}
          >
            Run
          </button>
        </>
      }
      footer={
        queued && (
          <div className="flex justify-end items-center gap-4 mt-3 pt-3 border-t border-border text-xs">
            <span className="text-text-tertiary mr-auto">{queueTotal} hooks queued</span>
            <button
              data-testid="dialog-skip-all"
              className="text-text-secondary hover:text-text-primary outline-none [-webkit-app-region:no-drag] transition-colors duration-100"
              onClick={dismissSkipAll}
            >
              Skip all
            </button>
            <button
              data-testid="dialog-run-all"
              className="text-accent hover:text-accent-hover outline-none [-webkit-app-region:no-drag] transition-colors duration-100 disabled:opacity-40"
              onClick={() => dismissRunAll(result(false))}
              disabled={!runnable}
            >
              Run all
            </button>
          </div>
        )
      }
    >
      <HookFields
        scriptLabel={chat ? 'Script' : 'Command'}
        script={{ value: command, onChange: setCommand }}
        message={showsMessage ? { value: message, onChange: setMessage } : undefined}
        previewVars={
          task &&
          taskHookVars({
            projectPath,
            worktree: { path: task.worktreePath ?? '', branch: task.branch ?? '' },
            name: task.name,
            task,
          })
        }
        runIn={<SandboxPicker projectPath={projectPath} value={sandbox} onChange={setSandbox} />}
      />
    </HookForm>
  );
}
