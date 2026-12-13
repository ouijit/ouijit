import type { ReactNode } from 'react';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';
import type { DemoProject } from './MockSidebar';

export const WINDOW_WIDTH = 1282;
export const WINDOW_HEIGHT = 802;
/** The app places its pages and stacks 71px down the window, under a 60px title bar. */
export const PAGE_TOP = 11;

const SQUARE_BTN =
  'w-9 h-9 flex items-center justify-center bg-background-secondary glass-bevel relative border border-bezel rounded-[14px] text-text-secondary ml-3 transition-all duration-150 ease-out hover:bg-background-tertiary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';
const RAISED_GROUP =
  'h-9 flex items-center bg-background-secondary glass-bevel relative border border-bezel rounded-[14px] overflow-hidden ml-3';
const JOINED_BUTTON =
  'w-9 h-full flex items-center justify-center text-text-secondary transition-all duration-150 ease-out hover:bg-background-tertiary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';

export function AppWindow({
  sidebar,
  titlebar,
  children,
  scale = 1,
  width = WINDOW_WIDTH,
}: {
  /** None leaves the titlebar to clear the traffic lights itself. */
  sidebar: ReactNode | null;
  titlebar: ReactNode;
  children: ReactNode;
  scale?: number;
  width?: number;
}) {
  return (
    <div
      className="app-window glass-bevel"
      style={{ width, height: WINDOW_HEIGHT, transform: scale === 1 ? undefined : `scale(${scale})` }}
    >
      <div className="app-window-lights" aria-hidden="true">
        <span style={{ background: '#ff5c60' }} />
        <span style={{ background: '#fac800' }} />
        <span style={{ background: '#35c759' }} />
      </div>
      <div className="flex h-full min-h-0">
        {sidebar && (
          <>
            {sidebar}
            <div className="pane-seam relative z-[1] w-px shrink-0 -ml-px" />
          </>
        )}
        <div className="isolate flex flex-col flex-1 min-w-0">
          <div className="app-window-titlebar" style={sidebar ? { paddingLeft: 16 } : undefined}>
            {titlebar}
          </div>
          <div className="flex flex-1 min-h-0">{children}</div>
        </div>
      </div>
    </div>
  );
}

function ProjectAvatar({ size, project }: { size: number; project: DemoProject }) {
  return (
    <span
      className="flex items-center justify-center shrink-0 overflow-hidden rounded-md font-bold text-white"
      style={{
        width: size,
        height: size,
        fontSize: size >= 40 ? 14 : 12,
        background: project.color,
        textShadow: '0 1px 2px rgba(0, 0, 0, 0.2)',
      }}
    >
      {project.initials}
    </span>
  );
}

export function TaskTitlebar({ project, name }: { project: DemoProject; name: string }) {
  return (
    <>
      <div className="flex items-center gap-3 ml-1.5 min-w-0 flex-1">
        <ProjectAvatar size={32} project={project} />
        <div className="flex flex-col gap-[2px] min-w-0">
          <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
            {project.name}
            <Icon name="caret-right" className="inline-block w-3 h-3 mx-1.5 align-[-1px] text-text-tertiary" />
            <span className="font-normal text-text-tertiary">{name}</span>
          </span>
          <span className="text-[11px] font-mono text-text-tertiary leading-[1.3] truncate">~/Code/{project.name}</span>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <div className={RAISED_GROUP}>
          <span className={JOINED_BUTTON}>
            <Icon name="chat-circle" />
          </span>
          <div aria-hidden className="w-px h-4 bg-ink/10" />
          <span className={JOINED_BUTTON}>
            <Icon name="terminal" />
          </span>
        </div>
        <span className={SQUARE_BTN}>
          <Icon name="plus" />
        </span>
        <span className={SQUARE_BTN}>
          <Icon name="gear" />
        </span>
      </div>
    </>
  );
}
