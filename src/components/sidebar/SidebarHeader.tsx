import type { CSSProperties, ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { FadeLine } from '../ui/FadeLine';
import { isModKey } from '../../utils/modKey';
import { ROW, fadeStyle, rowSelected, useGroupCollapsed } from './SidebarRows';

interface HeaderProps {
  /** Its key among the folded groups. */
  groupKey: string;
  name: string;
  icon: ReactNode;
  /** Rows under it; without any it is a bare header, with nothing to fold. */
  children?: ReactNode;
  /** What clicking the name does. Without it the name folds the group. */
  onOpen?: () => void;
  /** On ⌘-clicking the name. */
  onOpenAll?: () => void;
  /** Shown in place of the end slot under the pointer, on focus, and while `pinned`. */
  actions?: ReactNode;
  pinned?: boolean;
  /** What stays in the end slot: a machine's name, or the out-of-reach mark. */
  end?: ReactNode;
  /** Shown only while folded: something inside is working. */
  folded?: ReactNode;
  selected?: boolean;
  faded?: boolean;
  tooltip?: string;
  rowProps?: Record<string, unknown>;
  onContextMenu?: (e: React.MouseEvent) => void;
  style?: CSSProperties;
  /** The group's outermost node, for a drag to move. */
  nodeRef?: (node: HTMLElement | null) => void;
  data?: Record<string, string | boolean | undefined>;
}

/** A group's header. Its icon turns into the fold caret under the pointer, so the caret takes no column of its own. */
export function SidebarHeader({
  groupKey,
  name,
  icon,
  children,
  onOpen,
  onOpenAll,
  actions,
  pinned = false,
  end,
  folded,
  selected = false,
  faded = false,
  tooltip,
  rowProps,
  onContextMenu,
  style,
  nodeRef,
  data,
}: HeaderProps) {
  const [collapsed, toggle] = useGroupCollapsed(groupKey);
  const foldable = children != null && children !== false;
  const open = foldable && !collapsed;
  return (
    <div
      ref={nodeRef}
      data-open={open || undefined}
      className="flex flex-col data-[open]:mt-3 data-[open]:first:mt-0 [[data-open]+&]:mt-3"
      style={style}
    >
      <div
        {...rowProps}
        {...data}
        className={`group/header ${ROW} ${rowSelected(selected, faded)} cursor-default select-none`}
        style={fadeStyle(faded, selected)}
        title={tooltip}
        data-group={groupKey}
        data-selected={selected || undefined}
        onContextMenu={onContextMenu}
      >
        <button
          type="button"
          aria-label={foldable ? (open ? `Hide ${name}` : `Show ${name}`) : undefined}
          aria-expanded={foldable ? open : undefined}
          tabIndex={foldable ? undefined : -1}
          aria-hidden={foldable ? undefined : true}
          className="w-4 h-4 flex items-center justify-center shrink-0"
          onClick={() => foldable && toggle()}
        >
          <span
            className={`flex ${foldable ? 'group-hover/header:hidden group-has-[:focus-visible]/header:hidden' : ''}`}
          >
            {icon}
          </span>
          {foldable && (
            <Icon
              name="caret-right"
              className="w-3 h-3 hidden group-hover/header:block group-has-[:focus-visible]/header:block text-text-secondary transition-transform duration-150 motion-reduce:transition-none"
              style={{ transform: open ? 'rotate(90deg)' : 'none' }}
            />
          )}
        </button>
        <button
          type="button"
          className="flex-1 min-w-0 h-full flex items-center text-left text-[13px] font-medium text-text-primary outline-none"
          onClick={(e) => {
            if (onOpenAll && isModKey(e)) onOpenAll();
            else if (onOpen) onOpen();
            else if (foldable) toggle();
          }}
        >
          <FadeLine className="flex-1">{name}</FadeLine>
        </button>
        <span
          className={`flex items-center ${
            actions ? (pinned ? 'hidden' : 'group-hover/header:hidden group-focus-within/header:hidden') : ''
          }`}
        >
          {end}
          {!open && folded}
        </span>
        {actions && (
          <div
            className={`${pinned ? 'flex' : 'hidden group-hover/header:flex group-focus-within/header:flex'} gap-px -my-1 -mr-1`}
          >
            {actions}
          </div>
        )}
      </div>
      {open && children}
    </div>
  );
}
