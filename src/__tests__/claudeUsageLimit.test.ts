import { describe, test, expect } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeStream } from '../agents/drivers/claude/stream';
import type { DriverSink } from '../agents/driver';
import type { ChatNode } from '../chat/model';

function stream() {
  const nodes: ChatNode[] = [];
  const sink = {
    node: (node: ChatNode) => nodes.push(node),
    append: () => {},
    remove: () => {},
    read: () => {},
    session: () => {},
    log: () => {},
  } as unknown as DriverSink;
  const claude = new ClaudeStream(sink, {
    sessionId: 's',
    mode: null,
    lastAssistantUuid: null,
    before: new Map(),
    sent: new Map(),
    stopping: false,
  });
  return { nodes, handle: (frame: object) => claude.handle(frame as SDKMessage) };
}

// As Claude Code sends them: a reply it writes itself, then the event that says why.
const RESETS_AT = Date.UTC(2026, 10, 29, 1, 30) / 1000;
const limitEvent = (status: 'allowed' | 'rejected') => ({
  type: 'rate_limit_event',
  rate_limit_info: { status, resetsAt: RESETS_AT, rateLimitType: 'five_hour' },
});
const limitReply = (parent: string | null) => ({
  type: 'assistant',
  uuid: `u-${parent}`,
  parent_tool_use_id: parent,
  error: 'rate_limit',
  message: {
    id: `m-${parent}`,
    role: 'assistant',
    model: '<synthetic>',
    content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 6:30pm" }],
  },
});

describe("Claude's usage limit", () => {
  test('is said once in plain words with when it resets, however many agents run into it, and again only after it lifted', () => {
    const { nodes, handle } = stream();
    handle(limitEvent('allowed'));
    handle(limitReply(null));
    handle(limitEvent('rejected'));
    for (const auditor of ['a1', 'a2', 'a3']) handle(limitReply(auditor));
    handle(limitReply(null));

    const when = new Date(RESETS_AT * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    expect(nodes.map((node) => (node.kind === 'notice' ? node.text : node.kind))).toEqual([
      `Claude's usage limit is reached. It resets at ${when}.`,
    ]);

    handle(limitEvent('allowed'));
    handle(limitReply(null));
    expect(nodes.filter((node) => node.kind === 'notice')).toHaveLength(2);
  });
});
