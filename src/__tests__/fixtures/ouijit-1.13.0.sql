PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
INSERT INTO schema_migrations VALUES(1,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(2,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(3,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(4,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(5,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(6,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(7,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(8,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(9,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(10,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(11,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(12,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(13,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(14,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(15,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(16,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(17,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(18,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(19,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(20,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(21,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(22,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(23,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(24,'2026-12-26 04:07:44');
INSERT INTO schema_migrations VALUES(25,'2026-12-26 04:07:44');
CREATE TABLE projects (
      path TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      sort_order INTEGER DEFAULT 0, icon_color TEXT, icon_image TEXT);
INSERT INTO projects VALUES('{{root}}/alpha','alpha','2026-12-26 04:07:45',1,'#123456',NULL);
INSERT INTO projects VALUES('{{root}}/beta app','beta app','2026-12-26 04:07:45',0,NULL,'edb58cbcd79581ffbd45e07d846ae033e6ec15f2fc09138e19bf5144ed79bcc8.png');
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
      closed_at TEXT, parent_task_number INTEGER, github_pr_number INTEGER, github_issue_number INTEGER, linear_issue_id TEXT, linear_issue_identifier TEXT, suggested_branch TEXT, protected_refs TEXT, trashed_at TEXT, trashed_changes TEXT, surface TEXT,
      UNIQUE(project_path, task_number)
    );
INSERT INTO tasks VALUES(1,'{{root}}/alpha',1,'Todo with prompt','todo','the description',NULL,NULL,NULL,0,'2026-12-26T04:07:46.562Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO tasks VALUES(2,'{{root}}/alpha',2,'In progress','in_progress',NULL,'in-progress-2','{{root}}/ud/worktrees/alpha/T-2','main',0,'2026-12-26T04:07:46.743Z',NULL,NULL,12,NULL,NULL,NULL,NULL,'{"refs/heads/main":"b495a731fd4b4df2678f5eac8834a0042efd258e"}',NULL,NULL,'terminal');
INSERT INTO tasks VALUES(3,'{{root}}/alpha',3,'After rename','in_progress',NULL,'before-rename-3','{{root}}/ud/worktrees/alpha/T-3','main',1,'2026-12-26T04:07:47.113Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"refs/heads/main":"b495a731fd4b4df2678f5eac8834a0042efd258e"}',NULL,NULL,'terminal');
INSERT INTO tasks VALUES(4,'{{root}}/alpha',4,'Custom branch','in_review',NULL,'feature/custom-one','{{root}}/ud/worktrees/alpha/T-4','main',0,'2026-12-26T04:07:47.495Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"refs/heads/main":"b495a731fd4b4df2678f5eac8834a0042efd258e"}',NULL,NULL,NULL);
INSERT INTO tasks VALUES(5,'{{root}}/alpha',5,'Finished','done',NULL,'finished-5','{{root}}/ud/worktrees/alpha/T-5','main',0,'2026-12-26T04:07:47.737Z','2026-12-26T04:07:47.847Z',NULL,NULL,NULL,NULL,NULL,NULL,'{"refs/heads/main":"b495a731fd4b4df2678f5eac8834a0042efd258e"}',NULL,NULL,'terminal');
INSERT INTO tasks VALUES(6,'{{root}}/alpha',6,'Trashed','in_progress',NULL,'trashed-6','{{root}}/ud/worktrees/alpha/T-6','main',2,'2026-12-26T04:07:48.060Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"refs/heads/main":"b495a731fd4b4df2678f5eac8834a0042efd258e"}','2026-12-26T04:07:48.459Z','8080e022e14f834ce8162e81db745ac61aaa7359','terminal');
INSERT INTO tasks VALUES(7,'{{root}}/alpha',7,'Child of 2','todo',NULL,NULL,NULL,'in-progress-2',1,'2026-12-26T04:07:48.476Z',NULL,2,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO tasks VALUES(8,'{{root}}/alpha',8,'Gone tree','in_progress',NULL,'gone-tree-8','{{root}}/ud/worktrees/alpha/T-8','main',3,'2026-12-26T04:07:48.650Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"refs/heads/main":"b495a731fd4b4df2678f5eac8834a0042efd258e"}',NULL,NULL,'terminal');
INSERT INTO tasks VALUES(9,'{{root}}/beta app',1,'Beta chat task','in_progress',NULL,'x/y','{{root}}/ud/worktrees/beta app/T-1','main',0,'2026-12-26T04:07:48.970Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'{"refs/heads/main":"7b3a360e9df25d5f601ca54a686a2b66e4cf1920"}',NULL,NULL,'terminal');
INSERT INTO tasks VALUES(10,'{{root}}/beta app',2,'Beta todo','todo',NULL,NULL,NULL,NULL,0,'2026-12-26T04:07:49.076Z',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE project_counters (
      project_path TEXT PRIMARY KEY REFERENCES projects(path) ON DELETE CASCADE,
      next_task_number INTEGER NOT NULL DEFAULT 1
    );
INSERT INTO project_counters VALUES('{{root}}/alpha',9);
INSERT INTO project_counters VALUES('{{root}}/beta app',3);
CREATE TABLE global_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
INSERT INTO global_settings VALUES('hasSeenWelcome','1');
INSERT INTO global_settings VALUES('ui:themeBackground','#21222c');
INSERT INTO global_settings VALUES('onboarding:state','{"version":1,"firstProjectPath":"{{root}}/alpha","source":"added","seededTaskNumber":null,"dismissed":false}');
INSERT INTO global_settings VALUES('ui:theme','custom:dracula');
INSERT INTO global_settings VALUES('worktree:{{root}}/alpha','{"mode":"clean-checkout"}');
INSERT INTO global_settings VALUES('defaultSandbox:{{root}}/alpha','none');
INSERT INTO global_settings VALUES('defaultSandbox:{{root}}/beta app','nono');
INSERT INTO global_settings VALUES('sandboxCliAccess:{{root}}/beta app','task');
INSERT INTO global_settings VALUES('chat:taskStart:{{root}}/beta app','{"surface":"chat","agent":null,"chatHooks":{"start":{"script":"","message":"$OUIJIT_TASK_DESCRIPTION"},"continue":{"script":"","message":""},"review":{"script":"","message":""},"done":{"script":"","message":""}}}');
INSERT INTO global_settings VALUES('lens:list:{{root}}/alpha','[{"id":"a7d74053-cdc8-483d-9155-855be60c1fb3","name":"Risk","instruction":"Group by risk"}]');
INSERT INTO global_settings VALUES('chat:taskStart:{{root}}/alpha','{"surface":"chat","agent":null,"chatHooks":{"start":{"script":"","message":"Work on $OUIJIT_TASK_NAME"},"continue":{"script":"","message":""},"review":{"script":"","message":""},"done":{"script":"","message":""}}}');
INSERT INTO global_settings VALUES('canvas:{{root}}/alpha','{"nodes":[{"id":"pty-1798258066861-tudxnhl","type":"terminal","position":{"x":400,"y":300},"data":{"ptyId":"pty-1798258066861-tudxnhl","projectPath":"{{root}}/alpha"},"dragHandle":".terminal-drag-handle","style":{"width":740,"height":556}},{"id":"pty-1798258067221-rmukt34","type":"terminal","position":{"x":460,"y":360},"data":{"ptyId":"pty-1798258067221-rmukt34","projectPath":"{{root}}/alpha"},"dragHandle":".terminal-drag-handle","style":{"width":740,"height":556}},{"id":"pty-1798258068160-x3ujz6p","type":"terminal","position":{"x":520,"y":420},"data":{"ptyId":"pty-1798258068160-x3ujz6p","projectPath":"{{root}}/alpha"},"dragHandle":".terminal-drag-handle","style":{"width":740,"height":556}},{"id":"pty-1798258068750-0h82vb6","type":"terminal","position":{"x":580,"y":480},"data":{"ptyId":"pty-1798258068750-0h82vb6","projectPath":"{{root}}/alpha"},"dragHandle":".terminal-drag-handle","style":{"width":740,"height":556}},{"id":"pty-1798258082685-ce7pair","type":"terminal","position":{"x":640,"y":540},"data":{"ptyId":"pty-1798258082685-ce7pair","projectPath":"{{root}}/alpha"},"dragHandle":".terminal-drag-handle","style":{"width":740,"height":556}}],"edges":[],"viewport":{"x":0,"y":0,"zoom":1},"gridSnap":false}');
INSERT INTO global_settings VALUES('ui:sidebar-collapsed','["x"]');
INSERT INTO global_settings VALUES('ui:composerDescriptionHeight','222');
INSERT INTO global_settings VALUES('disableUpdates','1');
INSERT INTO global_settings VALUES('homeChat:sandbox','none');
INSERT INTO global_settings VALUES('chat:enabled','1');
INSERT INTO global_settings VALUES('lastSession:snapshot','{"version":1,"capturedAt":"2026-12-26T04:10:16.191Z","activeProjectPath":null,"terminals":[{"ptyId":"pty-1798258213087-c9hjny6","projectPath":"{{root}}/alpha","taskNumber":2,"worktreePath":"{{root}}/ud/worktrees/alpha/T-2","worktreeBranch":"in-progress-2","label":"In progress","ordinalInProject":0,"isActiveInProject":true,"recencyRank":0,"ui":{"panels":[{"kind":"plan","planPath":"{{root}}/alpha/notes.md"}],"activePanelIndex":0,"panelFullWidth":false,"panelSplitRatio":0.5,"diffPanelOpen":false,"tags":["urgent"]}},{"ptyId":"pty-1798258213253-lqcxddh","projectPath":"{{root}}/alpha","taskNumber":2,"worktreePath":"{{root}}/ud/worktrees/alpha/T-2","worktreeBranch":"in-progress-2","label":"In progress","ordinalInProject":2,"isActiveInProject":false,"recencyRank":1,"ui":{"panels":[],"activePanelIndex":null,"panelFullWidth":false,"panelSplitRatio":0.5,"diffPanelOpen":false,"tags":[]}},{"ptyId":"pty-1798258213180-0ptd1d0","projectPath":"{{root}}/alpha","taskNumber":2,"worktreePath":"{{root}}/ud/worktrees/alpha/T-2","worktreeBranch":"in-progress-2","label":"In progress","ordinalInProject":1,"isActiveInProject":false,"recencyRank":2,"ui":{"panels":[],"activePanelIndex":null,"panelFullWidth":false,"panelSplitRatio":0.5,"diffPanelOpen":false,"tags":[]}},{"ptyId":"pty-1798258082685-ce7pair","projectPath":"{{root}}/alpha","taskNumber":4,"worktreePath":"{{root}}/ud/worktrees/alpha/T-4","worktreeBranch":"feature/custom-one","surface":"chat","chatAgent":"claude","label":"Custom branch","ordinalInProject":4,"isActiveInProject":false,"recencyRank":3,"ui":{"panels":[],"activePanelIndex":null,"panelFullWidth":false,"panelSplitRatio":0.5,"diffPanelOpen":false,"tags":[]}}],"views":{}}');
CREATE TABLE scripts (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0, restart_if_running INTEGER NOT NULL DEFAULT 0,
      UNIQUE(project_path, name)
    );
INSERT INTO scripts VALUES('389885a5-7442-448e-a3a6-444850173fd1','{{root}}/alpha','Test','echo test',0,0);
CREATE TABLE IF NOT EXISTS "hooks" (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL REFERENCES projects(path) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('start', 'continue', 'run', 'review', 'done', 'editor')),
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT, restart_if_running INTEGER NOT NULL DEFAULT 0, sandbox TEXT,
      UNIQUE(project_path, type)
    );
INSERT INTO hooks VALUES('3e03a5e0-9714-47ce-bfe0-6cd5c18dad39','{{root}}/alpha','start','My start','echo start:$OUIJIT_TASK_NAME:$OUIJIT_WORKTREE_PATH >> ''{{root}}/hooklog''; exec /bin/sh',NULL,0,NULL);
INSERT INTO hooks VALUES('10ea301d-d4a9-4a20-8451-29c4240b6df8','{{root}}/alpha','continue','My continue','echo continue:$OUIJIT_TASK_NAME:$OUIJIT_WORKTREE_PATH >> ''{{root}}/hooklog''; exec /bin/sh',NULL,0,NULL);
INSERT INTO hooks VALUES('e2ad7e57-cbcc-4edc-80a9-f21e00b3ddab','{{root}}/alpha','review','My review','echo review:$OUIJIT_TASK_NAME:$OUIJIT_WORKTREE_PATH >> ''{{root}}/hooklog''',NULL,0,NULL);
INSERT INTO hooks VALUES('2a833149-e532-4ca9-9c3b-1e5978ca73fb','{{root}}/alpha','done','My done','echo done:$OUIJIT_TASK_NAME:$OUIJIT_WORKTREE_PATH >> ''{{root}}/hooklog''',NULL,0,NULL);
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
INSERT INTO chat_sessions VALUES('pty-1798258082685-ce7pair','{{root}}/alpha',4,'{{root}}/ud/worktrees/alpha/T-4','{{root}}/ud/worktrees/alpha/T-4','claude',NULL,NULL,'{"id":"pty-1798258082685-ce7pair","role":"card","label":"Custom branch","agent":"claude","agentSessionId":null,"projectPath":"{{root}}/alpha","cwd":"{{root}}/ud/worktrees/alpha/T-4","worktreePath":"{{root}}/ud/worktrees/alpha/T-4","sandbox":null,"taskId":4,"status":"exited","capabilities":{"images":true,"steer":true,"queue":true,"interrupt":true,"models":true,"effort":true,"modes":true,"commands":true,"fork":true,"rewind":true,"compact":true},"models":[],"efforts":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"},{"id":"xhigh","label":"Extra high"},{"id":"max","label":"Max"}],"modes":[{"id":"default","label":"Ask","description":"Ask before edits and commands your settings do not allow","latitude":1},{"id":"acceptEdits","label":"Accept edits","description":"Edit files without asking","latitude":2},{"id":"plan","label":"Plan","description":"Plan without changing anything","latitude":0},{"id":"bypassPermissions","label":"Skip permissions","description":"Run everything without asking","latitude":4}],"commands":[{"name":"compact","description":"Summarize the conversation to free up context"},{"name":"model","description":"Switch model","argumentHint":"<model>"},{"name":"effort","description":"Set reasoning effort","argumentHint":"<level>"}],"agentVersion":"2.1.323","mode":"auto","background":[],"quiet":false}',9,'2026-12-26T04:08:02.719Z','2026-12-26T04:08:14.218Z','card',NULL);
CREATE TABLE chat_nodes (
      session_id TEXT NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (session_id, node_id)
    );
INSERT INTO chat_nodes VALUES('pty-1798258082685-ce7pair','user-6dff8f7d-729d-46b9-a23a-32286de5b5c1',0,'{"id":"user-6dff8f7d-729d-46b9-a23a-32286de5b5c1","kind":"user_message","parentId":null,"createdAt":1798258082728,"text":"Write two paragraphs about sandboxes.","attachments":[],"delivery":"prompt"}');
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
INSERT INTO sqlite_sequence VALUES('tasks',10);
CREATE INDEX idx_tasks_project_status ON tasks(project_path, status);
CREATE INDEX idx_tasks_project_branch ON tasks(project_path, branch);
CREATE INDEX idx_scripts_project ON scripts(project_path, sort_order);
CREATE INDEX idx_review_drafts_pr
      ON github_review_drafts (project_path, pr_number);
CREATE INDEX idx_diff_notes_worktree ON diff_notes(worktree_path);
CREATE INDEX idx_linear_drafts_issue
      ON linear_comment_drafts (project_path, issue_id);
CREATE INDEX idx_chat_sessions_task ON chat_sessions (project_path, task_id);
COMMIT;
