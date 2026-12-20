import * as fs from 'node:fs';
import * as path from 'node:path';
import { getAutomationsRoot } from '../paths';
import { CHAT_AGENT_IDS, type ChatAgentId } from '../agents/model';
import {
  DEFAULT_CAP,
  DEFAULT_TIME_LIMIT,
  isValidId,
  slugify,
  type AutomationDefinition,
  type AutomationSandbox,
  type StoredState,
  type Trigger,
} from './definition';

const DEFINITION = 'automation.md';
const NOTES = 'notes.md';

export function automationDir(id: string): string {
  return path.join(getAutomationsRoot(), id);
}

export function notesPath(id: string): string {
  return path.join(automationDir(id), NOTES);
}

export function reportsDir(id: string): string {
  return path.join(automationDir(id), 'reports');
}

/**
 * `automation.md`: frontmatter, then the instructions. Each frontmatter value
 * is written as JSON, which YAML reads too, so the file stays YAML that a
 * person can edit without Ouijit carrying a YAML parser. A value that is not
 * JSON is read as plain text.
 */
export function formatDefinition(def: AutomationDefinition): string {
  const fields: [string, unknown][] = [
    ['name', def.name],
    ['project', def.project],
    ['start-in', def.startIn],
    ['triggers', def.triggers],
    ['agent', def.agent],
    ['sandbox', def.sandbox],
    ['state', def.state],
    ['cap', def.cap],
    ['time-limit', def.timeLimit],
  ];
  const lines = fields
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join('\n')}\n---\n\n${def.instructions.trim()}\n`;
}

export function parseDefinition(id: string, text: string): AutomationDefinition {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!match) throw new Error(`${id}/${DEFINITION} has no frontmatter`);
  const fields = new Map<string, unknown>();
  for (const line of match[1].split('\n')) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const raw = line.slice(colon + 1).trim();
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    fields.set(line.slice(0, colon).trim(), value);
  }
  const str = (key: string) => (typeof fields.get(key) === 'string' ? (fields.get(key) as string) : undefined);
  const number = (key: string, fallback: number) => {
    const value = Number(fields.get(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const agent = str('agent') as ChatAgentId | undefined;
  const triggers = fields.get('triggers');
  return {
    id,
    name: str('name') ?? id,
    project: str('project') ?? null,
    ...(str('start-in') && { startIn: str('start-in') }),
    triggers: Array.isArray(triggers) ? (triggers as Trigger[]) : [],
    agent: agent && CHAT_AGENT_IDS.includes(agent) ? agent : 'claude',
    sandbox: (str('sandbox') as AutomationSandbox | undefined) ?? 'default',
    state: (str('state') as StoredState | undefined) ?? 'active',
    cap: number('cap', DEFAULT_CAP),
    timeLimit: number('time-limit', DEFAULT_TIME_LIMIT),
    instructions: match[2].trim(),
  };
}

export function readDefinition(id: string): AutomationDefinition | null {
  if (!isValidId(id)) return null;
  try {
    return parseDefinition(id, fs.readFileSync(path.join(automationDir(id), DEFINITION), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function listDefinitions(): AutomationDefinition[] {
  let names: string[];
  try {
    names = fs.readdirSync(getAutomationsRoot());
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const def = readDefinition(name);
      return def ? [def] : [];
    } catch {
      return [];
    }
  });
}

export function writeDefinition(def: AutomationDefinition): void {
  const dir = automationDir(def.id);
  fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
  const file = path.join(dir, DEFINITION);
  fs.writeFileSync(`${file}.tmp`, formatDefinition(def));
  fs.renameSync(`${file}.tmp`, file);
  if (!fs.existsSync(path.join(dir, NOTES))) fs.writeFileSync(path.join(dir, NOTES), '');
}

/** A free id for a name: its slug, then the slug with a number after it. */
export function freeId(name: string): string {
  const base = slugify(name);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base.slice(0, 56)}-${n}`;
    if (!fs.existsSync(automationDir(id))) return id;
  }
}

export function readNotes(id: string): string {
  try {
    return fs.readFileSync(notesPath(id), 'utf8');
  } catch {
    return '';
  }
}

export function writeNotes(id: string, notes: string): void {
  fs.mkdirSync(automationDir(id), { recursive: true });
  fs.writeFileSync(notesPath(id), notes);
}
