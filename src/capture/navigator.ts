/**
 * Renderer-side capture navigator: listens for `capture:navigate` IPC events
 * from the external driver and reshapes the stores to render a given scene.
 *
 * This is only wired up when `window.api.capture` is present (capture mode).
 * Production builds omit the listener entirely because the preload still
 * exposes it but the main-process route never fires.
 */

import log from 'electron-log/renderer';
import { useAppStore } from '../stores/appStore';
import { useProjectStore } from '../stores/projectStore';
import { useExperimentalStore } from '../stores/experimentalStore';
import { useTerminalStore, DEFAULT_DISPLAY_STATE } from '../stores/terminalStore';
import { useCanvasStore } from '../stores/canvasStore';
import { PANEL_SPLIT_DEFAULT, SIDEBAR_DEFAULT_WIDTH, useUIStore } from '../stores/uiStore';
import { useGithubStore } from '../stores/githubStore';
import { useLinearStore } from '../stores/linearStore';
import { freezeForCapture } from './frozen';
import { usePanelStore } from '../stores/panelStore';
import { previewTheme } from '../theme/themeManager';
import { isThemePreference } from '../theme/themes';
import { OuijitTerminal } from '../components/terminal/terminalReact';
import { terminalInstances } from '../components/terminal/terminalRegistry';
import { useChatStore } from '../stores/chatStore';
import { useHomeChatStore } from '../stores/homeChatStore';
import { useWaitingStore } from '../stores/waitingStore';
import { useOrchestrationStore } from '../stores/orchestrationStore';
import { useAutomationStore } from '../stores/automationStore';
import type {
  CaptureAskSeed,
  CaptureChatSeed,
  CaptureHomeChatSeed,
  CaptureNavigatePayload,
  CaptureOverviewSeed,
  CaptureTerminalSeed,
} from './types';

const captureLog = log.scope('capture');

function seedTerminal(projectPath: string, seed: CaptureTerminalSeed): void {
  const store = useTerminalStore.getState();
  store.addTerminal(projectPath, seed.ptyId, {
    ...DEFAULT_DISPLAY_STATE,
    ptyId: seed.ptyId,
    projectPath,
    taskId: seed.taskId,
    label: seed.label,
    status: seed.status ?? 'ready',
    worktreeBranch: seed.worktreeBranch ?? null,
    sandboxProvider: seed.sandboxProvider,
  });

  const term = new OuijitTerminal({
    projectPath,
    label: seed.label,
    taskId: seed.taskId,
    sandbox: seed.sandboxProvider,
    worktreeBranch: seed.worktreeBranch,
    worktreePath: seed.worktreePath,
    ptyId: seed.ptyId,
    initialStatus: seed.status ?? 'ready',
  });
  term.openTerminal();
  if (seed.planPath) {
    term.panelFullWidth = false;
    term.addPlanPanel(seed.planPath, seed.planPanelOpen ?? false);
  }
  terminalInstances.set(seed.ptyId, term);

  if (seed.content) {
    // Hide xterm's own cursor: canned screens draw their own, and the real one
    // would sit after the last written character, outside the mock input.
    term.xterm.write(seed.content + '\x1b[?25l');
  }
}

function seedChat(sceneProject: string, seed: CaptureChatSeed): void {
  const projectPath = seed.projectPath ?? sceneProject;
  useChatStore.getState().adopt({ info: { ...seed.info, projectPath }, nodes: seed.nodes, seq: 0 });
  if (terminalInstances.has(seed.ptyId)) return;
  useTerminalStore.getState().addTerminal(projectPath, seed.ptyId, {
    ...DEFAULT_DISPLAY_STATE,
    ptyId: seed.ptyId,
    projectPath,
    taskId: seed.taskId,
    label: seed.label,
    status: seed.info.status === 'running' ? 'thinking' : 'ready',
    worktreeBranch: seed.worktreeBranch ?? null,
    surface: 'chat',
    ...(seed.unread && { statusSince: Date.now(), lastViewedAt: 0 }),
  });
  const term = new OuijitTerminal({
    projectPath,
    label: seed.label,
    taskId: seed.taskId,
    worktreeBranch: seed.worktreeBranch,
    worktreePath: seed.worktreePath,
    ptyId: seed.ptyId,
    surface: 'chat',
    chatAgent: seed.info.agent,
  });
  terminalInstances.set(seed.ptyId, term);
}

