import { useState, type ReactNode } from 'react';
import { ScriptList } from '../scripts/ScriptList';
import { HookList, type HookEntry } from '../scripts/HookList';
import { HookRowView } from '../scripts/HookRowView';
import { RemoveProjectRow } from '../scripts/RemoveProjectRow';
import { SandboxSection } from '../scripts/SandboxSection';
import { ExperimentalFeaturesSection } from '../scripts/ExperimentalFeaturesSection';
import { LinearScopeSection } from '../linear/LinearScopeSection';
import { WorktreeSection } from '../scripts/WorktreeSection';
import { ProjectIconSection } from '../scripts/ProjectIconSection';
import { LensList } from '../scripts/LensList';
import { LensAgentRow } from '../scripts/LensAgentRow';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { SANDBOX_LABELS } from '../../types';
import { SettingsTrigger } from '../ui/SettingsTrigger';
import { AgentPicker } from '../chat/AgentPicker';
import { ChatHookDialog } from '../dialogs/ChatHookDialog';
import { saveTaskOpening, useProjectConfig } from '../../stores/projectDataStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import {
  CHAT_HOOK_LABELS,
  CHAT_HOOK_TYPES,
  DEFAULT_TASK_OPENING,
  type ChatHookType,
  type TaskOpening,
  type TaskSurface,
} from '../../chat/preferences';

export const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

export function Part({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className={`text-sm font-semibold text-text-primary ${description ? 'mb-1' : 'mb-3'}`}>{title}</h2>
      {description && <p className="text-xs text-text-tertiary mb-3">{description}</p>}
      {children}
    </section>
  );
}

const LIFECYCLE_HOOKS: HookEntry[] = [
  { type: 'start', label: 'Start', description: 'Runs when a task moves to In Progress' },
  { type: 'continue', label: 'Continue', description: 'Runs when reopening an In Progress task' },
  { type: 'review', label: 'Review', description: 'Runs when a task moves to In Review' },
  { type: 'done', label: 'Done', description: 'Runs when a task moves to Done' },
];

const RUN_HOOK: HookEntry[] = [{ type: 'run', label: 'Run', description: 'Opens from New tab' }];

const EDITOR_HOOK: HookEntry[] = [
  { type: 'editor', label: 'Editor', description: 'Opens the task worktree in your editor' },
];

export function ProjectGeneralSettings({ projectPath }: { projectPath: string }) {
  return (
    <>
      <Part title="Appearance" description="How this project looks in the sidebar.">
        <ProjectIconSection projectPath={projectPath} />
      </Part>
      <Part title="Editor" description="Command to open task worktrees in your editor.">
        <HookList projectPath={projectPath} hooks={EDITOR_HOOK} />
      </Part>
      <Part title="Experimental" description="Unstable features that may change or be removed in future releases.">
        <ExperimentalFeaturesSection projectPath={projectPath} />
      </Part>
      <section>
        <RemoveProjectRow projectPath={projectPath} />
      </section>
    </>
  );
}

function TaskOpeningPanel({ projectPath }: { projectPath: string }) {
  const taskAgent = useHomeChatStore((s) => s.taskAgent);
  const opening = useProjectConfig(projectPath)?.taskOpening ?? DEFAULT_TASK_OPENING;
  const update = (patch: Partial<TaskOpening>) => void saveTaskOpening(projectPath, { ...opening, ...patch });
  const [openInOpen, setOpenInOpen] = useState(false);
  return (
    <div className={PANEL}>
      <div className="flex items-center gap-4 px-4 py-3">
        <div className="flex-1 min-w-0">
          <div className="text-sm text-text-primary">Open in</div>
          <div className="text-xs text-text-tertiary mt-0.5">A task can have more of either, from its menu.</div>
        </div>
        <MenuPopover
          open={openInOpen}
          onOpenChange={setOpenInOpen}
          className="w-40"
          trigger={(ref) => (
            <SettingsTrigger
              triggerRef={ref}
              label="Choose where new tasks open"
              value={opening.surface === 'chat' ? 'Chat' : 'Terminal'}
              open={openInOpen}
              onToggle={() => setOpenInOpen(!openInOpen)}
            />
          )}
        >
          {(['terminal', 'chat'] as TaskSurface[]).map((surface) => (
            <MenuItem
              key={surface}
              label={surface === 'chat' ? 'Chat' : 'Terminal'}
              selected={opening.surface === surface}
              onClick={() => {
                setOpenInOpen(false);
                update({ surface });
              }}
            />
          ))}
        </MenuPopover>
      </div>
      <AgentPicker
        label="Chat agent"
        withOptions={false}
        agent={opening.agent}
        appDefault={taskAgent}
        ariaLabel="Choose the task chat agent"
        projectPath={projectPath}
        onChange={(agent) => update({ agent })}
      />
    </div>
  );
}

