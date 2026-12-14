import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { DIALOG_MONO_INPUT_CLASS } from './dialogStyles';
import type { FolderListing } from '../../types';

/** The path on the machine itself, without the `ssh://host` this computer names it by. */
function plain(path: string): string {
  return path.replace(/^ssh:\/\/[^/]+/, '');
}

function tilde(path: string, home: string): string {
  if (path === home) return '~';
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path;
}

function BranchTag({ branch }: { branch: string }) {
  return (
    <span className="ml-auto flex items-center gap-[5px] font-mono text-[11px] text-text-tertiary">
      <Icon name="git-branch" className="w-3 h-3" />
      {branch}
    </span>
  );
}

function FolderRow({
  selected,
  onSelect,
  onEnter,
  children,
  trailing,
}: {
  selected: boolean;
  onSelect: () => void;
  onEnter?: () => void;
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={onSelect}
      onDoubleClick={onEnter}
      className={`h-[30px] flex items-center gap-2.5 px-2.5 rounded-[7px] text-[13.5px] text-text-primary cursor-default select-none ${selected ? 'bg-accent/[0.22]' : 'hover:bg-ink/[0.04]'}`}
    >
      <Icon name="folder" className="w-4 h-4 text-text-secondary" />
      {children}
      {trailing}
      {onEnter && (
        <button
          type="button"
          aria-label="Open folder"
          className={`${trailing ? '' : 'ml-auto '}text-text-tertiary hover:text-text-primary`}
          onClick={(event) => {
            event.stopPropagation();
            onEnter();
          }}
        >
          <Icon name="caret-right" className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}

/**
 * Folders on another machine, to pick one as a project. Paths come and go as
 * `ssh://host/...`, which routes each listing to the machine they name.
 */
export function FolderBrowser({
  host,
  action = 'Open',
  onCancel,
  onOpen,
}: {
  host: string;
  action?: string;
  onCancel: () => void;
  onOpen: (path: string) => void;
}) {
  const remote = useCallback((path: string) => (path.startsWith('ssh://') ? path : `ssh://${host}${path}`), [host]);
  const [target, setTarget] = useState(`ssh://${host}/~`);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [goText, setGoText] = useState('');

  useEffect(() => {
    setTarget(`ssh://${host}/~`);
  }, [host]);

  useEffect(() => {
    let current = true;
    setError(null);
    setSelected(null);
    window.api.machines.listFolder(target).then(
      (answer) => {
        if (!current) return;
        setListing({
          ...answer,
          path: remote(answer.path),
          home: remote(answer.home),
          entries: answer.entries.map((entry) => ({ ...entry, path: remote(entry.path) })),
          recent: answer.recent.map((folder) => ({ ...folder, path: remote(folder.path) })),
        });
        if (answer.recent.length > 0 && plain(answer.path) === plain(answer.home)) {
          setSelected(remote(answer.recent[0].path));
        }
      },
      (failure: unknown) => {
        if (current) setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [target, remote]);

  const home = listing ? plain(listing.home) : '';
  const here = listing ? plain(listing.path) : '';
  const shown = tilde(here, home);
  const atHome = !!listing && here === home;
  const opening = selected ?? listing?.path ?? null;

  const go = () => {
    const text = goText.trim();
    if (!text) return;
    const path = text.startsWith('~') || text.startsWith('/') ? text : `${here}/${text}`;
    setTarget(`ssh://${host}${path.startsWith('/') ? '' : '/'}${path}`);
    setGoText('');
  };

  const crumbs = shown.split('/').reduce<{ label: string; path: string }[]>((list, part, index) => {
    if (index === 0) return [{ label: part || '/', path: part === '~' ? home : '/' }];
    if (!part) return list;
    const parent = list[list.length - 1].path;
    return [...list, { label: parent === '/' ? part : `/${part}`, path: `${parent === '/' ? '' : parent}/${part}` }];
  }, []);

  return (
    <>
      <div
        className="glass-bevel relative border border-bezel rounded-[14px] overflow-hidden"
        style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
      >
        <div className="h-10 flex items-center gap-1.5 px-3.5 font-mono text-[12px] border-b border-separator">
          <button
            type="button"
            aria-label="Home"
            className="text-text-tertiary hover:text-text-primary"
            onClick={() => setTarget(`ssh://${host}/~`)}
          >
            <Icon name="house" className="w-[13px] h-[13px]" />
          </button>
          {listing && (
            <>
              <span className="flex items-center text-text-primary">
                {crumbs.map((crumb) => (
                  <button
                    key={crumb.path}
                    type="button"
                    className="hover:underline"
                    onClick={() => setTarget(remote(crumb.path))}
                  >
                    {crumb.label}
                  </button>
                ))}
              </span>
              {shown !== here && <span className="text-text-tertiary truncate">{here}</span>}
            </>
          )}
        </div>
        <div role="listbox" aria-label="Folders" className="p-1.5 max-h-[22rem] overflow-y-auto">
          {error && <p className="px-2.5 py-2 text-[13px] text-error">{error}</p>}
          {!error && !listing && <p className="px-2.5 py-2 text-[13px] text-text-tertiary">Loading…</p>}
          {listing && atHome && listing.recent.length > 0 && (
            <>
              <div className="text-[11px] font-medium text-text-tertiary px-2.5 pt-2 pb-1">Recent</div>
              {listing.recent.map((folder) => (
                <FolderRow
                  key={folder.path}
                  selected={selected === folder.path}
                  onSelect={() => setSelected(folder.path)}
                  trailing={folder.branch && <BranchTag branch={folder.branch} />}
                >
                  <span className="font-mono text-[12px]">{tilde(plain(folder.path), home)}</span>
                </FolderRow>
              ))}
            </>
          )}
          {listing && (
            <>
              <div
                className={`text-[11px] font-medium text-text-tertiary px-2.5 pb-1 ${atHome && listing.recent.length > 0 ? 'pt-3' : 'pt-2'}`}
              >
                {atHome ? 'Home' : basename(here)}
              </div>
              {listing.entries.map((entry) => (
                <FolderRow
                  key={entry.path}
                  selected={selected === entry.path}
                  onSelect={() => setSelected(entry.path)}
                  onEnter={() => setTarget(entry.path)}
                  trailing={entry.branch && <BranchTag branch={entry.branch} />}
                >
                  {entry.name}
                </FolderRow>
              ))}
              {listing.entries.length === 0 && (
                <p className="px-2.5 py-1.5 text-[13px] text-text-tertiary">No folders here.</p>
              )}
            </>
          )}
        </div>
      </div>
      <form
        className="flex items-center gap-2 mt-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          go();
        }}
      >
        <div className="relative flex-1">
          <Icon
            name="arrow-elbow-down-right"
            className="absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary pointer-events-none"
          />
          <input
            aria-label="Go to folder"
            className={`${DIALOG_MONO_INPUT_CLASS} !pl-9 text-[12.5px]`}
            placeholder="Go to folder…  ~/path/to/repo"
            value={goText}
            onChange={(event) => setGoText(event.target.value)}
          />
        </div>
        <button type="submit" className="btn-secondary btn-compact" disabled={!goText.trim()}>
          Go
        </button>
      </form>
      <div className="flex justify-end gap-2 mt-[18px]">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn-primary" disabled={!opening} onClick={() => opening && onOpen(opening)}>
          {action} {opening ? basename(plain(opening)) : ''}
        </button>
      </div>
    </>
  );
}