/** Chat turned on in this window only: the main process never starts it in capture mode. */
async function seedHomeChat(projectPath: string, seed: CaptureHomeChatSeed): Promise<void> {
  const dir = await window.api.homeChat.dir();
  const { id, label = '' } = seed.info;
  useChatStore.getState().adopt({ info: { ...seed.info, projectPath: dir, cwd: dir }, nodes: seed.nodes, seq: 0 });
  const listed = (chatId: string, title: string, activeAt: number) => ({
    id: chatId,
    title,
    createdAt: new Date(activeAt).toISOString(),
    activeAt,
    working: false,
  });
  const latest = seed.nodes.findLast((node) => node.kind === 'user_message')?.createdAt ?? Date.now();
  useHomeChatStore.setState({
    enabled: true,
    currentId: id,
    chats: [
      listed(id, label, latest),
      ...seed.others.map((other, i) => listed(other.id, other.title, latest - (i + 1) * 86_400_000)),
    ],
    following: { [id]: seed.following.map((taskNumber) => ({ projectPath, taskNumber })) },
  });
}

function seedAsk(ask: CaptureAskSeed): void {
  const waiting = useWaitingStore.getState();
  if (waiting.items.some((item) => item.kind === 'ask' && item.ask.askId === ask.askId)) return;
  waiting.add({
    kind: 'ask',
    from: ask.from,
    ask: { askId: ask.askId, command: ask.command, cwd: ask.cwd, run: () => {}, decline: () => {} },
  });
}

async function waitFor<T>(get: () => T | null | undefined, timeoutMs = 5000): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = get();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

async function clickWhenPresent(selector: string, timeoutMs = 5000): Promise<void> {
  const button = await waitFor(() => document.querySelector<HTMLButtonElement>(selector), timeoutMs);
  if (button) button.click();
  else captureLog.warn('control never appeared', { selector });
}

/**
 * The composing state is internal to DiffPanel, so the only way to open the
 * note composer is the reader's own gesture: the plus button is only built
 * for the hovered line, and the composer only opens on the window mouseup
 * that ends the press.
 */
async function openDiffNoteComposer(note: { path: string; lineText: string; body: string }): Promise<void> {
  const row = await waitFor(() => {
    const section = document.querySelector(`[data-path="${note.path}"]`);
    if (!section) return null;
    const rows = [...section.querySelectorAll<HTMLElement>('div.leading-normal')];
    return rows.find((r) => r.textContent?.includes(note.lineText));
  });
  if (!row) {
    captureLog.warn('diff line never appeared', { path: note.path, lineText: note.lineText });
    return;
  }

  row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  const button = await waitFor(() => row.querySelector<HTMLButtonElement>('button'));
  if (!button) {
    captureLog.warn('comment button never appeared', { path: note.path });
    return;
  }

  // The mouseup listener is registered by an effect after the press renders,
  // so release a beat later — and retry in case a release still fell between.
  let textarea: HTMLTextAreaElement | null = null;
  for (let attempt = 0; attempt < 3 && !textarea; attempt++) {
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await new Promise((r) => requestAnimationFrame(r));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    textarea = await waitFor(() => document.querySelector<HTMLTextAreaElement>('.diff-list textarea'), 1500);
  }
  if (!textarea) {
    captureLog.warn('note composer never opened', { path: note.path });
    return;
  }

  // React tracks the value through its own setter, so write through the
  // prototype's and fire input for the change to register.
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, note.body);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.scrollIntoView({ block: 'center' });
  // Leave the line so the hover-only plus button is not in the shot.
  row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
}

const overviewSessions: string[] = [];

