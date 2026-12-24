import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { SettingsTrigger } from '../ui/SettingsTrigger';
import { Checkbox } from '../ui/Checkbox';
import { FadeLine } from '../ui/FadeLine';
import { useAppStore } from '../../stores/appStore';
import { forgetSecret, useAutomationStore } from '../../stores/automationStore';
import { useProjectStore } from '../../stores/projectStore';
import { machineHostOf } from '../../stores/machineStore';
import { EVENT_KINDS, PR_CHANGES, type EventKind, type PrChange, type Trigger } from '../../automations/definition';
import { nextRun, parseScheduleWords, scheduleWords } from '../../automations/schedule';
import { COLUMN_WORDS, triggerWords } from '../../automations/words';
import type { TriggerView } from '../../automations/types';
import type { TaskStatus } from '../../db/repos/taskRepo';
import { clock } from './automationWords';

type Kind = Trigger['kind'];

const KINDS: { kind: Kind; label: string; detail: string }[] = [
  { kind: 'schedule', label: 'Schedule', detail: 'At a time, or every so often' },
  { kind: 'event', label: 'Ouijit event', detail: 'Something happens on the board' },
  { kind: 'endpoint', label: 'Endpoint', detail: 'Something outside calls it' },
];

const EVENT_LABELS: Record<EventKind, string> = {
  'task-moved': 'A task moves',
  'turn-ended': 'A chat finishes a turn',
  asked: 'A chat asks',
  'hook-failed': 'A hook fails',
  'pr-changed': 'A pull request changes',
};

const CHANGE_LABELS: Record<PrChange, string> = {
  'review-requested': 'Asks for your review',
  reviewed: 'Gets a review',
  commented: 'Gets a comment',
  checks: 'Finishes its checks',
  merged: 'Is merged',
};

const HOOKS = ['start', 'continue', 'review', 'done'] as const;
const COLUMNS = Object.keys(COLUMN_WORDS) as TaskStatus[];

const BLANK: Record<Kind, Trigger> = {
  schedule: { kind: 'schedule', every: 60 },
  event: { kind: 'event', on: 'task-moved' },
  endpoint: { kind: 'endpoint' },
};

/** A trigger as stored, without what the page adds to show it. */
export function storedTrigger(view: TriggerView | Trigger): Trigger {
  switch (view.kind) {
    case 'schedule':
      if ('cron' in view) return { kind: 'schedule', cron: view.cron };
      if ('at' in view) return { kind: 'schedule', at: view.at, days: view.days };
      return { kind: 'schedule', every: view.every };
    case 'event': {
      const { on, project, to, hook, change, mine } = view;
      return { kind: 'event', on, project, to, hook, change, mine };
    }
    case 'endpoint':
      return { kind: 'endpoint', url: view.url, keepRunning: view.keepRunning };
  }
}

function copy(text: string): void {
  void navigator.clipboard.writeText(text).then(
    () => useProjectStore.getState().addToast('Copied', 'info'),
    () => useProjectStore.getState().addToast('Could not copy', 'error'),
  );
}

function Copyable({ text, tone = 'text-text-secondary' }: { text: string; tone?: string }) {
  return (
    <span className="flex-1 min-w-0 flex items-center gap-2">
      <FadeLine className={`flex-1 font-mono text-[11px] ${tone}`}>{text}</FadeLine>
      <button
        type="button"
        aria-label="Copy"
        className="shrink-0 text-text-tertiary hover:text-text-primary"
        onClick={() => copy(text)}
      >
        <Icon name="copy" className="w-3.5 h-3.5" />
      </button>
    </span>
  );
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 min-h-6">
      <span className="w-[6.5rem] shrink-0 text-xs text-text-tertiary">{label}</span>
      {children}
    </div>
  );
}

function keptWords(kept: TriggerView['kept']): string {
  if (!kept) return '';
  if (kept.detail) return kept.detail;
  if (kept.since === null) return 'Not running';
  const restarts = kept.restarts > 0 ? `, restarted ${kept.restarts}×` : '';
  return `Since ${clock(kept.since)}${restarts}`;
}

function SecretRow({ secret, onRotate }: { secret: string | null; onRotate: () => void }) {
  return (
    <Labeled label="Secret">
      {secret ? (
        <Copyable text={secret} />
      ) : (
        <>
          <span className="flex-1 font-mono text-[11px] text-text-tertiary">••••••••••••</span>
          <button type="button" className="text-xs text-text-tertiary hover:text-text-primary" onClick={onRotate}>
            Rotate
          </button>
        </>
      )}
    </Labeled>
  );
}

