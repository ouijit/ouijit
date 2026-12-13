import type {
  CliHookMode,
  HookType,
  MoveHook,
  RunHookResult,
  SandboxPlacement,
  SandboxProviderId,
  ScriptHook,
  TaskStatus,
} from '../types';

export function hookSandbox(
  override: SandboxPlacement | undefined,
  hook: ScriptHook | undefined,
  projectDefault: SandboxProviderId,
): SandboxPlacement {
  return override ?? hook?.sandbox ?? projectDefault;
}

export interface HookControl {
  mode: CliHookMode;
  /** The one-off command, required when `mode` is `command`. */
  command?: string;
}

/** What a hook mode chosen without the dialog runs; null runs no hook. A command replaces a chat hook's script and keeps its message. */
export function headlessHookRun(
  control: HookControl,
  hook: MoveHook | undefined,
  sandbox: SandboxPlacement,
): RunHookResult | null {
  const message = hook?.message ? { message: hook.message } : {};
  if (control.mode === 'command' && control.command) {
    return { command: control.command, foreground: false, sandbox, ...message };
  }
  if (control.mode === 'run' && hook) return { command: hook.command, foreground: false, sandbox, ...message };
  return null;
}

export function hookTypeForTransition(origStatus: TaskStatus, newStatus: TaskStatus): HookType | null {
  if (origStatus === newStatus) return null;
  if (newStatus === 'in_progress') return origStatus === 'todo' ? 'start' : 'continue';
  if (newStatus === 'in_review') return 'review';
  // 'done' is handled by completeTask, not beginTransition.
  return null;
}
