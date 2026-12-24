#!/usr/bin/env node
// Dev DB helpers. Operates on this worktree's isolated dev userData DB only —
// production data and other worktrees' dev data are untouched.
//
// Usage:
//   node scripts/dev-db.mjs reset        Delete dev DB + seed project (next launch = first-launch)
//   node scripts/dev-db.mjs seed         Migrate the dev DB, then create the demo project used in marketing screenshots
//   node scripts/dev-db.mjs clone-prod   Copy prod DB into this worktree's dev DB
//   node scripts/dev-db.mjs path         Print the dev userData dir for this worktree

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function devDbDir() {
  const repoHash = createHash('sha256').update(repoRoot).digest('hex').slice(0, 8);
  const suffix = `-dev-${repoHash}`;
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', `ouijit${suffix}`);
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(xdg, `ouijit${suffix}`);
}

function prodDbDir() {
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'ouijit');
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(xdg, 'ouijit');
}

function dbPath() {
  const dir = devDbDir();
  if (!/-dev-[0-9a-f]{8}$/.test(dir)) {
    throw new Error(`Refusing to operate on non-dev path: ${dir}`);
  }
  return join(dir, 'ouijit.db');
}

function seedProjectDir() {
  return join(devDbDir(), 'seed-project');
}

function execOrFalse(sql) {
  const result = spawnSync('sqlite3', ['-bail', dbPath(), sql], { encoding: 'utf8' });
  if (result.status === 0) return result.stdout;
  process.stderr.write(result.stderr || `sqlite3 exited ${result.status}\n`);
  return false;
}

function exec(sql) {
  const out = execOrFalse(sql);
  if (out === false) process.exit(1);
  return out;
}

function cloneProd() {
  const srcDir = prodDbDir();
  const srcDb = join(srcDir, 'ouijit.db');
  if (!existsSync(srcDb)) {
    process.stderr.write(`Prod DB not found at ${srcDb}\n`);
    process.exit(1);
  }

  const dstDir = devDbDir();
  if (!/-dev-[0-9a-f]{8}$/.test(dstDir)) {
    throw new Error(`Refusing to write to non-dev path: ${dstDir}`);
  }
  mkdirSync(dstDir, { recursive: true });

  // Wipe any existing dev DB so the backup lands on a clean target.
  for (const ext of ['', '-wal', '-shm']) {
    const f = join(dstDir, `ouijit.db${ext}`);
    if (existsSync(f)) rmSync(f);
  }

  const dstDb = join(dstDir, 'ouijit.db');
  // sqlite3 .backup is an online backup — safe even if the prod app is running.
  const result = spawnSync('sqlite3', [srcDb, `.backup '${dstDb.replace(/'/g, "''")}'`], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || `sqlite3 .backup exited ${result.status}\n`);
    process.exit(result.status ?? 1);
  }

  console.log(`Cloned prod DB → ${dstDb}`);
  console.log('Migrations will run on next launch of the dev app in this worktree.');
}

function reset() {
  const dir = devDbDir();
  let removed = 0;
  for (const ext of ['', '-wal', '-shm']) {
    const f = join(dir, `ouijit.db${ext}`);
    if (existsSync(f)) {
      rmSync(f);
      removed++;
    }
  }
  for (const seeded of [seedProjectDir(), join(dir, 'automations')]) {
    if (existsSync(seeded)) {
      rmSync(seeded, { recursive: true, force: true });
      removed++;
    }
  }
  console.log(`Target: ${dir}`);
  if (removed > 0) {
    console.log(`Cleared ${removed} item(s). Next launch = first-launch state.`);
  } else {
    console.log(`Nothing to clear.`);
  }
}

