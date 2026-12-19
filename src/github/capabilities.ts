import { ghGraphql } from './client';
import { MERGE_QUEUE_SCHEMA_QUERY } from './queries';
import type { RepoIdentity } from './types';

const MERGE_QUEUE_FIELDS = ['isMergeQueueEnabled', 'isInMergeQueue', 'mergeQueueEntry', 'autoMergeRequest'];
const MERGE_QUEUE_EVENTS = ['ADDED_TO_MERGE_QUEUE_EVENT', 'REMOVED_FROM_MERGE_QUEUE_EVENT'];

const byHost = new Map<string, Promise<boolean>>();

/**
 * Whether the server has merge queues, asked of its schema once per host.
 * GHES added the fields in 3.12, and 3.10 and 3.11 lack even the timeline
 * events. GraphQL validates a whole document before running any of it, so
 * `@include(if: false)` cannot hide a field the schema does not have.
 */
export function hasMergeQueue(identity: RepoIdentity): Promise<boolean> {
  const cached = byHost.get(identity.host);
  if (cached) return cached;
  const asked = askSchema(identity);
  byHost.set(identity.host, asked);
  // A failed probe is retried by the next caller rather than remembered as "no".
  asked.catch(() => byHost.delete(identity.host));
  return asked;
}

async function askSchema(identity: RepoIdentity): Promise<boolean> {
  const data = await ghGraphql<{
    pullRequest: { fields: Array<{ name: string }> | null } | null;
    timelineItem: { enumValues: Array<{ name: string }> | null } | null;
  }>(MERGE_QUEUE_SCHEMA_QUERY, {}, { identity });
  const fields = new Set((data.pullRequest?.fields ?? []).map((f) => f.name));
  const events = new Set((data.timelineItem?.enumValues ?? []).map((v) => v.name));
  return MERGE_QUEUE_FIELDS.every((f) => fields.has(f)) && MERGE_QUEUE_EVENTS.every((e) => events.has(e));
}
