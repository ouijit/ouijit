CREATE TABLE projects (
      path TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      sort_order INTEGER DEFAULT 0, icon_color TEXT, icon_image TEXT);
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
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT, parent_task_number INTEGER, github_pr_number INTEGER, github_issue_number INTEGER, linear_issue_id TEXT, linear_issue_identifier TEXT, suggested_branch TEXT, protected_refs TEXT, trashed_at TEXT, trashed_changes TEXT, surface TEXT, created_by_run TEXT, started_by_run TEXT,
      UNIQUE(project_path, task_number)
    );
CREATE INDEX idx_tasks_project_status ON tasks(project_path, status);
CREATE INDEX idx_tasks_project_branch ON tasks(project_path, branch);
CREATE TABLE project_counters (
      project_path TEXT PRIMARY KEY REFERENCES projects(path) ON DELETE CASCADE,
      next_task_number INTEGER NOT NULL DEFAULT 1
    );
CREATE TABLE global_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
CREATE TABLE scripts (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0, restart_if_running INTEGER NOT NULL DEFAULT 0,
      UNIQUE(project_path, name)
    );
CREATE INDEX idx_scripts_project ON scripts(project_path, sort_order);
CREATE TABLE "hooks" (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('start', 'continue', 'run', 'review', 'done', 'editor')),
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT, restart_if_running INTEGER NOT NULL DEFAULT 0, sandbox TEXT,
      UNIQUE(project_path, type)
    );
CREATE TABLE github_review_drafts (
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
CREATE INDEX idx_review_drafts_pr
      ON github_review_drafts (project_path, pr_number);
CREATE TABLE diff_notes (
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
CREATE INDEX idx_diff_notes_worktree ON diff_notes(worktree_path);
CREATE TABLE diff_lenses (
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
CREATE TABLE linear_comment_drafts (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL,
      issue_id TEXT NOT NULL,
      body TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'human',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
CREATE INDEX idx_linear_drafts_issue
      ON linear_comment_drafts (project_path, issue_id);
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
    , trashed_at TEXT);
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
CREATE TABLE diff_folds (
      worktree_path TEXT NOT NULL,
      id TEXT NOT NULL,
      lens TEXT NOT NULL,
      path TEXT,
      content_hash TEXT,
      PRIMARY KEY (worktree_path, id)
    );
CREATE TABLE automation_state (
      automation_id TEXT PRIMARY KEY,
      secret_hash TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      failing_since INTEGER,
      failing_seen INTEGER,
      reason TEXT,
      scheduled_through INTEGER
    );
CREATE TABLE automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      session_id TEXT,
      trial INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      outcome TEXT NOT NULL,
      summary TEXT,
      notes_before TEXT,
      notes_after TEXT, output TEXT, exit_code INTEGER, caller_session TEXT, caller_run TEXT, caller_automation TEXT);
CREATE INDEX automation_runs_by_automation ON automation_runs (automation_id, started_at);
CREATE TABLE automation_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      automation_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      source TEXT NOT NULL,
      key TEXT NOT NULL,
      words TEXT NOT NULL,
      payload TEXT,
      status TEXT NOT NULL,
      run_id TEXT
    , caller_session TEXT, caller_run TEXT, caller_automation TEXT);
CREATE INDEX automation_deliveries_by_key ON automation_deliveries (automation_id, key, at);
CREATE INDEX automation_deliveries_by_time ON automation_deliveries (automation_id, at);
