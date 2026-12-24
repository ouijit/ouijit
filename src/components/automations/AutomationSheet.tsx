import { useEffect, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { DialogOverlay } from '../dialogs/DialogOverlay';
import { useHookDialogFade } from '../dialogs/HookForm';
import { PANEL } from '../settings/ProjectSettingsSections';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { keepSecret, useAutomationStore } from '../../stores/automationStore';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import { LOCAL_NAME } from '../machines/machineState';
import { CHAT_AGENT_IDS, type ChatAgentId } from '../../agents/model';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { SANDBOX_LABELS, SANDBOX_PROVIDER_IDS } from '../../types';
import type { AutomationSandbox, Trigger } from '../../automations/definition';
import type { AutomationView, RunView } from '../../automations/types';
import { AutomationTriggers, Pick, storedTrigger, useTriggerViews } from './AutomationTriggers';
import { openRun } from './automationActions';

interface SheetRequest {
  /** An automation, or a draft Chat made, to edit. */
  edit?: AutomationView;
  /** A new one in this project. */
  project?: string | null;
}

const useSheet = create<{ request: SheetRequest | null; opened: number }>()(() => ({ request: null, opened: 0 }));

export function openAutomationSheet(request: SheetRequest = {}): void {
  useSheet.setState((s) => ({ request, opened: s.opened + 1 }));
}

function close(): void {
  useSheet.setState({ request: null });
}

const LOCAL = '';
const DEFAULT_AGENT = 'default';

interface Form {
  name: string;
  instructions: string;
  command: string;
  triggers: Trigger[];
  project: string | null;
  /** The machine a standalone one runs on, by host; '' for this one. */
  machine: string;
  startIn: string;
  sandbox: AutomationSandbox;
  agent: ChatAgentId | typeof DEFAULT_AGENT;
}

function formOf(request: SheetRequest): Form {
  const a = request.edit;
  if (a) {
    return {
      name: a.name,
      instructions: a.instructions,
      command: a.command ?? '',
      triggers: a.triggers.map(storedTrigger),
      project: a.project,
      machine: machineHostOf(a.folder) ?? LOCAL,
      startIn: a.project ? '' : a.startIn,
      sandbox: a.sandbox,
      agent: a.agent,
    };
  }
  return {
    name: '',
    instructions: '',
    command: '',
    triggers: [],
    project: request.project ?? null,
    machine: machineHostOf(request.project) ?? LOCAL,
    startIn: '',
    sandbox: 'default',
    agent: DEFAULT_AGENT,
  };
}

function bodyOf(form: Form): Record<string, unknown> {
  return {
    name: form.name,
    instructions: form.instructions,
    command: form.command,
    triggers: form.triggers,
    project: form.project,
    ...(!form.project && form.startIn.trim() && { startIn: form.startIn.trim() }),
    sandbox: form.sandbox,
    ...(form.agent !== DEFAULT_AGENT && { agent: form.agent }),
  };
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-2.5 min-h-11">
      <div className="w-28 shrink-0 text-sm text-text-primary">{label}</div>
      <div className="flex-1 min-w-0 flex justify-end">{children}</div>
    </div>
  );
}

