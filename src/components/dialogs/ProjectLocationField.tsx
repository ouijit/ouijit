import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { FolderBrowser } from './FolderBrowser';
import { useMachineStore } from '../../stores/machineStore';
import { machineNameOf, tildePath } from '../machines/machineState';

/**
 * `location` is null until the default has loaded, which is what forms gate on.
 * On a machine, `host`, choosing browses its folders in `browser`, which the
 * form shows in place of itself until a folder is chosen.
 */
export function useProjectLocation(host: string | null = null): {
  location: string | null;
  loadError: string | null;
  chooseLocation: () => Promise<void>;
  browser: ReactNode;
} {
  const [location, setLocation] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    window.api
      .getDefaultProjectsFolder(host ? `ssh://${host}/~` : undefined)
      .then((folder) => {
        if (!cancelled) setLocation(folder);
      })
      .catch(() => {
        if (!cancelled) setLoadError('Could not load the projects folder. Choose a location.');
      });
    return () => {
      cancelled = true;
    };
  }, [host]);

  const chooseLocation = useCallback(async () => {
    if (host) {
      setBrowsing(true);
      return;
    }
    const result = await window.api.showFolderPicker({
      title: 'Choose Projects Folder',
      buttonLabel: 'Choose',
      defaultPath: location ?? undefined,
    });
    if (!result.canceled && result.filePaths.length > 0) setLocation(result.filePaths[0]);
  }, [host, location]);

  const browser =
    host && browsing ? (
      <FolderBrowser
        host={host}
        action="Choose"
        onCancel={() => setBrowsing(false)}
        onOpen={(folder) => {
          setLocation(folder);
          setLoadError(null);
          setBrowsing(false);
        }}
      />
    ) : null;

  return { location, loadError, chooseLocation, browser };
}

export function ProjectLocationField({
  location,
  onChoose,
  disabled,
}: {
  location: string | null;
  onChoose: () => void;
  disabled?: boolean;
}) {
  const machines = useMachineStore((state) => state.machines);
  const shown = location?.startsWith('ssh://')
    ? `${machineNameOf(location, machines)}:${tildePath(location, machines)}`
    : location;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium text-text-secondary">Location</span>
      <div className="flex items-center gap-2">
        <div
          className="flex-1 min-w-0 h-9 px-4 flex items-center text-xs font-mono text-text-secondary bg-background border border-border rounded-md truncate"
          title={shown ?? undefined}
        >
          <span className="truncate">{shown ?? '…'}</span>
        </div>
        <button className="btn-secondary shrink-0" onClick={onChoose} disabled={disabled}>
          Choose…
        </button>
      </div>
    </div>
  );
}
