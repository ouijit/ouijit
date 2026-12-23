package store

const m001 = `
    CREATE TABLE projects (
      path TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      icon_data_url TEXT
    );

    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      task_number INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'in_review', 'done')),
      prompt TEXT,
      branch TEXT,
      worktree_path TEXT,
      merge_target TEXT,
      sandboxed INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT,
      UNIQUE(project_path, task_number)
    );
    CREATE INDEX idx_tasks_project_status ON tasks(project_path, status);
    CREATE INDEX idx_tasks_project_branch ON tasks(project_path, branch);

    CREATE TABLE project_counters (
      project_path TEXT PRIMARY KEY REFERENCES projects(path) ON DELETE CASCADE,
      next_task_number INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE project_settings (
      project_path TEXT PRIMARY KEY REFERENCES projects(path) ON DELETE CASCADE,
      kill_existing_on_run INTEGER NOT NULL DEFAULT 0,
      sandbox_memory_gib INTEGER,
      sandbox_disk_gib INTEGER
    );

    CREATE TABLE hooks (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('start', 'continue', 'run', 'cleanup', 'sandbox-setup', 'editor')),
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT,
      UNIQUE(project_path, type)
    );
  `

const m002 = `
    CREATE TABLE hooks_new (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('start', 'continue', 'run', 'review', 'cleanup', 'sandbox-setup', 'editor')),
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT,
      UNIQUE(project_path, type)
    );

    INSERT INTO hooks_new SELECT * FROM hooks;

    DROP TABLE hooks;

    ALTER TABLE hooks_new RENAME TO hooks;
  `

const m003 = `
    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE
    );

    CREATE TABLE IF NOT EXISTS task_tags (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, tag_id)
    );

    CREATE INDEX IF NOT EXISTS idx_task_tags_tag ON task_tags(tag_id);
  `

const m004 = `
    CREATE TABLE IF NOT EXISTS global_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `

const m006 = `
    CREATE TABLE scripts (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE(project_path, name)
    );
    CREATE INDEX idx_scripts_project ON scripts(project_path, sort_order);
  `

const m007hooks = `
    DELETE FROM hooks WHERE type = 'sandbox-setup';

    CREATE TABLE hooks_new (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('start', 'continue', 'run', 'review', 'cleanup', 'editor')),
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT,
      UNIQUE(project_path, type)
    );

    INSERT INTO hooks_new SELECT * FROM hooks;

    DROP TABLE hooks;

    ALTER TABLE hooks_new RENAME TO hooks;
  `

const m007settings = `
    CREATE TABLE project_settings_new (
      project_path TEXT PRIMARY KEY REFERENCES projects(path) ON DELETE CASCADE,
      kill_existing_on_run INTEGER NOT NULL DEFAULT 0
    );

    INSERT INTO project_settings_new (project_path, kill_existing_on_run)
    SELECT project_path, kill_existing_on_run FROM project_settings;

    DROP TABLE project_settings;

    ALTER TABLE project_settings_new RENAME TO project_settings;
  `

const m009 = `
    CREATE TABLE hooks_new (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('start', 'continue', 'run', 'review', 'done', 'editor')),
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT,
      UNIQUE(project_path, type)
    );

    INSERT INTO hooks_new (id, project_path, type, name, command, description)
    SELECT id, project_path,
           CASE WHEN type = 'cleanup' THEN 'done' ELSE type END,
           name, command, description
    FROM hooks;

    DROP TABLE hooks;

    ALTER TABLE hooks_new RENAME TO hooks;
  `

