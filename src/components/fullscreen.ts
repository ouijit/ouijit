import { useAppStore } from '../stores/appStore';

/** Keep the store's full-screen flag on the window's, which is what decides whether the traffic lights show. */
export function listenForFullscreen(): () => void {
  const stop = window.api.onFullscreenChange((isFullscreen) => useAppStore.getState().setFullscreen(isFullscreen));
  // A window can open, or its page reload, already in full screen, which no event reports.
  void window.api.isFullscreen().then(
    (isFullscreen) => useAppStore.getState().setFullscreen(isFullscreen),
    () => {},
  );
  return stop;
}
