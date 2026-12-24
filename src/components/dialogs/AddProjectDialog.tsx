import { useState, useEffect, useCallback } from 'react';
import { DialogOverlay } from './DialogOverlay';
import { Icon } from '../terminal/Icon';
import { NewProjectForm } from './NewProjectForm';
import { CloneFromGithubForm } from './CloneFromGithubForm';
import { FolderBrowser } from './FolderBrowser';
import { LocationPicker, LocationRow } from './LocationPicker';
import { ProjectSourceList, type ProjectSourceKind } from '../projectSources';
import { openAddMachine } from '../settings/SettingsView';

/**
 * What the caller has to act on. Opening a folder here is handed back rather
 * than handled: the picker is an OS window, and a folder that turns out not to
 * be a git repo has its own recovery dialog to run afterwards.
 */
export type AddProjectResult =
  | { kind: 'add-existing' }
  | { kind: 'add-path'; projectPath: string }
  | { kind: 'created'; projectPath: string }
  | { kind: 'cloning'; projectPath: string };

export type AddProjectStep = 'choose' | 'create' | 'clone' | 'browse';

const TITLES: Record<AddProjectStep, string> = {
  choose: 'Add a project',
  create: 'New project',
  clone: 'Clone from GitHub',
  browse: 'Open a folder',
};

export function AddProjectDialog({
  initialStep = 'choose',
  initialHost = null,
  onClose,
}: {
  initialStep?: AddProjectStep;
  initialHost?: string | null;
  onClose: (result: AddProjectResult | null) => void;
}) {
  const [step, setStep] = useState<AddProjectStep>(initialStep);
  const [host, setHost] = useState<string | null>(initialHost);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
  }, []);

  const dismiss = useCallback(
    (result: AddProjectResult | null) => {
      setVisible(false);
      setTimeout(() => onClose(result), 200);
    },
    [onClose],
  );

  const choose = useCallback(
    (kind: ProjectSourceKind) => {
      if (kind !== 'add-existing') setStep(kind);
      else if (host) setStep('browse');
      else dismiss({ kind: 'add-existing' });
    },
    [dismiss, host],
  );

  const addMachine = useCallback(() => {
    dismiss(null);
    openAddMachine();
  }, [dismiss]);

  const changeHost = useCallback((next: string | null) => {
    setHost(next);
    if (!next) setStep('choose');
  }, []);

  // Only a step reached from the chooser can go back to it; opening the dialog
  // straight into a form means the choice was already made elsewhere.
  const canGoBack = step !== 'choose' && initialStep === 'choose';
  const location = <LocationPicker host={host} onChange={changeHost} onAddMachine={addMachine} />;

  return (
    <DialogOverlay visible={visible} onDismiss={() => dismiss(null)} maxWidth={step === 'browse' ? 560 : 480}>
      <div className="relative flex items-center justify-center mb-4">
        {canGoBack && (
          <button
            className="absolute left-0 w-7 h-7 flex items-center justify-center rounded-md text-text-tertiary hover:text-text-primary hover:bg-ink/[0.06] transition-colors duration-100"
            aria-label="Back"
            onClick={() => setStep('choose')}
          >
            <Icon name="arrow-left" className="w-4 h-4" />
          </button>
        )}
        <h2 className="text-lg font-semibold text-text-primary text-center">{TITLES[step]}</h2>
      </div>

      {step === 'choose' && (
        <>
          <LocationRow>{location}</LocationRow>
          <ProjectSourceList onChoose={choose} />
        </>
      )}
      {step === 'browse' && host && (
        <>
          <LocationRow>{location}</LocationRow>
          <FolderBrowser
            host={host}
            onCancel={() => dismiss(null)}
            onOpen={(projectPath) => dismiss({ kind: 'add-path', projectPath })}
          />
        </>
      )}
      {step === 'create' && (
        <NewProjectForm
          host={host}
          onCancel={() => dismiss(null)}
          onCreated={(projectPath) => dismiss({ kind: 'created', projectPath })}
        />
      )}
      {step === 'clone' && (
        <CloneFromGithubForm
          host={host}
          onCancel={() => dismiss(null)}
          onStarted={(projectPath) => dismiss({ kind: 'cloning', projectPath })}
        />
      )}
    </DialogOverlay>
  );
}
