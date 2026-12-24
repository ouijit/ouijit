import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MachinesSettingsSection } from '../../components/settings/MachinesSettingsSection';
import { MachineSheet } from '../../components/machines/MachineSheet';
import { ConfirmPrompts } from '../../components/dialogs/ConfirmDialog';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import { useMachineStore } from '../../stores/machineStore';
import { useStopAllStore } from '../../stores/stopAllStore';
import type { MachineInfo } from '../../types';

vi.mock('../../components/terminal/terminalActions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/terminal/terminalActions')>()),
  addProjectTerminal: vi.fn(),
}));

function machine(host: string, over: Partial<MachineInfo> = {}): MachineInfo {
  return {
    host,
    enabled: true,
    added: true,
    status: 'connected',
    forwardAgent: false,
    startAtBoot: false,
    name: host,
    target: `ubuntu@${host}.lan`,
    projects: 1,
    version: '45.2.3+20261201',
    system: 'Ubuntu 24.04, x86_64',
    sandbox: '0.9.2',
    ...over,
  };
}

const row = (name: string) =>
  screen.getAllByTestId('machine-row').find((el) => el.textContent?.startsWith(name)) as HTMLElement;

function openSheet(info: MachineInfo) {
  act(() => {
    useMachineStore.setState({ machines: [info] });
    useMachineStore.getState().openSheet(info.host);
  });
  return screen.getByTestId('machine-sheet');
}

beforeEach(() => {
  act(() => useMachineStore.setState({ machines: [], sheet: null }));
});