function TriggerLine({
  t,
  secret,
  onRotate,
  onClick,
}: {
  t: TriggerView;
  secret: string | null;
  onRotate: () => void;
  onClick: () => void;
}) {
  if (t.kind === 'endpoint') {
    return (
      <div className="px-4 py-2.5 flex flex-col gap-1.5" data-endpoint>
        <button type="button" onClick={onClick} className="flex items-start gap-4 text-left">
          <span className="flex-1 text-sm text-text-primary">{t.words}</span>
          {t.url && (
            <span className="shrink-0 text-xs text-text-tertiary pt-0.5">
              {t.url === 'tailnet' ? 'Listening on the tailnet' : 'Listening on this machine'}
            </span>
          )}
        </button>
        {t.cli && (
          <Labeled label="CLI">
            <Copyable text={t.cli} />
          </Labeled>
        )}
        {t.address && (
          <>
            <Labeled label="URL">
              <Copyable text={t.address} />
            </Labeled>
            <SecretRow secret={secret} onRotate={onRotate} />
            {secret && (
              <p className="text-xs text-text-tertiary">The secret is shown once. Send it as a bearer token.</p>
            )}
          </>
        )}
        {t.keepRunning && (
          <Labeled label="Keeps running">
            <FadeLine className="flex-1 font-mono text-[11px] text-text-secondary">{t.keepRunning}</FadeLine>
            <span className="shrink-0 text-xs text-text-tertiary">{keptWords(t.kept)}</span>
          </Labeled>
        )}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-start gap-4 px-4 py-2.5 text-left hover:bg-ink/[0.04] transition-colors duration-100"
    >
      <span className="flex-1 min-w-0 text-sm text-text-primary">{t.words}</span>
      {t.next !== undefined && <span className="shrink-0 text-xs text-text-tertiary pt-0.5">{clock(t.next)}</span>}
    </button>
  );
}

export function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-start"
      className="w-60"
      trigger={(ref) => (
        <SettingsTrigger
          triggerRef={ref}
          label={label}
          value={options.find((o) => o.value === value)?.label ?? ''}
          open={open}
          onToggle={() => setOpen(!open)}
        />
      )}
    >
      {options.map((o) => (
        <MenuItem
          key={o.value}
          label={o.label}
          selected={o.value === value}
          onClick={() => {
            onChange(o.value);
            setOpen(false);
          }}
        />
      ))}
    </MenuPopover>
  );
}

function ScheduleForm({ text, setText }: { text: string; setText: (text: string) => void }) {
  let next: string | null = null;
  let problem: string | null = null;
  try {
    if (text.trim()) next = clock(nextRun(parseScheduleWords(text), new Date()).getTime());
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="text-sm text-text-primary">Every</span>
        <input
          className="field flex-1 !py-1 text-[13px]"
          placeholder="5 minutes, day at 8:00, weekday at 9:00"
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <p className="text-xs text-text-tertiary">{problem ?? (next ? `Next at ${next}.` : 'In this machine’s time.')}</p>
    </>
  );
}

const ANY = '';

function EventForm({
  filter,
  onChange,
  projects,
}: {
  filter: Extract<Trigger, { kind: 'event' }>;
  onChange: (filter: Extract<Trigger, { kind: 'event' }>) => void;
  projects: { value: string; label: string }[];
}) {
  const set = (changes: Partial<typeof filter>) => onChange({ ...filter, ...changes });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap text-sm text-text-secondary">
        <Pick
          label="Event"
          value={filter.on}
          options={EVENT_KINDS.map((on) => ({ value: on, label: EVENT_LABELS[on] }))}
          onChange={(on) => onChange({ kind: 'event', on, project: filter.project })}
        />
        <span>in</span>
        <Pick
          label="Project"
          value={filter.project ?? ANY}
          options={[{ value: ANY, label: 'Any project' }, ...projects]}
          onChange={(project) => set({ project: project || undefined })}
        />
        {filter.on === 'task-moved' && (
          <>
            <span>to</span>
            <Pick
              label="Column"
              value={filter.to ?? ANY}
              options={[
                { value: ANY, label: 'Any column' },
                ...COLUMNS.map((c) => ({ value: c, label: COLUMN_WORDS[c] })),
              ]}
              onChange={(to) => set({ to: (to || undefined) as TaskStatus | undefined })}
            />
          </>
        )}
        {filter.on === 'hook-failed' && (
          <Pick
            label="Hook"
            value={filter.hook ?? ANY}
            options={[{ value: ANY, label: 'Any hook' }, ...HOOKS.map((h) => ({ value: h, label: `The ${h} hook` }))]}
            onChange={(hook) => set({ hook: hook || undefined })}
          />
        )}
        {filter.on === 'pr-changed' && (
          <Pick
            label="Change"
            value={filter.change ?? ANY}
            options={[
              { value: ANY, label: 'Any change' },
              ...PR_CHANGES.map((c) => ({ value: c, label: CHANGE_LABELS[c] })),
            ]}
            onChange={(change) => set({ change: (change || undefined) as PrChange | undefined })}
          />
        )}
      </div>
      {filter.on === 'pr-changed' && (
        <Checkbox
          checked={!!filter.mine}
          onChange={(mine) => set({ mine: mine || undefined })}
          label="Only your own pull requests"
          textClassName="text-[13px] text-text-secondary"
        />
      )}
    </div>
  );
}