function esc(s) {
  return String(s).replace(/'/g, "''");
}

function nullable(s) {
  return s == null ? 'NULL' : `'${esc(s)}'`;
}

function gitInit(projectPath, projectName) {
  mkdirSync(projectPath, { recursive: true });
  if (existsSync(join(projectPath, '.git'))) return;
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectPath });
    writeFileSync(join(projectPath, 'README.md'), `# ${projectName}\n`);
    writeFileSync(join(projectPath, 'package.json'), `{\n  "name": "${projectName}",\n  "version": "1.0.0"\n}\n`);
    execFileSync('git', ['add', '.'], { cwd: projectPath });
    execFileSync(
      'git',
      ['-c', 'user.email=seed@ouijit.dev', '-c', 'user.name=Ouijit Seed', 'commit', '-q', '-m', 'Initial commit'],
      { cwd: projectPath },
    );
  } catch (err) {
    console.warn(`git init failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Brings the dev DB to the schema the app expects, by running the app's own migrations. */
async function migrate() {
  mkdirSync(devDbDir(), { recursive: true });
  const { outputFiles } = await build({
    entryPoints: [join(repoRoot, 'src', 'db', 'database.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['better-sqlite3'],
    write: false,
    logLevel: 'silent',
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(
    module,
    module.exports,
    createRequire(import.meta.url),
  );
  module.exports.initDatabase(dbPath());
  module.exports.closeDatabase();
}

async function seed() {
  await migrate();

  const seedData = JSON.parse(readFileSync(join(repoRoot, 'src', 'capture', 'seedData.json'), 'utf8'));
  const projectPath = seedProjectDir();
  const projectName = seedData.projectName;

  const existing = exec(`SELECT path FROM projects WHERE path = '${esc(projectPath)}';`).trim();
  if (existing) {
    process.stderr.write(`Already seeded at ${projectPath}\nRun \`npm run db:reset\` first to reseed.\n`);
    process.exit(1);
  }

  gitInit(projectPath, projectName);
  const sql = [];

  // Project + counter + settings
  sql.push(`
    INSERT OR IGNORE INTO projects (path, name, sort_order) VALUES ('${esc(projectPath)}', '${esc(projectName)}', 0);
    INSERT OR IGNORE INTO project_counters (project_path) VALUES ('${esc(projectPath)}');
  `);

  // Tasks — task_number = index + 1, sort_order grouped per status, mirrors TaskRepo.create
  const sortByStatus = {};
  const taskInserts = seedData.tasks.map((t, i) => {
    const taskNumber = i + 1;
    const status = t.status;
    const sortOrder = (sortByStatus[status] = (sortByStatus[status] ?? -1) + 1);
    const worktreePath = t.branch ? join(dirname(projectPath), `${projectName}-worktrees`, `T-${taskNumber}`) : null;
    const createdAt = new Date(Date.now() - (seedData.tasks.length - i) * 3600_000).toISOString();
    return `INSERT INTO tasks (project_path, task_number, name, status, prompt, branch, worktree_path, merge_target, sort_order, created_at, parent_task_number, github_pr_number, github_issue_number, linear_issue_id, linear_issue_identifier, suggested_branch, surface, created_by_run) VALUES ('${esc(projectPath)}', ${taskNumber}, '${esc(t.name)}', '${esc(status)}', ${nullable(t.prompt)}, ${nullable(t.branch)}, ${nullable(worktreePath)}, ${nullable(t.mergeTarget)}, ${sortOrder}, '${esc(createdAt)}', ${t.parentTaskNumber ?? 'NULL'}, ${t.githubPrNumbers?.[0] ?? 'NULL'}, ${t.githubIssueNumber ?? 'NULL'}, ${nullable(t.linearIssueId)}, ${nullable(t.linearIssueIdentifier)}, ${nullable(t.suggestedBranch)}, ${nullable(t.surface)}, ${nullable(t.createdByRun)});`;
  });
  for (const [i, t] of seedData.tasks.entries()) {
    for (const pr of t.githubPrNumbers ?? []) {
      taskInserts.push(
        `INSERT INTO task_pull_requests (task_id, pr_number) SELECT id, ${pr} FROM tasks WHERE project_path = '${esc(projectPath)}' AND task_number = ${i + 1};`,
      );
    }
  }
  const nextTaskNumber = seedData.tasks.length + 1;
  sql.push(
    `${taskInserts.join('\n')}\nUPDATE project_counters SET next_task_number = ${nextTaskNumber} WHERE project_path = '${esc(projectPath)}';`,
  );

  // Hooks
  const hookInserts = seedData.hooks.map(
    (h) =>
      `INSERT INTO hooks (id, project_path, type, name, command, description, sandbox) VALUES ('${randomUUID()}', '${esc(projectPath)}', '${esc(h.type)}', '${esc(h.name)}', '${esc(h.command)}', ${nullable(h.description)}, ${nullable(h.sandbox)});`,
  );
  sql.push(hookInserts.join('\n'));

  // Scripts
  const scriptInserts = seedData.scripts.map(
    (s, i) =>
      `INSERT INTO scripts (id, project_path, name, command, sort_order) VALUES ('${randomUUID()}', '${esc(projectPath)}', '${esc(s.name)}', '${esc(s.command)}', ${i});`,
  );
  sql.push(scriptInserts.join('\n'));

  // Chats — a stored transcript per task card, resumed when the card opens as a chat
  for (const [index, chat] of (seedData.chats ?? []).entries()) {
    const id = `pty-seed-chat-${index + 1}`;
    const task = seedData.tasks[chat.taskNumber - 1];
    const worktreePath = task.branch
      ? join(dirname(projectPath), `${projectName}-worktrees`, `T-${chat.taskNumber}`)
      : null;
    const now = new Date().toISOString();
    const info = {
      id,
      agent: chat.agent,
      agentSessionId: null,
      projectPath,
      cwd: worktreePath ?? projectPath,
      worktreePath,
      sandbox: null,
      taskId: chat.taskNumber,
      status: 'exited',
      capabilities: {},
      models: [],
      efforts: [],
      modes: [],
      commands: [],
    };
    const nodeInserts = chat.nodes.map((node, position) => {
      const body = JSON.stringify({ id: `seed-${index}-${position}`, parentId: null, createdAt: Date.now(), ...node });
      return `INSERT INTO chat_nodes (session_id, node_id, position, body) VALUES ('${id}', 'seed-${index}-${position}', ${position}, '${esc(body)}');`;
    });
    sql.push(
      `INSERT INTO chat_sessions (id, project_path, task_id, cwd, worktree_path, agent, agent_session_id, sandbox, info, seq, created_at, updated_at) VALUES ('${id}', '${esc(projectPath)}', ${chat.taskNumber}, '${esc(info.cwd)}', ${nullable(worktreePath)}, '${esc(chat.agent)}', NULL, NULL, '${esc(JSON.stringify(info))}', 0, '${now}', '${now}');\n${nodeInserts.join('\n')}`,
    );
  }

  // Automations — a folder each under the dev data folder, as getAutomationsRoot() keeps them for a dev build,
  // with their runs, each run's delivery, and a transcript where one is given
  const automationsDir = join(devDbDir(), 'automations');
  for (const automation of seedData.automations ?? []) {
    const dir = join(automationsDir, automation.id);
    mkdirSync(dir, { recursive: true });
    const project = automation.inProject ? projectPath : null;
    const triggers = automation.triggers.map(({ inProject, ...trigger }) =>
      inProject ? { ...trigger, project: projectPath } : trigger,
    );
    const frontmatter = [
      ['name', automation.name],
      ['project', project],
      ['triggers', triggers],
      ['agent', automation.agent],
      ['sandbox', automation.sandbox],
      ['state', 'active'],
      ['cap', 30],
      ['time-limit', 15],
      ['run', automation.command],
    ]
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    writeFileSync(join(dir, 'automation.md'), `---\n${frontmatter.join('\n')}\n---\n\n${automation.instructions}\n`);
    writeFileSync(join(dir, 'notes.md'), `${automation.notes}\n`);
    for (const [index, run] of automation.runs.entries()) {
      const runId = `run-seed-${automation.id}-${index + 1}`;
      const sessionId = run.nodes ? `auto-seed-${automation.id}-${index + 1}` : null;
      const startedAt = Date.now() - run.minutesAgo * 60_000;
      const endedAt = startedAt + run.seconds * 1000;
      const key = run.woke.key ?? `${run.woke.source}:${randomUUID()}`;
      const caller = run.woke.caller ?? {};
      const callerValues = [caller.session, caller.run, caller.automation].map(nullable).join(', ');
      sql.push(
        `INSERT INTO automation_runs (id, automation_id, session_id, trial, started_at, ended_at, outcome, summary, notes_before, notes_after, output, exit_code, caller_session, caller_run, caller_automation) VALUES ('${runId}', '${automation.id}', ${nullable(sessionId)}, 0, ${startedAt}, ${endedAt}, '${run.outcome}', '${esc(run.summary)}', NULL, NULL, ${run.output === undefined ? 'NULL' : `'${esc(run.output)}'`}, ${run.exitCode ?? 'NULL'}, ${callerValues});`,
        `INSERT INTO automation_deliveries (automation_id, at, source, key, words, payload, status, run_id, caller_session, caller_run, caller_automation) VALUES ('${automation.id}', ${startedAt}, '${run.woke.source}', '${esc(key)}', '${esc(run.woke.words)}', NULL, 'accepted', '${runId}', ${callerValues});`,
      );
      if (!sessionId) continue;
      const now = new Date(endedAt).toISOString();
      const cwd = project ?? dir;
      const info = {
        id: sessionId,
        role: 'automation',
        label: automation.name,
        agent: automation.agent,
        agentSessionId: null,
        projectPath: project ?? dir,
        cwd,
        worktreePath: null,
        sandbox: null,
        taskId: null,
        status: 'exited',
        capabilities: {},
        models: [],
        efforts: [],
        modes: [],
        commands: [],
      };
      const nodeInserts = run.nodes.map((node, position) => {
        const nodeId = `seed-${automation.id}-${index}-${position}`;
        const body = JSON.stringify({ id: nodeId, parentId: null, createdAt: startedAt, ...node });
        return `INSERT INTO chat_nodes (session_id, node_id, position, body) VALUES ('${sessionId}', '${nodeId}', ${position}, '${esc(body)}');`;
      });
      sql.push(
        `INSERT INTO chat_sessions (id, project_path, task_id, cwd, worktree_path, agent, agent_session_id, sandbox, info, seq, created_at, updated_at, role) VALUES ('${sessionId}', '${esc(project ?? dir)}', NULL, '${esc(cwd)}', NULL, '${esc(automation.agent)}', NULL, NULL, '${esc(JSON.stringify(info))}', 0, '${now}', '${now}', 'automation');\n${nodeInserts.join('\n')}`,
      );
    }
  }

  // Plan markdown
  const plansDir = join(projectPath, 'plans');
  mkdirSync(plansDir, { recursive: true });
  writeFileSync(join(plansDir, seedData.onboardingPlanFilename), seedData.onboardingPlanMarkdown);

  // Mark welcome seen so the dialog doesn't pop on top of seeded data
  sql.push(`INSERT OR REPLACE INTO global_settings (key, value) VALUES ('hasSeenWelcome', '1');`);

  if (execOrFalse(`BEGIN;\n${sql.join('\n')}\nCOMMIT;`) === false) {
    process.stderr.write(
      `Nothing was seeded. If this dev DB was migrated on another branch, its recorded migrations may not match this one's: run \`npm run db:reset\`, then seed again.\n`,
    );
    process.exit(1);
  }

  console.log(`Seeded demo project at ${projectPath}`);
  console.log(
    `  ${seedData.tasks.length} tasks, ${seedData.hooks.length} hooks, ${seedData.scripts.length} scripts, ${(seedData.chats ?? []).length} chats, ${(seedData.automations ?? []).length} automations`,
  );
}

const cmd = process.argv[2];
switch (cmd) {
  case 'reset':
    reset();
    break;
  case 'seed':
    await seed();
    break;
  case 'clone-prod':
    cloneProd();
    break;
  case 'path':
    console.log(devDbDir());
    break;
  default:
    process.stderr.write(
      `Usage: node scripts/dev-db.mjs <reset|seed|clone-prod|path>\n\n` +
        `  reset       Delete dev DB + seed project (next launch = first-launch state)\n` +
        `  seed        Create the demo project used in marketing screenshots\n` +
        `  clone-prod  Copy prod DB into this worktree's dev DB\n` +
        `  path        Print this worktree's dev userData dir\n`,
    );
    process.exit(1);
}
