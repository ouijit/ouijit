import type { SandboxCliAccess, SandboxProviderId } from '../../types';
import { SANDBOX_LABELS, SANDBOX_PROVIDER_IDS } from '../../types';
import { setDefaultSandbox, setSandboxCliAccess, useProjectConfig } from '../../stores/projectDataStore';
import { QuietPicker } from '../ui/QuietPicker';
import { SandboxProfileRow } from './SandboxProfileRow';
import { CustomLauncherRow } from './CustomLauncherRow';
import { CARD } from './sandboxStyles';

const CLI_ACCESS: Record<SandboxCliAccess, { label: string; detail: string }> = {
  read: {
    label: 'View',
    detail:
      "Sees its own task and the project's pull requests and issues. Can draft comments and ask you to run things.",
  },
  task: {
    label: 'Own task',
    detail: 'What View allows, plus moving, renaming and describing its own task and adding to-dos.',
  },
  all: {
    label: 'Whole board',
    detail:
      'What View allows, plus starting and moving tasks across projects. Anything outside its sandbox waits for you.',
  },
};

const CHAT_VIEW_DETAIL = 'Sees every project. Can draft comments and ask you to run things.';

export function SandboxSection({ projectPath }: { projectPath: string }) {
  const config = useProjectConfig(projectPath);
  const defaultSandbox = config?.defaultSandbox ?? 'none';
  const cliAccess = config?.sandboxCliAccess ?? 'read';
  const defaultStatus = config?.sandboxStatuses.find((status) => status.providerId === defaultSandbox);
  const defaultUnavailable = defaultSandbox !== 'none' && defaultStatus && !defaultStatus.available;

  return (
    <div className={CARD}>
      <div className="flex items-center gap-4 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm text-text-primary">Default</div>
          <div className={`mt-0.5 text-xs ${defaultUnavailable ? 'text-error' : 'text-text-tertiary'}`}>
            {defaultUnavailable
              ? [`${SANDBOX_LABELS[defaultSandbox]} can't run.`, defaultStatus.detail?.replace(/\.?$/, '.')]
                  .filter(Boolean)
                  .join(' ')
              : 'Where terminals, hooks and scripts run.'}
          </div>
        </div>
        <QuietPicker<SandboxProviderId>
          inSettings
          label="Default"
          value={defaultSandbox}
          options={SANDBOX_PROVIDER_IDS}
          optionLabel={(id) => SANDBOX_LABELS[id]}
          onChange={(id) => void setDefaultSandbox(projectPath, id)}
        />
      </div>
      <SandboxProfileRow projectPath={projectPath} />
      <CustomLauncherRow projectPath={projectPath} />
      <CliAccessRow value={cliAccess} onChange={(level) => void setSandboxCliAccess(projectPath, level)} />
    </div>
  );
}

export function CliAccessRow({
  value,
  onChange,
  levels = ['read', 'task', 'all'],
  forChat = false,
}: {
  value: SandboxCliAccess;
  onChange: (level: SandboxCliAccess) => void;
  levels?: SandboxCliAccess[];
  forChat?: boolean;
}) {
  const detail = (level: SandboxCliAccess) =>
    forChat && level === 'read' ? CHAT_VIEW_DETAIL : CLI_ACCESS[level].detail;
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm text-text-primary">Ouijit CLI access</div>
        <div className="mt-0.5 text-xs text-text-tertiary">{detail(value)}</div>
      </div>
      <QuietPicker<SandboxCliAccess>
        inSettings
        label="Ouijit CLI access"
        value={value}
        options={levels}
        optionLabel={(level) => CLI_ACCESS[level].label}
        optionDetail={detail}
        onChange={onChange}
      />
    </div>
  );
}