function EndpointForm({
  endpoint,
  onChange,
  cli,
}: {
  endpoint: Extract<Trigger, { kind: 'endpoint' }>;
  onChange: (endpoint: Extract<Trigger, { kind: 'endpoint' }>) => void;
  cli: string;
}) {
  const [keep, setKeep] = useState(!!endpoint.keepRunning);
  return (
    <div className="flex flex-col gap-2.5">
      <Labeled label="CLI">
        <Copyable text={cli} />
      </Labeled>
      <Checkbox
        checked={!!endpoint.url}
        onChange={(on) => onChange({ ...endpoint, url: on ? 'machine' : undefined })}
        label="Also take requests at a URL"
        textClassName="text-[13px] text-text-secondary"
      />
      {endpoint.url && (
        <div className="flex flex-col gap-1.5 pl-6">
          <Labeled label="Reachable from">
            <Pick
              label="Reachable from"
              value={endpoint.url}
              options={[
                { value: 'machine', label: 'This machine' },
                { value: 'tailnet', label: 'The tailnet' },
              ]}
              onChange={(url) => onChange({ ...endpoint, url })}
            />
          </Labeled>
        </div>
      )}
      <button
        type="button"
        onClick={() => setKeep(!keep)}
        className="self-start flex items-center gap-1.5 text-[13px] text-text-tertiary hover:text-text-primary"
      >
        <Icon name={keep ? 'caret-down' : 'caret-right'} className="w-3 h-3" />
        Keep a command running
      </button>
      {keep && (
        <div className="flex flex-col gap-1.5 pl-[18px]">
          <input
            className="field !py-1 font-mono text-[12px]"
            spellCheck={false}
            value={endpoint.keepRunning ?? ''}
            onChange={(e) => onChange({ ...endpoint, keepRunning: e.target.value || undefined })}
            placeholder={`fswatch ~/Inbox | while read f; do ${cli.replace('--payload -', '--payload "$f"').replace('<key>', '"$f"')}; done`}
          />
          <p className="text-xs text-text-tertiary">
            Ouijit starts it where the runs run and restarts it if it stops. It calls the line above; what it prints
            goes to the log.
          </p>
        </div>
      )}
    </div>
  );
}

function TriggerForm({
  initial,
  fresh,
  cli,
  projects,
  onSave,
  onRemove,
  onCancel,
}: {
  initial: Trigger;
  fresh: boolean;
  cli: string;
  projects: { value: string; label: string }[];
  onSave: (trigger: Trigger) => Promise<void>;
  onRemove: () => Promise<void>;
  onCancel: () => void;
}) {
  const [trigger, setTrigger] = useState(initial);
  const [text, setText] = useState(initial.kind === 'schedule' && !fresh ? scheduleWords(initial) : '');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    let next = trigger;
    if (trigger.kind === 'schedule') {
      try {
        next = { kind: 'schedule', ...parseScheduleWords(text) };
      } catch (error) {
        useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
        return;
      }
    }
    setSaving(true);
    try {
      await onSave(next);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div data-trigger-form className="px-4 py-3 flex flex-col gap-2.5 bg-ink/[0.02]">
      <div className="text-xs text-text-tertiary">{KINDS.find((k) => k.kind === initial.kind)!.label}</div>
      {trigger.kind === 'schedule' && <ScheduleForm text={text} setText={setText} />}
      {trigger.kind === 'event' && <EventForm filter={trigger} onChange={setTrigger} projects={projects} />}
      {trigger.kind === 'endpoint' && <EndpointForm endpoint={trigger} onChange={setTrigger} cli={cli} />}
      <div className="flex items-center gap-2 pt-0.5">
        <span className="flex-1" />
        {!fresh && (
          <button
            type="button"
            className="text-xs text-text-tertiary hover:text-text-primary px-1"
            onClick={() => void onRemove()}
          >
            Remove
          </button>
        )}
        <button type="button" className="btn-secondary btn-compact" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary btn-compact"
          disabled={saving || (trigger.kind === 'schedule' && !text.trim())}
          onClick={() => void save()}
        >
          {fresh ? 'Add' : 'Save'}
        </button>
      </div>
    </div>
  );
}

