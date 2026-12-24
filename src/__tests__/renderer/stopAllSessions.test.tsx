import { test, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StopAllDialog } from '../../components/dialogs/StopAllDialog';
import { KeepAwakeLine } from '../../components/settings/AppSettingsSections';
import { useStopAllStore } from '../../stores/stopAllStore';
import type { MachineSessions } from '../../types';

const machine = (host: string | null, name: string, agents: number, terminals: number): MachineSessions => ({
  host,
  name,
  agents,
  working: 0,
  terminals,
  waiting: [],
  sessions: [],
});

const summary = [
  machine(null, 'This Mac', 2, 1),
  machine('devbox', 'devbox', 2, 0),
  machine('gpu-server', 'gpu-server', 1, 0),
  machine('idle-box', 'idle-box', 0, 0),
];

beforeEach(() => {
  useStopAllStore.setState({ target: undefined });
  vi.mocked(window.api.sessions.summary).mockResolvedValue(summary);
  vi.mocked(window.api.sessions.stopAll).mockReset().mockResolvedValue({ left: 0 });
});

test('Stop All lists what runs on each machine, stops it all, and stays open saying what would not stop', async () => {
  render(<StopAllDialog />);
  act(() => useStopAllStore.getState().open(null));

  expect(await screen.findByText('Stop all sessions?')).toBeTruthy();
  expect(
    screen.getByText("Agents and terminals on every machine will be stopped. Work they haven't saved is lost."),
  ).toBeTruthy();
  expect(screen.getByText('2 agents, 1 terminal')).toBeTruthy();
  expect(screen.getByText('2 agents')).toBeTruthy();
  expect(screen.getByText('1 agent')).toBeTruthy();
  expect(screen.queryByText('idle-box')).toBeNull();

  vi.mocked(window.api.sessions.stopAll).mockResolvedValueOnce({ left: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Stop 6 Sessions' }));
  expect(await screen.findByText('1 session could not be stopped.')).toBeTruthy();
  expect(window.api.sessions.stopAll).toHaveBeenCalledWith(null);

  vi.mocked(window.api.sessions.stopAll).mockResolvedValueOnce({ left: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Stop 6 Sessions' }));
  await waitFor(() => expect(useStopAllStore.getState().target).toBeUndefined());
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test("one machine's Stop Sessions names it and stops only there; Cancel stops nothing", async () => {
  render(<StopAllDialog />);
  act(() => useStopAllStore.getState().open('devbox'));

  expect(await screen.findByText('Stop sessions on devbox?')).toBeTruthy();
  expect(
    screen.getByText("Agents and terminals on devbox will be stopped. Work they haven't saved is lost."),
  ).toBeTruthy();
  expect(screen.queryByText('This Mac')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(useStopAllStore.getState().target).toBeUndefined();
  expect(window.api.sessions.stopAll).not.toHaveBeenCalled();

  act(() => useStopAllStore.getState().open('devbox'));
  fireEvent.click(await screen.findByRole('button', { name: 'Stop 2 Sessions' }));
  await waitFor(() => expect(window.api.sessions.stopAll).toHaveBeenCalledWith('devbox'));
});

test('keep-awake says whether it is holding this machine awake, and where agents run on regardless', () => {
  const { container, rerender } = render(<KeepAwakeLine status={{ on: true, here: 2, elsewhere: ['devbox'] }} />);
  expect(container.textContent).toBe('Keeping this computer awake: 2 agents working');
  expect(container.querySelector('.rounded-full')).toBeNull();
  expect(screen.queryByText(/keep running while/)).toBeNull();

  rerender(<KeepAwakeLine status={{ on: true, here: 0, elsewhere: ['devbox', 'gpu-server'] }} />);
  expect(screen.getByText('Not needed right now: no agents are working on this computer.')).toBeTruthy();
  expect(screen.getByText('Agents on devbox and gpu-server keep running while this computer sleeps.')).toBeTruthy();

  rerender(<KeepAwakeLine status={{ on: true, here: 0, elsewhere: [] }} />);
  expect(screen.queryByText(/keep running while/)).toBeNull();
});
