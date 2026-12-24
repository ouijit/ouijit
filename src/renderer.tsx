import './tailwind.css';
import '@xterm/xterm/css/xterm.css';
import { createRoot } from 'react-dom/client';
import { App, Launch } from './App';
import { connectToOuid, useLaunchStore } from './stores/launchStore';
import { initIcons } from './utils/icons';
import { initChat } from './components/chat/chatActions';
import { listenForAutomations } from './stores/automationStore';
import { openTerminalLink } from './links/terminalLink';
import { initThemeSync, initTheme } from './theme/themeManager';
import { useAppStore } from './stores/appStore';
import { useProjectStore } from './stores/projectStore';
import { trackWindowFocus, useTerminalStore } from './stores/terminalStore';
import { useWaitingStore } from './stores/waitingStore';
import { useHomeChatStore } from './stores/homeChatStore';
import { useChatStore } from './stores/chatStore';
import { installNavigationHistory } from './stores/navigationHistory';
import { setTerminalLinkOpener } from './links/terminalLinkOpener';
import { listenForResync, onResync } from './services/serverResync';
import { reloadFrecencyIfUnread } from './utils/paletteFrecency';

listenForResync();
onResync(reloadFrecencyIfUnread);

// Apply the cached theme before first render (no dark flash for light-mode
// users), then reconcile with the persisted settings asynchronously.
initThemeSync();
void connectToOuid().then(() => initTheme());

initIcons();
trackWindowFocus();
initChat();
listenForAutomations();
installNavigationHistory();
setTerminalLinkOpener(openTerminalLink);

// Expose stores for e2e tests
(window as any).__appStore = useAppStore;
(window as any).__projectStore = useProjectStore;
(window as any).__terminalStore = useTerminalStore;
(window as any).__waitingStore = useWaitingStore;
(window as any).__launchStore = useLaunchStore;
(window as any).__homeChatStore = useHomeChatStore;
(window as any).__chatStore = useChatStore;

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <Launch>
      <App />
    </Launch>,
  );
}
