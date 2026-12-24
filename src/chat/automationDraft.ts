import type { ChatNode } from './model';

const DRAFTING = /\bouijit\s+automation\s+create\b[\s\S]*--trial\b/;

/** The folder of the draft a finished `ouijit automation create --trial` made, read from the JSON it printed. */
export function draftFolder(node: ChatNode): string | null {
  if (node.kind !== 'tool_call' || node.tool !== 'command' || node.status !== 'completed') return null;
  if (!node.command || !DRAFTING.test(node.command) || !node.output) return null;
  const start = node.output.indexOf('{');
  const end = node.output.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const printed = JSON.parse(node.output.slice(start, end + 1)) as { folder?: unknown; state?: unknown };
    return typeof printed.folder === 'string' && printed.state === 'draft' ? printed.folder : null;
  } catch {
    return null;
  }
}
