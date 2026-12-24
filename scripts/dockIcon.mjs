/**
 * Stops a script that launches the packaged app on someone's Mac unasked. The
 * app hides its window, but its icon still shows in the Dock for a moment:
 * macOS reads LSUIElement from the Info.plist, which the signature covers.
 */
export function askForDockIcon() {
  if (process.platform !== 'darwin' || process.env.CI || process.env.OUIJIT_DOCK_ICON === '1') return;
  console.error('This launches the packaged app, whose icon shows in the Dock. Set OUIJIT_DOCK_ICON=1 to run it.');
  process.exit(1);
}