describe('Settings › Machines', () => {
  test('a machine is added by host and name, shows its progress, asks before installing, and says why it failed with nothing saved', async () => {
    vi.mocked(window.api.machines.sshHosts).mockResolvedValue([
      { host: 'gpu-server', target: 'ubuntu@10.0.4.21' },
      { host: 'gpu-spare', target: 'ubuntu@10.0.4.22' },
      { host: 'devbox', target: 'dev@10.0.4.12' },
    ]);
    let push: (machines: MachineInfo[]) => void = () => {};
    vi.mocked(window.api.machines.onChanged).mockImplementation((callback) => {
      push = callback;
      return () => {};
    });
    vi.mocked(window.api.machines.list).mockResolvedValue([
      machine('devbox', { target: 'dev@10.0.4.12' }),
      machine('lab', { noSandbox: 'nono could not be verified', linger: 'sudo loginctl enable-linger me' }),
    ]);
    vi.mocked(window.api.machines.loginCommand).mockResolvedValue({ command: 'ssh -S x gpu exit', cwd: '/Users/me' });
    render(<MachinesSettingsSection />);
    await screen.findByText('Ouijit asks before installing anything there.', { exact: false });

    // State is said in words, with no dot beside it.
    expect(row('devbox').textContent).toBe('devboxdev@10.0.4.12Connected · Ouijit 45.2.3 · 1 project');
    expect(row('lab').textContent).toContain(
      'Connected · Ouijit 45.2.3 · 1 project · unsandboxed · agents stop at logout',
    );
    expect(row('devbox').querySelector('.rounded-full')).toBeNull();
    // Opening Settings asks each machine again whether its agents are signed in.
    expect(window.api.machines.refreshAgents).toHaveBeenCalled();
    fireEvent.click(row('devbox'));
    expect(useMachineStore.getState().sheet).toBe('devbox');

    const host = screen.getByRole('combobox');
    fireEvent.change(host, { target: { value: 'gp' } });
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['gpu-serverubuntu@10.0.4.21', 'gpu-spareubuntu@10.0.4.22']);
    expect(screen.getByText('From ~/.ssh/config')).toBeTruthy();
    fireEvent.keyDown(host, { key: 'Enter' });
    expect((host as HTMLInputElement).value).toBe('gpu-server');
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'trainer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add machine' }));
    expect(window.api.machines.add).toHaveBeenCalledWith('gpu-server', 'trainer');

    const adding = (over: Partial<MachineInfo>) => machine('gpu-server', { name: 'trainer', added: false, ...over });
    act(() => push([machine('devbox'), adding({ adding: { step: 'installing' } })]));
    const steps = row('trainer');
    expect(within(steps).getByText('Connected')).toBeTruthy();
    expect(steps.querySelector('[aria-current="step"]')?.textContent).toBe('Installing Ouijit');
    fireEvent.click(within(steps).getByRole('button', { name: 'Cancel' }));
    expect(window.api.machines.cancelAdd).toHaveBeenCalledWith('gpu-server');

    act(() =>
      push([
        machine('devbox'),
        adding({
          adding: {
            step: 'connecting',
            consent: [
              { what: 'Ouijit 45.2.3 for Linux x86_64', where: '~/.ouijit/ouid/ouid', size: '41 MB' },
              { what: 'Settings and session data', where: '~/.ouijit/' },
            ],
          },
        }),
      ]),
    );
    const consent = row('trainer');
    expect(consent.textContent).toContain("Reached trainer. Ouijit isn't installed there yet.");
    expect(consent.textContent).toContain('~/.ouijit/ouid/ouid41 MB');
    fireEvent.click(within(consent).getByRole('button', { name: 'Install' }));
    expect(window.api.machines.install).toHaveBeenCalledWith('gpu-server');

    act(() =>
      push([
        machine('devbox'),
        adding({
          adding: {
            step: 'connecting',
            error: {
              reason: 'Needs login: ssh asked for your key passphrase.',
              hint: 'Log in once in Terminal, then try again. Nothing was saved.',
              login: true,
            },
          },
        }),
      ]),
    );
    const failed = row('trainer');
    expect(failed.textContent).toContain('Needs login: ssh asked for your key passphrase.');
    expect(failed.textContent).toContain('Nothing was saved.');
    fireEvent.click(within(failed).getByRole('button', { name: 'Log in' }));
    await waitFor(() =>
      expect(addProjectTerminal).toHaveBeenCalledWith(
        '/Users/me',
        expect.objectContaining({ command: 'ssh -S x gpu exit' }),
        { label: 'Log in to gpu-server' },
      ),
    );
    fireEvent.click(within(failed).getByRole('button', { name: 'Try Again' }));
    expect(window.api.machines.add).toHaveBeenLastCalledWith('gpu-server', 'trainer');
    fireEvent.click(within(failed).getByRole('button', { name: 'Dismiss' }));
    expect(window.api.machines.cancelAdd).toHaveBeenCalledTimes(2);
  });

  test("a machine's sheet shows what runs there and leads with the one thing that needs the user", async () => {
    vi.mocked(window.api.sessions.summary).mockResolvedValue([
      { host: 'devbox', name: 'devbox', agents: 2, working: 1, terminals: 1, waiting: [] },
    ]);
    render(
      <>
        <MachineSheet />
        <ConfirmPrompts />
      </>,
    );

    let sheet = openSheet(
      machine('devbox', {
        target: 'dev@10.0.4.12',
        startAtBoot: true,
        lingerChecked: Date.now(),
        agents: [
          { agent: 'claude', version: '2.1.4', installed: true },
          { agent: 'codex', installed: false },
        ],
      }),
    );
    expect(sheet.textContent).toContain('Connected · Ouijit 45.2.3 · Ubuntu 24.04, x86_64');
    await within(sheet).findByText('2 agents, 1 terminal');
    expect(sheet.textContent).toContain('Claude Code 2.1.4');
    expect(sheet.textContent).not.toContain('Codex');
    expect(sheet.textContent).toContain('nono 0.9.2 · checksum verified');
    expect(sheet.textContent).toContain('Agents keep running');
    expect(within(sheet).getByRole('button', { name: 'Up to Date' })).toHaveProperty('disabled', true);
    fireEvent.click(within(sheet).getByRole('switch', { name: /Forward SSH agent/ }));
    expect(window.api.machines.setOption).toHaveBeenCalledWith('devbox', 'forwardAgent', true);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop Sessions Here' }));
    expect(useStopAllStore.getState().target).toBe('devbox');

    sheet = openSheet(machine('devbox', { version: '44.0.1', update: { from: '44.0.1', to: '45.2.3' } }));
    expect(sheet.textContent).toContain('Connected · Ouijit 44.0.1· 45.2.3 is available');
    expect(within(sheet).queryByTestId('machine-attention')).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Update…' }));
    expect(sheet.textContent).toContain('Ouijit 45.2.3 is on this Mac. devbox has 44.0.1.');
    expect(window.api.machines.install).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Not Now' }));
    expect(within(sheet).queryByTestId('machine-attention')).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Update…' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Update devbox' }));
    expect(window.api.machines.install).toHaveBeenCalledWith('devbox');

    sheet = openSheet(machine('devbox', { updatingTo: '45.2.3' }));
    expect(sheet.textContent).toContain('Updating to 45.2.3');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel Update' }));
    expect(window.api.machines.cancelUpdate).toHaveBeenCalledWith('devbox');

    sheet = openSheet(
      machine('devbox', { status: 'rebuilt', identity: { was: '7f3a·91c2', now: 'e04b·5d18' }, lastSeen: Date.now() }),
    );
    expect(sheet.textContent).toContain('A different Ouijit answered at devbox');
    expect(sheet.textContent).toContain('Was 7f3a·91c2 · now e04b·5d18');
    expect(sheet.textContent).toContain('Last connected');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Connect' }));
    expect(window.api.machines.trust).toHaveBeenCalledWith('devbox');

    sheet = openSheet(
      machine('devbox', {
        system: 'Ubuntu 22.04, arm64',
        sandbox: undefined,
        noSandbox: "No sandbox here: nono could not be verified (checksum didn't match the pinned build)",
      }),
    );
    expect(sheet.textContent).toContain("nono couldn't be verified for Linux arm64");
    expect(sheet.textContent).toContain("Not available · checksum didn't match the pinned build");
    await within(sheet).findByText('2 agents, 1 terminal, unsandboxed');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Try Again' }));
    expect(window.api.machines.retrySandbox).toHaveBeenCalledWith('devbox');

    sheet = openSheet(
      machine('devbox', {
        linger: 'sudo loginctl enable-linger ubuntu',
        lingerChecked: Date.now() - 60_000,
        home: 'ssh://devbox/home/ubuntu',
      }),
    );
    expect(sheet.textContent).toContain('Agents on devbox stop when you disconnect');
    expect(sheet.textContent).toContain('Agents stop · checked 1 min ago');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Open Terminal on devbox' }));
    await waitFor(() =>
      expect(addProjectTerminal).toHaveBeenCalledWith('ssh://devbox/home/ubuntu', undefined, {
        label: 'Terminal on devbox',
      }),
    );

    vi.mocked(window.api.machines.remove).mockResolvedValueOnce({ removed: false, uninstalled: false, machines: [] });
    sheet = openSheet(machine('devbox', { status: 'unreachable' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Remove devbox…' }));
    expect(await screen.findByText('Agents and terminals on devbox stop.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dialog-confirm'));
    expect(await screen.findByText("Can't reach devbox")).toBeTruthy();
    expect(window.api.machines.remove).toHaveBeenCalledWith('devbox');
    fireEvent.click(screen.getByTestId('dialog-confirm'));
    await waitFor(() => expect(window.api.machines.remove).toHaveBeenLastCalledWith('devbox', true));
    await waitFor(() => expect(window.api.refreshProjects).toHaveBeenCalled());
  });
});