function Labelled({ text, optional, children }: { text: string; optional?: boolean; children: ReactNode }) {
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

function runShape(form: Pick<Form, 'command' | 'instructions'>): string {
  const command = !!form.command.trim();
  const instructions = !!form.instructions.trim();
  if (command && instructions)
    return 'The agent wakes only when the command prints something, and reads what it printed.';
  if (command) return 'Runs the command.';
  if (instructions) return 'Runs an agent.';
  return 'Needs a command, instructions, or both.';
}

function toast(error: unknown): void {
  useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
}

export function Trial({ draft }: { draft: AutomationView }) {
  const changed = useAutomationStore((s) => s.automations);
  const [run, setRun] = useState<RunView | null>(null);
  useEffect(() => {
    const load = () => void window.api.automations.runs(draft.folder, 1).then(([latest]) => setRun(latest ?? null));
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [draft.folder, changed]);
  if (!run) return <span className="text-text-tertiary">Starting</span>;
  if (run.outcome === 'running') {
    return <span className="text-text-tertiary">{run.waiting ? 'Waiting on your answer' : 'Running'}</span>;
  }
  return (
    <button
      type="button"
      className="text-left text-text-secondary hover:text-text-primary"
      onClick={() => {
        close();
        openRun(draft.folder, run);
      }}
    >
      {run.summary}
    </button>
  );
}

function AutomationSheet({ request }: { request: SheetRequest }) {
  const { visible, fadeOut } = useHookDialogFade();
  const [form, setForm] = useState(() => formOf(request));
  const [draft, setDraft] = useState<AutomationView | null>(request.edit?.state === 'draft' ? request.edit : null);
  const [busy, setBusy] = useState(false);
  const projects = useAppStore((s) => s.projects);
  const machines = useMachineStore((s) => s.machines);
  const triggerViews = useTriggerViews(form.triggers);
  const editing = request.edit && request.edit.state !== 'draft' ? request.edit : null;
  const set = (changes: Partial<Form>) => setForm((f) => ({ ...f, ...changes }));
  const at = form.project ?? (form.machine ? `ssh://${form.machine}/` : undefined);
  const hasInstructions = !!form.instructions.trim();
  const ready = form.name.trim() && (hasInstructions || form.command.trim());

  const dismiss = (discardDraft: boolean) => {
    if (discardDraft && draft && !request.edit) void window.api.automations.delete(draft.folder).catch(() => {});
    fadeOut(() => {
      // Another may have been opened while this one faded.
      if (useSheet.getState().request === request) close();
    });
  };

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast(error);
    } finally {
      setBusy(false);
    }
  };

  const trial = () =>
    act(async () => {
      if (draft) await window.api.automations.delete(draft.folder);
      const created = await window.api.automations.create({ ...bodyOf(form), trial: true }, at);
      keepSecret(created.folder, created.secret);
      setDraft(created);
    });

  const createOrSave = () =>
    act(async () => {
      let folder: string;
      if (editing) {
        keepSecret(editing.folder, (await window.api.automations.edit(editing.folder, bodyOf(form))).secret);
        folder = editing.folder;
      } else if (draft) {
        keepSecret(draft.folder, (await window.api.automations.edit(draft.folder, bodyOf(form))).secret);
        await window.api.automations.confirm(draft.folder);
        folder = draft.folder;
      } else {
        const created = await window.api.automations.create(bodyOf(form), at);
        keepSecret(created.folder, created.secret);
        folder = created.folder;
      }
      dismiss(false);
      useAppStore.getState().select({ kind: 'automation', folder, run: null });
    });

  const onMachine = at ?? '/';
  const machineOptions = [
    { value: LOCAL, label: LOCAL_NAME },
    ...machines.filter((m) => m.enabled).map((m) => ({ value: m.host, label: m.name })),
  ];
  return (
    <DialogOverlay visible={visible} onDismiss={() => dismiss(true)} maxWidth={640}>
      <div className="space-y-5" data-automation-sheet>
        <h2 className="text-lg font-semibold text-text-primary">
          {editing ? `Edit ${editing.name}` : draft && request.edit ? `Edit ${draft.name}` : 'New automation'}
        </h2>
        <div className="space-y-3">
          <Labelled text="Name">
            <input
              className="field w-full text-sm"
              value={form.name}
              autoFocus={!editing}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Labelled>
          <Labelled text="Command" optional>
            <textarea
              className="field w-full min-h-[2.75rem] text-[12px] leading-relaxed font-mono"
              placeholder="df -h /"
              spellCheck={false}
              rows={2}
              value={form.command}
              onChange={(e) => set({ command: e.target.value })}
            />
          </Labelled>
          <Labelled text="Instructions" optional>
            <textarea
              className="field w-full min-h-28 text-sm leading-relaxed"
              placeholder="What each run does, as you'd ask an agent"
              value={form.instructions}
              onChange={(e) => set({ instructions: e.target.value })}
            />
          </Labelled>
          <p className="px-1 text-xs text-text-tertiary">{runShape(form)}</p>
        </div>
        <section>
          <h3 className="text-sm font-semibold text-text-primary mb-2">Triggers</h3>
          <AutomationTriggers
            triggers={triggerViews}
            id={editing?.id ?? draft?.id ?? null}
            folder={editing?.folder ?? null}
            onMachine={onMachine}
            panel={PANEL}
            onChange={async (triggers) => {
              set({ triggers });
              return undefined;
            }}
          />
        </section>
        <section>
          <h3 className="text-sm font-semibold text-text-primary mb-2">Where it runs</h3>
          <div className={PANEL}>
            <Row label="Project">
              <Pick
                label="Project"
                value={form.project ?? ''}
                options={[{ value: '', label: 'None' }, ...projects.map((p) => ({ value: p.path, label: p.name }))]}
                onChange={(project) =>
                  set({ project: project || null, ...(project && { machine: machineHostOf(project) ?? LOCAL }) })
                }
              />
            </Row>
            {!form.project && !editing && (
              <Row label="Machine">
                <Pick
                  label="Machine"
                  value={form.machine}
                  options={machineOptions}
                  onChange={(machine) => set({ machine })}
                />
              </Row>
            )}
            {!form.project && (
              <Row label="Starts in">
                <input
                  className="field w-72 !py-1 text-[13px] font-mono"
                  placeholder="Its own folder"
                  value={form.startIn}
                  spellCheck={false}
                  onChange={(e) => set({ startIn: e.target.value })}
                />
              </Row>
            )}
            <Row label="Runs in">
              <Pick
                label="Runs in"
                value={form.sandbox}
                options={[
                  { value: 'default', label: 'The default' },
                  ...SANDBOX_PROVIDER_IDS.map((id) => ({ value: id, label: SANDBOX_LABELS[id] })),
                ]}
                onChange={(sandbox) => set({ sandbox })}
              />
            </Row>
            {hasInstructions && (
              <Row label="Agent">
                <Pick
                  label="Agent"
                  value={form.agent}
                  options={[
                    ...(editing ? [] : [{ value: DEFAULT_AGENT, label: 'The default' } as const]),
                    ...CHAT_AGENT_IDS.map((id) => ({ value: id, label: CHAT_AGENT_LABELS[id] })),
                  ]}
                  onChange={(agent) => set({ agent })}
                />
              </Row>
            )}
          </div>
        </section>
        {draft && (
          <div className="flex gap-3 text-[13px]">
            <span className="w-[5.5rem] shrink-0 text-text-tertiary">Trial run</span>
            <Trial draft={draft} />
          </div>
        )}
        <div className="flex items-center gap-2">
          <div className="flex-1" />
          <button type="button" className="btn-secondary" onClick={() => dismiss(true)}>
            Cancel
          </button>
          {!editing && (
            <button type="button" className="btn-secondary" disabled={!ready || busy} onClick={() => void trial()}>
              {draft ? 'Run another trial' : 'Run a trial'}
            </button>
          )}
          <button type="button" className="btn-primary" disabled={!ready || busy} onClick={() => void createOrSave()}>
            {editing ? 'Save' : 'Create'}
          </button>
        </div>
      </div>
    </DialogOverlay>
  );
}

export function AutomationSheetHost() {
  const request = useSheet((s) => s.request);
  const opened = useSheet((s) => s.opened);
  return request ? <AutomationSheet key={opened} request={request} /> : null;
}