const CHAT_HOOK_DESCRIPTIONS = Object.fromEntries(
  LIFECYCLE_HOOKS.map(({ type, description }) => [type, description]),
) as Record<ChatHookType, string>;

function ChatHookList({ projectPath }: { projectPath: string }) {
  const { chatHooks } = useProjectConfig(projectPath)?.taskOpening ?? DEFAULT_TASK_OPENING;
  const [editing, setEditing] = useState<ChatHookType | null>(null);
  return (
    <>
      <div className={PANEL}>
        {CHAT_HOOK_TYPES.map((type) => (
          <HookRowView
            key={type}
            label={CHAT_HOOK_LABELS[type]}
            description={CHAT_HOOK_DESCRIPTIONS[type]}
            command={chatHooks[type].script || undefined}
            message={chatHooks[type].message || undefined}
            sandboxLabel={chatHooks[type].sandbox ? SANDBOX_LABELS[chatHooks[type].sandbox] : undefined}
            onAction={() => setEditing(type)}
          />
        ))}
      </div>
      {editing && <ChatHookDialog projectPath={projectPath} hookType={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

export function ProjectTasksSettings({ projectPath }: { projectPath: string }) {
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  return (
    <>
      {chatEnabled && (
        <Part title="New tasks">
          <TaskOpeningPanel projectPath={projectPath} />
        </Part>
      )}
      <Part title="Terminal hooks" description="For tasks that open in a terminal.">
        <HookList projectPath={projectPath} hooks={LIFECYCLE_HOOKS} />
      </Part>
      {chatEnabled && (
        <Part
          title="Chat hooks"
          description="For tasks that open as a chat. The script runs on the task's chat, then the message is sent to it."
        >
          <ChatHookList projectPath={projectPath} />
        </Part>
      )}
      <Part title="Worktrees" description="How task worktrees are created from this project.">
        <WorktreeSection projectPath={projectPath} />
      </Part>
    </>
  );
}

export function ProjectScriptsSettings({ projectPath }: { projectPath: string }) {
  return (
    <Part title="Run commands" description="Listed in New tab, beside any terminal or chat.">
      <div className={PANEL}>
        <HookList projectPath={projectPath} hooks={RUN_HOOK} bare />
        <ScriptList projectPath={projectPath} bare />
      </div>
    </Part>
  );
}

export function ProjectLensesSettings({ projectPath }: { projectPath: string }) {
  return (
    <Part
      title="Lenses"
      description="Ways of reading a diff. Each is a command that reads the change and says what its parts are, so the diff can be shown in that order instead of a list of files."
    >
      <LensList projectPath={projectPath} />
      <div className="mt-3 -ml-2.5">
        <LensAgentRow projectPath={projectPath} />
      </div>
    </Part>
  );
}

export function ProjectSandboxSettings({ projectPath }: { projectPath: string }) {
  return <SandboxSection projectPath={projectPath} />;
}

export function ProjectLinearSettings({ projectPath }: { projectPath: string }) {
  return (
    <Part title="Linear" description="Which Linear issues show in this project.">
      <LinearScopeSection projectPath={projectPath} />
    </Part>
  );
}
