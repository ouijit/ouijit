import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpDir, type Ouid } from '../harness/ouid';

/**
 * An ACP agent whose every turn starts a tool call and never finishes it,
 * titled with the prompt's last word: the turn runs until it is cancelled or its process ends.
 */
const AGENT = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const dir = __DIR__;
fs.appendFileSync(path.join(dir, 'started'), process.pid + '\\n');
let pending = null, call = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
  else if (message.method === 'session/prompt') {
    const text = message.params.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('');
    const title = text.trim().split(/\\W+/).at(-1);
    fs.appendFileSync(path.join(dir, 'received'), JSON.stringify(title) + '\\n');
    pending = message.id;
    send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: process.pid + '-' + ++call, title, kind: 'execute', status: 'in_progress' } } });
  } else if (message.method === 'session/cancel') {
    if (pending !== null) send({ id: pending, result: { stopReason: 'cancelled' } });
    pending = null;
  } else if (message.id !== undefined && message.method) send({ id: message.id, result: {} });
});
`;

export interface ToolAgent {
  /** The last word of each prompt it was given, oldest first. */
  received(): string[];
  /** How many agent processes have started. */
  starts(): number;
}

export async function useToolAgent(ouid: Ouid): Promise<ToolAgent> {
  const dir = tmpDir('ouid-tool-agent-');
  const script = path.join(dir, 'agent');
  fs.writeFileSync(script, AGENT.replace('__DIR__', JSON.stringify(dir)), { mode: 0o755 });
  const lines = (name: string) => {
    const file = path.join(dir, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  };
  const set = await ouid.call<{ success: boolean }>('settings:set-global', 'chat:acpCommand', script);
  if (!set.success) throw new Error('could not set chat:acpCommand');
  return {
    received: () => lines('received').map((line) => JSON.parse(line) as string),
    starts: () => lines('started').length,
  };
}
