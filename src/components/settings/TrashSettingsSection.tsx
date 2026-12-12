import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useUIStore } from '../../stores/uiStore';
import { restoreTasks } from '../kanban/trashTasks';
import { restoreHomeChat } from '../chat/homeChatActions';
import { restoreProjectChat } from '../chat/chatActions';
import type { TrashContents, TrashedChatSummary, TrashedTaskSummary } from '../../trashTypes';

const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

function ago(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return 'today';
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

function Row({
  title,
  detail,
  onRestore,
  onDelete,
}: {
  title: string;
  detail: string;
  onRestore: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-center gap-4 px-4 py-3" data-testid="trash-row">
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary truncate">{title}</div>
        <div className="text-xs text-text-tertiary mt-0.5 truncate">{detail}</div>
      </div>
      <button type="button" className="btn-secondary btn-compact" onClick={onRestore}>
        Restore
      </button>
      <button type="button" className="btn-secondary btn-compact" onClick={onDelete}>
        Delete
      </button>
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-sm font-semibold text-text-primary mb-3">{title}</h2>
      {children}
    </section>
  );
}

export function TrashSettingsSection() {
  const [trash, setTrash] = useState<TrashContents | null>(null);
  const projects = useAppStore((s) => s.projects);
  const reload = useCallback(async () => setTrash(await window.api.trash.list()), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!trash) return null;
  const confirm = useUIStore.getState().requestConfirm;
  const projectName = (path: string) => projects.find((p) => p.path === path)?.name ?? path.split('/').pop();

  const deleteTask = async (task: TrashedTaskSummary) => {
    const lines = [
      task.branch
        ? `Its branch ${task.branch} is deleted too, with any commits not merged anywhere.`
        : 'Its description and chats are deleted.',
      'This cannot be undone.',
    ];
    if (!(await confirm({ title: `Delete “${task.name}” for good?`, lines, confirmLabel: 'Delete' }))) return;
    const result = await window.api.trash.purgeTask(task.projectPath, task.taskNumber);
    if (!result.success) useProjectStore.getState().addToast(result.error ?? 'Could not delete', 'error');
    await reload();
  };

  const restoreChat = (chat: TrashedChatSummary) =>
    chat.projectPath ? restoreProjectChat(chat.projectPath, chat.id) : restoreHomeChat(chat.id);

  const emptyTrash = async () => {
    const lines = [
      'Every trashed task and conversation is deleted, with the branches of those tasks.',
      'This cannot be undone.',
    ];
    if (!(await confirm({ title: 'Empty the trash?', lines, confirmLabel: 'Empty Trash' }))) return;
    await window.api.trash.empty();
    await reload();
  };

  const empty = trash.tasks.length === 0 && trash.chats.length === 0;
  return (
    <>
      <p className="text-xs text-text-tertiary">
        Deleted tasks and conversations stay here for {trash.retentionDays} days. A task&rsquo;s branch is kept while it
        is here.
      </p>
      {empty && <p className="text-sm text-text-secondary">The trash is empty.</p>}
      {trash.tasks.length > 0 && (
        <Part title="Tasks">
          <div className={PANEL}>
            {trash.tasks.map((task) => (
              <Row
                key={`${task.projectPath}#${task.taskNumber}`}
                title={task.name}
                detail={[projectName(task.projectPath), `T-${task.taskNumber}`, task.branch, ago(task.trashedAt)]
                  .filter(Boolean)
                  .join(' · ')}
                onRestore={() => void restoreTasks(task.projectPath, [task.taskNumber]).then(reload)}
                onDelete={() => void deleteTask(task)}
              />
            ))}
          </div>
        </Part>
      )}
      {trash.chats.length > 0 && (
        <Part title="Chats">
          <div className={PANEL}>
            {trash.chats.map((chat) => (
              <Row
                key={chat.id}
                title={chat.title}
                detail={[
                  chat.projectPath && projectName(chat.projectPath),
                  `${chat.messages} ${chat.messages === 1 ? 'message' : 'messages'}`,
                  ago(chat.trashedAt),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onRestore={() => void restoreChat(chat).then(reload)}
                onDelete={async () => {
                  const lines = ['Its whole conversation is deleted.', 'This cannot be undone.'];
                  if (!(await confirm({ title: `Delete “${chat.title}” for good?`, lines, confirmLabel: 'Delete' })))
                    return;
                  await window.api.trash.purgeChat(chat.id);
                  await reload();
                }}
              />
            ))}
          </div>
        </Part>
      )}
      {!empty && (
        <section>
          <button type="button" className="btn-secondary btn-compact" onClick={() => void emptyTrash()}>
            Empty Trash
          </button>
        </section>
      )}
    </>
  );
}