/** Opens the panel beside Chat, drawing the seeded snapshot in place of what is running. */
async function openOverview(chatId: string, seed: CaptureOverviewSeed): Promise<void> {
  freezeForCapture();
  useOrchestrationStore.setState({ snapshot: seed.snapshot, server: 'live' });
  useHomeChatStore.setState({ following: seed.following });
  const host = await waitFor(() => terminalInstances.get(chatId));
  if (!host) return;
  if (!host.panels.some((panel) => panel.kind === 'overview')) host.addOverviewPanel();
}

/** Ends the sessions the overview scene opened, which the other scenes' boards would show. */
function closeOverviewSessions(): void {
  for (const id of overviewSessions.splice(0)) {
    useTerminalStore.getState().removeTerminal(id);
    terminalInstances.delete(id);
  }
}

async function waitForProject(projectPath: string, timeoutMs = 10_000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = useAppStore.getState().projects.find((p) => p.path === projectPath);
    if (found) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

export function installCaptureNavigator(): void {
  if (!window.api.capture) return;

  window.api.capture.onNavigate(async (payload: CaptureNavigatePayload) => {
    captureLog.info('navigate', { scene: payload.scene });

    previewTheme(payload.theme && isThemePreference(payload.theme) ? payload.theme : null);

    // Scenes run in sequence against one renderer, so close what an earlier
    // scene opened before staging the next one.
    useUIStore.getState().setPaletteOpen(false);
    if (payload.scene !== 'overview') closeOverviewSessions();
    if (!payload.ask) useWaitingStore.setState({ items: [] });
    useUIStore.setState({
      sidebarShown: payload.sidebar ?? true,
      sidebarWidth: payload.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH,
    });
    useUIStore.getState().setPanelSplit(payload.panelSplit ?? PANEL_SPLIT_DEFAULT);
    for (const term of terminalInstances.values()) {
      term.setDiffPanelOpen(false);
      term.setPanelFullWidth(false);
    }

    // Seed terminal display rows first so kanban cards + stack can render them
    if (payload.terminalSeeds && payload.projectPath) {
      const terminals = useTerminalStore.getState().terminalsByProject[payload.projectPath] ?? [];
      if (terminals.length === 0) {
        // Each enters at the front, so the first seed ends up there.
        for (const seed of [...payload.terminalSeeds].reverse()) {
          seedTerminal(payload.projectPath, seed);
        }
      }
    }

    if (!payload.projectPath) {
      captureLog.warn('scene requires projectPath', { scene: payload.scene });
      return;
    }

    const ready = await waitForProject(payload.projectPath);
    if (!ready) {
      captureLog.warn('project never appeared', { path: payload.projectPath });
      return;
    }

    const projectPath = payload.projectPath;
    const app = useAppStore.getState();
    const projectStore = useProjectStore.getState();
    switch (payload.scene) {
      case 'kanban':
        app.openPage(projectPath, 'board');
        break;
      case 'terminal-stack':
        projectStore.setTerminalLayout('stack');
        app.showProjectTerminals(projectPath);
        break;
      case 'settings':
        app.openPage(projectPath, 'settings');
        break;
      case 'palette':
        app.openPage(projectPath, 'board');
        useUIStore.getState().setPaletteOpen(true);
        break;
      // The lens scene opens the same pane: a stored lens draws grouped until a
      // reader asks for the flat list, so nothing here has to turn it on. It
      // keeps the file list the diff scene hides, which is where the parts are
      // all named at once.
      case 'diff':
      case 'lens': {
        projectStore.setTerminalLayout('stack');
        const target = payload.diffPtyId ?? payload.terminalSeeds?.[0]?.ptyId;
        const term = target ? terminalInstances.get(target) : undefined;
        if (term && target) {
          app.showTerminal(target);
          term.setDiffPanelOpen(true);
          useUIStore.getState().setDiffFileListCollapsed(payload.scene === 'diff');
          if (payload.diffNote) await openDiffNoteComposer(payload.diffNote);
        }
        break;
      }
      case 'preview': {
        projectStore.setTerminalLayout('stack');
        const target = payload.previewPtyId ?? payload.terminalSeeds?.[0]?.ptyId;
        const term = target ? terminalInstances.get(target) : undefined;
        if (term && target && payload.previewUrl) {
          app.showTerminal(target);
          if (!term.panels.some((p) => p.kind === 'browser')) {
            term.addBrowserPanel(payload.previewUrl, { activate: true });
          }
        }
        break;
      }
      case 'markdown': {
        projectStore.setTerminalLayout('stack');
        const term = [...terminalInstances.values()].find((t) => t.panels.some((p) => p.kind === 'plan'));
        const plan = term?.panels.find((p) => p.kind === 'plan');
        if (term && plan) {
          app.showTerminal(term.ptyId);
          term.activatePanel(plan.id);
        }
        break;
      }
      // Both stores are seeded and frozen: the panel loads on mount, and this
      // machine has neither `gh` nor a Linear key to answer with.
      case 'issues': {
        useExperimentalStore.setState((state) => ({
          flagsByProject: {
            ...state.flagsByProject,
            [projectPath]: { ...state.flagsByProject[projectPath], github: true, linear: true },
          },
        }));
        app.openPage(projectPath, 'pull-requests');
        if (payload.issues) {
          freezeForCapture();
          useGithubStore.setState({
            projectPath: payload.projectPath,
            availability: payload.issues.availability,
            inbox: payload.issues.inbox,
            issues: payload.issues.githubIssues,
          });
          useLinearStore.setState({
            projectPath: payload.projectPath,
            availability: payload.issues.linear,
            groups: payload.issues.linearGroups,
          });
          usePanelStore.setState({ listView: 'issues', open: null });
        }
        break;
      }
      case 'chat':
      case 'task-ask': {
        projectStore.setTerminalLayout('stack');
        if (payload.homeChat) await seedHomeChat(projectPath, payload.homeChat);
        for (const seed of payload.chatSeeds ?? []) seedChat(projectPath, seed);
        if (payload.ask) seedAsk(payload.ask);
        const shown = payload.chatSeeds?.[0];
        if (shown) {
          app.showTerminal(shown.ptyId);
          const term = terminalInstances.get(shown.ptyId);
          if (term && payload.previewUrl && !term.panels.some((p) => p.kind === 'browser')) {
            term.addBrowserPanel(payload.previewUrl, { activate: true });
          }
        }
        break;
      }
      case 'home-chat':
        if (payload.homeChat) {
          await seedHomeChat(projectPath, payload.homeChat);
          for (const seed of payload.chatSeeds ?? []) seedChat(projectPath, seed);
          app.select({ kind: 'chat' });
          await clickWhenPresent('[aria-label="Following"] > button[aria-expanded="false"]');
          const planPath = payload.homeChat.plan?.path;
          const host = planPath ? await waitFor(() => terminalInstances.get(payload.homeChat!.info.id)) : null;
          if (host && planPath && !host.panels.some((p) => p.kind === 'plan')) host.addPlanPanel(planPath);
        }
        break;
      case 'overview':
        if (payload.homeChat && payload.overview) {
          await seedHomeChat(projectPath, payload.homeChat);
          for (const seed of payload.chatSeeds ?? []) {
            seedChat(projectPath, seed);
            overviewSessions.push(seed.ptyId);
          }
          app.select({ kind: 'chat' });
          await openOverview(payload.homeChat.info.id, payload.overview);
        }
        break;
      case 'automation': {
        const automation = await waitFor(() =>
          useAutomationStore.getState().automations.find((a) => a.name === payload.automation),
        );
        if (automation)
          app.select({
            kind: 'automation',
            folder: automation.folder,
            run: null,
          });
        else
          captureLog.warn('automation never appeared', {
            name: payload.automation,
          });
        break;
      }
      case 'canvas':
        projectStore.setTerminalLayout('canvas');
        app.showProjectTerminals(projectPath);
        if (payload.terminalSeeds) {
          const canvas = useCanvasStore.getState();
          for (const seed of payload.terminalSeeds) {
            canvas.addNode(projectPath, seed.ptyId, seed.canvasPosition);
          }
          if (payload.canvasViewport) {
            canvas.setViewport(projectPath, payload.canvasViewport);
          }
        }
        break;
    }
  });
}
