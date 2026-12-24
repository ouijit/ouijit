import type { ReactNode } from 'react';

export function SettingsRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 px-4 py-3 hover:bg-ink/[0.02]">
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        {description && <div className="text-xs text-text-tertiary mt-0.5">{description}</div>}
      </div>
      {children}
    </div>
  );
}

/** A settings-panel row with a switch, shared by the app settings sections. */
export interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: () => void;
  /** Shown under the description, with the switch kept beside the label. */
  children?: React.ReactNode;
}

export function ToggleRow({ label, description, checked, onChange, children }: ToggleRowProps) {
  return (
    <label className={`flex gap-4 px-4 py-3 hover:bg-ink/[0.02] ${children ? 'items-start' : 'items-center'}`}>
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        {description && <div className="text-xs text-text-tertiary mt-0.5">{description}</div>}
        {children}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onChange}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 ${
          checked ? 'bg-accent' : 'bg-ink/15'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-accent-ink transition-transform duration-150 ${
            checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
          }`}
        />
      </button>
    </label>
  );
}
