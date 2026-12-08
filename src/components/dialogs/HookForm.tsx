import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { HookType } from '../../types';
import { growToFit } from '../../hooks/useAutoResize';
import { fillHookVars } from '../../utils/hookEnvVars';
import { DialogOverlay } from './DialogOverlay';
import { HookCliHint } from './HookCliHint';
import { HookEnvVars } from './HookEnvVars';

const WHEN: Record<HookType, string> = {
  start: 'Runs when a task moves from To Do to In Progress',
  continue: 'Runs when reopening a task that is already In Progress',
  run: "Runs from a terminal's + menu",
  review: 'Runs when a task moves to In Review',
  done: 'Runs when a task moves to Done',
  editor: 'Opens the task worktree in your preferred code editor',
};

export function hookDescription(hookType: HookType, chat: boolean): string {
  if (!chat) return WHEN[hookType];
  if (hookType === 'done') return `${WHEN.done}, in its worktree as its chats close`;
  return `${WHEN[hookType]}: the script on its ${hookType === 'start' ? 'new ' : ''}chat, then the message`;
}

export function useHookDialogFade() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
  }, []);
  const fadeOut = useCallback((then: () => void) => {
    setVisible(false);
    setTimeout(then, 200);
  }, []);
  return { visible, fadeOut };
}

interface HookFormProps {
  visible: boolean;
  onDismiss: () => void;
  title: string;
  context?: ReactNode;
  description: string;
  envVars?: boolean;
  children: ReactNode;
  actions: ReactNode;
  footer?: ReactNode;
}

export function HookForm({
  visible,
  onDismiss,
  title,
  context,
  description,
  envVars = true,
  children,
  actions,
  footer,
}: HookFormProps) {
  return (
    <DialogOverlay visible={visible} onDismiss={onDismiss} maxWidth={420}>
      <h2 data-testid="dialog-title" className="dialog-title text-lg font-semibold text-text-primary text-center mb-1">
        {title}
      </h2>
      {context}
      <p className="text-sm text-text-secondary leading-snug text-center mb-4">{description}</p>
      <div className="flex flex-col gap-4">{children}</div>
      {envVars && <HookEnvVars />}
      <div className="flex gap-2 justify-between mt-4 items-center">
        {envVars ? <HookCliHint /> : <div />}
        <div className="flex gap-2">{actions}</div>
      </div>
      {footer}
    </DialogOverlay>
  );
}

const TEXTAREA =
  'w-full px-3 py-2 font-mono text-sm leading-snug text-text-primary bg-background border border-border rounded-md outline-none resize-none overflow-hidden focus:border-accent focus:ring-3 focus:ring-accent-light placeholder:text-text-tertiary';

interface Field {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

function TextField({
  id,
  label,
  field,
  rows,
  autoFocus,
}: {
  id: string;
  label: string;
  field: Field;
  rows: number;
  autoFocus: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    growToFit(ref.current);
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium text-text-secondary" htmlFor={id}>
        {label}
      </label>
      <textarea
        ref={ref}
        id={id}
        data-testid={id}
        className={TEXTAREA}
        style={{ transition: 'border-color 150ms ease-out, box-shadow 150ms ease-out' }}
        placeholder={field.placeholder}
        value={field.value}
        rows={rows}
        onChange={(e) => {
          field.onChange(e.target.value);
          growToFit(e.currentTarget);
        }}
      />
    </div>
  );
}

export function HookFields({
  idPrefix = 'hook',
  script,
  scriptLabel,
  afterScript,
  message,
  previewVars,
  runIn,
  autoFocus = true,
}: {
  idPrefix?: string;
  script?: Field;
  scriptLabel: string;
  afterScript?: ReactNode;
  message?: Field;
  previewVars?: Record<string, string>;
  runIn?: ReactNode;
  autoFocus?: boolean;
}) {
  const preview = message && previewVars ? fillHookVars(message.value, previewVars).trim() : null;
  return (
    <div className="flex flex-col gap-3">
      {script && (
        <TextField
          id={`${idPrefix}-command-textarea`}
          label={scriptLabel}
          field={script}
          rows={1}
          autoFocus={autoFocus}
        />
      )}
      {afterScript}
      {message && (
        <div className="flex flex-col gap-1.5">
          <TextField
            id={`${idPrefix}-message-textarea`}
            label="Message"
            field={message}
            rows={3}
            autoFocus={autoFocus && !script}
          />
          {preview !== null && (
            <div
              data-testid="chat-hook-message-preview"
              className="rounded-md bg-ink/[0.04] px-3 py-2 text-[13px] text-text-secondary whitespace-pre-wrap break-words"
            >
              {preview || <span className="text-text-tertiary">Nothing is sent.</span>}
            </div>
          )}
        </div>
      )}
      {runIn}
    </div>
  );
}
