import { describe, test, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MachinesSettingsSection } from '../../components/settings/MachinesSettingsSection';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import type { MachineInfo } from '../../types';

vi.mock('../../components/terminal/terminalActions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/terminal/terminalActions')>()),
  addProjectTerminal: vi.fn(),
}));

function machine(host: string, over: Partial<MachineInfo> = {}): MachineInfo {
  return { host, enabled: true, added: false, status: 'idle', forwardAgent: false, startAtBoot: false, ...over };
}

const row = (host: string) =>
  screen.getAllByTestId('machine-row').find((el) => el.textContent?.startsWith(host)) as HTMLElement;

describe('Settings › Machines', () => {
  test('each machine says what it needs and offers the one fix, and a typed target can be added', async () => {
    const machines = [
      machine('fresh', { status: 'needs_install', installs: 'Copies Ouijit 1.2.0 to ~/.ouijit/ouid.' }),
      machine('old', { status: 'connected', version: '1.1.0', update: { from: '1.1.0', to: '1.2.0' } }),
      machine('locked', { status: 'needs_login', detail: 'SSH needs you to log in' }),
      machine('swapped', { status: 'rebuilt' }),
      machine('linux', {
        status: 'connected',
        linger: 'sudo loginctl enable-linger -- me',
        noSandbox: 'No sandbox here: nono could not be verified (offline)',
        forwardAgent: true,
      }),
      machine('elsewhere', { enabled: false }),
    ];
    vi.mocked(window.api.machines.list).mockResolvedValue(machines);
    vi.mocked(window.api.machines.loginCommand).mockResolvedValue({
      command: 'ssh -S x locked exit',
      cwd: '/Users/me',
    });
    render(<MachinesSettingsSection />);
    await screen.findByText(/keep running while this computer sleeps/);

    expect(row('fresh').textContent).toContain('Copies Ouijit 1.2.0 to ~/.ouijit/ouid.');
    fireEvent.click(within(row('fresh')).getByRole('button', { name: 'Install' }));
    expect(window.api.machines.install).toHaveBeenCalledWith('fresh');

    fireEvent.click(within(row('old')).getByRole('button', { name: 'Update to 1.2.0' }));
    expect(window.api.machines.install).toHaveBeenCalledWith('old');

    fireEvent.click(within(row('locked')).getByRole('button', { name: 'Log in' }));
    await waitFor(() =>
      expect(addProjectTerminal).toHaveBeenCalledWith(
        '/Users/me',
        expect.objectContaining({ command: 'ssh -S x locked exit' }),
        { label: 'Log in to locked' },
      ),
    );

    expect(row('swapped').textContent).toContain('rebuilt or replaced');
    fireEvent.click(within(row('swapped')).getByRole('button', { name: 'Connect' }));
    expect(window.api.machines.trust).toHaveBeenCalledWith('swapped');

    const linux = row('linux');
    expect(linux.textContent).toContain('Agents on linux stop when you disconnect');
    expect(linux.textContent).toContain('sudo loginctl enable-linger -- me');
    expect(linux.textContent).toContain('nono could not be verified');
    expect(
      within(linux)
        .getByRole('switch', { name: /Forward SSH agent/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(linux).getByRole('switch', { name: /Start at boot/ }));
    expect(window.api.machines.setOption).toHaveBeenCalledWith('linux', 'startAtBoot', true);

    expect(within(row('elsewhere')).queryByRole('switch', { name: /Forward SSH agent/ })).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: 'Add a machine' }), { target: { value: 'me@lab:2222' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add machine' }));
    expect(window.api.machines.add).toHaveBeenCalledWith('me@lab:2222');
  });
});