function AddTrigger({ hasEndpoint, onPick }: { hasEndpoint: boolean; onPick: (kind: Kind) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-start"
      className="w-72"
      trigger={(r) => (
        <button
          ref={r}
          type="button"
          onClick={() => setOpen(!open)}
          className="w-full flex items-center gap-2 px-4 h-9 text-left text-[13px] text-text-tertiary hover:text-text-primary hover:bg-ink/[0.04] transition-colors duration-100"
        >
          <Icon name="plus" className="w-3.5 h-3.5" />
          Add trigger
        </button>
      )}
    >
      {KINDS.filter((k) => k.kind !== 'endpoint' || !hasEndpoint).map((k) => (
        <MenuItem
          key={k.kind}
          label={k.label}
          detail={k.detail}
          onClick={() => {
            setOpen(false);
            onPick(k.kind);
          }}
        />
      ))}
    </MenuPopover>
  );
}

/** The projects an event can name: those on the automation's machine. */
function useMachineProjects(onMachine: string): { value: string; label: string }[] {
  const projects = useAppStore((s) => s.projects);
  const host = machineHostOf(onMachine);
  return projects.filter((p) => machineHostOf(p.path) === host).map((p) => ({ value: p.path, label: p.name }));
}

export function useTriggerViews(triggers: Trigger[]): TriggerView[] {
  const projects = useAppStore((s) => s.projects);
  const name = (path: string) => projects.find((p) => p.path === path)?.name ?? path.split('/').pop() ?? path;
  return triggers.map((t) => ({ ...t, words: triggerWords(t, name) }));
}

export function AutomationTriggers({
  triggers,
  id,
  folder,
  onMachine,
  panel,
  onChange,
}: {
  triggers: TriggerView[];
  /** Its id on the CLI, once it has one. */
  id: string | null;
  /** Its folder, once it exists, for rotating the secret. */
  folder: string | null;
  /** A path on the machine it runs on. */
  onMachine: string;
  panel: string;
  onChange: (triggers: Trigger[]) => Promise<string | undefined>;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [adding, setAdding] = useState<Kind | null>(null);
  const kept = useAutomationStore((s) => (folder ? s.secrets[folder] : undefined));
  const [rotated, setSecret] = useState<string | null>(null);
  const secret = rotated ?? kept ?? null;
  useEffect(() => (folder ? () => forgetSecret(folder) : undefined), [folder]);
  const projects = useMachineProjects(onMachine);
  const stored = triggers.map(storedTrigger);
  const cli = `ouijit automation trigger ${id ?? '<id>'} --payload - --id <key>`;
  const save = async (triggers: Trigger[]) => {
    const shown = await onChange(triggers);
    if (shown) setSecret(shown);
    setEditing(null);
    setAdding(null);
  };
  const rotate = async () => {
    if (!folder) return;
    const { secret: rotated } = await window.api.automations.rotateSecret(folder);
    setSecret(rotated);
  };
  const form = (initial: Trigger, index: number | null) => (
    <TriggerForm
      key={index ?? 'new'}
      initial={initial}
      fresh={index === null}
      cli={cli}
      projects={projects}
      onCancel={() => (index === null ? setAdding(null) : setEditing(null))}
      onSave={(trigger) =>
        save(index === null ? [...stored, trigger] : stored.map((t, i) => (i === index ? trigger : t)))
      }
      onRemove={() => save(stored.filter((_, i) => i !== index))}
    />
  );
  return (
    <div className={panel}>
      {triggers.map((t, i) =>
        editing === i ? (
          form(stored[i], i)
        ) : (
          <TriggerLine
            key={i}
            t={t}
            secret={secret}
            onRotate={() => void rotate()}
            onClick={() => {
              setAdding(null);
              setEditing(i);
            }}
          />
        ),
      )}
      {adding ? (
        form(BLANK[adding], null)
      ) : (
        <AddTrigger
          hasEndpoint={stored.some((t) => t.kind === 'endpoint')}
          onPick={(kind) => {
            setEditing(null);
            setAdding(kind);
          }}
        />
      )}
    </div>
  );
}
