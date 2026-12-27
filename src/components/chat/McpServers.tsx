import { useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { ContextMenu } from '../ui/ContextMenu';
import { MenuPopover } from '../ui/Menu';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import type { ChatAgentId, ChatSessionInfo, McpAction, McpServer, McpServerSpec } from '../../chat/model';

type Scope = 'user' | 'project';

/** Where each agent keeps a server, as the form tells the user before they add one. */
const SAVED_IN: Record<ChatAgentId, Record<Scope, string> | undefined> = {
  claude: { user: 'Saved in your Claude Code settings.', project: 'Saved to .mcp.json in this folder.' },
  codex: { user: 'Saved in ~/.codex/config.toml.', project: 'Saved to .codex/config.toml in this folder.' },
  opencode: { user: 'Saved in your opencode config.', project: 'Saved to opencode.json in this folder.' },
  pi: { user: 'Saved in ~/.pi/agent/mcp.json.', project: 'Saved to .pi/mcp.json in this folder.' },
  antigravity: undefined,
  acp: undefined,
};

/** Codex and Pi trust a project whole; Claude approves one server at a time. */
const TRUSTS_PROJECT = new Set<ChatAgentId>(['codex', 'pi']);

const STATE_LABELS: Record<McpServer['state'], string> = {
  connected: 'Connected',
  pending: 'Starting',
  'needs-auth': 'Needs sign-in',
  'needs-approval': 'Not approved',
  failed: 'Failed',
  disabled: 'Off',
};

function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/** `npx @acme/mcp --flag "a b"` as a command and its arguments, or a URL as is. */
export function parseTarget(name: string, target: string): McpServerSpec | null {
  const trimmed = target.trim();
  if (!name.trim() || !trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return { name: name.trim(), url: trimmed };
  const words = [...trimmed.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return { name: name.trim(), command: words[0], args: words.slice(1) };
}

/** nono's proxy turning a host away. */
const REFUSED_HOST = /host (\S+?)(?::\d+)? is not in the allowlist/;
/** nono's banner, which is all an agent has to pass on when a server dies as nono starts it. */
const NONO_BANNER = /^nono v\d/;

/** Why a server failed, in words the reader can act on where the sandbox is the cause. */
function failure(error: string | undefined, info: ChatSessionInfo): { text?: ReactNode; profile: boolean } {
  const sandbox = info.sandbox?.provider;
  const host = error?.match(REFUSED_HOST)?.[1];
  if (!sandbox || (!host && !NONO_BANNER.test(error ?? ''))) return { text: error, profile: false };
  const where =
    sandbox === 'nono' ? 'Add it to allow_domain in the sandbox profile.' : "Allow it in the sandbox command's rules.";
  return {
    text: host ? (
      <>
        The sandbox blocks <span className="whitespace-nowrap">{host}</span>. {where}
      </>
    ) : (
      'It stopped as the sandbox started it.'
    ),
    profile: sandbox === 'nono',
  };
}

function chipLabel(servers: McpServer[]): string {
  const failed = servers.filter((server) => server.state === 'failed').length;
  if (failed) return `${failed} failed`;
  return servers.length ? String(servers.length) : 'None';
}

export function McpChip({ cardId, info }: { cardId: string; info: ChatSessionInfo }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const mcp = info.mcp;
  if (!mcp) return null;
  const servers = 'servers' in mcp ? mcp.servers : [];
  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) void window.api.chat.mcp(cardId, { kind: 'refresh' }).catch(() => {});
    else setAdding(false);
  };
  return (
    <MenuPopover
      open={open}
      onOpenChange={toggle}
      placement="top-start"
      className="w-80 max-h-[26rem]"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-label="MCP servers"
          aria-expanded={open}
          className={`flex items-center gap-1.5 h-6 px-1.5 rounded-[7px] text-[12px] shrink-0 transition-colors duration-100 ${
            open ? 'bg-ink/[0.08] text-text-primary' : 'text-text-tertiary hover:text-text-primary hover:bg-ink/[0.06]'
          }`}
          onClick={() => toggle(!open)}
        >
          <Icon name="cube" className="w-3.5 h-3.5" />
          {'problem' in mcp ? 'MCP' : chipLabel(servers)}
        </button>
      )}
    >
      {'problem' in mcp ? (
        <p className="m-0 px-2.5 py-2 text-[13px] leading-snug text-text-secondary">{mcp.problem}</p>
      ) : adding ? (
        <AddServer cardId={cardId} info={info} onDone={() => setAdding(false)} />
      ) : servers.length === 0 ? (
        <div className="flex flex-col gap-1.5 px-2.5 pt-2.5 pb-2">
          <div className="text-sm text-text-primary">No MCP servers</div>
          <p className="m-0 text-[12px] leading-snug text-text-tertiary">
            MCP servers give the agent tools from outside this folder, such as your issue tracker or a database.
          </p>
          <div className="mt-1.5">
            <button type="button" className="btn-primary btn-compact" onClick={() => setAdding(true)}>
              Add server
            </button>
          </div>
        </div>
      ) : (
        <ServerList cardId={cardId} info={info} servers={servers} onAdd={() => setAdding(true)} />
      )}
    </MenuPopover>
  );
}

