/**
 * What the app's own process shows about sessions outside the window: the
 * Dock menu, the menu bar extra, the app menu's Stop All Sessions…, and the
 * sheet when quitting while agents work. It counts them by asking ouid.
 */

import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import { TRAY_TEMPLATE, TRAY_TEMPLATE_2X } from './trayIcon';
import type { MachineSessions } from './types';
import { PRODUCT_NAME } from './appIdentity';

export const MENU_BAR_KEY = 'menuBar:show';
export const QUIT_SHEET_KEY = 'quitSheet:hide';
const KEEP_AWAKE_KEY = 'power:keepAwake';
const POLL_MS = 4000;

export interface SessionMenuOptions {
  summary(): Promise<MachineSessions[]>;
  getSetting(key: string): Promise<string | undefined>;
  setSetting(key: string, value: string): Promise<unknown>;
  confirmStopAll(): void;
  openWindow(): void;
  focusSession(sessionId: string, projectPath: string): void;
  /** Called when whether anything runs changes, for the app menu to follow. */
  onRunningChanged(running: boolean): void;
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

/** "2 agents, 1 terminal" */
export function countsLabel(machine: Pick<MachineSessions, 'agents' | 'terminals'>): string {
  return [
    machine.agents ? plural(machine.agents, 'agent') : '',
    machine.terminals ? plural(machine.terminals, 'terminal') : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function workingLabel(working: number): string {
  return working ? `${plural(working, 'agent')} working` : 'No agents working';
}

export function totals(machines: MachineSessions[]): { sessions: number; working: number } {
  return machines.reduce(
    (sum, machine) => ({
      sessions: sum.sessions + machine.agents + machine.terminals,
      working: sum.working + machine.working,
    }),
    { sessions: 0, working: 0 },
  );
}

export function startSessionMenus(options: SessionMenuOptions): { latest(): MachineSessions[]; refresh(): void } {
  let machines: MachineSessions[] = [];
  let running = false;
  let tray: Tray | null = null;
  let lastMenu = '';

  const machineLabel = (machine: MachineSessions) => (machine.host ? `${machine.name} / ` : '');

  function trayMenu(keepAwake: boolean): Menu {
    const { working } = totals(machines);
    const template: MenuItemConstructorOptions[] = [
      { label: workingLabel(working), type: 'header' },
      { type: 'separator' },
      ...machines
        .filter((machine) => machine.agents + machine.terminals > 0)
        .map((machine): MenuItemConstructorOptions => ({
          label: machine.name,
          sublabel: countsLabel(machine),
          submenu: machine.sessions.map((session) => ({
            label: session.label,
            click: () => options.focusSession(session.sessionId, session.projectPath),
          })),
        })),
    ];
    const waiting = machines.flatMap((machine) =>
      machine.waiting.map((item) => ({ ...item, label: `${machineLabel(machine)}${item.label}` })),
    );
    if (waiting.length) {
      template.push(
        { type: 'separator' },
        { label: 'Waiting on you', enabled: false },
        ...waiting.map((item) => ({
          label: item.label,
          click: () => options.focusSession(item.sessionId, item.projectPath),
        })),
      );
    }
    template.push(
      { type: 'separator' },
      { label: `Open ${PRODUCT_NAME}`, click: options.openWindow },
      {
        label: 'Keep This Mac Awake',
        type: 'checkbox',
        checked: keepAwake,
        click: (item) => void options.setSetting(KEEP_AWAKE_KEY, item.checked ? '1' : '0'),
      },
      { type: 'separator' },
      { label: 'Stop All Sessions…', click: options.confirmStopAll },
    );
    return Menu.buildFromTemplate(template);
  }

  function dockMenu(): Menu {
    const { sessions, working } = totals(machines);
    return Menu.buildFromTemplate([
      { label: workingLabel(working), enabled: false },
      { label: 'Stop All Sessions…', enabled: sessions > 0, click: options.confirmStopAll },
    ]);
  }

  async function refresh(): Promise<void> {
    try {
      machines = await options.summary();
    } catch {
      return;
    }
    const { sessions } = totals(machines);
    if (running !== sessions > 0) {
      running = sessions > 0;
      options.onRunningChanged(running);
    }
    if (process.platform !== 'darwin') return;
    const [showTray, keepAwake] = await Promise.all([
      options.getSetting(MENU_BAR_KEY),
      options.getSetting(KEEP_AWAKE_KEY),
    ]);
    const shape = JSON.stringify([machines, keepAwake, showTray]);
    if (shape === lastMenu) return;
    lastMenu = shape;
    app.dock?.setMenu(dockMenu());
    if (running && showTray !== '0') {
      if (!tray) {
        const image = nativeImage.createFromDataURL(TRAY_TEMPLATE);
        image.addRepresentation({ scaleFactor: 2, dataURL: TRAY_TEMPLATE_2X });
        image.setTemplateImage(true);
        tray = new Tray(image);
        tray.setToolTip(PRODUCT_NAME);
      }
      tray.setContextMenu(trayMenu(keepAwake === '1'));
    } else if (tray) {
      tray.destroy();
      tray = null;
    }
  }

  void refresh();
  setInterval(() => void refresh(), POLL_MS).unref?.();
  return { latest: () => machines, refresh: () => void refresh() };
}
