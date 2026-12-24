import { expect, test, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { TitleBar } from '../../components/TitleBarReact';
import { listenForFullscreen } from '../../components/fullscreen';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';

vi.hoisted(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true }));
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
}));

test('the traffic lights get room in the sidebar and the title bar only while they show, which is never in full screen', async () => {
  let report: (isFullscreen: boolean) => void = () => {};
  vi.mocked(window.api.onFullscreenChange).mockImplementation((callback) => {
    report = callback;
    return () => {};
  });
  vi.mocked(window.api.isFullscreen).mockResolvedValue(true);
  useAppStore.setState({ projects: [{ path: '/code/alpha', name: 'Alpha' }] });
  useUIStore.getState().setSidebarShown(true);
  render(
    <>
      <TitleBar />
      <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
    </>,
  );
  const toggleInset = () => screen.getByRole('button', { name: 'Hide sidebar' }).closest('span.flex')!.className;
  const titleInset = () => screen.getByRole('banner').querySelector<HTMLElement>('div')!.style.paddingLeft;

  // Launched, or reloaded, already in full screen: no event says so, the window is asked.
  const stop = listenForFullscreen();
  await act(async () => {});
  expect(toggleInset()).not.toContain('ml-[78px]');

  act(() => report(false));
  expect(toggleInset()).toContain('ml-[78px]');

  act(() => useUIStore.getState().setSidebarShown(false));
  expect(titleInset()).toContain('88px');
  act(() => report(true));
  expect(titleInset()).toContain('16px');
  expect(titleInset()).not.toContain('88px');
  stop();
});
