import { useEffect, useState } from 'react';
import { BranchRow } from '../../ui/BranchRow';
import { DiffCounts } from '../../ui/DiffCounts';
import { FadeLine } from '../../ui/FadeLine';
import { CHAT_AGENT_LABELS } from '../../../chat/preferences';
import type { OrchPr, OrchTask, OrchTaskGit } from '../../../orchestration/types';
import {
  agoWords,
  prStateWord,
  REVIEW_WORDS,
  untilWords,
  linkedPrs,
  type GNode,
  type NodeRef,
  type Tree,
} from '../graph';
import { NodeMark } from '../NodeMark';
import {
  agentWords,
  cap,
  ChecksLine,
  Foot,
  Head,
  Heading,
  Line,
  NowLine,
  nowOf,
  num,
  Nums,
  PR_TONE,
  type CardContext,
} from './parts';

type Of<K extends NodeRef['kind']> = Extract<NodeRef, { kind: K }>;

const TASK_STATUS = { in_progress: 'In progress', in_review: 'In review' } as const;

function TaskCard({ node, data: r, ctx }: { node: GNode; data: Of<'task'>; ctx: CardContext }) {
  const { task, sessions } = r;
  const [git, setGit] = useState<OrchTaskGit | null>(null);
  useEffect(() => {
    let live = true;
    void window.api.orchestration
      .taskGit(task.projectPath, task.number)
      .then((found) => live && setGit(found))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [task.projectPath, task.number]);
  const lead =
    sessions.find((c) => c.status === 'needs-you') ?? sessions.find((c) => c.status === 'working') ?? sessions[0];
  const stack = stackOfTask(ctx.tree, task);
  const linked = linkedPrs(task);
  const pr = stack[0] ?? null;
  const branch = git?.branch || task.branch;
  return (
    <>
      <Head
        node={node}
        sub={[ctx.projectName(task.projectPath), TASK_STATUS[task.status]].filter(Boolean).join(' · ')}
        pill={`#${task.number}`}
      />
      <NowLine node={node} text={nowOf(node, lead?.step ?? null)} />
      {branch && (
        <div className="sec">
          <BranchRow icon="git-branch" mono>
            {branch}
          </BranchRow>
          <BranchRow icon="git-merge" label="Into" mono>
            <span className="text-text-secondary">{git?.base || task.mergeTarget || 'main'}</span>
          </BranchRow>
          {git?.lastSubject && (
            <BranchRow icon="git-commit" trailing={git.lastAt ? agoWords(git.lastAt, ctx.now) : undefined}>
              <span className="text-text-secondary">{git.lastSubject}</span>
            </BranchRow>
          )}
        </div>
      )}
      {git && (
        <div className="sec">
          <Nums
            items={[
              { value: num(git.ahead), label: 'ahead' },
              ...(git.behind ? [{ value: num(git.behind), label: 'behind' }] : []),
              { value: num(git.dirty), label: 'not committed', tone: git.dirty ? 'text-vcs-modified' : '' },
            ]}
          />
        </div>
      )}
      {pr && (
        <div className="sec">
          <Line icon="git-pull-request" tone={PR_TONE[pr.state]}>
            <FadeLine className="flex-1">{pr.title}</FadeLine>
            <span className="shrink-0 text-text-tertiary">{cap(prStateWord(pr))}</span>
          </Line>
          <div className="ln">
            <ChecksLine pr={pr} />
            <span className="flex-1" />
            <DiffCounts additions={pr.additions} deletions={pr.deletions} className="font-sans" />
          </div>
          {stack.slice(1).map((other) => (
            <Line
              key={other.key}
              icon={linked.includes(other.number) ? 'git-pull-request' : 'stack'}
              tone={PR_TONE[other.state]}
            >
              <FadeLine className="flex-1">{other.title}</FadeLine>
              <span className="shrink-0 text-text-tertiary">{cap(prStateWord(other))}</span>
            </Line>
          ))}
        </div>
      )}
      <Foot ctx={ctx} words={agentWords(lead, ctx.where(node.host))} context={lead?.context} />
    </>
  );
}

/** The task's linked pull requests, then the rest of their stacks, nearest first. */
function stackOfTask(tree: Tree, task: OrchTask): OrchPr[] {
  const prs = new Map<string, GNode>();
  for (const n of tree.nodes.values()) {
    for (const g of [n, ...n.all, ...n.inside]) if (g.kind === 'pr') prs.set(g.id, g);
  }
  const order = linkedPrs(task).flatMap(
    (number) =>
      [...prs.values()].find(
        (g) => g.ref.kind === 'pr' && g.ref.pr.projectPath === task.projectPath && g.ref.pr.number === number,
      ) ?? [],
  );
  for (let i = 0; i < order.length; i++) {
    for (const g of prs.values()) {
      if (order.includes(g)) continue;
      if (g.stackOn === order[i].id || order[i].stackOn === g.id) order.push(g);
    }
  }
  return order.flatMap((g) => (g.ref.kind === 'pr' ? [g.ref.pr] : []));
}

function PrCard({ node, data: r, ctx }: { node: GNode; data: Of<'pr'>; ctx: CardContext }) {
  const { pr, task, owned, under } = r;
  const sum = pr.additions + pr.deletions || 1;
  return (
    <>
      <Head node={node} sub={`${cap(prStateWord(pr))} pull request`} />
      <div className="sec">
        <Nums
          items={[
            { value: `+${num(pr.additions)}`, label: 'added', tone: 'text-vcs-added' },
            { value: `−${num(pr.deletions)}`, label: 'removed', tone: 'text-vcs-deleted' },
            { value: num(pr.files), label: pr.files === 1 ? 'file' : 'files' },
          ]}
        />
        <div className="flex gap-0.5 h-1 mt-2.5 rounded-sm overflow-hidden">
          <u className="block min-w-0.5 bg-vcs-added" style={{ flex: pr.additions / sum }} />
          <u className="block min-w-0.5 bg-vcs-deleted" style={{ flex: pr.deletions / sum }} />
        </div>
      </div>
      <div className="sec">
        <ChecksLine pr={pr} />
        <Line icon="eye">
          <span className={pr.review ? '' : 'text-text-secondary'}>
            {pr.review ? cap(REVIEW_WORDS[pr.review] ?? pr.review) : 'No review yet'}
          </span>
        </Line>
        {under ? (
          <BranchRow icon="stack" label="Built on">
            {under}
          </BranchRow>
        ) : (
          <BranchRow icon="git-merge" label="Into" mono>
            {pr.base}
          </BranchRow>
        )}
      </div>
      <Foot ctx={ctx} words={owned ? `From the task ${task.name}` : `In the stack of the task ${task.name}`} />
    </>
  );
}

function AutomationCard({ node, data: r, ctx }: { node: GNode; data: Of<'auto'>; ctx: CardContext }) {
  const { automation: a, runs } = r;
  const project = ctx.projectName(a.projectPath);
  const bad = a.state === 'failed' || a.state === 'degraded';
  const run = runs.find((c) => c.status === 'working') ?? runs[0];
  return (
    <>
      <Head node={node} sub={project ? `Automation in ${project}` : 'Automation, on its own'} />
      <NowLine node={node} text={nowOf(node, run?.step ?? null)} />
      <div className="sec">
        {a.triggers.length ? (
          a.triggers.map((trigger) => (
            <Line key={trigger} icon="clock">
              <FadeLine>{trigger}</FadeLine>
            </Line>
          ))
        ) : (
          <Line icon="clock">
            <span className="text-text-secondary">Runs when called</span>
          </Line>
        )}
      </div>
      <div className="sec">
        <Nums
          items={[
            { value: a.next ? cap(untilWords(a.next, ctx.now)) : 'None', label: 'next run' },
            {
              value: a.last ? cap(agoWords(a.last, ctx.now)) : 'Not yet',
              label: bad ? `last run, ${a.state}` : 'last run',
              tone: bad ? 'text-vcs-deleted' : '',
            },
          ]}
        />
        {a.lastSummary && <div className="mt-2 text-text-secondary line-clamp-2">{a.lastSummary}</div>}
      </div>
      <Foot
        ctx={ctx}
        words={[a.agent ? CHAT_AGENT_LABELS[a.agent] : 'command only', ctx.where(node.host)].join(' · ')}
      />
    </>
  );
}

function StateWord({ node }: { node: GNode }) {
  if (node.needs) return <span className="shrink-0 text-status-unread">needs you</span>;
  if (node.working) return <span className="shrink-0 text-text-secondary">working</span>;
  return null;
}

function MarkCell({ node }: { node: GNode }) {
  return (
    <span className="w-4 h-4 shrink-0 flex items-center justify-center">
      {node.kind !== 'sub' && <NodeMark node={node} />}
    </span>
  );
}

function GroupCard({ node, ctx }: { node: GNode; ctx: CardContext }) {
  const what = node.as === 'sub' ? 'subagents' : node.as === 'project' ? 'project chats' : 'tasks';
  const where = ctx.projectName(node.projectPath);
  return (
    <>
      <Head node={node} sub={`${node.inside.length} ${what}${where ? ` in ${where}` : ''}`} />
      <div className="sec">
        {node.inside.slice(0, 8).map((k) => {
          const pr = [...k.children, ...k.inside, ...k.all].find((x) => x.kind === 'pr');
          const prState = pr?.ref.kind === 'pr' ? `${prStateWord(pr.ref.pr)} pull request` : null;
          return (
            <div key={k.id} className="ln">
              <MarkCell node={k} />
              <FadeLine className="flex-1">{k.label}</FadeLine>
              <span className="shrink-0 text-text-tertiary whitespace-nowrap">{prState ?? k.status}</span>
            </div>
          );
        })}
        {node.inside.length > 8 && (
          <div className="ln">
            <span className="text-text-tertiary">and {node.inside.length - 8} more</span>
          </div>
        )}
      </div>
      <Foot ctx={ctx} words="" />
    </>
  );
}

function SubagentCard({ node, data: r, ctx }: { node: GNode; data: Of<'sub'>; ctx: CardContext }) {
  return (
    <>
      <Head node={node} sub={`Subagent of ${r.of}`} />
      <Foot
        ctx={ctx}
        words={[r.sub.agentType, `started ${agoWords(r.sub.startedAt, ctx.now)}`].filter(Boolean).join(' · ')}
      />
    </>
  );
}

function ChatCard({ node, data: r, ctx }: { node: GNode; data: Of<'chat'>; ctx: CardContext }) {
  const { chat } = r;
  const project = ctx.projectName(chat.projectPath);
  const kids = node.folded ? node.inside : node.children;
  const held = kids.filter((k) => k.kind !== 'sub' && !k.unfollowed);
  const subs = kids.filter((k) => k.kind === 'sub');
  const kind =
    node.kind === 'main'
      ? 'Main chat'
      : `${chat.kind === 'chat' ? 'Project chat' : 'Terminal'}${project ? ` in ${project}` : ''}`;
  return (
    <>
      <Head node={node} sub={kind} />
      <NowLine node={node} text={nowOf(node, chat.step)} />
      {held.length > 0 && (
        <div className="sec">
          <Heading>Following</Heading>
          {held.slice(0, 8).map((k) => (
            <div key={k.id} className="ln">
              <MarkCell node={k} />
              <FadeLine className="flex-1">{k.label}</FadeLine>
              <StateWord node={k} />
            </div>
          ))}
          {held.length > 8 && (
            <div className="ln">
              <span className="text-text-tertiary">and {held.length - 8} more</span>
            </div>
          )}
        </div>
      )}
      {subs.length > 0 && (
        <div className="sec">
          <Heading>Subagents running</Heading>
          {subs.map((k) => (
            <div key={k.id} className="ln">
              <FadeLine className="text-text-secondary">{k.label}</FadeLine>
            </div>
          ))}
        </div>
      )}
      <Foot ctx={ctx} words={agentWords(chat, ctx.where(node.host))} context={chat.context} />
    </>
  );
}

export function NodeCard({ node, ctx }: { node: GNode; ctx: CardContext }) {
  const r = node.ref;
  switch (r.kind) {
    case 'task':
      return <TaskCard node={node} data={r} ctx={ctx} />;
    case 'pr':
      return <PrCard node={node} data={r} ctx={ctx} />;
    case 'auto':
      return <AutomationCard node={node} data={r} ctx={ctx} />;
    case 'sub':
      return <SubagentCard node={node} data={r} ctx={ctx} />;
    case 'chat':
      return <ChatCard node={node} data={r} ctx={ctx} />;
    case 'group':
      return <GroupCard node={node} ctx={ctx} />;
    default:
      return null;
  }
}

export function hasCard(node: GNode): boolean {
  return node.ref.kind !== 'you' && node.ref.kind !== 'machine';
}
