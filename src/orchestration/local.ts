import * as os from 'node:os';
import { chatHost } from '../chat/host';
import { stillWorking, type ChatNode, type ChatSessionInfo, type SequencedChatEvent } from '../chat/model';
import { automationKey } from '../chat/preferences';
import { getAutomationRepo, getChatRepo, getProjectTasks } from '../db';
import { getDatabase } from '../db/database';
import { ProjectRepo } from '../db/repos/projectRepo';
import { getHookStatus } from '../hookStatus';
import { getActiveSessions } from '../ptyManager';
import { listAutomations, requireDefinition, viewOf } from '../automations/service';
import { emptyPart } from './patch';
import { chainOf, pullRequestOf } from '../github/prChain';
import type {
  OrchAutomation,
  OrchChat,
  OrchPr,
  OrchStatus,
  OrchSubagent,
  OrchTask,
  OrchestrationMessage,
  OrchestrationPart,
} from './types';
import type { PullRequestSummary } from '../github/types';

/** What a chat's events say that its info does not: its newest step, the subagents it has running, when it last did anything. */
export class ChatActivity {
  private readonly steps = new Map<string, string>();
  private readonly subagents = new Map<string, Map<string, OrchSubagent>>();
  private readonly activeAt = new Map<string, number>();
  private readonly messages = new Set<string>();
  private readonly prompted = new Set<string>();

  /** Learn a running session's history, so nothing in it is taken for news. */
  learn(id: string, nodes: readonly ChatNode[]): void {
    for (const node of nodes) this.see(id, node, false);
  }

  forget(id: string): void {
    this.steps.delete(id);
    this.subagents.delete(id);
    this.activeAt.delete(id);
  }

  step(id: string): string | null {
    return this.steps.get(id) ?? null;
  }

  running(id: string): OrchSubagent[] {
    return [...(this.subagents.get(id)?.values() ?? [])];
  }

  lastActive(id: string): number | null {
    return this.activeAt.get(id) ?? null;
  }

  /** What one event changes. True when the Overview would draw differently; messages it carries go to `heard`. */
  hear(id: string, { event }: SequencedChatEvent, heard: (message: OrchestrationMessage) => void): boolean {
    if (event.type === 'session')
      return 'status' in event.patch || 'background' in event.patch || 'label' in event.patch;
    if (event.type !== 'node') return false;
    return this.see(id, event.node, true, heard);
  }

  private see(id: string, node: ChatNode, live: boolean, heard?: (message: OrchestrationMessage) => void): boolean {
    this.activeAt.set(id, Math.max(this.activeAt.get(id) ?? 0, node.createdAt));
    if (node.kind === 'tool_call' && node.parentId === null) {
      if (this.steps.get(id) === node.title) return false;
      this.steps.set(id, node.title);
      return true;
    }
    if (node.kind === 'subagent') {
      const mine = this.subagents.get(id) ?? new Map<string, OrchSubagent>();
      this.subagents.set(id, mine);
      const had = mine.has(node.id);
      if (node.status === 'running' || node.status === 'pending') {
        mine.set(node.id, {
          id: node.id,
          title: node.title,
          agentType: node.agentType ?? null,
          startedAt: node.createdAt,
        });
        return !had;
      }
      mine.delete(node.id);
      return had;
    }
    if (node.kind !== 'user_message' || this.messages.has(node.id)) return false;
    this.messages.add(node.id);
    const first = !this.prompted.has(id);
    this.prompted.add(id);
    if (!live || !heard) return false;
    for (const from of senders(id, node, first)) heard({ id: `${node.id}:${from}`, from, to: id, at: node.createdAt });
    return false;
  }
}

/** Who a message came from: the chat that sent it, what a wake was about, or the chat that opened this one with it. */
function senders(id: string, node: Extract<ChatNode, { kind: 'user_message' }>, first: boolean): string[] {
  if (node.from) return [node.from];
  if (node.wake) return [...new Set((node.notes ?? []).flatMap((note) => (note.subject ? [note.subject] : [])))];
  if (!first) return [];
  const context = chatHost.context(id);
  const opener = context && chatHost.openerOf(id, context.projectPath, context.taskId);
  return opener && opener !== id ? [opener] : [];
}

function statusOf(info: ChatSessionInfo): OrchStatus {
  if (info.status === 'awaiting') return 'needs-you';
  if (stillWorking(info)) return 'working';
  if (info.status === 'error') return 'failed';
  return 'idle';
}

function chatOf(info: ChatSessionInfo, activity: ChatActivity): OrchChat | null {
  const status = statusOf(info);
  // A conversation nobody has written in yet is not part of any work.
  if (info.role === 'home' && !info.agentSessionId && status !== 'working') return null;
  let automation: string | null = null;
  if (info.role === 'automation') {
    const run = getAutomationRepo().runBySession(info.id);
    if (!run) return null;
    automation = automationKey(run.automation_id);
  }
  const window = info.usage?.contextWindow;
  return {
    id: info.id,
    kind: 'chat',
    role: info.role,
    label: info.label ?? '',
    projectPath: info.role === 'home' ? null : info.projectPath,
    taskNumber: info.taskId,
    automation,
    agent: info.agent,
    mode: info.mode ?? null,
    sandboxed: info.sandbox !== null,
    status,
    step: status === 'working' ? activity.step(info.id) : null,
    subagents: status === 'working' ? activity.running(info.id) : [],
    background: (info.background ?? []).map((task) => task.description).filter(Boolean),
    context: info.usage && window ? Math.round((100 * info.usage.contextTokens) / window) : null,
    activeAt: activity.lastActive(info.id),
  };
}