function ServerList({
  cardId,
  info,
  servers,
  onAdd,
}: {
  cardId: string;
  info: ChatSessionInfo;
  servers: McpServer[];
  onAdd: () => void;
}) {
  const groups: [Scope, string][] = [
    ['user', `Your ${CHAT_AGENT_LABELS[info.agent]} settings`],
    ['project', 'This project'],
  ];
  return (
    <div className="flex flex-col">
      {groups.map(([scope, heading]) => {
        const rows = servers.filter((server) => server.scope === scope);
        if (rows.length === 0) return null;
        return (
          <div key={scope} className="flex flex-col pb-1 border-b border-separator">
            <div className="px-2.5 pt-2 pb-1 text-[12px] text-text-tertiary">{heading}</div>
            {rows.map((server) => (
              <ServerRow key={server.name} cardId={cardId} info={info} server={server} />
            ))}
          </div>
        );
      })}
      <button
        type="button"
        className="w-full text-left mt-1 px-2.5 py-1.5 rounded-[7px] text-sm flex items-center gap-2 text-text-secondary hover:bg-ink/[0.08] hover:text-text-primary transition-colors duration-100"
        onClick={onAdd}
      >
        <Icon name="plus" className="w-3.5 h-3.5" />
        Add server
      </button>
    </div>
  );
}

