import { useState, type ReactNode } from 'react';
import { Icon } from '../../../src/components/terminal/Icon';
import { PANEL } from './page';
import { SHEET } from './mockState';

// As the app's AutomationSheet: name, then what a run does, then triggers and where it runs.

const FILLED = {
  empty: { name: '', command: '', instructions: '' },
  command: {
    name: 'Disk space',
    command: `df -h / | awk 'NR==2 { print $5 " used, " $4 " free" }'; [ $(df --output=pcent / | tail -1 | tr -dc 0-9) -lt 90 ]`,
    instructions: '',
  },
  both: {
    name: 'Fix red main',
    command: `gh run list --branch main --status failure --limit 1 --json databaseId,headSha,displayTitle --jq '.[]'`,
    instructions:
      'The command printed main’s latest failed CI run. Find the commit that broke it, and make a to-do card naming the failing test and the likely cause. If there’s a card for it already, leave it.',
  },
} as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-2.5 min-h-11">
      <div className="w-28 shrink-0 text-sm text-text-primary">{label}</div>
      <div className="flex-1 min-w-0 flex justify-end">{children}</div>
    </div>
  );
}

function Pick({ value }: { value: string }) {
  return (
    <button type="button" className="flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
      {value}
      <Icon name="caret-up-down" className="w-3 h-3" />
    </button>
  );
}

/** What the filled fields make of a run, in a line. */
function shape(command: string, instructions: string): string {
  if (command.trim() && instructions.trim()) return 'The agent wakes only when the command prints something, and reads what it printed.';
  if (command.trim()) return 'Runs the command.';
  if (instructions.trim()) return 'Runs an agent.';
  return 'Needs a command, instructions, or both.';
}

function Label({ text, optional, children }: { text: string; optional?: boolean; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="flex items-baseline gap-1.5 px-1 text-[13px] font-medium text-text-primary">
        {text}
        {optional && <span className="text-xs font-normal text-text-tertiary">Optional</span>}
      </span>
      {children}
    </label>
  );
}

export function MockSheet() {
  const [form, setForm] = useState<{ name: string; command: string; instructions: string }>({ ...FILLED[SHEET] });
  const hasInstructions = !!form.instructions.trim();
  const ready = form.name.trim() && (form.command.trim() || form.instructions.trim());
  const line = shape(form.command, form.instructions);
  return (
    <div
      className="absolute inset-0 z-50 flex justify-center p-10 overflow-y-auto"
      style={{ background: 'rgba(0, 0, 0, 0.4)', backdropFilter: 'blur(4px)' }}
    >
      <div className="bg-surface rounded-[32px] shadow-lg w-[90%] p-6 border border-border shrink-0 my-auto" style={{ maxWidth: 640 }}>
        <div className="space-y-5">
          <h2 className="text-lg font-semibold text-text-primary">New automation</h2>
          <div className="space-y-3">
            <Label text="Name">
              <input
                className="field w-full text-sm"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Label>
            <Label text="Command" optional>
              <textarea
                className="field w-full min-h-[2.75rem] text-[12px] leading-relaxed font-mono"
                placeholder="df -h /"
                spellCheck={false}
                rows={2}
                value={form.command}
                onChange={(e) => setForm({ ...form, command: e.target.value })}
              />
            </Label>
            <Label text="Instructions" optional>
              <textarea
                className="field w-full min-h-28 text-sm leading-relaxed"
                placeholder="What each run does, as you'd ask an agent"
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
              />
            </Label>
            <p className="px-1 text-xs text-text-tertiary">{line}</p>
          </div>
          <section>
            <h3 className="text-sm font-semibold text-text-primary mb-2">Triggers</h3>
            <div className={PANEL}>
              <div className="h-11 flex items-center px-4 text-sm text-text-primary">
                Every {SHEET === 'command' ? 'hour' : '5 minutes'}
              </div>
              <div className="h-11 flex items-center gap-2 px-4 text-sm text-text-secondary">
                <Icon name="plus" className="w-3.5 h-3.5" />
                Add trigger
              </div>
            </div>
          </section>
          <section>
            <h3 className="text-sm font-semibold text-text-primary mb-2">Where it runs</h3>
            <div className={PANEL}>
              <Row label="Project">
                <Pick value={SHEET === 'both' ? 'ouijit' : 'None'} />
              </Row>
              {SHEET !== 'both' && (
                <Row label="Machine">
                  <Pick value={SHEET === 'command' ? 'night-shift' : 'This Mac'} />
                </Row>
              )}
              {SHEET !== 'both' && (
                <Row label="Starts in">
                  <input className="field w-72 !py-1 text-[13px] font-mono" placeholder="Its own folder" readOnly />
                </Row>
              )}
              <Row label="Runs in">
                <Pick value="The default" />
              </Row>
              {hasInstructions && (
                <Row label="Agent">
                  <Pick value="The default" />
                </Row>
              )}
            </div>
          </section>
          <div className="flex items-center gap-2">
            <div className="flex-1" />
            <button type="button" className="btn-secondary">
              Cancel
            </button>
            <button type="button" className="btn-secondary" disabled={!ready}>
              Run a trial
            </button>
            <button type="button" className="btn-primary" disabled={!ready}>
              Create
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