/** Terminals an agent reports from through its hooks. A plain shell never does, so it is left out. */
function terminals(): OrchChat[] {
  return getActiveSessions().flatMap((session) => {
    const hook = !session.isRunner && !chatHost.isLive(session.ptyId) ? getHookStatus(session.ptyId) : null;
    if (!hook) return [];
    return [
      {
        id: session.ptyId,
        kind: 'terminal' as const,
        role: 'card' as const,
        label: session.label ?? '',
        projectPath: session.projectPath,
        taskNumber: session.taskId ?? null,
        automation: null,
        agent: null,
        mode: null,
        sandboxed: !!session.sandbox,
        status: hook.status === 'thinking' ? ('working' as const) : ('idle' as const),
        step: null,
        subagents: [],
        background: [],
        context: null,
        activeAt: null,
      },
    ];
  });
}

function localProjects(): string[] {
  return new ProjectRepo(getDatabase())
    .getAll()
    .map((row) => row.path)
    .filter((path) => !path.startsWith('ssh://'));
}

async function tasks(): Promise<OrchTask[]> {
  const all = await Promise.all(
    localProjects().map(async (projectPath) =>
      (await getProjectTasks(projectPath))
        .filter((task) => task.status === 'in_progress' || task.status === 'in_review')
        .map((task): OrchTask => ({
          key: `${projectPath}#${task.taskNumber}`,
          projectPath,
          number: task.taskNumber,
          name: task.name,
          status: task.status as OrchTask['status'],
          branch: task.branch ?? null,
          mergeTarget: task.mergeTarget ?? null,
          parentNumber: task.parentTaskNumber ?? null,
          pr: task.githubPrNumber ?? null,
          issue: task.linearIssueIdentifier ?? (task.githubIssueNumber ? `#${task.githubIssueNumber}` : null),
          byAutomation: automationOfRun(task.startedByRun ?? task.createdByRun),
        })),
    ),
  );
  return all.flat();
}

function automationOfRun(runId: string | undefined): string | null {
  const run = runId ? getAutomationRepo().run(runId) : null;
  return run ? automationKey(run.automation_id) : null;
}

const CALLS_LOOKED_AT = 50;

function calledBy(id: string): OrchAutomation['calledBy'] {
  const call = getAutomationRepo()
    .deliveries(id, CALLS_LOOKED_AT)
    .find((d) => d.caller_automation && d.caller_automation !== id);
  return call?.caller_automation ? { automation: automationKey(call.caller_automation), at: call.at } : null;
}

async function automations(): Promise<OrchAutomation[]> {
  return Promise.all(
    listAutomations().map(async (summary): Promise<OrchAutomation> => {
      const view = await viewOf(requireDefinition(summary.id)).catch(() => null);
      return {
        key: automationKey(summary.id),
        id: summary.id,
        name: summary.name,
        projectPath: summary.project,
        folder: summary.folder,
        state: summary.state,
        next: summary.next,
        last: summary.last,
        needsYou: summary.needsYou,
        failing: summary.failingUnseen || summary.state === 'failed' || summary.state === 'degraded',
        triggers: view?.triggers.map((trigger) => trigger.words) ?? [],
        lastSummary: view?.lastSummary ?? null,
        agent: view && view.instructions.trim() ? view.agent : null,
        calledBy: calledBy(summary.id),
      };
    }),
  );
}

export function prOf(projectPath: string, pr: PullRequestSummary): OrchPr {
  return {
    key: `${projectPath}#pr${pr.number}`,
    projectPath,
    number: pr.number,
    title: pr.title,
    state: pr.state,
    isDraft: pr.isDraft,
    head: pr.headRefName,
    base: pr.baseRefName,
    additions: pr.additions,
    deletions: pr.deletions,
    files: pr.changedFiles,
    checks: pr.checksState,
    review: pr.reviewDecision,
    url: pr.url,
  };
}

export async function buildLocalPart(
  activity: ChatActivity,
  prsOf: (projectPath: string) => PullRequestSummary[] | undefined,
  trunkOf: (projectPath: string) => string | undefined = () => undefined,
  prTrouble: () => string | null = () => null,
): Promise<OrchestrationPart> {
  const part = emptyPart('local', os.platform() === 'darwin' ? 'This Mac' : 'This computer');
  part.chats = [
    ...chatHost.list().flatMap((info) => {
      const chat = chatOf(info, activity);
      return chat ? [chat] : [];
    }),
    ...terminals(),
  ];
  part.tasks = await tasks();
  part.automations = await automations();
  const shown = new Map<string, OrchPr>();
  for (const task of part.tasks) {
    const prs = prsOf(task.projectPath);
    const own = pullRequestOf(task, prs);
    if (!own || !prs) continue;
    task.pr = own.number;
    for (const pr of chainOf(own, prs, trunkOf(task.projectPath))) {
      const shape = prOf(task.projectPath, pr);
      shown.set(shape.key, shape);
    }
  }
  part.prs = [...shown.values()];
  part.prTrouble = prTrouble();
  part.follows = getChatRepo()
    .allFollowing()
    .map(({ chatId, subject }) => ({ subject, chat: chatId }));
  return part;
}

/** The projects whose pull requests the Overview shows: those with a task in flight that may have one. */
export async function projectsWithPrs(): Promise<string[]> {
  return [...new Set((await tasks()).filter((task) => task.pr || task.branch).map((task) => task.projectPath))];
}
