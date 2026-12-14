import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FileAccessRow } from '../../components/settings/AppSettingsSections';

vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
  setTerminalFontFamily: vi.fn(),
  setTerminalFontSize: vi.fn(),
}));

test('File access says in words whether macOS asks, explains a grant the update left behind, follows the grant as it changes, and always opens Privacy Settings', async () => {
  let access = { app: true, server: false };
  const openSettings = vi.fn(async () => undefined);
  Object.assign(window.api, { fileAccess: { status: async () => access, openSettings } });

  render(<FileAccessRow />);
  await screen.findByText('macOS asks for each folder');
  expect(
    screen.getByText(
      "Ouijit had Full Disk Access before this update. Its background server is listed separately and doesn't have it yet.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Privacy Settings…' }));
  expect(openSettings).toHaveBeenCalledTimes(1);

  access = { app: true, server: true };
  window.dispatchEvent(new Event('focus'));
  await screen.findByText('Full Disk Access is on');
  expect(screen.getByText('Agents and terminals can open any folder without macOS asking.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Open Privacy Settings…' })).toBeTruthy();

  access = { app: false, server: false };
  await waitFor(() => expect(screen.getByText('macOS asks for each folder')).toBeTruthy(), { timeout: 3000 });
  expect(screen.queryByText(/before this update/)).toBeNull();
});