const m014 = `
    -- Review comments written but not yet sent to GitHub, keyed by
    -- (project_path, pr_number) so a review of a PR with no task behind it
    -- persists too. origin is 'human' from the renderer, or the CLI caller's
    -- name. head_sha is the head the anchor was last read against: a draft
    -- carrying an older one is one the re-anchor pass could not place.
    --
    -- Keep comments outside the parentheses: SQLite stores anything inside them
    -- in sqlite_master as part of the table's schema text.
    CREATE TABLE IF NOT EXISTS github_review_drafts (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL,
      pr_number INTEGER NOT NULL,
      path TEXT NOT NULL,
      line INTEGER NOT NULL,
      side TEXT NOT NULL DEFAULT 'RIGHT',
      start_line INTEGER,
      snippet TEXT,
      head_sha TEXT,
      body TEXT NOT NULL,
      reply_to_thread_id TEXT,
      reply_to_comment_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      origin TEXT NOT NULL DEFAULT 'human'
    );

    CREATE INDEX IF NOT EXISTS idx_review_drafts_pr
      ON github_review_drafts (project_path, pr_number);

    -- Notes written on a worktree diff, keyed by worktree path rather than task
    -- or terminal: the changes outlive the terminal that was open at the time.
    CREATE TABLE IF NOT EXISTS diff_notes (
      id TEXT PRIMARY KEY,
      worktree_path TEXT NOT NULL,
      path TEXT NOT NULL,
      line INTEGER NOT NULL,
      start_line INTEGER,
      side TEXT NOT NULL,
      snippet TEXT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_diff_notes_worktree ON diff_notes(worktree_path);
  `

const m015 = `
    -- subject_key and pin are opaque to this table: whatever names a diff, and
    -- whatever says it has not moved, is the subject's to choose. A run records
    -- itself here before spawning an agent, so pin and groups are null until one
    CREATE TABLE IF NOT EXISTS diff_lenses (
      project_path TEXT NOT NULL,
      subject_key TEXT NOT NULL,
      pin TEXT,
      groups TEXT,
      lens_id TEXT,
      lens_name TEXT,
      omitted INTEGER NOT NULL DEFAULT 0,
      running_lens_id TEXT,
      running_since TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (project_path, subject_key)
    );
  `

const m017 = `
    CREATE TABLE IF NOT EXISTS linear_comment_drafts (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL,
      issue_id TEXT NOT NULL,
      body TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_linear_drafts_issue
      ON linear_comment_drafts (project_path, issue_id);
  `

const m020 = `
    ALTER TABLE tasks ADD COLUMN protected_refs TEXT;

    CREATE TABLE chat_sessions (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL,
      task_id INTEGER,
      cwd TEXT NOT NULL,
      worktree_path TEXT,
      agent TEXT NOT NULL,
      agent_session_id TEXT,
      sandbox TEXT,
      info TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'card'
    );
    CREATE INDEX idx_chat_sessions_task ON chat_sessions (project_path, task_id);

    CREATE TABLE chat_nodes (
      session_id TEXT NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (session_id, node_id)
    );

    CREATE TABLE chat_subscriptions (
      subject TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL
    );
  `

const m021 = `
    ALTER TABLE tasks ADD COLUMN trashed_at TEXT;
    ALTER TABLE tasks ADD COLUMN trashed_changes TEXT;
    ALTER TABLE chat_sessions ADD COLUMN trashed_at TEXT;
  `

const m024 = `
    CREATE TABLE IF NOT EXISTS diff_folds (
      worktree_path TEXT NOT NULL,
      id TEXT NOT NULL,
      lens TEXT NOT NULL,
      path TEXT,
      content_hash TEXT,
      PRIMARY KEY (worktree_path, id)
    );
  `

const m027 = `
    CREATE TABLE IF NOT EXISTS automation_state (
      automation_id TEXT PRIMARY KEY,
      secret_hash TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      failing_since INTEGER,
      failing_seen INTEGER,
      reason TEXT,
      scheduled_through INTEGER
    );

    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      session_id TEXT,
      trial INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      outcome TEXT NOT NULL,
      summary TEXT,
      report_path TEXT,
      notes_before TEXT,
      notes_after TEXT,
      opened_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS automation_runs_by_automation ON automation_runs (automation_id, started_at);

    CREATE TABLE IF NOT EXISTS automation_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      automation_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      source TEXT NOT NULL,
      key TEXT NOT NULL,
      words TEXT NOT NULL,
      payload TEXT,
      status TEXT NOT NULL,
      run_id TEXT
    );
    CREATE INDEX IF NOT EXISTS automation_deliveries_by_key ON automation_deliveries (automation_id, key, at);
    CREATE INDEX IF NOT EXISTS automation_deliveries_by_time ON automation_deliveries (automation_id, at);
  `