function ServerRow({ cardId, info, server }: { cardId: string; info: ChatSessionInfo; server: McpServer }) {
  const agent = info.agent;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (action: McpAction) => {
    setBusy(true);
    setError(null);
    window.api.chat
      .mcp(cardId, action)
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setBusy(false));
  };
  const action =
    server.state === 'needs-auth'
      ? { label: 'Sign in', act: { kind: 'sign-in', name: server.name } as const }
      : server.state === 'needs-approval'
        ? {
            label: TRUSTS_PROJECT.has(agent) ? 'Trust project' : 'Approve',
            act: { kind: 'approve', name: server.name } as const,
          }
        : null;
  const failed = server.state === 'failed' ? failure(server.error, info) : { profile: false };
  const detail = error ?? failed.text;
  const openProfile = async () => {
    const result = await window.api.sandbox.openNonoProfile(info.projectPath);
    if (!result.success) setError(result.error ?? 'Could not open the profile');
  };
  const [menu, setMenu] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  const openMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, keyboard: false });
  };
  // macOS has no key that fires contextmenu, so the row answers Shift+F10 and the menu key itself.
  const openMenuFromKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    setMenu({ x: box.left + 10, y: box.bottom, keyboard: true });
  };
  return (
    <div
      tabIndex={0}
      className={`flex flex-col px-2.5 py-1.5 rounded-[7px] outline-none hover:bg-ink/[0.06] focus-visible:bg-ink/[0.06] ${
        menu ? 'bg-ink/[0.06]' : ''
      }`}
      onContextMenu={openMenu}
      onKeyDown={openMenuFromKey}
    >
      <div className="flex items-start gap-2">
        <span className="flex-1 min-w-0 text-sm text-text-secondary truncate">{server.name}</span>
        <span
          className={`text-[12px] mt-0.5 shrink-0 ${server.state === 'failed' ? 'text-error' : 'text-text-tertiary'}`}
        >
          {STATE_LABELS[server.state]}
        </span>
        {action && (
          <button
            type="button"
            disabled={busy}
            className="btn-secondary btn-compact !px-2.5 !py-0.5 !text-[12px] shrink-0"
            onClick={() => run(action.act)}
          >
            {action.label}
          </button>
        )}
      </div>
      {detail && <p className="m-0 text-[12px] leading-snug text-text-tertiary break-words line-clamp-3">{detail}</p>}
      {failed.profile && (
        <div className="mt-1.5">
          <button
            type="button"
            className="btn-secondary btn-compact !px-2.5 !py-0.5 !text-[12px]"
            onClick={() => void openProfile()}
          >
            Open profile
          </button>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          autoFocus={menu.keyboard}
          items={[
            {
              label: 'Remove',
              icon: 'trash',
              danger: true,
              onClick: () => run({ kind: 'remove', name: server.name, scope: server.scope }),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function AddServer({ cardId, info, onDone }: { cardId: string; info: ChatSessionInfo; onDone: () => void }) {
  const projectless = info.role === 'home';
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [scope, setScope] = useState<Scope>('user');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec = parseTarget(name, target);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!spec) return;
    setBusy(true);
    setError(null);
    window.api.chat
      .mcp(cardId, { kind: 'add', spec, scope })
      .then(onDone)
      .catch((e: unknown) => setError(message(e)))
      .finally(() => setBusy(false));
  };
  const field = 'field !py-1.5 !text-[13px]';
  return (
    <form className="flex flex-col gap-3 px-2.5 pt-2 pb-2.5" onSubmit={submit}>
      <div className="text-[13px] font-medium text-text-primary">Add server</div>
      <label className="flex flex-col gap-1.5 text-[12px] text-text-secondary">
        Name
        <input className={field} value={name} autoFocus spellCheck={false} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5 text-[12px] text-text-secondary">
        Command or URL
        <input
          className={`${field} font-mono`}
          value={target}
          spellCheck={false}
          placeholder="npx @acme/mcp"
          onChange={(e) => setTarget(e.target.value)}
        />
        <span className="text-text-tertiary leading-snug">
          A command runs it on this computer. A URL connects to one online.
        </span>
      </label>
      {!projectless && (
        <div className="flex flex-col gap-1.5 text-[12px] text-text-secondary">
          For
          <div
            role="radiogroup"
            className="flex h-7 p-0.5 glass-bevel relative border border-bezel rounded-[12px] bg-background-secondary"
          >
            {(
              [
                ['user', 'Just me'],
                ['project', 'This project'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={scope === id}
                className={`flex-1 rounded-[10px] text-[12px] font-medium transition-colors duration-100 ${
                  scope === id ? 'bg-accent text-accent-ink' : 'text-text-secondary hover:text-text-primary'
                }`}
                onClick={() => setScope(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <span className="-mt-1.5 text-[12px] text-text-tertiary">{SAVED_IN[info.agent]?.[scope]}</span>
      {error && <p className="m-0 text-[12px] leading-snug text-error break-words">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-secondary btn-compact" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn-primary btn-compact" disabled={!spec || busy}>
          Add
        </button>
      </div>
    </form>
  );
}
