import { describe, test, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AddProjectDialog } from '../../components/dialogs/AddProjectDialog';
import { useMachineStore } from '../../stores/machineStore';
import { useAppStore } from '../../stores/appStore';
import type { FolderListing, MachineInfo } from '../../types';

function machine(host: string): MachineInfo {
  return {
    host,
    name: host,
    target: `ubuntu@${host}`,
    projects: 0,
    enabled: true,
    added: true,
    status: 'connected',
    forwardAgent: false,
    startAtBoot: false,
  };
}

/**
 * What a remote ouid answers through the router: its home and what is under
 * it come back as `ssh://host/...`, and a folder outside its roots comes back
 * as the machine names it.
 */
const TREE: Record<string, { name: string; branch?: string }[]> = {
  '/home/ubuntu': [{ name: 'datasets' }, { name: 'notebooks', branch: 'main' }, { name: 'work' }],
  '/home/ubuntu/work': [
    { name: 'data-prep', branch: 'dedupe-shards' },
    { name: 'ml-train', branch: 'main' },
  ],
};

function listFolder(target: string): Promise<FolderListing> {
  const asked = target.replace(/^ssh:\/\/gpu-server/, '').replace(/^\/~/, '/home/ubuntu');
  const routed = (path: string) => `ssh://gpu-server${path}`;
  const entries = TREE[asked];
  if (!entries) return Promise.reject(new Error(`ENOENT: no such file or directory, scandir '${asked}'`));
  return Promise.resolve({
    path: routed(asked),
    home: routed('/home/ubuntu'),
    entries: entries.map((entry) => ({ ...entry, path: routed(`${asked}/${entry.name}`) })),
    recent: [{ path: routed('/home/ubuntu/work/ml-train'), branch: 'main' }],
  });
}

describe('adding a project on another machine', () => {
  test('picks the machine, browses its folders and opens the one chosen there', async () => {
    useMachineStore.getState().setMachines([machine('devbox'), machine('gpu-server')]);
    window.api.machines.listFolder = vi.fn(listFolder);
    const onClose = vi.fn();
    render(<AddProjectDialog onClose={onClose} />);

    expect(screen.getByText('Create')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Location' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitemradio', { name: 'This Mac' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'gpu-server' }));

    // Create and Clone work in this computer's projects folder, so a machine offers Open alone.
    expect(screen.queryByText('Create')).toBeNull();
    fireEvent.click(screen.getByText('Open'));
    await screen.findByText('Open a folder');

    const list = screen.getByRole('listbox', { name: 'Folders' });
    await within(list).findByText('Recent');
    expect(within(list).getByText('~/work/ml-train')).toBeTruthy();
    expect(within(list).getByText('Home')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open ml-train' })).toBeTruthy();

    const work = within(list).getByText('work').closest('[role="option"]') as HTMLElement;
    fireEvent.click(within(work).getByRole('button', { name: 'Open folder' }));
    await within(list).findByText('data-prep');
    expect(window.api.machines.listFolder).toHaveBeenLastCalledWith('ssh://gpu-server/home/ubuntu/work');
    expect(within(list).queryByText('Recent')).toBeNull();

    fireEvent.change(screen.getByLabelText('Go to folder'), { target: { value: '~/nowhere' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    await within(list).findByText(/no such file/);
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    await within(list).findByText('Recent');

    fireEvent.click(within(list).getByText('notebooks'));
    fireEvent.click(screen.getByRole('button', { name: 'Open notebooks' }));
    await waitFor(() =>
      expect(onClose).toHaveBeenCalledWith({ kind: 'add-path', projectPath: 'ssh://gpu-server/home/ubuntu/notebooks' }),
    );
  });

  test('Add machine… leaves for Settings › Machines with its Host field asked for', async () => {
    useMachineStore.getState().setMachines([]);
    const onClose = vi.fn();
    const before = useMachineStore.getState().addRequested;
    render(<AddProjectDialog onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Location' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add machine…' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    expect(onClose).toHaveBeenCalledWith(null);
    expect(useAppStore.getState().selection).toEqual({ kind: 'app-settings' });
    expect(useMachineStore.getState().addRequested).toBe(before + 1);
  });
});
