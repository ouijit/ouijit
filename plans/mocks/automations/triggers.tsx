import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../../src/components/terminal/Icon';
import { MenuItem, MenuPopover } from '../../../src/components/ui/Menu';
import { SettingsTrigger } from '../../../src/components/ui/SettingsTrigger';
import { Checkbox } from '../../../src/components/ui/Checkbox';
import { FadeLine } from '../../../src/components/ui/FadeLine';
import type { Automation, Trigger } from './automations';

type Kind = Trigger['kind'];

const KINDS: { kind: Kind; label: string; detail: string }[] = [
  { kind: 'schedule', label: 'Schedule', detail: 'At a time, or every so often' },
  { kind: 'event', label: 'Ouijit event', detail: 'Something happens on the board' },
  { kind: 'endpoint', label: 'Endpoint', detail: 'Something outside calls it' },
];

export const cliLine = (a: Automation) => `ouijit automation trigger ${a.slug} --payload - --id <key>`;

function Copyable({ text, tone = 'text-text-secondary' }: { text: string; tone?: string }) {
  return (
    <span className="group/copy flex-1 min-w-0 flex items-center gap-2">
      <FadeLine className={`flex-1 font-mono text-[11px] ${tone}`}>{text}</FadeLine>
      <button type="button" aria-label="Copy" className="shrink-0 text-text-tertiary hover:text-text-primary">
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

/** A trigger as it reads in the list. Clicking it opens it for editing. */
export function TriggerLine({ a, t, onClick }: { a: Automation; t: Trigger; onClick: () => void }) {
  if (t.kind === 'endpoint') {
    return (
      <div className="px-4 py-2.5 flex flex-col gap-1.5" data-endpoint>
        <button type="button" onClick={onClick} className="flex items-start gap-4 text-left">
          <span className="flex-1 text-sm text-text-primary">When it’s called</span>
          {t.url && <span className="shrink-0 text-xs text-text-tertiary pt-0.5">Listening on the tailnet</span>}
        </button>
        <Labeled label="CLI">
          <Copyable text={cliLine(a)} />
        </Labeled>
        {t.url && (
          <>
            <Labeled label="URL">
              <Copyable text={t.url} />
            </Labeled>
            <Labeled label="Secret">
              <span className="flex-1 font-mono text-[11px] text-text-tertiary">••••••••••••</span>
              <button type="button" className="text-xs text-text-tertiary hover:text-text-primary">
                Rotate
              </button>
            </Labeled>
          </>
        )}
        {t.keepRunning && (
          <Labeled label="Keeps running">
            <FadeLine className="flex-1 font-mono text-[11px] text-text-secondary">{t.keepRunning.command}</FadeLine>
            <span className="shrink-0 text-xs text-text-tertiary">{t.keepRunning.since}</span>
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
      <span className="flex-1 min-w-0 text-sm text-text-primary">{t.kind === 'schedule' ? `Every ${t.every}` : t.label}</span>
      {t.kind === 'schedule' && t.next && <span className="shrink-0 text-xs text-text-tertiary pt-0.5">{t.next}</span>}
    </button>
  );
}

function Pick({ label, value, options }: { label: string; value: string; options: string[] }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(value);
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-start"
      className="w-60"
      trigger={(ref) => <SettingsTrigger triggerRef={ref} label={label} value={v} open={open} onToggle={() => setOpen(!open)} />}
    >
      {options.map((o) => (
        <MenuItem
          key={o}
          label={o}
          selected={o === v}
          onClick={() => {
            setV(o);
            setOpen(false);
          }}
        />
      ))}
    </MenuPopover>
  );
}

const EVENTS = ['A task moves', 'A chat finishes a turn', 'A chat asks', 'A hook fails', 'A pull request changes'];

function ScheduleForm({ every }: { every: string }) {
  const [v, setV] = useState(every);
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="text-sm text-text-primary">Every</span>
        <input
          className="field flex-1 !py-1 text-[13px]"
          placeholder="5 minutes, day at 8:00, weekday at 9:00"
          value={v}
          onChange={(e) => setV(e.target.value)}
        />
      </div>
      <p className="text-xs text-text-tertiary">{v ? 'Next at 10:55.' : 'In this machine’s time.'}</p>
    </>
  );
}

function EventForm({ a }: { a: Automation }) {
  return (
    <div className="flex items-center gap-2 flex-wrap text-sm text-text-secondary">
      <Pick label="Event" value="A task moves" options={EVENTS} />
      <span>in</span>
      <Pick label="Project" value={a.project ?? 'Any project'} options={['Any project', 'ouijit', 'meza', 'Odd jobs']} />
      <span>to</span>
      <Pick label="Column" value="In review" options={['Any column', 'To do', 'In progress', 'In review', 'Done']} />
    </div>
  );
}

function EndpointForm({ a, t, fresh, open }: { a: Automation; t: Extract<Trigger, { kind: 'endpoint' }>; fresh: boolean; open: boolean }) {
  const [url, setUrl] = useState(!!t.url || open);
  const [keep, setKeep] = useState(!!t.keepRunning || open);
  return (
    <div className="flex flex-col gap-2.5">
      <Labeled label="CLI">
        <Copyable text={cliLine(a)} />
      </Labeled>
      <Checkbox checked={url} onChange={setUrl} label="Also take requests at a URL" textClassName="text-[13px] text-text-secondary" />
      {url && (
        <div className="flex flex-col gap-1.5 pl-6">
          <Labeled label="URL">
            <Copyable text={t.url ?? `http://127.0.0.1:7591/automations/${a.slug}`} />
          </Labeled>
          <Labeled label="Secret">
            {fresh ? (
              <Copyable text="ouat_4fJq9wTz2LmKc8VbR1xYd0Ns" />
            ) : (
              <>
                <span className="flex-1 font-mono text-[11px] text-text-tertiary">••••••••••••</span>
                <button type="button" className="text-xs text-text-tertiary hover:text-text-primary">
                  Rotate
                </button>
              </>
            )}
          </Labeled>
          <Labeled label="Reachable from">
            <Pick label="Reachable from" value={t.url ? 'The tailnet' : 'This machine'} options={['This machine', 'The tailnet']} />
          </Labeled>
          {fresh && <p className="text-xs text-text-tertiary">The secret is shown once. Send it as a bearer token.</p>}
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
            defaultValue={t.keepRunning?.command}
            placeholder={`fswatch ~/Inbox | while read f; do ouijit automation trigger ${a.slug} --payload "$f" --id "$f"; done`}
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

/** One trigger being added or edited, in place in the list. */
export function TriggerForm({
  a,
  initial,
  fresh = false,
  open = false,
  onDone,
  scrollTo = false,
}: {
  a: Automation;
  initial: Trigger;
  fresh?: boolean;
  /** An endpoint with its URL and keep-running both opened, as the mock's details scene shows it. */
  open?: boolean;
  onDone: () => void;
  scrollTo?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scrollTo) ref.current?.scrollIntoView({ block: 'center' });
  }, [scrollTo]);
  const title = KINDS.find((k) => k.kind === initial.kind)!.label;
  return (
    <div ref={ref} data-trigger-form className="px-4 py-3 flex flex-col gap-2.5 bg-ink/[0.02]">
      <div className="text-xs text-text-tertiary">{title}</div>
      {initial.kind === 'schedule' && <ScheduleForm every={initial.every} />}
      {initial.kind === 'event' && <EventForm a={a} />}
      {initial.kind === 'endpoint' && <EndpointForm a={a} t={initial} fresh={fresh} open={open} />}
      <div className="flex items-center gap-2 pt-0.5">
        <span className="flex-1" />
        {!fresh && (
          <button type="button" className="text-xs text-text-tertiary hover:text-text-primary px-1">
            Remove
          </button>
        )}
        <button type="button" className="btn-secondary btn-compact" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="btn-primary btn-compact" onClick={onDone}>
          {fresh ? 'Add' : 'Save'}
        </button>
      </div>
    </div>
  );
}

/** The list's last row: opens the kinds. An automation has one endpoint, so it's offered until there is one. */
export function AddTrigger({ a, defaultOpen, onPick }: { a: Automation; defaultOpen: boolean; onPick: (k: Kind) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (defaultOpen) ref.current?.scrollIntoView({ block: 'center' });
  }, [defaultOpen]);
  return (
    <div ref={ref}>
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
        {KINDS.filter((k) => k.kind !== 'endpoint' || !a.triggers.some((t) => t.kind === 'endpoint')).map((k) => (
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
    </div>
  );
}

export const BLANK: Record<Kind, Trigger> = {
  schedule: { kind: 'schedule', every: '' },
  event: { kind: 'event', label: '' },
  endpoint: { kind: 'endpoint' },
};
