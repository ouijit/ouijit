import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useShallow } from 'zustand/react/shallow';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useAppStore } from '../../stores/appStore';
import { useWaitingPlaces } from '../waiting/placement';
import { useAutomationStore, waitsOnYou } from '../../stores/automationStore';
import { automationOfPin, automationPin } from '../../chat/preferences';
import { HomeChatRow, PinnedProjectChatRow } from './SidebarRows';
import { AutomationRow } from './AutomationRow';

/** Pins shown before the list scrolls inside the band. */
const PINS_SHOWN = 5;
const ROW_HEIGHT = 28;
const FADE = 20;

/** The pins the band shows: none with Chat off, and a project chat or an automation only while it is there. */
export function useShownPins(): string[] {
  const enabled = useHomeChatStore((s) => s.enabled);
  const pinned = useHomeChatStore((s) => s.pinnedIds);
  const chats = useHomeChatStore((s) => s.chats);
  const projectChats = useTerminalStore(
    useShallow((s) =>
      pinned.filter((id) => s.displayStates[id]?.surface === 'chat' && s.displayStates[id].taskId == null),
    ),
  );
  const automations = useAutomationStore(
    useShallow((s) => pinned.filter((id) => s.automations.some((a) => a.folder === automationOfPin(id)))),
  );
  return useMemo(
    () =>
      enabled
        ? pinned.filter(
            (id) => projectChats.includes(id) || automations.includes(id) || chats.some((chat) => chat.id === id),
          )
        : [],
    [enabled, pinned, chats, projectChats, automations],
  );
}

/** Pinned chats, Chat's and projects', in pin order, at the top of the sidebar. */
export function PinnedChats({ ids }: { ids: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  const [order, setOrder] = useState(ids);
  useEffect(() => setOrder(ids), [ids]);
  const [scrolled, setScrolled] = useState(false);
  const [hiddenBold, setHiddenBold] = useState<number | null>(null);
  const unread = useHomeChatStore((s) => s.unread);
  const waiting = useWaitingPlaces();
  const current = useHomeChatStore((s) => s.currentId);
  const onChat = useAppStore((s) => s.selection.kind === 'chat');
  const capped = order.length > PINS_SHOWN;
  const waitingAutomations = useAutomationStore(
    useShallow((s) => s.automations.filter(waitsOnYou).map((a) => automationPin(a.folder))),
  );
  const bold = useCallback(
    (id: string) => !!unread[id] || waiting.includes(id) || waitingAutomations.includes(id),
    [unread, waiting, waitingAutomations],
  );

  const measure = useCallback(() => {
    const el = list.current;
    if (!el || !capped) {
      setScrolled(false);
      setHiddenBold(null);
      return;
    }
    setScrolled(el.scrollTop > 0);
    const bottom = el.scrollTop + el.clientHeight - FADE;
    const at = order.findIndex((id, i) => bold(id) && i * ROW_HEIGHT + ROW_HEIGHT / 2 > bottom);
    setHiddenBold(at < 0 ? null : at);
  }, [capped, order, bold]);

  // The selected pin is always in sight, scrolled within the band only.
  useLayoutEffect(() => {
    const el = list.current;
    const at = onChat ? order.indexOf(current) : -1;
    if (el && capped && at >= 0) {
      const top = at * ROW_HEIGHT;
      const bottom = top + ROW_HEIGHT;
      if (bottom > el.scrollTop + el.clientHeight - FADE) el.scrollTop = bottom - el.clientHeight + FADE;
      else if (top < el.scrollTop) el.scrollTop = top;
    }
    measure();
  }, [onChat, current, order, capped, measure]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const next = arrayMove(order, order.indexOf(active.id as string), order.indexOf(over.id as string));
    setOrder(next);
    void window.api.homeChat.setPinned(next);
  };

  const fade = `linear-gradient(to bottom, ${scrolled ? `transparent, #000 ${FADE}px` : '#000'}, #000 calc(100% - ${FADE}px), transparent)`;
  return (
    <div className="shrink-0 px-2.5 pt-1 pb-3 flex flex-col" data-band>
      <div className="relative">
        <div
          ref={list}
          onScroll={measure}
          aria-label="Pinned chats"
          role="group"
          className="flex flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0"
          style={
            capped
              ? { maxHeight: PINS_SHOWN * ROW_HEIGHT + ROW_HEIGHT / 2, maskImage: fade, WebkitMaskImage: fade }
              : undefined
          }
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={order} strategy={verticalListSortingStrategy}>
              {order.map((id) => (
                <PinnedRow key={id} id={id} />
              ))}
            </SortableContext>
          </DndContext>
        </div>
        {hiddenBold !== null && (
          <button
            type="button"
            data-unread-below
            className="absolute inset-x-0 bottom-0 h-5 pl-8 text-left text-[12px] font-semibold text-text-primary"
            onClick={() => {
              const el = list.current;
              if (el) el.scrollTo({ top: (hiddenBold + 1) * ROW_HEIGHT - el.clientHeight + FADE, behavior: 'smooth' });
            }}
          >
            Unread below
          </button>
        )}
      </div>
    </div>
  );
}

function PinnedRow({ id }: { id: string }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const projectChat = !useHomeChatStore((s) => s.chats.some((chat) => chat.id === id));
  const automation = useAutomationStore((s) => s.automations.find((a) => a.folder === automationOfPin(id)));
  const style = isDragging ? { opacity: 0.5 } : undefined;
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}>
      {automation ? (
        <AutomationRow a={automation} tiled pinned rowProps={listeners} style={style} />
      ) : projectChat ? (
        <PinnedProjectChatRow ptyId={id} rowProps={listeners} style={style} />
      ) : (
        <HomeChatRow id={id} pinned rowProps={listeners} style={style} />
      )}
    </div>
  );
}
