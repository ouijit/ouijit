# ouid's surface, mapped for the reimplementation

What ouid exposes to its clients, which acceptance test judges each part, and in what order the parts unlock tests. Generated against `ouid-in-blood-697` (base `ouid-acceptance-suite-695`): 107 tests in 35 files under `acceptance/`, 265 socket invoke channels, 5 send channels, 39 push channels (incl. `pty:data:<id>`, `pty:exit:<id>`), 122 HTTP routes under `/api/` (`src/api/router.ts`), plus `POST /hook` on the same port and the automations' URL endpoint on a port of its own.

Wire protocol (`src/ouid/server.ts`, `src/ouid/wire.ts`, client `acceptance/harness/wire.ts`): one JSON object per line over the Unix socket; the server's first line is `{hello:{generation:1,id,version,pid,host,invoke[],send[],draining}}`; client `{id,call,args[,rid]}` → `{id,ok}` or `{id,error}`; client `{send,args}` (no reply); server `{push,args}` to every connection; `Buffer` ↔ `{$bytes:base64}`, `undefined` in arrays ↔ `{$undefined:1}`; a `rid` call is answered once and the reply replayed to a retry; while stopping, calls go unanswered so clients retry on the next ouid. Test-only channels served under `OUIJIT_E2E=1`: `e2e:api` → `{url, token}`, `e2e:token-for(id, host?)`, `ouid:shutdown` (`src/ipc/handlers/ouid.ts:91-96`).

Where the CLI's routes come from: `ouijit <group> <cmd>` → `src/cli/commands/<group>.ts`; each calls `get/post/patch/put/del` in `src/cli/api.ts` against `OUIJIT_API_URL` with `OUIJIT_API_TOKEN`. Without `--project`, a CLI with a token first calls `GET /api/projects/current` (`src/cli/detect.ts:56`); `chat open` then polls `GET /api/chats/:id` and may read `GET /api/tasks/:n` (`src/cli/chatStart.ts`); `automation … --project <name>` reads `GET /api/projects` and `--machine` reads `GET /api/machines`; `link …` reads `GET /api/terminals/:id` and builds the `ouijit://` URL itself; `ouijit sandbox` calls `POST /api/sandbox/wrap`, runs the launcher itself, then `POST /api/sandbox/release`.

| CLI | route(s) |
|---|---|
| task list / get / current / create / start / create-and-start | GET tasks, GET tasks/:number, GET tasks/current, POST tasks, POST tasks/:number/start, POST tasks/start |
| task set-status / bulk-set-status / set-name / set-description / set-merge-target / trash / restore | PATCH tasks/:number/status, …/name, …/description, …/merge-target, DELETE tasks/:number, POST tasks/:number/restore |
| trash list | GET trash |
| hook list / get / set / delete (`--chat` → chat-hooks) | GET hooks, PUT hooks/:type, DELETE hooks/:type (chat-hooks likewise) |
| script list / set / delete / run | GET scripts, PUT scripts/:id, DELETE scripts/:id (run: GET scripts + GET tasks/:number, then runs locally) |
| session list [--task] / read / paste / close | GET terminals (GET tasks/:number/sessions), GET terminals/:ptyId/screen, POST terminals/:ptyId/paste, DELETE terminals/:ptyId |
| terminal open | POST terminals |
| tag list / get / add / remove / clear | GET tags, GET/POST terminals/:ptyId/tags, DELETE terminals/:ptyId/tags/:tag, DELETE terminals/:ptyId/tags |
| chat list / restore / open / read / send / answer / follow / unfollow / following / interrupt | GET chats, POST chats/:id/restore, POST chats, GET chats/:ptyId, POST chats/:id/messages, POST chats/:id/requests/:requestId, PUT following/{chats/:id,tasks/:number}, DELETE same, GET following, POST chats/:id/interrupt |
| project list / create / add / icon set / icon clear | GET projects, POST projects, POST projects/add, PUT projects/icon, DELETE projects/icon |
| sandbox | POST sandbox/wrap, POST sandbox/release |
| theme list / use / save / delete | GET themes, PUT themes/preference, PUT themes/custom/:id, DELETE themes/custom/:id |
| settings tasks / worktree / lens (+ agent) / sandbox / chat | GET/PUT task-opening, GET/PUT worktree-settings, GET/POST/PUT/DELETE project-lenses[/:lens], GET/PUT lens-agent, GET/PUT sandbox-settings, GET/PUT chat-settings |
| pr list / view / draft list/add/discard / lens get/set/clear / link | GET pulls, GET pulls/:pr, GET/POST pulls/:pr/drafts, DELETE pulls/:pr/drafts/:id, GET/PUT/DELETE pulls/:pr/lens, POST pulls/:pr/link |
| issue list / view / link | GET issues, GET issues/:issue, POST issues/:issue/link |
| linear list / view / draft … | GET linear/issues, GET linear/issues/:id, GET/POST linear/issues/:id/drafts, DELETE …/drafts/:draftId |
| diff notes [--task] / open / close | GET diff-notes (GET tasks/:number/diff-notes), POST/DELETE terminals/:ptyId/diff |
| panel list / read / focus / hide / close / open <kind> | GET panels/:ptyId, GET panels/:ptyId/:id/screen, POST panels/:ptyId/{focus,hide,close}, POST panels/:ptyId/:kind (markdown, browser, runner for script and shell, overview) |
| ask run / get / script | POST ask/run, GET ask/:id, POST ask/run |
| machine list / hosts / add / install / cancel / remove / reconnect / trust / retry-sandbox / login / set | GET machines, GET machines/ssh-hosts, POST machines, POST machines/:name/:action, DELETE machines/:name, GET machines/:name/login-command, PATCH machines/:name |
| automation create / list / get / edit / logs / trigger / secret / run / pause / resume / dismiss / delete | POST automations, GET automations, GET/PATCH/DELETE automations/:id, GET automations/:id/logs, POST automations/:id/{trigger,secret,run,pause,resume,dismiss} |

## 1. Tests, file by file

IDs are this document's own. `inv` = socket invoke (`ouid.call`), `send` = `ouid.send`, `push` = pushes awaited or listened to, `http` = HTTP routes under `/api/` the test reaches (from the CLI commands it runs, per `src/cli/commands/*`, plus direct `ouid.request`/`fetch`). Every test except K1 also does `e2e:api` (if it uses the CLI or HTTP) and `ouid:shutdown` at teardown; `addProject` is `git init` + commit, then invoke `add-project`. Slices: **P** Protocol & socket core, **H** Terminals & holders, **D** Database & migrations, **B** Tasks & board, **C** Chats & delivery, **F** Follows, **A** Automations, **G** GitHub reads, **K** Hooks & CLI endpoints, **M** Machines, **X** Fits none: Linear, lens runs, analysis, capture.

### acceptance/access/agentSurface.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| AS1 | what an agent can see and do from the CLI › lists the open sessions but not their runners, with the status each agent last reported | add-project, pty:spawn, e2e:token-for; push: cli:terminal-op | PUT sandbox-settings, POST tasks, POST tasks/:number/start, GET terminals, GET projects/current | settings sandbox set --launcher/--cli-access; task create; task start; session list (host+sandboxed) | openWindow, passthroughLauncher (access/sessions.ts), tokenFor(agent,host) [/hook, window, launcher] | POST /hook from test; worktree via git; launcher script | PDBHK |
| AS2 | what an agent can see and do from the CLI › reads the notes on its own worktree's diff from a sandbox, and a task's from the host | diff-notes:save, pty:spawn | GET diff-notes, GET tasks/:number/diff-notes, GET projects/current, PUT sandbox-settings, POST tasks, POST tasks/:number/start | diff notes [--task N] (sandboxed + host) | openWindow, passthroughLauncher [window, launcher] | notes are per worktree | PDKBH |
| AS3 | what an agent can see and do from the CLI › a sandboxed agent's reach grows with its project's CLI access, and never past its own task | pty:spawn, e2e:token-for, chat:snapshot, cli-terminals:respond; push: cli:terminal-op | POST pulls/:pr/drafts, GET pulls/:pr/drafts, DELETE pulls/:pr/drafts/:id, GET terminals/:ptyId, GET terminals/:ptyId/screen, POST ask/run, PATCH tasks/:number/description, PUT sandbox-settings, POST pulls/:pr/link, GET tasks/:number, POST tasks, POST tasks/:number/start, PATCH tasks/:number/status, GET projects/current | pr draft add/list/discard; link task; session read; ask run; task set-description/get/create/start/set-status --hook-command; pr link; settings sandbox set --cli-access own-task | openWindow (read via chat:snapshot→pty output), sandboxed tokens [window, launcher] | direct POST/GET /api/pulls/12/drafts with sandboxed token → 403 | PDHCKGB |
| AS4 | what an agent can see and do from the CLI › starts a new project or adds an existing repo, from the host only |  | POST projects, POST projects/add, GET projects | project create; project add; project list; project create (sandboxed) |  [git-init] | $HOME/Ouijit/projects/my-tool/.git created by server (git init) | PDB |
| AS5 | what an agent can see and do from the CLI › commands act on the calling terminal's project, even from a shell that has moved into another repo | add-project, pty:spawn | POST tasks, GET tasks/:number, GET terminals/:ptyId, GET projects/current | task create/get; --project X task get; link session\|panel\|diff\|pr\|board | CLI OUIJIT_SESSION_ID='', OUIJIT_API_TOKEN='' (cwd fallback); runner pty (isRunner,parentPtyId) | link builds ouijit://<project>/… client-side from GET /api/terminals/:id | PDBH |

### acceptance/access/routes.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| RT1 | who the API lets in › refuses a request with no token or an unknown one, and keeps host-only routes from a sandboxed token | pty:spawn, e2e:token-for | GET tasks, POST tasks, POST tasks/start, GET hooks, PUT hooks/:type, GET scripts, PUT scripts/:id, GET tags, GET terminals/:ptyId/tags, GET terminals/:ptyId/screen, POST terminals/:ptyId/paste, POST panels/:ptyId/focus, GET projects, GET sandbox-settings, PUT sandbox-settings, GET machines, POST machines, POST machines/:name/:action, PATCH machines/:name, DELETE machines/:name, POST tasks/:number/start | settings sandbox set; task create/start | passthroughLauncher, tokenFor sandboxed [launcher] | direct fetch, 401/403 matrix over ~22 host-only routes | PDHBKM |
| RT2 | a sandboxed terminal's own task › it reads its own task and no other, and changes tasks only as far as its project lets it | pty:spawn, e2e:token-for | GET tasks/current, GET tasks/:number, PATCH tasks/:number/status, PATCH tasks/:number/name, POST tasks, POST tasks/start, POST tasks/:number/start, PUT sandbox-settings, GET projects/current | task get 1 (sandboxed); settings sandbox set --cli-access own-task\|board\|view | tokenFor sandboxed | direct GET /api/tasks/current, PATCH status/name, POST tasks, start | PDHBK |
| RT3 | themes › a host lists, saves and picks themes and the window is told; a sandbox can do neither | e2e:token-for; push: cli:theme-changed | GET themes, PUT themes/custom/:id, PUT themes/preference, DELETE themes/custom/:id | theme list/save/use/delete (host + sandboxed) |  | themes stored in global_settings | PDK |
| RT4 | panels › a sandbox reaches its own terminal's panels and opens markdown only from its worktree; the host opens any | pty:spawn, cli-panels:respond; push: cli:panel-op | GET panels/:ptyId, POST panels/:ptyId/:kind | panel list; panel open markdown\|browser | openWindow + custom panel handler [window] | markdown path resolved against worktree | PDHK |

### acceptance/access/sandboxCommand.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| SC1 | ouijit sandbox runs one command from a host terminal under the launcher, with a token of its own that goes when it ends | add-project, pty:spawn, e2e:token-for; push: terminal-sandbox | PUT sandbox-settings, POST tasks, POST tasks/:number/start, POST sandbox/wrap, POST sandbox/release, GET tasks/current, PATCH tasks/:number/status, GET hooks | settings sandbox set --launcher "<f> --strict"; task create/start; sandbox --custom -- … | wrapped command gets fresh sandboxed OUIJIT_API_TOKEN; passthroughLauncher records argv [launcher] | CLI (not server) runs the launcher after POST /api/sandbox/wrap; token revoked on /sandbox/release → 401 | PDBHK |

### acceptance/access/settings.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| ST1 | project settings › a task chat's agent is the project's own, else the app's task agent, else Claude Code; and how worktrees are made changes only what is given | pty:spawn; push: cli-change | GET task-opening, PUT task-opening, GET chat-settings, PUT chat-settings, GET worktree-settings, PUT worktree-settings, PUT sandbox-settings | settings tasks get\|set; settings chat set --task-agent; settings chat get; settings worktree get\|set |  [git] | git branch `release` validated by server (git) | PDHKB |
| ST2 | project settings › a project's chat hooks start with the task's description as the first message, carry over a Setup and First message stored before them, and change one part at a time, where they run among them | settings:set-global; push: cli-change | GET chat-hooks, PUT chat-hooks/:type, DELETE chat-hooks/:type, GET task-opening | — (direct HTTP) | settings:set-global(chat:taskStart:<project>) legacy JSON | legacy key migrates into chat hooks on read | PDK |
| ST3 | project settings › a project's lenses are added, found by name or id, kept apart by name, and every change is told | push: lens:list-changed | GET project-lenses, POST project-lenses, PUT project-lenses/:lens, DELETE project-lenses/:lens, GET lens-agent, PUT lens-agent | settings lens add\|edit\|remove\|list\|agent get\|set |  | lenses in diff_lenses table | PDK |
| ST4 | project settings › a sandboxed terminal changes project settings only at Whole board, and never how tasks open or start their worktrees | e2e:token-for, pty:spawn | PUT sandbox-settings, GET task-opening, PUT task-opening, POST project-lenses, PUT chat-hooks/:type, PUT worktree-settings | settings sandbox set --cli-access | sandboxed tokens | 403 matrix | PDKH |
| ST5 | where work runs › the sandbox settings round-trip from the host and are refused from any sandbox, whatever its access | push: cli-change | GET sandbox-settings, PUT sandbox-settings | settings sandbox get\|set --default --profile --cli-access --launcher |  | <root>/strict.json must exist | PDK |
| ST6 | where work runs › Chat's settings are app-wide: on and off, the main chat's agent, instructions and wakes, and where and under what launcher it runs only from the host | settings:set-global, homeChat:dir, chat:start; push: cli:chat-settings-changed | GET chat-settings, PUT chat-settings, PUT sandbox-settings | settings chat set --enable --agent --sandbox --instructions --wake --launcher --pin/--unpin | fakeAcpAgent (chat:acpCommand) [acp] | home chats cwd <root>/home-a,b; spawns fake ACP agent | PDCK |

### acceptance/automations/cli.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| AC1 | an automation from the CLI › created, read, listed, edited, paused and resumed, with its triggers in words and bad flags refused | add-project, e2e:token-for | GET projects, POST automations, GET automations, GET automations/:id, PATCH automations/:id, POST automations/:id/pause, POST automations/:id/resume, PUT task-opening | --project P automation create … --every/--on task-moved/--on pr-changed/--endpoint --url/--agent/--sandbox/--at/--cron; automation list [--standalone]; get; edit; pause; resume; settings tasks set --agent | tokenFor(pty-host) | automation folder <dirname(worktrees)>/automations/<slug>; next aligned to wall clock | PDBAK |
| AC2 | an automation from the CLI › its endpoint logs every call with what became of it and who called, and a sandbox may call it but not change it | e2e:token-for | POST automations, POST automations/:id/trigger, POST automations/:id/pause, GET automations/:id/logs, POST automations/:id/secret, GET automations/:id | automation create --run true --endpoint --cap 2; trigger --payload/--id/-(stdin 256KB+1); pause; logs [--deliveries]; secret --rotate; get | sandboxed token may trigger only [run-cmd] | spawns sh | PDA |

### acceptance/automations/runs.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| AR1 | a run with a command › alone runs with no agent: Done on exit 0 with its last line, Failed on a non-zero exit, its output kept |  | POST automations, POST automations/:id/trigger, GET automations/:id/logs, PATCH automations/:id, GET automations/:id | automation create --run <sh> --endpoint; trigger; logs; edit --run; get | run env OUIJIT_WOKE=CLI, OUIJIT_PAYLOAD [run-cmd] | spawns sh | PDA |
| AR2 | a run with a command › names its run on what it triggers and on the event its task move raises | add-project | POST automations, POST automations/:id/trigger, GET automations/:id/logs, POST tasks, POST tasks/:number/start, PATCH tasks/:number/status | automation create Callee/Caller (Caller --run calls `<OUIJIT_CLI> automation trigger …; task create; task start; task set-status`) | run env must carry OUIJIT_API_URL + run-scoped token [run-cmd, run-token] | spawns sh → CLI → git worktree | PDBA |
| AR3 | a run with a command › records the run on a task its command creates and starts |  | POST automations, POST automations/:id/trigger, GET automations/:id/logs, POST tasks/start, GET tasks/:number | automation create --run "<cli> task create-and-start …"; trigger; logs; task get | run-scoped token [run-cmd, run-token] | task.createdByRun/startedByRun | PDAB |
| AR4 | a run that fails › counts toward Degraded until seen, and the third in a row pauses it as Failed, in Inbox until resumed | automations:seen | POST automations, POST automations/:id/trigger, GET automations/:id/logs, GET automations/:id, POST automations/:id/resume | automation create --agent acp (no chat:acpCommand) …; trigger ×3; logs; get; resume |  [agent-run] | agent start fails → degraded/failed | PDA |
| AR5 | its history › reads a page at a time, newest first, with none missed or repeated | automations:runs | POST automations, POST automations/:id/trigger, GET automations/:id/logs | automation create --run true; trigger ×12; logs |  [run-cmd] | spawns sh ×12 | PDA |
| AR6 | its history › names the calls that started no run, each duplicate with when the call it repeats ran, from a time when given | automations:skipped | POST automations, POST automations/:id/trigger, GET automations/:id/logs | automation create --cap 2; trigger --id …; logs [--deliveries] |  [run-cmd] |  | PDA |
| AR7 | ouid starting again › ends the run it was in the middle of as interrupted, uncounted, and starts what waited |  | POST automations, POST automations/:id/trigger, GET automations/:id/logs, GET automations/:id | automation create --run "<sleep 20>"; trigger ×2; logs; get | stop() SIGTERM + startOuid(same world) [run-cmd, restart] | in-flight run → interrupted; queued call runs on next ouid | PDA |

### acceptance/automations/triggers.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| AT1 | Ouijit events › a task moving and a hook failing reach the automations whose filters they match, with what happened | add-project, task:create, task:set-status, automations:hook-failed | POST automations, GET automations/:id/logs | --project P automation create --on task-moved --in --to / --on hook-failed --hook start; logs --deliveries |  [run-cmd] | events from task:set-status and automations:hook-failed | PDBA |
| AT2 | a URL › takes a call with its secret, once per idempotency key, and only for an automation that has one |  | POST automations, POST automations/:id/pause, GET automations/:id/logs, POST automations/:id/secret | automation create --url; pause; logs --deliveries; secret --rotate |  [auto-url] | direct POST http://127.0.0.1:<endpoint port>/automations/<id> (Bearer secret, Idempotency-Key); endpoint port is 7591 or 7592+hash(automationsRoot)%400, NOT the API port (src/ipc/handlers/automations.ts:35) | PDA |
| AT3 | a kept command › runs while its automation is active, with a way to call it, restarts when it exits, and stops on pause |  | POST automations, GET automations/:id/logs, GET automations/:id, POST automations/:id/pause | automation create --keep-running <sh>; logs --kept; get; pause | kept command env OUIJIT_API_TOKEN [kept] | kept process restarted on exit, stopped on pause | PDA |

### acceptance/chats/backgroundStatus.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CB1 | a chat whose turn ended with work still running in the background lists as working until that work ends | add-project, chat:start, chat:stopBackground | GET terminals, POST chats/:id/messages, GET chats/:ptyId, POST chats/:id/requests/:requestId | session list; chat send; chat read; chat answer | OUIJIT_E2E_CHAT=cassettes/claude-background, OUIJIT_E2E_STUB_AGENTS=1; recordedClaude [claude-replay] | in-process SDK replay | PDBCH |

### acceptance/chats/cardChats.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CC1 | a stopped chat's card comes back while its task is open, across a restart, and is dropped for good once the task is done or gone | add-project, settings:set-global, task:set-status, chat:start, chat:stop, chat:list-cards, card:states; send: card:set-state | POST tasks | task create ×2 | fakeAcpAgent; stop()+restart [acp, restart] | chat:list-cards / card:states persist (userData/ouid cards) | PDBC |

### acceptance/chats/chatAuthority.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CA1 | what Chat can do › is what where it runs allows, like any session: everything on the host, its CLI access in a sandbox | settings:set-global, homeChat:dir, homeChat:start, chat:snapshot, homeChat:list, task:get-by-number, decisions:list, decisions:decide, cli-asks:respond, cli-asks:ended, e2e:token-for; push: cli:task-started, cli:task-completed, homeChat:changed, cli:ask-op | POST tasks, POST tasks/:number/start, GET following, PUT following/tasks/:number, DELETE following/tasks/:number, PATCH tasks/:number/status, DELETE tasks/:number, POST ask/run, PATCH tasks/:number/name, GET tasks, GET terminals, POST chats/:id/messages | task create | OUIJIT_E2E_CHAT=cassettes/home-chat-claude; recordedClaude; tokenFor host+sandboxed [claude-replay] | direct HTTP: tasks start/status/name/delete, following, ask/run(wait), terminals, chats/:id/messages | PDCBKFH |
| CA2 | what Chat can do › sandboxed, what it starts runs in its sandbox under its settings, and it steers only what runs there | settings:set-global, homeChat:new, chat:snapshot, chat:start, chat:stop, sandbox:nono-profile, task:get-by-number, e2e:token-for; push: cli:task-started, cli:task-transitioned | POST tasks, POST tasks/:number/start, PATCH tasks/:number/status, POST chats/:id/messages, POST chats/:id/requests/:requestId, POST chats/:id/interrupt, GET chats/:ptyId | task create; task start --skip-hook; chat read | home-chat-claude; recordedClaude [claude-replay] | nono profile file under $HOME refcounted (sandbox:nono-profile) | PDCKB |
| CA3 | what Chat can do › sandboxed at Everything, it still cannot change what runs on the host or open markdown from outside its worktree | settings:set-global, e2e:token-for | PUT hooks/:type, DELETE hooks/:type, PUT scripts/:id, DELETE scripts/:id, POST panels/:ptyId/:kind | — | home-chat-claude; recordedClaude [claude-replay] | direct PUT/DELETE hooks, scripts, POST panels markdown | PDKC |
| CA4 | what Chat can do › a sandboxed task agent at Whole board starts and steers only inside its own sandbox, as Chat does | settings:set-global, chat:start, chat:stop, task:get-by-number, e2e:token-for; push: cli:task-started | POST tasks, POST tasks/:number/start, POST chats/:id/interrupt, POST chats/:id/messages | task create; task start --skip-hook | home-chat-claude (spawn past last cassette must fail → "This chat has ended"); recordedClaude [claude-replay] | — | PDCB |
| CA5 | what Chat can do › a sandboxed project chat follows its own project's tasks and chats at any access, and nothing elsewhere | add-project, chat:start, settings:set-global, chat:stop, e2e:token-for | POST tasks, PUT following/tasks/:number, DELETE following/tasks/:number, PUT following/chats/:id, DELETE following/chats/:id, GET following | task create --project repo\|elsewhere | home-chat-claude; recordedClaude [claude-replay] | direct PUT/DELETE following/* | PDBCF |
| CA6 | what Chat can do › starts a task as a chat with the agent asked for, which gets its first message | settings:set-global, e2e:token-for; push: cli:task-started | POST tasks, POST tasks/:number/start, POST tasks/start | task create | home-chat-claude; recordedClaude [claude-replay] | direct POST tasks/:n/start {agent,surface}; tasks/start | PDBC |

### acceptance/chats/queueOrder.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CQ1 | messages sent while a chat works › reach the agent, and read in the transcript, in the order they were sent: queued, interrupting, and across a restart | add-project, settings:set-global, chat:start, chat:prompt, ouid:restart, ouid:status, cli-terminals:respond; push: cli:terminal-op | POST chats, GET chats/:ptyId, POST chats/:id/messages, POST chats/:id/interrupt | chat open --agent acp --prompt; chat send [--interrupt]; chat read; chat interrupt | openWindow, fakeAcpAgent, stop+restart, exit 75 [acp, window, restart] | fake agent processes counted (3) | PDBCK |

### acceptance/chats/remoteClient.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CR1 | a chat followed from another client › reads it, waits for its events, answers its approval, and is refused when the chat tries to answer itself | add-project, chat:start, e2e:token-for | GET terminals, GET chats/:ptyId, POST chats/:id/messages, POST chats/:id/requests/:requestId | — | OUIJIT_E2E_CHAT=cassettes/claude; recordedClaude; tokenFor(pty-phone) [claude-replay] | long-poll GET /api/chats/:id?after=N&wait=5 | PDBCH |

### acceptance/chats/restart.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CS1 | a chat across ouid restarting › comes back on its conversation; a turn cut off reads as interrupted, and one a restart waits on ends with an interrupt | add-project, settings:set-global, chat:start, chat:prompt, ouid:restart, ouid:status, cli-terminals:respond; push: cli:terminal-op | POST chats, GET chats/:ptyId, POST chats/:id/messages, POST chats/:id/interrupt | chat open; chat read; chat send; chat interrupt | openWindow, useToolAgent (chats/toolAgent.ts), restart exit 75 [acp, window, restart] | "[interrupted] Build" in transcript | PDBCK |
| CS2 | a chat across ouid restarting › what a resumed chat's agent says goes after what it said before | add-project, settings:set-global, chat:start, chat:prompt, cli-terminals:respond; push: cli:terminal-op | POST chats, GET chats/:ptyId, POST chats/:id/messages | chat open; chat read; chat send | openWindow, fakeAcpAgent, stop+restart [acp, window, restart] | — | PDBCK |
| CS3 | a chat across ouid restarting › a message queued behind the turn a restart waits on reaches the next ouid’s agent | add-project, settings:set-global, chat:start, chat:prompt, ouid:restart, cli-terminals:respond; push: cli:terminal-op | POST chats, POST chats/:id/messages | chat open; chat send | openWindow, fakeAcpAgent, ouid:restart exit 75 [acp, window, restart] | — | PDBCK |

### acceptance/chats/steering.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| CE1 | a message sent to an agent that steers is unread until its step ends, and one that interrupts stops the turn and goes next | add-project, chat:start | POST chats/:id/messages, GET chats/:ptyId, POST chats/:id/requests/:requestId | chat send [--interrupt]; chat read; chat answer | OUIJIT_E2E_CHAT=cassettes/claude-redirected; recordedClaude [claude-replay] | — | PDBC |

### acceptance/contract.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| K1 | the suite reaches ouid only through its socket, its HTTP API and the CLI, never its source |  |  | — | static scan of acceptance/ imports | needs no server |  |

### acceptance/follows/chatOpen.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| FO1 | ouijit chat open › opens a new chat on a started task with its first message, Chat follows it, and only the host may | homeChat:dir, homeChat:new, settings:set-global, task:get-by-number, chat:start, chat:prompt, e2e:token-for, cli-terminals:respond; push: cli:terminal-op | POST tasks, POST tasks/:number/start, POST chats, GET chats/:ptyId, GET tasks/:number, GET following | chat open --project --task [--agent][--prompt -][--sandbox host] (as Chat; sandboxed); chat following | openWindow (custom terminal handler), fakeAcpAgent; homeChat:agent=acp [acp, window] | — | PDCBKF |
| FO2 | ouijit chat open › opens a chat on the project with its first message, which Chat follows and reads as any chat | homeChat:new, settings:set-global, chat:start, chat:prompt, chat:stop, e2e:token-for, cli-terminals:respond; push: cli:terminal-op | POST tasks, POST tasks/:number/start, POST chats, GET chats/:ptyId, GET following, POST chats/:id/interrupt | chat open --from (err); chat open --agent acp; chat following; chat read; chat interrupt | as FO1 [acp, window] | exact stderr "This chat has ended, …" | PDCKBF |
| FO3 | ouijit chat open › opens a chat that carries on another chat of the task, trimmed to its most recent part, and an ended one picks up when messaged | homeChat:new, settings:set-global, chat:start, chat:prompt, chat:snapshot, chat:stop, cli-terminals:respond; push: cli:terminal-op | POST tasks, POST tasks/:number/start, POST chats, GET chats/:ptyId, POST chats/:id/messages | chat open --task 2 --from <id>; chat send pty-earlier; chat read | as FO1 [acp, window] | seed prompt trimmed < 41,000 chars | PDCKB |
| FO4 | ouijit chat open › on a task whose chat has nothing sent to it yet, sends it the prompt rather than opening a second, until that chat is under way or another agent is asked for | homeChat:new, settings:set-global, chat:start, chat:snapshot, cli-terminals:respond; push: cli:terminal-op | POST tasks, POST tasks/:number/start, POST chats, GET following | chat open --task 4 [--prompt][--agent acp\|codex]; chat following | as FO1 [acp, window] | reuses empty chat | PDCKBF |

### acceptance/follows/following.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| FF1 | following › whoever last set a chat or task work hears what happens to it, until it is done, taken over, or the follower goes | add-project, settings:set-global, chat:start, chat:snapshot, chat:prompt, chat:stop, homeChat:list, orchestration:watch, orchestration:unwatch, chat:trash, chat:restore, e2e:token-for; push: chat:wanted, cli:terminal-op | POST tasks, POST chats/:id/messages, GET following, PUT following/chats/:id, PUT following/tasks/:number, DELETE following/chats/:id, POST automations, PATCH tasks/:number/status | chat send/following/follow/unfollow (agent tokens); automation create --agent acp; task create; task set-status (pty-terminal) | openWindow, fakeAcpAgent [acp, window] | exact "Ouijit: …" news strings | PDBCFKA |

### acceptance/follows/reports.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| FR1 | a message back to the chat that directs the sender › is a report that follows nothing, as is one to the chat that opened the sender or to one of Chat’s conversations; anything else sets work | add-project, settings:set-global, homeChat:new, chat:start, chat:snapshot, chat:prompt, orchestration:watch, orchestration:unwatch, e2e:token-for, cli-terminals:respond; push: orchestration:message, cli:terminal-op | POST chats/:id/messages, GET following, PUT following/chats/:id, POST chats, GET projects/current | `ouijit chat send` run by the fake agent from its own shell; chat following/send/follow/open (agent tokens) | agent env OUIJIT_API_URL/TOKEN/SESSION_ID, PATH=$HOME/.config/Ouijit/bin:…; openWindow, fakeAcpAgent [acp, window, installed-cli] | installed CLI at $HOME/.config/Ouijit/bin/ouijit | PDBCFK |

### acceptance/lifecycle/goingBack.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| LG1 | an app from before ouid, and one that is gone › the terminals and chats the app from before ouid had open start again once, sandboxed ones in their sandbox | add-project, sandbox:set-custom-config, settings:set-global, chat:start, chat:stop, pty:get-active-sessions, chat:list-live |  | — | settings lastSession:snapshot {version:1,terminals:[…]}; fakeAcpAgent; stop+restart ×2 [acp, restart, launcher] | <home>/Desktop/project skipped on darwin; <root>/launcher.sh | PDBKCH |
| LG2 | an app from before ouid, and one that is gone › a server whose app is gone ends its terminals and leaves once nothing has connected for a while, unless macOS runs the app from a copy | add-project, pty:spawn, ouid:owner; send: pty:write; push: pty:data |  | — | OUIJIT_RETIRE_IDLE_MS=300; arg --app-resources=<X.app/Contents/Resources>; openWindow; second ouid [retire] | exits 0 after idle once owner app deleted; never under AppTranslocation | PDBH |

### acceptance/lifecycle/stopping.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| LS1 | stopping ouid › a restart answers at once and waits for running turns, can be called off, and exits to be started again | ouid:status, add-project, settings:set-global, chat:start, chat:prompt, chat:snapshot, ouid:restart, ouid:cancel-restart |  | — | fakeAcpAgent; raw Connection for hello.draining [acp, restart] | ouid:status = {version,pid,apiPort,draining}; exit 75 | PDBC |
| LS2 | stopping ouid › stopping for an update replies once running turns end, exits for good, and answers nothing after | ouid:stop-for-update, ouid:status, task:create, add-project, settings:set-global, chat:start, chat:prompt, chat:snapshot | GET tasks | task list | RawClient with rid; restart [acp, rid, restart] | reply-once by rid; exit 0 | PDBC |
| LS3 | stopping ouid › a signal stops it at once, mid-turn, with a clean exit | add-project, settings:set-global, chat:start, chat:prompt, chat:snapshot |  | — | fakeAcpAgent [acp] | SIGTERM mid-turn → exit 0 within 5 s | PDBC |
| LS4 | stopping ouid › a second ouid on a world one already serves leaves it be | add-project, ouid:status, get-projects |  | — | second ouid same world [single] | second exits 0; userData/ouid/serving.pid claim | PDB |
| LS5 | stopping ouid › of several ouids started on one world at once, one serves and the rest leave | pty:spawn |  | — | 8 concurrent ouids [single] | one survives; pty:spawn ssh://nowhere → "Not connected" | PDH |

### acceptance/lifecycle/swap.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| LW1 | swapping one ouid for the next › tasks, projects, terminals, card layouts and chats carry over a stop, a restart and an update, on the same API port | add-project, settings:set-global, chat:start, chat:prompt, chat:snapshot, pty:spawn, card:states, ouid:status, get-projects, pty:get-active-sessions, pty:reconnect, chat:list-live, ouid:restart, ouid:stop-for-update; send: pty:write, card:set-state; push: pty:data | POST tasks, GET tasks | task create; task list; `ouijit task list` inside pty | OUID_BIN_NEXT for the update leg; fakeAcpAgent, openWindow per round [acp, restart, installed-cli, next-bin] | same apiPort (userData/ouid/state.json); holder survives; card state persists | PDBCHK |
| LW2 | swapping one ouid for the next › chats running when ouid stopped come back on their conversations; a follower hears of a turn cut off, not of one that had ended; a removed project’s do not | add-project, settings:set-global, chat:start, chat:prompt, chat:snapshot, pty:spawn, remove-project, chat:list-live, pty:get-active-sessions, chat:news-since | PUT following/chats/:id | chat follow pty-worker / pty-done (session tokens) | fakeAcpAgent; stop, SIGKILL+restart [acp, restart] | "cut off mid-turn" news; removed project chats not resumed | PDBCHF |

### acceptance/server/files.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| SF1 | files the app shows › a file the app was handed attaches from its bytes, though the server cannot open the original | task:save-attachment, chat:attachment-preview, chat:attachment-size |  | — |  | attachments dir; original chmod 000 | PDC |
| SF2 | files the app shows › a markdown panel is sent its file again when an image it shows is overwritten, and reads the new image | plan:watch, plan:read-image; push: plan:content-changed |  | — |  | fs watch on plan.md + referenced shot.svg | PDK |

### acceptance/server/machineContainers.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| MC1 | machines that are not the one it was built on › installs, runs a terminal in and removes Ouijit on each, whatever its user, home, shell, system or route | machines:add, machines:list, machines:install, add-project, pty:spawn, machines:set-enabled, machines:remove; send: pty:write, pty:kill; push: pty:data |  | — | MACHINE_CONTAINERS (describe.skipIf); docker Linux boxes, real ssh [linux, skip] | SKIPS here | PDMBH |
| MC2 | machines that are not the one it was built on › on a machine with systemd, the server runs as the user's own unit, lingers without sudo, starts at boot when asked, and leaves nothing behind | machines:add, machines:install, machines:list, add-project, pty:spawn, machines:set-option, machines:set-enabled, machines:remove |  | — | MACHINE_CONTAINERS; systemd-box [linux, skip] | SKIPS here | PDMBH |
| MC3 | machines that are not the one it was built on › a machine whose glibc is too old for what it would be given is refused before anything is copied | machines:add, machines:list, machines:cancel-add |  | — | MACHINE_CONTAINERS; focal/bionic boxes [linux, skip] | SKIPS here | PDM |
| MC4 | machines that are not the one it was built on › a changed host key is refused at once and said so, for a machine being added and one already added | machines:add, machines:cancel-add, machines:list, machines:set-enabled, machines:connect |  | — | MACHINE_CONTAINERS; rekeyed box; rewrites real ~/.ssh/known_hosts [linux, skip] | SKIPS here | PDM |
| MC5 | machines that are not the one it was built on › apps on different builds share one machine: the newer updates it, and the older keeps using it and never puts itself back | pty:spawn, machines:add, machines:install, machines:list, pty:get-active-sessions |  | — | MACHINE_CONTAINERS; two app copies (app() copies dirname(OUID_BIN), version file beside) [linux, skip] | SKIPS here | PDHM |
| MC6 | machines that are not the one it was built on › once an app on a newer protocol updates a shared machine, older ones are told to update, and one older still refuses it | machines:add, machines:install, machines:list, machines:set-enabled, machines:remove |  | — | MACHINE_CONTAINERS + OUID_BIN_NEXT_PROTOCOL; four app copies [linux, skip] | SKIPS here | PDM |

### acceptance/server/machines.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| MM1 | another machine › installs the server there only when asked, and its projects and terminals join this one, each call going to the machine it is about | machines:ssh-hosts, machines:list, machines:set-enabled, machines:install, machines:connect, machines:trust, machines:set-option, add-project, get-projects, linear:connection, pty:spawn, pty:get-active-sessions; send: pty:write, pty:kill; push: pty:data | GET terminals, POST tasks, GET tasks | session list; task create/list --project ssh://… | OUIJIT_SSH=<fake ssh>, FAKE_*, LINEAR_API_KEY, OUIJIT_LINEAR_API_URL, OUIJIT_E2E_CHAT=claude-owned, OUIJIT_E2E_STUB_AGENTS (file-wide, shared ouid); fake ssh runs `sh -c` locally under a per-host HOME [ssh, remote-self] | remote-home/.ouijit/ouid/{ouid,version,runtime,generation}; ~/.ouijit/data deleted → rebuilt | PDMBXH |
| MM2 | another machine › a machine whose user cannot linger says how to keep agents past logout, puts the CLI on its terminals’ PATH, and starts at login when asked | machines:set-enabled, machines:install, machines:list, add-project, pty:spawn, machines:set-option; send: pty:write, pty:kill; push: pty:data |  | — | as MM1; fake ssh host `bare`, fake loginctl/systemctl [ssh, remote-self] | bareHome/.config/Ouijit/bin/ouijit; LaunchAgent plist or systemd unit written/removed | PDMBH |
| MM3 | another machine › a machine is saved only once its server answers: a login it needs or a system it cannot run on is said so, cancelling keeps nothing, and removing it deletes what was installed | machines:add, machines:list, machines:cancel-add, machines:login-command, machines:install, machines:set-enabled, machines:remove |  | — | as MM1; fake ssh hosts locked/rekeyed/oldlibc; test runs login-command [ssh, remote-self] | userData/ouid/ssh-<sha12> control path; lockedHome/.ouijit removed | PDM |
| MM4 | another machine › the CLI does what Settings → Machines does, installing only when told to, and only from a host terminal | e2e:token-for | GET machines, GET machines/ssh-hosts, POST machines, POST machines/:name/:action, GET machines/:name/login-command, PATCH machines/:name, DELETE machines/:name | machine hosts\|add\|cancel\|login\|list\|install\|set\|reconnect\|trust\|remove [--forget] (one sandboxed) | as MM1 + FAKE_SSH_DOWN; fake ssh [ssh, remote-self] | — | PDM |
| MM5 | another machine › Chat follows a task on the machine as it does one here, and hears what happens to it there | machines:set-enabled, machines:connect, machines:list, machines:install, add-project, settings:set-global, homeChat:start, chat:snapshot, chat:stop, homeChat:wake | POST tasks/start, GET following, PUT following/tasks/:number, DELETE following/tasks/:number, PATCH tasks/:number/status | task create-and-start; chat following/follow/unfollow (Chat token); task set-status | as MM1; recorded Claude home Chat (local) [ssh, remote-self, claude-replay] | — | PDMBCF |
| MM6 | another machine › Chat follows a chat on the machine, and hears of its approvals, its turns and its being cut off by a restart there | chat:start, chat:snapshot, homeChat:list, chat:stop, chat:answer, machines:list | PUT following/chats/:id, GET following, DELETE following/chats/:id, POST chats/:id/messages | chat follow/following/unfollow/send (Chat token) | FAKE_REMOTE_CHAT=cassettes/claude → remote OUIJIT_E2E_CHAT; remote ouid pkill + redial [ssh, remote-self, claude-replay] | — | PDCMF |
| MM7 | another machine › the Overview shows the machine's own part live: its chats and tasks, Chat's follow across, a message each way, and Not reachable while it is gone | orchestration:watch, orchestration:unwatch, chat:start, chat:snapshot, chat:stop, machines:list; push: orchestration:message | POST tasks/start, POST chats/:id/messages, DELETE following/tasks/:number | task create-and-start; chat send; chat unfollow | as MM1; remote kill/reconnect [ssh, remote-self, claude-replay] | — | PDFCMB |
| MM8 | another machine › a sandboxed Chat works on the machine's projects at its CLI access, and asks for the rest | homeChat:start, chat:snapshot, settings:set-global, e2e:token-for | POST tasks/start, PATCH tasks/:number/status, POST projects, POST chats, GET tasks/:number, PUT following/tasks/:number, GET following | task create-and-start; task set-status; project create --machine; chat open; task get; chat follow/following (sandboxed token) | as MM1 [ssh, remote-self, claude-replay] | — | PDCBFM |
| MM9 | another machine › creates, clones and opens projects on a machine, spaces in their paths and all, the clone reaching GitHub with what that machine has | machines:set-enabled, machines:install, machines:list, machines:refresh-agents, projects:get-default-folder, create-project, add-project, get-projects, project:set-icon, clone:start, clone:list, clone:retry, machines:set-option, pty:spawn; send: pty:write, pty:kill; push: clone:changed, pty:data | POST projects, POST projects/add, PUT projects/icon | project create --machine devbox\|nowhere; project add ssh://…; project icon set | as MM1; fake GitHub over ssh (needs SSH_AUTH_SOCK forwarded) [ssh, remote-self] | devHome/Ouijit/projects/*; git clone on the remote | PDMBH |
| MM10 | another machine › a call goes to another machine only for what is there: a list is split, and text, Chat and a path here stay here | add-project, get-projects, reorder-projects, task:create, task:get-all, pty:spawn, settings:set-global, chat:unfollow, automations:list, automations:seen; send: pty:write, pty:kill; push: pty:data | GET worktree-settings, POST tasks, PUT following/tasks/:number, GET following, POST automations, GET automations/:id, POST automations/:id/run, GET automations/:id/logs, POST automations/:id/dismiss, DELETE automations/:id, GET machines, GET projects | settings worktree get; task create; chat follow/following; automation create/get/run/logs/dismiss/delete --machine standin | as MM1 [ssh, remote-self] | — | PDBHFAKM |
| MM11 | another machine › a server that starts dials the machines turned on, and lists their projects by name from its first answer | get-projects, machines:list |  | — | as MM1; shutDown + new local ouid, same world [ssh, remote-self, restart] | projects cache in global setting `machines` | PDBM |

### acceptance/server/start.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| SS1 | a server starting › takes the API port it had before, or another when something else has it now | add-project | GET tasks | task list | stop/restart ×3; net server squats the old port [restart, api-port] | userData/ouid/state.json {apiPort} | PDB |
| SS2 | a server starting › finds a tool only the user's shell puts on PATH, though launchd started it with the bare one | health:check |  | — | PATH=/usr/bin:/bin:…, SHELL=/bin/zsh, ZDOTDIR=home [login-env] | home/.local/bin/{gh,claude}; rc files with sleep 1; spawns login shell, gh --version, claude | PD |
| SS3 | a server starting › brings back terminals after the machine went down, even one whose shell the system ended a moment before | add-project, pty:spawn, pty:get-active-sessions; send: pty:write; push: pty:data, pty:exit |  | — | stop; pkill -KILL -f <userData>/ouid/run (holders); restart [holder, restart] | userData/ouid/terminals/<id>.json; DOWN_GRACE_MS 10 s | PDBH |
| SS4 | a server starting › brings back the chats it ran, even when another starts while it is still reading the login shell | settings:set-global, add-project, chat:start, chat:list-live |  | — | SHELL=<root>/slow-login-shell (3 s); fakeAcpAgent; stop+restart [acp, restart, login-env] | chats remembered across restart | PDBC |

### acceptance/smoke.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| SM1 | a spawned ouid › greets, serves its API to the CLI, and runs a chat with the fake agent | add-project, settings:set-global, chat:start, chat:prompt, cli-terminals:respond; push: cli:terminal-op | POST tasks, GET tasks, POST chats | task create; task list; chat open --agent acp --prompt "hello #done" | openWindow, fakeAcpAgent [acp, window] | hello.generation===1; hello.invoke ⊇ chat:start,e2e:api,e2e:token-for | PDBCK |

### acceptance/tasks/agentStatus.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| TA1 | an agent's status › reaches the window only for the live terminal whose token sent it | add-project, pty:spawn, e2e:token-for; push: agent-hook-status |  | — | tokenFor host/sandboxed [/hook] | direct POST /hook (401/400/403/404 matrix), GET /hook, POST /other | PDBHK |
| TA2 | an agent's status › the ouijit-hook script ouid installs reports as the session it runs in, and stays quiet outside one | add-project, pty:spawn, e2e:token-for; push: agent-hook-status |  | — | script env OUIJIT_API_URL/SESSION_ID/API_TOKEN [/hook, wrappers] | $HOME/.config/Ouijit/bin/ouijit-hook (bash, curl) | PDBHK |
| TA3 | an agent's status › Claude started in an ouid terminal reports through the wrapper, even when the user's shell startup puts another claude first | add-project, pty:spawn; push: agent-hook-status, pty:data |  | — | createWorld+openWindow [/hook, wrappers, login-env] | $HOME/.zshrc,.bashrc prepend fake claude; ouid claude wrapper must win and pass --settings with UserPromptSubmit hook | PDBHK |

### acceptance/tasks/taskMoves.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| TM1 | task moves from the CLI › starting a task tells the window to open it, with how its start hook should run and who asked | add-project, e2e:token-for; push: cli:task-started, cli-change | POST tasks, POST tasks/start, POST tasks/:number/start, GET tasks, PATCH tasks/:number/name, GET scripts, PUT scripts/:id | task create-and-start --hook-command; task create; task start --run-hook/--skip-hook/--sandbox; task list; task set-name; script set; task start 99 | tokenFor(pty-asker) | direct POST /api/tasks/start, /api/tasks/6/start (400s) | PDBK |
| TM2 | task moves from the CLI › a status change tells the window which move it was, once per real change, and a done task is completed | add-project, e2e:token-for; push: cli:task-transitioned, cli:task-completed | POST tasks, POST tasks/start, PATCH tasks/:number/status, GET tasks/:number | task create-and-start; task create; task set-status [--hook-command\|--skip-hook\|--run-hook\|--sandbox]; task get; task bulk-set-status | tokenFor(pty-guest) sandboxed | direct PATCH /api/tasks/4/status | PDB |
| TM3 | task moves from the CLI › hooks are kept per project with their sandbox, and refused where they cannot run | add-project, e2e:token-for; push: cli-change | GET hooks, PUT hooks/:type, DELETE hooks/:type | hook set\|get\|list\|delete [--sandbox] | tokenFor(pty-guest) sandboxed | direct PUT /api/hooks/:type | PDBK |

### acceptance/terminals/exit.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| TE1 | every client hears a terminal end › whether its program exits or it is killed, from this client or another | add-project, pty:spawn; send: pty:write, pty:kill; push: pty:data, pty:exit |  | — | second raw Connection [holder] | pty:exit [3]; kill → [129,{killed:true}] | PDBH |

### acceptance/terminals/terminals.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| TT1 | a terminal › outlives its ouid: the next one reattaches its shell with what it printed meanwhile, its token still works, and killing it ends it with no exit pushed | add-project, pty:spawn, pty:get-active-sessions, pty:reconnect; send: pty:write, pty:kill; push: pty:data | GET terminals | session list; `ouijit session list` inside the terminal | terminal env OUIJIT_API_URL/TOKEN/SESSION_ID survive restart; stop+restart [holder, restart, installed-cli] | userData/ouid/terminals/<id>.json; holder socket | PDBHK |
| TT2 | a terminal › whose holder dies starts again where it was, its old screen above a divider, whether or not an ouid was running, until its shell exits | add-project, pty:spawn, pty:reconnect, pty:get-active-sessions; send: pty:write; push: pty:data, pty:restarted, pty:exit | GET terminals | session list | kill -9 holder (found as shell parent via ps) [holder, restart] | divider "── Ouijit restarted this terminal ──" | PDBH |
| TT3 | a terminal holder › hands the next ouid the last megabyte its terminal printed while no ouid ran, in order | add-project, pty:spawn, pty:reconnect; send: pty:write; push: pty:data |  | — | stop; seq 1 300000; restart [holder, restart] | holder TAIL 1 MiB | PDBH |
| TT4 | a terminal holder › answers to macOS for its terminal's program itself, not for ouid, and leaves the program's environment alone | add-project, pty:spawn; send: pty:write; push: pty:data |  | — | OUIJIT_HOLDER_DISCLAIMED must end empty; test.skipIf(!darwin); compiles responsible.c with cc [holder] | holder is the shell parent | PDBH |
| TT5 | a sandboxed terminal's resume command › runs inside the sandbox the terminal ran in when it starts again, and nothing runs where that sandbox cannot launch | add-project, sandbox:set-custom-config, pty:spawn, pty:reconnect; send: pty:write; push: pty:data, pty:restarted |  | — | terminal env OSC7577_TOKEN [holder, launcher] | <root>/{launcher.sh,report.sh,resumed}; resume reruns argv inside launcher | PDBKH |
| TT6 | ending sessions › Stop All counts what runs here, then ends every terminal with what it started, even outside its group, and every chat | settings:set-global, add-project, pty:spawn, chat:start, sessions:local, sessions:stop-all, pty:get-active-sessions; send: pty:write; push: pty:data | GET terminals | session list | fakeAcpAgent; curl POST /hook from inside pty [/hook, holder, acp] | kills python escapee in own pgroup + ACP pid | PDBHCK |
| TT7 | ending sessions › removing a project ends its terminals and chats, and leaves other projects running | settings:set-global, add-project, pty:spawn, chat:start, remove-project, pty:get-active-sessions; send: pty:write; push: pty:data | GET terminals | session list | fakeAcpAgent [holder, acp] | — | PDBHC |

### acceptance/window/asks.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| WA1 | a terminal's ask › waits on the user, runs once approved where the window starts it, is read back by its asker however it went, and goes declined with its terminal | add-project, task:create-and-start, pty:spawn, decisions:list, decisions:decide, cli-asks:ended, cli-asks:respond, e2e:token-for; send: pty:kill; push: decisions:changed, cli:ask-op | POST ask/run, GET ask/:id | ask run [--wait][-m] -- …; ask get; ask script Deploy | openWindow (ask handler); tokenFor(pty-stranger) [window] | direct GET /api/ask/:id | PDBHK |

### acceptance/window/projectIcons.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| WI1 | a project's image › is the square the window makes of it, kept by ouid, set and cleared from the CLI, and its color survives it | add-project, settings:set-project-icon-color, project-icon:squared; push: project-icon:square | PUT projects/icon, DELETE projects/icon, GET projects | project icon set\|clear; project list | window answers project-icon:square with project-icon:squared(Buffer) | userData/project-icons/<file> | PDB |
| WI2 | a project's image › refuses what is not a PNG or JPEG it can read, or is over 10 MB or 50 megapixels, without asking the window, and keeps the image it had | add-project, project:set-icon, project-icon:squared; push: project-icon:square | PUT projects/icon, DELETE projects/icon, GET projects | project icon set\|clear; project list | withoutWindow (window/board.ts) | header-only PNG/JPEG size checks | PDB |
| WI3 | a project's image › is shared by projects given the same picture, and goes when the last one is removed | add-project, project:set-icon, project:clear-icon, remove-project, project-icon:squared; push: project-icon:square | GET projects | project list |  | refcounted icon file | PDB |
| WI4 | a project's image › is not changed from a sandbox that can only view the board | add-project, settings:set-global, e2e:token-for | PUT projects/icon, DELETE projects/icon | project icon set\|clear (sandboxed) | settings sandboxCliAccess:<p>=read | — | PDB |

### acceptance/window/sandboxedPanels.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| WP1 | a panel a sandboxed terminal adds › runs in its own sandbox or opens its own machine at once, and waits for the user for anything else | add-project, sandbox:set-custom-config, scripts:save, pty:spawn, decisions:list, decisions:decide, cli-panels:respond, cli-asks:respond, e2e:token-for; push: cli:panel-op, cli:ask-op | POST panels/:ptyId/:kind, POST terminals/:ptyId/diff, DELETE terminals/:ptyId/diff, POST panels/:ptyId/focus, POST panels/:ptyId/hide | panel open script\|browser [--sandbox][-m]; diff open\|close; panel focus\|hide (sandboxed) | openWindow [window, launcher] | <root>/launch.sh | PDBKH |
| WP2 | a panel a sandboxed terminal adds › from the host, adds as it always has: a runner where it asks or the window's default, any page at once | add-project, sandbox:set-custom-config, scripts:save, pty:spawn, decisions:list, cli-panels:respond; push: cli:panel-op | POST panels/:ptyId/:kind | panel open script [--sandbox]; panel open browser | openWindow [window, launcher] | — | PDBKH |
| WP3 | a shell beside a terminal › from a sandbox opens in that sandbox, or anywhere else once the user approves, and a sandbox reaches only the terminals in its own | add-project, sandbox:set-custom-config, scripts:save, pty:spawn, settings:set-global, decisions:list, decisions:decide, chat:snapshot, cli-panels:respond, cli-asks:respond, cli-terminals:respond; push: cli:panel-op, cli:ask-op, cli:terminal-op | POST panels/:ptyId/:kind, GET panels/:ptyId/:id/screen, GET terminals/:ptyId/screen, POST terminals/:ptyId/paste | panel open shell [--sandbox][-m]; panel read; session read; session paste | settings sandboxCliAccess all/read; openWindow [window, launcher] | — | PDBKHC |

### acceptance/window/tags.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| WG1 | ouijit tag › asks the window for a terminal's tags, reports what it answers, and says so when no window answers | add-project, pty:spawn, cli-tags:respond, e2e:token-for; push: cli:tag-op | GET tags, GET terminals/:ptyId/tags, POST terminals/:ptyId/tags, DELETE terminals/:ptyId/tags/:tag, DELETE terminals/:ptyId/tags | tag get\|add\|remove\|clear\|list | openWindow+keepTags; withoutWindow [window] | window timeout > 4 s | PDBHK |

### acceptance/window/terminals.test.ts

| ID | Test | inv / send / push | http | CLI commands | env & harness | disk, spawns, notes | slices |
|---|---|---|---|---|---|---|---|
| WT1 | ouijit session and terminal › list, read, paste into, open and close terminals through the window, a sandbox reading only its own, and say why when the window cannot | add-project, task:create-and-start, pty:spawn, chat:snapshot, cli-terminals:respond, e2e:token-for; send: pty:write, pty:kill; push: cli:terminal-op, pty:data | GET terminals, GET tasks/:number/sessions, POST terminals/:ptyId/paste, GET terminals/:ptyId/screen, POST terminals, DELETE terminals/:ptyId | session list [--task]; session paste\|read [--lines]\|close; terminal open --task --resume --sandbox host | openWindow custom handlers; withoutWindow [window] | pasted command really runs in the pty | PDBHCK |
| WT2 | ouijit session and terminal › open, list, focus, hide and close a terminal's panels and its diff through the window, on its own card unless another is named | add-project, pty:spawn, cli-panels:respond, e2e:token-for; push: cli:panel-op | POST panels/:ptyId/:kind, GET panels/:ptyId, POST panels/:ptyId/focus, POST panels/:ptyId/hide, POST panels/:ptyId/close, POST terminals/:ptyId/diff, DELETE terminals/:ptyId/diff | panel open markdown\|browser\|script\|shell; panel list\|focus\|hide\|close; diff open\|close | openWindow; withoutWindow [window] | — | PDBHK |

## 2. Slices

Every invoke/send channel registered with `typedHandle`/`typedOn`, every push sent with `typedPush`/`pushRaw`, and every router route is assigned to exactly one slice below, with its TS location and the IDs of the tests that use it ("unjudged" = registered and used by the app or CLI, but no acceptance test touches it). The "tests needing" count includes tests that need the slice only as a prerequisite (e.g. `add-project` before anything else).

### P — Protocol & socket core

**TS:** `src/ouid/main.ts` (start: args `--user-data= --worktrees= --resources= --exit-with= --app-resources= --bridge` :90; single-server claim `userData/ouid/serving.pid` :120; start order :186-262; stop and exit codes :264-323, `RESTART_EXIT=75` :87), `src/ouid/server.ts` (hello :56, per-connection loop :69-140, `rid` reply-once cache :30, unanswered while closing), `src/ouid/wire.ts` (`GENERATION=1` :24, `$bytes`/`$undefined` encoding), `src/ipc/helpers.ts` (handler/sender maps, `typedPush`/`pushRaw` fan-out to every connection), `src/ipc/register.ts` (registration order: HTTP server first), `src/ipc/handlers/ouid.ts`, `src/ouid/drain.ts` (restart waits for running turns), `src/ouid/owner.ts` (retire when the owning app is gone, `OUIJIT_RETIRE_IDLE_MS`, AppTranslocation exempt), `src/userEnv.ts` (login-shell env; skipped with `OUIJIT_E2E_STUB_AGENTS=1`), `src/healthCheck.ts`, and the HTTP server shell: `src/hookServer.ts:62` (`127.0.0.1`, port from `userData/ouid/state.json` else 0; `/api/*` → `handleApiRequest` `src/api/router.ts:2749`, held until recovery ends) and token auth `src/apiAuth.ts` (`issueToken` :36 host scope, `issueCommandToken` :66 sandboxed, `authenticateRequest` :123) plus the router's per-route sandbox rules (`sandboxAllows`, levels view / own-task / board from setting `sandboxCliAccess:<project>`, legacy values `read`/`all`). The router dispatch and auth are counted here; each route body is counted in the slice that owns its resource.
**Disk:** `userData/ouid/{run/ouid.sock (or /tmp/ouijit-<uid>/<sha12>/ouid.sock when >76 bytes), serving.pid, state.json {apiPort}, ouid.log}`, `userData/ouijit.db` (opened here, owned by D). **Spawns:** login shell (`$SHELL -l -i -c env`-style read, waits for slow rc files), `git --version`, `gh --version`, `claude` (health:check). **Exit codes:** 0 on SIGTERM/SIGINT/SIGHUP, stop-for-update, shutdown, losing the claim; 75 on restart.

Surface: 15 invoke, 1 send, 1 push, 0 HTTP routes. Tests needing this slice (directly or as prerequisite): **106**.

| kind | channel | TS | tests |
|---|---|---|---|
| send | `card:set-state` | src/ipc/handlers/ouid.ts:88 | CC1 LW1 |
| invoke | `card:states` | src/ipc/handlers/ouid.ts:50 | CC1 LW1 |
| invoke | `e2e:api` | src/ipc/handlers/ouid.ts:91 | unjudged |
| invoke | `e2e:token-for` | src/ipc/handlers/ouid.ts:95 | AS1 AS3 RT1 RT2 RT3 SC1 ST4 AC1 AC2 CA1 CA2 CA3 CA4 CA5 CA6 CR1 FO1 FO2 FF1 FR1 MM4 MM8 TA1 TA2 TM1 TM2 TM3 WA1 WI4 WP1 WG1 WT1 WT2 |
| invoke | `get-home-path` | src/ipc/handlers/project.ts:30 | unjudged |
| invoke | `get-hostname` | src/ipc/handlers/project.ts:31 | unjudged |
| invoke | `health:check` | src/ipc/handlers/health.ts:5 | SS2 |
| invoke | `ouid:api` | src/ipc/handlers/ouid.ts:56 | unjudged |
| invoke | `ouid:cancel-restart` | src/ipc/handlers/ouid.ts:84 | LS1 |
| invoke | `ouid:full-disk-access` | src/ipc/handlers/ouid.ts:43 | unjudged |
| invoke | `ouid:owner` | src/ipc/handlers/ouid.ts:44 | LG2 |
| invoke | `ouid:restart` | src/ipc/handlers/ouid.ts:46 | CQ1 CS1 CS3 LS1 LW1 |
| invoke | `ouid:shutdown` | src/ipc/handlers/ouid.ts:96 | unjudged |
| invoke | `ouid:status` | src/ipc/handlers/ouid.ts:42 | CQ1 CS1 LS1 LS2 LS4 LW1 |
| invoke | `ouid:stop-for-update` | src/ipc/handlers/ouid.ts:49 | LS2 LW1 |
| invoke | `power:status` | src/ipc/handlers/sessions.ts:10 | unjudged |
| push | `power:changed` | src/ouid/power.ts:156 | unjudged |

Duties beyond channels and routes: `restart` (AR7 CC1 CQ1 CS1 CS2 CS3 LG1 LS1 LS2 LW1 LW2 MM11 SS1 SS3 SS4 TT1 TT2 TT3); `retire` (LG2); `rid` (LS2); `single` (LS4 LS5); `next-bin` (LW1); `api-port` (SS1); `login-env` (SS2 SS4 TA3).

Direct: 56 tests. Prerequisite only: 50.

### H — Terminals & holders

**TS:** `src/ptyManager.ts` (spawn :~200, holder socket name `<12hex>-<ptyId last 8>.sock` :195, `OSC7577_TOKEN` env :238, `shell-unsupported` :262, `sandbox-launch-failed` :279/:407, data push :147, exit pushes :398/:475/:633 — kill reports `[129,{killed:true}]`, DOWN_GRACE_MS 10 s :95-101), `src/ouid/holderLink.ts` (find holder :48-53, spawn detached + connect retry 10 ms × 5 s :67-88, frame codec), `src/ouid/holder.c` (C, compiled to `resources/bin/ouijit-holder`; frames `[u8 kind][u32le len][payload]`: HELLO 1, INPUT 3, RESIZE 4, SIGNAL 5, RELEASE 6 / WELCOME 101 JSON, TAIL 102 last 1 MiB, OUTPUT 103, EXITED 106; macOS responsibility disclaim :350-372; newest client wins), `src/ouid/recovery.ts` (reattach on start, restart dead holders with the divider :206, `pty:restarted` :296), `src/ouid/resume.ts` (re-run OSC 7577-reported argv inside the terminal's sandbox), `src/ouid/terminalRecords.ts`, `src/ouid/sessions.ts`, `src/sessions.ts` (session listing for `GET /api/terminals`), `src/sessionEnv.ts` (terminal env: `OUIJIT_API_URL`, `OUIJIT_API_TOKEN`, `OUIJIT_SESSION_ID`, PATH with `$HOME/.config/Ouijit/bin` first), `src/shellIntegration.ts`, `src/ipc/handlers/{pty,sessions}.ts`. The holder is a separate C binary: the server spawns it and speaks its frame protocol.
**Disk:** `userData/ouid/terminals/<ptyId>.json` (+ saved screen), holder sockets in the socket dir. **Spawns:** `ouijit-holder <socket> <cols> <rows> <cwd> -- <file> [args]` (detached, stdio ignored; argv must contain the socket dir and the ptyId's last segment — tests `pgrep -f` them), which runs the login shell or the sandbox launcher; Stop All kills by process tree/session, not just process group.

Surface: 7 invoke, 4 send, 5 push, 3 HTTP routes. Tests needing this slice (directly or as prerequisite): **44**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `pty:get-active-sessions` | src/ipc/handlers/pty.ts:26 | LG1 LW1 LW2 MC5 MM1 SS3 TT1 TT2 TT6 TT7 |
| send | `pty:kill` | src/ipc/handlers/pty.ts:25 | MC1 MM1 MM2 MM9 MM10 TE1 TT1 WA1 WT1 |
| invoke | `pty:reconnect` | src/ipc/handlers/pty.ts:27 | LW1 TT1 TT2 TT3 TT5 |
| send | `pty:resize` | src/ipc/handlers/pty.ts:24 | unjudged |
| send | `pty:set-label` | src/ipc/handlers/pty.ts:28 | unjudged |
| invoke | `pty:spawn` | src/ipc/handlers/pty.ts:15 | AS1 AS2 AS3 AS5 RT1 RT2 RT4 SC1 ST1 ST4 LG2 LS5 LW1 LW2 MC1 MC2 MC5 MM1 MM2 MM9 MM10 SS3 TA1 TA2 TA3 TE1 TT1 TT2 TT3 TT4 TT5 TT6 TT7 WA1 WP1 WP2 WP3 WG1 WT1 WT2 |
| send | `pty:write` | src/ipc/handlers/pty.ts:23 | LG2 LW1 MC1 MM1 MM2 MM9 MM10 SS3 TE1 TT1 TT2 TT3 TT4 TT5 TT6 TT7 WT1 |
| invoke | `sessions:local` | src/ipc/handlers/sessions.ts:6 | TT6 |
| invoke | `sessions:stop-all` | src/ipc/handlers/sessions.ts:9 | TT6 |
| invoke | `sessions:stop-local` | src/ipc/handlers/sessions.ts:8 | unjudged |
| invoke | `sessions:summary` | src/ipc/handlers/sessions.ts:7 | unjudged |
| push | `pty:data:<id>` | src/ptyManager.ts:147 | LG2 LW1 MC1 MM1 MM2 MM9 MM10 SS3 TA3 TE1 TT1 TT2 TT3 TT4 TT5 TT6 TT7 WT1 |
| push | `pty:exit:<id>` | src/ptyManager.ts:398, src/ptyManager.ts:475, src/ptyManager.ts:633 | SS3 TE1 TT2 |
| push | `pty:restarted` | src/ouid/recovery.ts:296 | TT2 TT5 |
| push | `sandbox-launch-failed` | src/ptyManager.ts:279, src/ptyManager.ts:407 | unjudged |
| push | `shell-unsupported` | src/ptyManager.ts:262 | unjudged |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `tasks/:number/sessions` | src/api/router.ts:1170 | WT1 |
| GET | `terminals` | src/api/router.ts:1610 | AS1 CB1 CA1 CR1 MM1 TT1 TT2 TT6 TT7 WT1 |
| GET | `terminals/:ptyId` | src/api/router.ts:1616 | AS3 AS5 |

Duties beyond channels and routes: `holder` (SS3 TE1 TT1 TT2 TT3 TT4 TT5 TT6 TT7).

Direct: 44 tests. Prerequisite only: 0.

### D — Database & migrations

**TS:** `src/db/database.ts` (better-sqlite3, `journal_mode=WAL`, `foreign_keys=ON` :74-75, 30 migrations in order with a `schema_migrations(version)` row each and a backup copy before migrating :94-130), `src/db/migrations/001…030`, `src/db/repos/*` (12 repos, 1,446 lines), `src/db/index.ts` (`getGlobalSetting`/`setGlobalSetting` used everywhere), `importAll` at start (`src/ouid/main.ts:203`, legacy JSON import). Tables: projects, project_settings, project_counters, tasks, hooks, scripts, tags, task_tags, global_settings, github_review_drafts, diff_notes, diff_lenses, diff_folds, linear_comment_drafts, chat_sessions, chat_nodes, chat_subscriptions, automation_state, automation_runs, automation_deliveries. Settings keys the suite writes directly: `chat:acpCommand`, `homeChat:{agent,sandbox,wake}`, `chat:enabled`, `sandboxCliAccess:<path>`, `defaultSandbox:<path>`, `chat:taskStart:<project>` (legacy), `lastSession:snapshot` (legacy), `worktree:<path>`, `machines`. On E2E start ouid writes `hasSeenWelcome=1` (main.ts:216).
**Disk:** `userData/ouijit.db` (+ `-wal`, `-shm`, pre-migration backup). **Spawns:** none.

Surface: 2 invoke, 0 send, 0 push, 0 HTTP routes. Tests needing this slice (directly or as prerequisite): **106**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `settings:get-global` | src/ipc/handlers/settings.ts:32 | unjudged |
| invoke | `settings:set-global` | src/ipc/handlers/settings.ts:36 | ST2 ST6 CC1 CA1 CA2 CA3 CA4 CA5 CA6 CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FO4 FF1 FR1 LG1 LS1 LS2 LS3 LW1 LW2 MM5 MM8 MM10 SS4 SM1 TT6 TT7 WI4 WP3 |

Direct: 34 tests. Prerequisite only: 72.

### B — Tasks & board

**TS:** `src/projectList.ts`, `src/projectCreator.ts`, `src/repoCloner.ts`, `src/projectsFolder.ts`, `src/projectIcons.ts` + `src/projectIconImage.ts` (PNG/JPEG header checks, ≤10 MB, ≤50 MP, refcounted files) + `src/ouid/iconRelay.ts` (asks the window to square the image: push `project-icon:square`, answer `project-icon:squared`), `src/worktree.ts` (1,008 lines: worktree create, branch naming, `createTodoTask`, `createTaskWorktree`), `src/taskLifecycle.ts` (start/status with hooks), `src/taskTrash.ts` + `src/trash.ts`, `src/git.ts`/`src/gitCommand.ts`, `src/ipc/handlers/{project,task,git,worktree}.ts`, router task/project routes and the post-route pushes `cli:task-started` :2987, `cli:task-completed` :3015, `cli:task-transitioned` :3042 (`src/api/router.ts`). CLI project detection with no `--project` calls `GET /api/projects/current` (`src/cli/detect.ts:56`), so it gates every session-token CLI test.
**Disk:** project repos, `<worktrees>/<project>/T-<n>` git worktrees and branches, `$HOME/Ouijit/projects/<name>` (create), `userData/project-icons/`, Trash. **Spawns:** `git` (init, worktree add/remove, branch, status, diff, merge, clone), the system editor (open-file-in-editor).

Surface: 61 invoke, 0 send, 6 push, 19 HTTP routes. Tests needing this slice (directly or as prerequisite): **79**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `add-project` | src/ipc/handlers/project.ts:59 | AS1 AS5 SC1 AC1 AR2 AT1 CB1 CC1 CA5 CQ1 CR1 CS1 CS2 CS3 CE1 FF1 FR1 LG1 LG2 LS1 LS2 LS3 LS4 LW1 LW2 MC1 MC2 MM1 MM2 MM5 MM9 MM10 SS1 SS3 SS4 SM1 TA1 TA2 TA3 TM1 TM2 TM3 TE1 TT1 TT2 TT3 TT4 TT5 TT6 TT7 WA1 WI1 WI2 WI3 WI4 WP1 WP2 WP3 WG1 WT1 WT2 |
| invoke | `clone:cancel` | src/ipc/handlers/project.ts:45 | unjudged |
| invoke | `clone:list` | src/ipc/handlers/project.ts:44 | MM9 |
| invoke | `clone:retry` | src/ipc/handlers/project.ts:46 | MM9 |
| invoke | `clone:start` | src/ipc/handlers/project.ts:43 | MM9 |
| invoke | `create-project` | src/ipc/handlers/project.ts:38 | MM9 |
| invoke | `fs:list-folder` | src/ipc/handlers/folders.ts:5 | unjudged |
| invoke | `get-file-diff` | src/ipc/handlers/git.ts:30 | unjudged |
| invoke | `get-git-dropdown-info` | src/ipc/handlers/git.ts:24 | unjudged |
| invoke | `get-git-file-status` | src/ipc/handlers/git.ts:17 | unjudged |
| invoke | `get-git-status` | src/ipc/handlers/git.ts:16 | unjudged |
| invoke | `get-projects` | src/ipc/handlers/project.ts:29 | LS4 LW1 MM1 MM9 MM10 MM11 |
| invoke | `git-checkout` | src/ipc/handlers/git.ts:27 | unjudged |
| invoke | `git-create-branch` | src/ipc/handlers/git.ts:28 | unjudged |
| invoke | `git-diff-bases` | src/ipc/handlers/git.ts:25 | unjudged |
| invoke | `git-fetch-diff-base` | src/ipc/handlers/git.ts:26 | unjudged |
| invoke | `git-merge-into-main` | src/ipc/handlers/git.ts:29 | unjudged |
| invoke | `init-git-repo` | src/ipc/handlers/project.ts:60 | unjudged |
| invoke | `onboarding:seed-task` | src/ipc/handlers/project.ts:65 | unjudged |
| invoke | `open-file-in-editor` | src/ipc/handlers/project.ts:34 | unjudged |
| invoke | `project-icon:squared` | src/ipc/handlers/ouid.ts:67 | WI1 WI2 WI3 |
| invoke | `project:clear-icon` | src/ipc/handlers/project.ts:72 | WI3 |
| invoke | `project:set-icon` | src/ipc/handlers/project.ts:71 | MM9 WI2 WI3 |
| invoke | `projects:apply-folder-change` | src/ipc/handlers/project.ts:52 | unjudged |
| invoke | `projects:get-default-folder` | src/ipc/handlers/project.ts:48 | MM9 |
| invoke | `projects:prepare-folder-change` | src/ipc/handlers/project.ts:49 | unjudged |
| invoke | `refresh-projects` | src/ipc/handlers/project.ts:32 | unjudged |
| invoke | `remove-project` | src/ipc/handlers/project.ts:61 | LW2 TT7 WI3 |
| invoke | `reorder-projects` | src/ipc/handlers/project.ts:69 | MM10 |
| invoke | `settings:set-project-icon-color` | src/ipc/handlers/project.ts:70 | WI1 |
| invoke | `task:check-worktree` | src/ipc/handlers/task.ts:54 | unjudged |
| invoke | `task:create` | src/ipc/handlers/task.ts:17 | AT1 LS2 MM10 |
| invoke | `task:create-and-start` | src/ipc/handlers/task.ts:19 | WA1 WT1 |
| invoke | `task:create-from-task` | src/ipc/handlers/task.ts:58 | unjudged |
| invoke | `task:get-all` | src/ipc/handlers/task.ts:25 | MM10 |
| invoke | `task:get-by-number` | src/ipc/handlers/task.ts:26 | CA1 CA2 CA4 FO1 |
| invoke | `task:recover` | src/ipc/handlers/task.ts:56 | unjudged |
| invoke | `task:reorder` | src/ipc/handlers/task.ts:50 | unjudged |
| invoke | `task:restore` | src/ipc/handlers/task.ts:34 | unjudged |
| invoke | `task:set-description` | src/ipc/handlers/task.ts:46 | unjudged |
| invoke | `task:set-merge-target` | src/ipc/handlers/task.ts:36 | unjudged |
| invoke | `task:set-name` | src/ipc/handlers/task.ts:44 | unjudged |
| invoke | `task:set-parent` | src/ipc/handlers/task.ts:62 | unjudged |
| invoke | `task:set-status` | src/ipc/handlers/task.ts:28 | AT1 CC1 |
| invoke | `task:set-surface` | src/ipc/handlers/task.ts:40 | unjudged |
| invoke | `task:start` | src/ipc/handlers/task.ts:23 | unjudged |
| invoke | `task:trash` | src/ipc/handlers/task.ts:32 | unjudged |
| invoke | `task:trash-risk` | src/ipc/handlers/task.ts:33 | unjudged |
| invoke | `trash:empty` | src/ipc/handlers/chat.ts:114 | unjudged |
| invoke | `trash:list` | src/ipc/handlers/chat.ts:109 | unjudged |
| invoke | `trash:purge-chat` | src/ipc/handlers/chat.ts:113 | unjudged |
| invoke | `trash:purge-task` | src/ipc/handlers/chat.ts:110 | unjudged |
| invoke | `worktree:generate-branch-name` | src/ipc/handlers/worktree.ts:11 | unjudged |
| invoke | `worktree:get-diff` | src/ipc/handlers/worktree.ts:18 | unjudged |
| invoke | `worktree:get-file-diff` | src/ipc/handlers/worktree.ts:22 | unjudged |
| invoke | `worktree:get-main-branch` | src/ipc/handlers/worktree.ts:33 | unjudged |
| invoke | `worktree:list` | src/ipc/handlers/worktree.ts:16 | unjudged |
| invoke | `worktree:list-branches` | src/ipc/handlers/worktree.ts:32 | unjudged |
| invoke | `worktree:merge` | src/ipc/handlers/worktree.ts:26 | unjudged |
| invoke | `worktree:ship` | src/ipc/handlers/worktree.ts:28 | unjudged |
| invoke | `worktree:validate-branch-name` | src/ipc/handlers/worktree.ts:7 | unjudged |
| push | `cli:task-completed` | src/api/router.ts:3015 | CA1 TM2 |
| push | `cli:task-started` | src/api/router.ts:2987 | CA1 CA2 CA4 CA6 TM1 |
| push | `cli:task-transitioned` | src/api/router.ts:3042 | CA2 TM2 |
| push | `clone:changed` | src/ipc/handlers/project.ts:40 | MM9 |
| push | `clone:landed` | src/ipc/handlers/project.ts:41 | unjudged |
| push | `project-icon:square` | src/ouid/iconRelay.ts:30 | WI1 WI2 WI3 |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `tasks` | src/api/router.ts:1135 | RT1 CA1 LS2 LW1 MM1 SS1 SM1 TM1 |
| GET | `tasks/current` | src/api/router.ts:1143 | RT2 SC1 |
| GET | `tasks/:number` | src/api/router.ts:1157 | AS3 AS5 RT2 AR3 FO1 MM8 TM2 |
| POST | `tasks` | src/api/router.ts:1178 | AS1 AS2 AS3 AS5 RT1 RT2 SC1 AR2 CC1 CA1 CA2 CA4 CA5 CA6 FO1 FO2 FO3 FO4 FF1 LW1 MM1 MM10 SM1 TM1 TM2 |
| POST | `tasks/start` | src/api/router.ts:1190 | RT1 RT2 AR3 CA6 MM5 MM7 MM8 TM1 TM2 |
| POST | `tasks/:number/start` | src/api/router.ts:1209 | AS1 AS2 AS3 RT1 RT2 SC1 AR2 CA1 CA2 CA4 CA6 FO1 FO2 FO3 FO4 TM1 |
| PATCH | `tasks/:number/status` | src/api/router.ts:1221 | AS3 RT2 SC1 AR2 CA1 CA2 FF1 MM5 MM8 TM2 |
| PATCH | `tasks/:number/name` | src/api/router.ts:1247 | RT2 CA1 TM1 |
| PATCH | `tasks/:number/description` | src/api/router.ts:1260 | AS3 |
| PATCH | `tasks/:number/merge-target` | src/api/router.ts:1273 | unjudged |
| DELETE | `tasks/:number` | src/api/router.ts:1285 | CA1 |
| POST | `tasks/:number/restore` | src/api/router.ts:1311 | unjudged |
| GET | `trash` | src/api/router.ts:1326 | unjudged |
| GET | `projects` | src/api/router.ts:2133 | AS4 RT1 AC1 MM10 WI1 WI2 WI3 |
| POST | `projects` | src/api/router.ts:2136 | AS4 MM8 MM9 |
| POST | `projects/add` | src/api/router.ts:2147 | AS4 MM9 |
| GET | `projects/current` | src/api/router.ts:2159 | AS1 AS2 AS3 AS5 RT2 FR1 |
| PUT | `projects/icon` | src/api/router.ts:2160 | MM9 WI1 WI2 WI4 |
| DELETE | `projects/icon` | src/api/router.ts:2171 | WI1 WI2 WI4 |

Duties beyond channels and routes: `git-init` (AS4); `git` (ST1).

Direct: 79 tests. Prerequisite only: 0.

### C — Chats & delivery

**TS:** `src/chat/host.ts` (656: sessions, start/prompt/stop, `spawnProcess` override :292), `src/chat/sessionLaunch.ts` (`spawnAgent` :277 — env with `ouijitSessionEnv` token, sandbox launch via `sandboxLaunch`), `src/chat/hostedSession.ts`, `src/chat/mailbox.ts` + `promptDelivery.ts` (queue/steer/interrupt order), `src/chat/sessionStore.ts` (chat_sessions/chat_nodes), `src/chat/homeChat.ts` + `homeChatDir.ts`, `src/chat/continuation.ts` (`chat open --from` seed, trimmed), `src/chat/title.ts` (one-shot titles), `src/chat/e2eAgent.ts` + `cassette.ts` + `cassetteFormat.ts` (recorded Claude), `src/ouid/drain.ts` (`live-chats.json`, resume after restart, "[interrupted]"), `src/ouid/cards.ts` (`cards.json`, `card:states`), drivers `src/agents/drivers/{acp,codex,pi,opencode}.ts` and `src/agents/drivers/claude/*` (Agent SDK, see §4), `src/agents/{jsonRpc,process,binaries}.ts`, `src/attachments.ts`, `src/ipc/handlers/chat.ts`, router `chats*` routes (incl. long-poll `GET /api/chats/:id?after=&wait=`). ~10.9k lines: the largest slice.
**Disk:** `userData/chat/` (home chats' cwd), `userData/attachments/`, `userData/ouid/{live-chats.json,cards.json}`, kept/local images, agents' own config dirs (`CLAUDE_CONFIG_DIR` temp under replay). **Spawns:** agent processes through the sandbox launcher: `chat:acpCommand` (ACP, JSON-RPC over stdio), `codex app-server`, `pi --mode rpc`, `opencode serve --stdio --port <p>` (then HTTP + SSE to it), `claude` (via Agent SDK), one-shots (`codex exec`, `pi -p`, `opencode run`, claude title). Under `OUIJIT_E2E=1` a real agent outside tmp is refused (`src/agents/process.ts` `refuseRealAgentInTests`).

Surface: 43 invoke, 0 send, 3 push, 7 HTTP routes. Tests needing this slice (directly or as prerequisite): **39**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `chat:answer` | src/ipc/handlers/chat.ts:65 | MM6 |
| invoke | `chat:attachment-preview` | src/ipc/handlers/chat.ts:72 | SF1 |
| invoke | `chat:attachment-size` | src/ipc/handlers/chat.ts:75 | SF1 |
| invoke | `chat:backgroundOutput` | src/ipc/handlers/chat.ts:84 | unjudged |
| invoke | `chat:card-chats` | src/ipc/handlers/chat.ts:56 | unjudged |
| invoke | `chat:compact` | src/ipc/handlers/chat.ts:80 | unjudged |
| invoke | `chat:empty-for-task` | src/ipc/handlers/chat.ts:55 | unjudged |
| invoke | `chat:fork` | src/ipc/handlers/chat.ts:85 | unjudged |
| invoke | `chat:interrupt` | src/ipc/handlers/chat.ts:70 | unjudged |
| invoke | `chat:kept-image` | src/ipc/handlers/chat.ts:73 | unjudged |
| invoke | `chat:latest-for-task` | src/ipc/handlers/chat.ts:54 | unjudged |
| invoke | `chat:list-cards` | src/ipc/handlers/chat.ts:52 | CC1 |
| invoke | `chat:list-live` | src/ipc/handlers/chat.ts:51 | LG1 LW1 LW2 SS4 |
| invoke | `chat:local-image` | src/ipc/handlers/chat.ts:74 | unjudged |
| invoke | `chat:mcp` | src/ipc/handlers/chat.ts:82 | unjudged |
| invoke | `chat:probe` | src/ipc/handlers/chat.ts:47 | unjudged |
| invoke | `chat:prompt` | src/ipc/handlers/chat.ts:57 | CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FF1 FR1 LS1 LS2 LS3 LW1 LW2 SM1 |
| invoke | `chat:restore` | src/ipc/handlers/chat.ts:90 | FF1 |
| invoke | `chat:rewind` | src/ipc/handlers/chat.ts:79 | unjudged |
| invoke | `chat:run-unsandboxed` | src/ipc/handlers/chat.ts:81 | unjudged |
| invoke | `chat:set-effort` | src/ipc/handlers/chat.ts:77 | unjudged |
| invoke | `chat:set-mode` | src/ipc/handlers/chat.ts:78 | unjudged |
| invoke | `chat:set-model` | src/ipc/handlers/chat.ts:76 | unjudged |
| invoke | `chat:since` | src/ipc/handlers/chat.ts:53 | unjudged |
| invoke | `chat:snapshot` | src/ipc/handlers/chat.ts:50 | AS3 CA1 CA2 FO3 FO4 FF1 FR1 LS1 LS2 LS3 LW1 LW2 MM5 MM6 MM7 MM8 WP3 WT1 |
| invoke | `chat:start` | src/ipc/handlers/chat.ts:49 | ST6 CB1 CC1 CA2 CA4 CA5 CQ1 CR1 CS1 CS2 CS3 CE1 FO1 FO2 FO3 FO4 FF1 FR1 LG1 LS1 LS2 LS3 LW1 LW2 MM6 MM7 SS4 SM1 TT6 TT7 |
| invoke | `chat:stop` | src/ipc/handlers/chat.ts:86 | CC1 CA2 CA4 CA5 FO2 FO3 FF1 LG1 MM5 MM6 MM7 |
| invoke | `chat:stopBackground` | src/ipc/handlers/chat.ts:83 | CB1 |
| invoke | `chat:trash` | src/ipc/handlers/chat.ts:89 | FF1 |
| invoke | `homeChat:delete` | src/ipc/handlers/chat.ts:101 | unjudged |
| invoke | `homeChat:dir` | src/ipc/handlers/chat.ts:99 | ST6 CA1 FO1 |
| invoke | `homeChat:list` | src/ipc/handlers/chat.ts:98 | CA1 FF1 MM6 |
| invoke | `homeChat:new` | src/ipc/handlers/chat.ts:96 | CA2 FO1 FO2 FO3 FO4 FR1 |
| invoke | `homeChat:pin` | src/ipc/handlers/chat.ts:106 | unjudged |
| invoke | `homeChat:reconfigure` | src/ipc/handlers/chat.ts:119 | unjudged |
| invoke | `homeChat:rename` | src/ipc/handlers/chat.ts:100 | unjudged |
| invoke | `homeChat:restart` | src/ipc/handlers/chat.ts:118 | unjudged |
| invoke | `homeChat:restore` | src/ipc/handlers/chat.ts:105 | unjudged |
| invoke | `homeChat:setPinned` | src/ipc/handlers/chat.ts:108 | unjudged |
| invoke | `homeChat:start` | src/ipc/handlers/chat.ts:95 | CA1 MM5 MM8 |
| invoke | `homeChat:switch` | src/ipc/handlers/chat.ts:97 | unjudged |
| invoke | `homeChat:unpin` | src/ipc/handlers/chat.ts:107 | unjudged |
| invoke | `task:save-attachment` | src/ipc/handlers/task.ts:66 | SF1 |
| push | `chat:event` | src/ipc/handlers/chat.ts:44 | unjudged |
| push | `chat:wanted` | src/ipc/handlers/chat.ts:45 | FF1 |
| push | `homeChat:changed` | src/ipc/handlers/chat.ts:94 | CA1 |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `chats` | src/api/router.ts:1756 | unjudged |
| POST | `chats/:id/restore` | src/api/router.ts:1758 | unjudged |
| POST | `chats` | src/api/router.ts:1775 | CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FO4 FR1 MM8 SM1 |
| GET | `chats/:ptyId` | src/api/router.ts:1840 | CB1 CA2 CQ1 CR1 CS1 CS2 CE1 FO1 FO2 FO3 |
| POST | `chats/:id/messages` | src/api/router.ts:1871 | CB1 CA1 CA2 CA4 CQ1 CR1 CS1 CS2 CS3 CE1 FO3 FF1 FR1 MM6 MM7 |
| POST | `chats/:id/requests/:requestId` | src/api/router.ts:1898 | CB1 CA2 CR1 CE1 |
| POST | `chats/:id/interrupt` | src/api/router.ts:2115 | CA2 CA4 CQ1 CS1 FO2 |

Duties beyond channels and routes: `acp` (ST6 CC1 CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FO4 FF1 FR1 LG1 LS1 LS2 LS3 LW1 LW2 SS4 SM1 TT6 TT7); `claude-replay` (CB1 CA1 CA2 CA3 CA4 CA5 CA6 CR1 CE1 MM5 MM6 MM7 MM8).

Direct: 39 tests. Prerequisite only: 0.

### F — Follows

**TS:** `src/chat/wake.ts` (514: follow bookkeeping, "Ouijit: …" news text, `chat:news` :344, `task:status` :490, wake nodes, `chat:wanted` for stopped followers), `src/orchestration/{service,local,types}.ts` (Overview: `orchestration:watch` parts per host, `orchestration:message` :113, `orchestration:patch`), `src/chat/preferences.ts` (wake flags), router `following*` routes. Follows live in `chat_subscriptions` and the home chat's `homeChat:list().following`. Many follow events are raised by B (task moves), C (turn end, cut-off on restart) and A (automation created by a chat is auto-followed).
**Disk:** DB only. **Spawns:** none.

Surface: 7 invoke, 0 send, 4 push, 5 HTTP routes. Tests needing this slice (directly or as prerequisite): **13**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `chat:news-since` | src/ipc/handlers/chat.ts:88 | LW2 |
| invoke | `chat:unfollow` | src/ipc/handlers/chat.ts:87 | MM10 |
| invoke | `homeChat:wake` | src/ipc/handlers/chat.ts:115 | MM5 |
| invoke | `orchestration:renew` | src/ipc/handlers/orchestration.ts:7 | unjudged |
| invoke | `orchestration:task-git` | src/ipc/handlers/orchestration.ts:9 | unjudged |
| invoke | `orchestration:unwatch` | src/ipc/handlers/orchestration.ts:8 | FF1 FR1 MM7 |
| invoke | `orchestration:watch` | src/ipc/handlers/orchestration.ts:6 | FF1 FR1 MM7 |
| push | `chat:news` | src/chat/wake.ts:344 | unjudged |
| push | `orchestration:message` | src/orchestration/service.ts:113 | FR1 MM7 |
| push | `orchestration:patch` | src/orchestration/service.ts:141, src/orchestration/service.ts:192, src/orchestration/service.ts:233 | unjudged |
| push | `task:status` | src/chat/wake.ts:490 | unjudged |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `following` | src/api/router.ts:2064 | CA1 CA5 FO1 FO2 FO4 FF1 FR1 MM5 MM6 MM8 MM10 |
| PUT | `following/tasks/:number` | src/api/router.ts:2065 | CA1 CA5 FF1 MM5 MM8 MM10 |
| DELETE | `following/tasks/:number` | src/api/router.ts:2078 | CA1 CA5 MM5 MM7 |
| PUT | `following/chats/:id` | src/api/router.ts:2091 | CA5 FF1 FR1 LW2 MM6 |
| DELETE | `following/chats/:id` | src/api/router.ts:2103 | CA5 FF1 MM6 |

Direct: 13 tests. Prerequisite only: 0.

### A — Automations

**TS:** `src/automations/*` (2.6k: `folder.ts` definitions as `<dirname(worktrees)>/automations/<id>/{automation.md,notes.md}`, `schedule.ts`/`scheduler.ts` wall-clock aligned, `events.ts` task-moved / pr-changed / hook-failed, `intake.ts` caps + idempotency keys + 256 KB payload limit, `runner.ts` command runs via `command.ts` and agent runs via `chatHost`, `keepRunning.ts` kept commands, `endpoint.ts` URL triggers on their **own** HTTP server `127.0.0.1:<7591 or 7592+hash%400>` :98-135 with bearer secret `ouat_…`, `awake.ts` sleep clock, `caller.ts` run-scoped tokens so a run's CLI calls are attributed), `src/ipc/handlers/automations.ts` (start order :43-60), router `automations*` routes :2175-2263.
**Disk:** automation folders; automation_state/runs/deliveries tables; transcripts pruned hourly. **Spawns:** `sh -c <run>` and kept commands through the sandbox wrapper, with `OUIJIT_API_URL`, a run token, `OUIJIT_WOKE`, `OUIJIT_PAYLOAD`; agent runs start chats (C).

Surface: 16 invoke, 0 send, 1 push, 13 HTTP routes. Tests needing this slice (directly or as prerequisite): **14**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `automations:confirm` | src/ipc/handlers/automations.ts:71 | unjudged |
| invoke | `automations:create` | src/ipc/handlers/automations.ts:69 | unjudged |
| invoke | `automations:delete` | src/ipc/handlers/automations.ts:75 | unjudged |
| invoke | `automations:edit` | src/ipc/handlers/automations.ts:70 | unjudged |
| invoke | `automations:get` | src/ipc/handlers/automations.ts:63 | unjudged |
| invoke | `automations:hook-failed` | src/ipc/handlers/automations.ts:85 | AT1 |
| invoke | `automations:list` | src/ipc/handlers/automations.ts:62 | MM10 |
| invoke | `automations:pause` | src/ipc/handlers/automations.ts:72 | unjudged |
| invoke | `automations:restore-notes` | src/ipc/handlers/automations.ts:82 | unjudged |
| invoke | `automations:resume` | src/ipc/handlers/automations.ts:73 | unjudged |
| invoke | `automations:rotate-secret` | src/ipc/handlers/automations.ts:78 | unjudged |
| invoke | `automations:run` | src/ipc/handlers/automations.ts:74 | unjudged |
| invoke | `automations:runs` | src/ipc/handlers/automations.ts:64 | AR5 |
| invoke | `automations:seen` | src/ipc/handlers/automations.ts:66 | AR4 MM10 |
| invoke | `automations:set-notes` | src/ipc/handlers/automations.ts:79 | unjudged |
| invoke | `automations:skipped` | src/ipc/handlers/automations.ts:65 | AR6 |
| push | `automations:changed` | src/ipc/handlers/automations.ts:59 | unjudged |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `automations` | src/api/router.ts:2175 | AC1 |
| POST | `automations` | src/api/router.ts:2188 | AC1 AC2 AR1 AR2 AR3 AR4 AR5 AR6 AR7 AT1 AT2 AT3 FF1 MM10 |
| GET | `automations/:id` | src/api/router.ts:2199 | AC1 AC2 AR1 AR4 AR7 AT3 MM10 |
| PATCH | `automations/:id` | src/api/router.ts:2200 | AC1 AR1 |
| DELETE | `automations/:id` | src/api/router.ts:2201 | MM10 |
| POST | `automations/:id/create` | src/api/router.ts:2213 | unjudged |
| POST | `automations/:id/pause` | src/api/router.ts:2219 | AC1 AC2 AT2 AT3 |
| POST | `automations/:id/dismiss` | src/api/router.ts:2225 | MM10 |
| POST | `automations/:id/resume` | src/api/router.ts:2226 | AC1 AR4 |
| POST | `automations/:id/run` | src/api/router.ts:2232 | MM10 |
| POST | `automations/:id/trigger` | src/api/router.ts:2248 | AC2 AR1 AR2 AR3 AR4 AR5 AR6 AR7 |
| GET | `automations/:id/logs` | src/api/router.ts:2256 | AC2 AR1 AR2 AR3 AR4 AR5 AR6 AR7 AT1 AT2 AT3 MM10 |
| POST | `automations/:id/secret` | src/api/router.ts:2263 | AC2 AT2 |

Duties beyond channels and routes: `run-cmd` (AC2 AR1 AR2 AR3 AR5 AR6 AR7 AT1); `run-token` (AR2 AR3); `agent-run` (AR4); `auto-url` (AT2); `kept` (AT3).

Direct: 14 tests. Prerequisite only: 0.

### G — GitHub reads

**TS:** `src/github/*` (4.5k: `client.ts` runs `gh api`/GraphQL, `api.ts`, `service.ts`, `prDiff.ts`, `prChain.ts`, `prNews.ts` feeding automations' pr-changed, `taskPullRequests.ts`, `viewedFiles.ts`), `src/ipc/handlers/github.ts`, router `pulls*`/`issues*`. Only AS3 touches it (PR drafts, `pr link`), which need no `gh`. The 2 GitHub list tests still in `src/__tests__` wait on a fake `gh` hook (acceptance/README.md).
**Disk:** github_review_drafts; git refs under `refs/ouijit/pr/…`. **Spawns:** `gh`, `git fetch`.

Surface: 34 invoke, 0 send, 1 push, 12 HTTP routes. Tests needing this slice (directly or as prerequisite): **1**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `github:availability` | src/ipc/handlers/github.ts:43 | unjudged |
| invoke | `github:close-pr` | src/ipc/handlers/github.ts:97 | unjudged |
| invoke | `github:comment` | src/ipc/handlers/github.ts:77 | unjudged |
| invoke | `github:create-pr` | src/ipc/handlers/github.ts:85 | unjudged |
| invoke | `github:delete-comment` | src/ipc/handlers/github.ts:81 | unjudged |
| invoke | `github:detect-project-prs` | src/ipc/handlers/github.ts:69 | unjudged |
| invoke | `github:detect-task-pr` | src/ipc/handlers/github.ts:68 | unjudged |
| invoke | `github:discard-draft` | src/ipc/handlers/github.ts:73 | unjudged |
| invoke | `github:drafts` | src/ipc/handlers/github.ts:71 | unjudged |
| invoke | `github:inbox` | src/ipc/handlers/github.ts:44 | unjudged |
| invoke | `github:issue` | src/ipc/handlers/github.ts:63 | unjudged |
| invoke | `github:issues` | src/ipc/handlers/github.ts:61 | unjudged |
| invoke | `github:leave-merge-queue` | src/ipc/handlers/github.ts:98 | unjudged |
| invoke | `github:lens` | src/ipc/handlers/github.ts:88 | unjudged |
| invoke | `github:link-task-issue` | src/ipc/handlers/github.ts:65 | unjudged |
| invoke | `github:merge-pr` | src/ipc/handlers/github.ts:96 | unjudged |
| invoke | `github:pull-request` | src/ipc/handlers/github.ts:46 | unjudged |
| invoke | `github:pull-request-file-diff` | src/ipc/handlers/github.ts:51 | unjudged |
| invoke | `github:pull-request-file-versions` | src/ipc/handlers/github.ts:56 | unjudged |
| invoke | `github:pull-request-files` | src/ipc/handlers/github.ts:48 | unjudged |
| invoke | `github:pull-request-freshness` | src/ipc/handlers/github.ts:47 | unjudged |
| invoke | `github:reply-to-thread` | src/ipc/handlers/github.ts:78 | unjudged |
| invoke | `github:resolve-repo` | src/ipc/handlers/github.ts:60 | unjudged |
| invoke | `github:resolve-thread` | src/ipc/handlers/github.ts:82 | unjudged |
| invoke | `github:run-lens` | src/ipc/handlers/github.ts:89 | unjudged |
| invoke | `github:save-draft` | src/ipc/handlers/github.ts:72 | unjudged |
| invoke | `github:search-issues` | src/ipc/handlers/github.ts:62 | unjudged |
| invoke | `github:search-pull-requests` | src/ipc/handlers/github.ts:45 | unjudged |
| invoke | `github:set-file-viewed` | src/ipc/handlers/github.ts:93 | unjudged |
| invoke | `github:submit-review` | src/ipc/handlers/github.ts:74 | unjudged |
| invoke | `github:task-from-issue` | src/ipc/handlers/github.ts:99 | unjudged |
| invoke | `github:task-from-pr` | src/ipc/handlers/github.ts:100 | unjudged |
| invoke | `github:user-repos` | src/ipc/handlers/github.ts:59 | unjudged |
| invoke | `github:viewed-files` | src/ipc/handlers/github.ts:90 | unjudged |
| push | `github:drafts-changed` | src/api/router.ts:2964 | unjudged |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `pulls` | src/api/router.ts:2373 | unjudged |
| GET | `pulls/:pr` | src/api/router.ts:2389 | unjudged |
| POST | `pulls/:pr/link` | src/api/router.ts:2391 | AS3 |
| GET | `issues` | src/api/router.ts:2407 | unjudged |
| GET | `issues/:issue` | src/api/router.ts:2422 | unjudged |
| POST | `issues/:issue/link` | src/api/router.ts:2431 | unjudged |
| GET | `pulls/:pr/drafts` | src/api/router.ts:2451 | AS3 |
| POST | `pulls/:pr/drafts` | src/api/router.ts:2453 | AS3 |
| DELETE | `pulls/:pr/drafts/:id` | src/api/router.ts:2470 | AS3 |
| GET | `pulls/:pr/lens` | src/api/router.ts:2487 | unjudged |
| PUT | `pulls/:pr/lens` | src/api/router.ts:2500 | unjudged |
| DELETE | `pulls/:pr/lens` | src/api/router.ts:2516 | unjudged |

Direct: 1 tests. Prerequisite only: 0.

### K — Hooks & CLI endpoints

**TS:** `src/hookServer.ts` (`POST /hook` :74-150: bearer token, action `status` → `agent-hook-status` :48 only for a live pty and its own token; wrapper install `installWrapper` :1254 writes `$HOME/.config/Ouijit/{bin/ouijit-hook,bin/claude,bin/codex,bin/pi,bin/opencode,bin/ouijit (copy of resources/bin/ouijit),bin/nono?}`, pi extension, opencode plugin, CLI reference files, shell integration; `CLI_REFERENCE` text :257 is also the agents' preamble), `src/cliPanels.ts` (window round-trips: push `cli:{panel,tag,terminal,ask}-op` with `requestId`, answer `cli-*s:respond`, "window is not available" when no client, timeout ~4 s), `src/decisions.ts` + `src/ask*.ts` (asks: pending → decide → `cli:ask-op` → `cli-asks:ended`, declined when the asker's pty dies), `src/hookRunner.ts` + hooks/scripts repos, `src/sandbox/*` (custom launcher config in global settings, nono profile refcount under `$HOME`, `commandWrap.ts` for `/api/sandbox/wrap|release` and `terminal-sandbox` :44/:50), `src/diffNotesService.ts`, `src/ipc/handlers/{hooks,scripts,sandbox,settings,decisions,plan,diffPanel}.ts` (`plan:*` = markdown panel file watch), `src/theme/*`, `src/lens/config.ts`, `src/worktreeSettings.ts`, `src/chat/preferences.ts` (chat-settings, chat-hooks, task-opening), router settings/panels/terminals-window/tags/ask/diff routes and the post-route pushes `cli-change` :2940, `cli:theme-changed` :2950, `cli:chat-settings-changed` :2954, `lens:list-changed` :2956. The largest HTTP surface (50 routes).
**Disk:** `$HOME/.config/Ouijit/**` (wrappers, CLI copy, reference), sandbox profiles under `$HOME`, settings in DB. **Spawns:** hook commands (through sandbox), `sh` for asks only via the window; the `ouijit sandbox` launcher is run by the CLI, not the server.

Surface: 33 invoke, 0 send, 12 push, 50 HTTP routes. Tests needing this slice (directly or as prerequisite): **48**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `cli-asks:ended` | src/ipc/handlers/decisions.ts:9 | CA1 WA1 |
| invoke | `cli-asks:respond` | src/cliPanels.ts:62 | CA1 WA1 WP1 WP3 |
| invoke | `cli-panels:respond` | src/cliPanels.ts:59 | RT4 WP1 WP2 WP3 WT2 |
| invoke | `cli-tags:respond` | src/cliPanels.ts:60 | WG1 |
| invoke | `cli-terminals:respond` | src/cliPanels.ts:61 | AS3 CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FO4 FR1 SM1 WP3 WT1 |
| invoke | `decisions:decide` | src/ipc/handlers/decisions.ts:8 | CA1 WA1 WP1 WP3 |
| invoke | `decisions:list` | src/ipc/handlers/decisions.ts:7 | CA1 WA1 WP1 WP2 WP3 |
| invoke | `diff-folds:list` | src/ipc/handlers/diffPanel.ts:12 | unjudged |
| invoke | `diff-folds:set` | src/ipc/handlers/diffPanel.ts:13 | unjudged |
| invoke | `diff-notes:clear` | src/ipc/handlers/diffPanel.ts:11 | unjudged |
| invoke | `diff-notes:discard` | src/ipc/handlers/diffPanel.ts:10 | unjudged |
| invoke | `diff-notes:list` | src/ipc/handlers/diffPanel.ts:8 | unjudged |
| invoke | `diff-notes:save` | src/ipc/handlers/diffPanel.ts:9 | AS2 |
| invoke | `hooks:delete` | src/ipc/handlers/hooks.ts:8 | unjudged |
| invoke | `hooks:get` | src/ipc/handlers/hooks.ts:6 | unjudged |
| invoke | `hooks:get-status` | src/ipc/handlers/hooks.ts:9 | unjudged |
| invoke | `hooks:save` | src/ipc/handlers/hooks.ts:7 | unjudged |
| invoke | `plan:check-files-exist` | src/ipc/handlers/plan.ts:93 | unjudged |
| invoke | `plan:list-files` | src/ipc/handlers/plan.ts:120 | unjudged |
| invoke | `plan:read` | src/ipc/handlers/plan.ts:33 | unjudged |
| invoke | `plan:read-image` | src/ipc/handlers/plan.ts:43 | SF2 |
| invoke | `plan:unwatch` | src/ipc/handlers/plan.ts:86 | unjudged |
| invoke | `plan:watch` | src/ipc/handlers/plan.ts:67 | SF2 |
| invoke | `sandbox:custom-config` | src/ipc/handlers/sandbox.ts:20 | unjudged |
| invoke | `sandbox:nono-profile` | src/ipc/handlers/sandbox.ts:17 | CA2 |
| invoke | `sandbox:reset-nono-profile` | src/ipc/handlers/sandbox.ts:19 | unjudged |
| invoke | `sandbox:set-custom-config` | src/ipc/handlers/sandbox.ts:21 | LG1 TT5 WP1 WP2 WP3 |
| invoke | `sandbox:set-nono-profile` | src/ipc/handlers/sandbox.ts:18 | unjudged |
| invoke | `sandbox:status` | src/ipc/handlers/sandbox.ts:13 | unjudged |
| invoke | `scripts:delete` | src/ipc/handlers/scripts.ts:7 | unjudged |
| invoke | `scripts:get-all` | src/ipc/handlers/scripts.ts:5 | unjudged |
| invoke | `scripts:reorder` | src/ipc/handlers/scripts.ts:8 | unjudged |
| invoke | `scripts:save` | src/ipc/handlers/scripts.ts:6 | WP1 WP2 WP3 |
| push | `agent-hook-status` | src/hookServer.ts:48 | TA1 TA2 TA3 |
| push | `cli-change` | src/api/router.ts:2940 | ST1 ST2 ST5 TM1 TM3 |
| push | `cli:ask-op` | src/cliPanels.ts:114 | CA1 WA1 WP1 WP3 |
| push | `cli:chat-settings-changed` | src/api/router.ts:2954 | ST6 |
| push | `cli:panel-op` | src/cliPanels.ts:98 | RT4 WP1 WP2 WP3 WT2 |
| push | `cli:tag-op` | src/cliPanels.ts:121 | WG1 |
| push | `cli:terminal-op` | src/cliPanels.ts:106 | AS1 AS3 CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FO4 FF1 FR1 SM1 WP3 WT1 |
| push | `cli:theme-changed` | src/api/router.ts:2950 | RT3 |
| push | `decisions:changed` | src/ipc/handlers/decisions.ts:6 | WA1 |
| push | `lens:list-changed` | src/api/router.ts:2956, src/ipc/handlers/diffPanel.ts:23, src/ipc/handlers/diffPanel.ts:28 | ST3 |
| push | `plan:content-changed` | src/ipc/handlers/plan.ts:55, src/ipc/handlers/plan.ts:75 | SF2 |
| push | `terminal-sandbox` | src/sandbox/commandWrap.ts:44, src/sandbox/commandWrap.ts:50 | SC1 |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `hooks` | src/api/router.ts:1333 | RT1 SC1 TM3 |
| PUT | `hooks/:type` | src/api/router.ts:1343 | RT1 CA3 TM3 |
| DELETE | `hooks/:type` | src/api/router.ts:1358 | CA3 TM3 |
| GET | `task-opening` | src/api/router.ts:1371 | ST1 ST2 ST4 |
| PUT | `task-opening` | src/api/router.ts:1373 | ST1 ST4 AC1 |
| GET | `chat-hooks` | src/api/router.ts:1401 | ST2 |
| PUT | `chat-hooks/:type` | src/api/router.ts:1406 | ST2 ST4 |
| DELETE | `chat-hooks/:type` | src/api/router.ts:1440 | ST2 |
| GET | `worktree-settings` | src/api/router.ts:1458 | ST1 MM10 |
| PUT | `worktree-settings` | src/api/router.ts:1464 | ST1 ST4 |
| GET | `project-lenses` | src/api/router.ts:1493 | ST3 |
| GET | `lens-agent` | src/api/router.ts:1495 | ST3 |
| PUT | `lens-agent` | src/api/router.ts:1497 | ST3 |
| POST | `project-lenses` | src/api/router.ts:1515 | ST3 ST4 |
| PUT | `project-lenses/:lens` | src/api/router.ts:1527 | ST3 |
| DELETE | `project-lenses/:lens` | src/api/router.ts:1544 | ST3 |
| POST | `sandbox/wrap` | src/api/router.ts:1556 | SC1 |
| POST | `sandbox/release` | src/api/router.ts:1571 | SC1 |
| GET | `sandbox-settings` | src/api/router.ts:1578 | RT1 ST5 |
| PUT | `sandbox-settings` | src/api/router.ts:1583 | AS1 AS2 AS3 RT1 RT2 SC1 ST1 ST4 ST5 ST6 |
| POST | `terminals` | src/api/router.ts:1628 | WT1 |
| DELETE | `terminals/:ptyId` | src/api/router.ts:1648 | WT1 |
| GET | `terminals/:ptyId/screen` | src/api/router.ts:1658 | AS3 RT1 WP3 WT1 |
| POST | `terminals/:ptyId/paste` | src/api/router.ts:1674 | RT1 WP3 WT1 |
| POST | `terminals/:ptyId/diff` | src/api/router.ts:1686 | WP1 WT2 |
| DELETE | `terminals/:ptyId/diff` | src/api/router.ts:1687 | WP1 WT2 |
| POST | `ask/run` | src/api/router.ts:1692 | AS3 CA1 WA1 |
| GET | `ask/:id` | src/api/router.ts:1693 | WA1 |
| GET | `diff-notes` | src/api/router.ts:1696 | AS2 |
| GET | `tasks/:number/diff-notes` | src/api/router.ts:1707 | AS2 |
| GET | `tags` | src/api/router.ts:1717 | RT1 WG1 |
| GET | `terminals/:ptyId/tags` | src/api/router.ts:1719 | RT1 WG1 |
| POST | `terminals/:ptyId/tags` | src/api/router.ts:1727 | WG1 |
| DELETE | `terminals/:ptyId/tags/:tag` | src/api/router.ts:1739 | WG1 |
| DELETE | `terminals/:ptyId/tags` | src/api/router.ts:1747 | WG1 |
| GET | `chat-settings` | src/api/router.ts:1923 | ST1 ST6 |
| PUT | `chat-settings` | src/api/router.ts:1925 | ST1 ST6 |
| GET | `scripts` | src/api/router.ts:2271 | RT1 TM1 |
| PUT | `scripts/:id` | src/api/router.ts:2275 | RT1 CA3 TM1 |
| DELETE | `scripts/:id` | src/api/router.ts:2286 | CA3 |
| GET | `themes` | src/api/router.ts:2302 | RT3 |
| PUT | `themes/preference` | src/api/router.ts:2311 | RT3 |
| PUT | `themes/custom/:id` | src/api/router.ts:2331 | RT3 |
| DELETE | `themes/custom/:id` | src/api/router.ts:2351 | RT3 |
| GET | `panels/:ptyId` | src/api/router.ts:2596 | RT4 WT2 |
| POST | `panels/:ptyId/focus` | src/api/router.ts:2599 | RT1 WP1 WT2 |
| POST | `panels/:ptyId/hide` | src/api/router.ts:2610 | WP1 WT2 |
| POST | `panels/:ptyId/close` | src/api/router.ts:2612 | WT2 |
| GET | `panels/:ptyId/:id/screen` | src/api/router.ts:2623 | WP3 |
| POST | `panels/:ptyId/:kind` | src/api/router.ts:2641 | RT4 CA3 WP1 WP2 WP3 WT2 |

Duties beyond channels and routes: `/hook` (AS1 TA1 TA2 TA3 TT6); `window` (AS1 AS2 AS3 RT4 CQ1 CS1 CS2 CS3 FO1 FO2 FO3 FO4 FF1 FR1 SM1 WA1 WP1 WP2 WP3 WG1 WT1 WT2); `launcher` (AS1 AS2 AS3 RT1 SC1 LG1 TT5 WP1 WP2 WP3); `installed-cli` (FR1 LW1 TT1); `wrappers` (TA2 TA3).

Direct: 48 tests. Prerequisite only: 0.

### M — Machines

**TS:** `src/ouid/machines.ts` (1,689: ssh via `OUIJIT_SSH` :383-386, ssh config resolution :208-293, probe :397-512 with `-o ControlMaster=no -o BatchMode=yes …`, glibc ≥2.34 :824-828, consent + install tar.gz of the server's own payload `payloadBeside()` :133-159 / :598-659 into `~/.ouijit/ouid`, dial `ouid --bridge` over ssh :856-860 and speak the socket protocol on its stdio, pin `hello.id`, re-push remote pushes with `ssh://host` paths, route calls by `ssh://` path or learned id :1500-1689, remove/uninstall :1343-1402 whose pkill pattern hard-codes `[o]uid.cjs` :1384), `src/ouid/node.ts` (remote userData `~/.ouijit/data`, `--bridge` start :60-98), `src/ouid/main.ts:349-377` (`--bridge`), `src/ouid/hostSetup.ts` (`ouid:linger`, `ouid:start-at-boot` LaunchAgent/systemd unit), `src/ouid/installs.ts` (version/runtime/generation stamps), `src/ouid/linearRelay.ts` (Linear key stays local; remote asks via `linear:relay`), `src/sshAgent.ts` (`ouid:agent-socket`, stable `agent.sock` symlink), router `machines*`.
**Disk:** global setting `machines` (incl. projects cache), `userData/ouid/ssh-<sha12>` control sockets, remote `~/.ouijit/{ouid,ouid.next,data}`. **Spawns:** `$OUIJIT_SSH`/`ssh` (probe, `tar | ssh` install, bridge, uninstall), `tar`; on the remote, the server under test itself. MC1-6 skip without `MACHINE_CONTAINERS` (Linux docker) and cannot run on Apple silicon.

Surface: 19 invoke, 0 send, 2 push, 7 HTTP routes. Tests needing this slice (directly or as prerequisite): **18**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `linear:relay-answer` | src/ipc/handlers/ouid.ts:66 | unjudged |
| invoke | `machines:add` | src/ipc/handlers/ouid.ts:73 | MC1 MC2 MC3 MC4 MC5 MC6 MM3 |
| invoke | `machines:cancel-add` | src/ipc/handlers/ouid.ts:79 | MC3 MC4 MM3 |
| invoke | `machines:cancel-update` | src/ipc/handlers/ouid.ts:82 | unjudged |
| invoke | `machines:connect` | src/ipc/handlers/ouid.ts:76 | MC4 MM1 MM5 |
| invoke | `machines:install` | src/ipc/handlers/ouid.ts:74 | MC1 MC2 MC5 MC6 MM1 MM2 MM3 MM5 MM9 |
| invoke | `machines:list` | src/ipc/handlers/ouid.ts:70 | MC1 MC2 MC3 MC4 MC5 MC6 MM1 MM2 MM3 MM5 MM6 MM7 MM9 MM11 |
| invoke | `machines:login-command` | src/ipc/handlers/ouid.ts:77 | MM3 |
| invoke | `machines:refresh-agents` | src/ipc/handlers/ouid.ts:71 | MM9 |
| invoke | `machines:remove` | src/ipc/handlers/ouid.ts:80 | MC1 MC2 MC6 MM3 |
| invoke | `machines:retry-sandbox` | src/ipc/handlers/ouid.ts:83 | unjudged |
| invoke | `machines:set-enabled` | src/ipc/handlers/ouid.ts:72 | MC1 MC2 MC4 MC6 MM1 MM2 MM3 MM5 MM9 |
| invoke | `machines:set-option` | src/ipc/handlers/ouid.ts:78 | MC2 MM1 MM2 MM9 |
| invoke | `machines:ssh-hosts` | src/ipc/handlers/ouid.ts:81 | MM1 |
| invoke | `machines:trust` | src/ipc/handlers/ouid.ts:75 | MM1 |
| invoke | `ouid:agent-socket` | src/ipc/handlers/ouid.ts:87 | unjudged |
| invoke | `ouid:linger` | src/ipc/handlers/ouid.ts:85 | unjudged |
| invoke | `ouid:roots` | src/ipc/handlers/ouid.ts:51 | unjudged |
| invoke | `ouid:start-at-boot` | src/ipc/handlers/ouid.ts:86 | unjudged |
| push | `linear:relay` | src/ouid/linearRelay.ts:39 | unjudged |
| push | `machines:changed` | src/ouid/machines.ts:1211 | unjudged |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `machines` | src/api/router.ts:1984 | RT1 MM4 MM10 |
| GET | `machines/ssh-hosts` | src/api/router.ts:1985 | MM4 |
| POST | `machines` | src/api/router.ts:1987 | RT1 MM4 |
| POST | `machines/:name/:action` | src/api/router.ts:2005 | RT1 MM4 |
| GET | `machines/:name/login-command` | src/api/router.ts:2018 | MM4 |
| PATCH | `machines/:name` | src/api/router.ts:2023 | RT1 MM4 |
| DELETE | `machines/:name` | src/api/router.ts:2044 | RT1 MM4 |

Duties beyond channels and routes: `linux` (MC1 MC2 MC3 MC4 MC5 MC6); `skip` (MC1 MC2 MC3 MC4 MC5 MC6); `ssh` (MM1 MM2 MM3 MM4 MM5 MM6 MM7 MM8 MM9 MM10 MM11); `remote-self` (MM1 MM2 MM3 MM4 MM5 MM6 MM7 MM8 MM9 MM10 MM11).

Direct: 18 tests. Prerequisite only: 0.

### X — Fits none: Linear, lens runs, analysis, capture

No acceptance test depends on these except MM1's `linear:connection` (relay check). **TS:** `src/linear/*` + `src/ipc/handlers/linear.ts` (Linear API over HTTPS, key in Keychain/DB, `OUIJIT_LINEAR_API_URL` override), `src/lens/*` + `diff-lens:*` (agent one-shot lens runs), `src/analysis/*` (`analysis:*`), `src/capture/*` (screenshot pipeline, `OUIJIT_CAPTURE_MODE`, `POST /api/capture/*` router.ts:2775-2791, `capture:shot` src/cliPanels.ts:63). App-only pushes declared in the contract but never sent by ouid: `ouid:reconnected`, `ouid:failed`, `sessions:confirm-stop-all`, `sessions:focus`, `open-settings`, `fullscreen-change`, `update-available`, `update-status`, `whats-new`, `show-about` (Electron side).

Surface: 28 invoke, 0 send, 4 push, 6 HTTP routes. Tests needing this slice (directly or as prerequisite): **1**.

| kind | channel | TS | tests |
|---|---|---|---|
| invoke | `analysis:diff-signals` | src/ipc/handlers/analysis.ts:6 | unjudged |
| invoke | `analysis:overview` | src/ipc/handlers/analysis.ts:7 | unjudged |
| invoke | `analysis:refresh` | src/ipc/handlers/analysis.ts:5 | unjudged |
| invoke | `capture:shot` | src/cliPanels.ts:63 | unjudged |
| invoke | `diff-lens:get` | src/ipc/handlers/diffPanel.ts:15 | unjudged |
| invoke | `diff-lens:run` | src/ipc/handlers/diffPanel.ts:16 | unjudged |
| invoke | `lens:agent` | src/ipc/handlers/diffPanel.ts:31 | unjudged |
| invoke | `lens:delete` | src/ipc/handlers/diffPanel.ts:26 | unjudged |
| invoke | `lens:list` | src/ipc/handlers/diffPanel.ts:20 | unjudged |
| invoke | `lens:save` | src/ipc/handlers/diffPanel.ts:21 | unjudged |
| invoke | `lens:set-agent` | src/ipc/handlers/diffPanel.ts:32 | unjudged |
| invoke | `linear:adopt-key` | src/ipc/handlers/ouid.ts:69 | unjudged |
| invoke | `linear:availability` | src/ipc/handlers/linear.ts:28 | unjudged |
| invoke | `linear:comment` | src/ipc/handlers/linear.ts:36 | unjudged |
| invoke | `linear:connection` | src/ipc/handlers/linear.ts:26 | MM1 |
| invoke | `linear:discard-draft` | src/ipc/handlers/linear.ts:40 | unjudged |
| invoke | `linear:drafts` | src/ipc/handlers/linear.ts:39 | unjudged |
| invoke | `linear:issue` | src/ipc/handlers/linear.ts:34 | unjudged |
| invoke | `linear:issue-page` | src/ipc/handlers/linear.ts:32 | unjudged |
| invoke | `linear:issues` | src/ipc/handlers/linear.ts:31 | unjudged |
| invoke | `linear:legacy-keys` | src/ipc/handlers/ouid.ts:68 | unjudged |
| invoke | `linear:link-task` | src/ipc/handlers/linear.ts:43 | unjudged |
| invoke | `linear:move-issue` | src/ipc/handlers/linear.ts:37 | unjudged |
| invoke | `linear:search` | src/ipc/handlers/linear.ts:33 | unjudged |
| invoke | `linear:send-draft` | src/ipc/handlers/linear.ts:41 | unjudged |
| invoke | `linear:set-credential` | src/ipc/handlers/linear.ts:27 | unjudged |
| invoke | `linear:set-scope` | src/ipc/handlers/linear.ts:29 | unjudged |
| invoke | `linear:task-from-issue` | src/ipc/handlers/linear.ts:46 | unjudged |
| push | `capture:navigate` | src/capture/captureRoutes.ts:60, src/capture/captureRoutes.ts:86 | unjudged |
| push | `capture:shoot` | src/cliPanels.ts:128 | unjudged |
| push | `lens:changed` | src/ipc/register.ts:64 | unjudged |
| push | `linear:drafts-changed` | src/api/router.ts:2976 | unjudged |

| method | route (`/api/…`) | TS | tests |
|---|---|---|---|
| GET | `linear/issues` | src/api/router.ts:2528 | unjudged |
| GET | `linear/issues/:id` | src/api/router.ts:2530 | unjudged |
| POST | `linear/issues/:id/link` | src/api/router.ts:2532 | unjudged |
| GET | `linear/issues/:id/drafts` | src/api/router.ts:2549 | unjudged |
| POST | `linear/issues/:id/drafts` | src/api/router.ts:2560 | unjudged |
| DELETE | `linear/issues/:id/drafts/:draftId` | src/api/router.ts:2578 | unjudged |

Direct: 1 tests. Prerequisite only: 0.

## 3. Dependency order

Every test except K1 needs **P** (hello, `e2e:api`, token auth, `ouid:shutdown`) and **D** (the database opens and `settings:set-global` works); 79 also need **B** (`add-project` alone puts a test there; `task create` and `GET /api/projects/current` put most CLI tests there). So the first milestone is P + D + B's projects and task create/list/get/start + `GET /api/projects/current`; then **H** (`pty:spawn` + holder) and **K**'s window round-trip (`cli-*:respond` / `cli:*-op`) and settings, which together unlock the largest block (BDHKP, 15 tests); **C** with the ACP driver unlocks the chat tests; the Claude-replay tests (CB1, CA*, CR1, CE1, MM5-8) additionally need the Node helper of §4. MC1-6 (6) skip without `MACHINE_CONTAINERS` and are Linux-only, so the reachable ceiling on Apple silicon is 101; MM1-11 share one ouid and run in order, so an early failure there cascades.

| slice | tests needing it | tests needing only it plus P, D |
|---|---|---|
| P Protocol & socket core | 106 | 1 |
| H Terminals & holders | 44 | 1 |
| D Database & migrations | 106 | 1 |
| B Tasks & board | 79 | 8 |
| C Chats & delivery | 39 | 1 |
| F Follows | 13 | 0 |
| A Automations | 14 | 8 |
| G GitHub reads | 1 | 0 |
| K Hooks & CLI endpoints | 48 | 5 |
| M Machines | 18 | 5 |
| X Fits none: Linear, lens runs, analysis, capture | 1 | 0 |

**Greedy order** (each step adds the slice that completes the most further tests; ties go to the slice more tests touch). Cumulative tests whose every slice is done:

| step | add | cumulative passable |
|---|---|---|
| 1 | P Protocol & socket core | 1 |
| 2 | D Database & migrations | 2 |
| 3 | B Tasks & board | 10 |
| 4 | A Automations | 21 |
| 5 | C Chats & delivery | 30 |
| 6 | K Hooks & CLI endpoints | 47 |
| 7 | H Terminals & holders | 80 |
| 8 | M Machines | 92 |
| 9 | F Follows | 105 |
| 10 | G GitHub reads | 106 |
| 11 | X Fits none: Linear, lens runs, analysis, capture | 107 |

**Minimal slice set per test**, grouped (P and D are in every set but K1's):

| slices | n | tests |
|---|---|---|
| DP | 1 | SS2 |
| BDP | 8 | AS4 LS4 SS1 TM2 WI1 WI2 WI3 WI4 |
| ADP | 8 | AC2 AR1 AR4 AR5 AR6 AR7 AT2 AT3 |
| DKP | 5 | RT3 ST2 ST3 ST5 SF2 |
| DMP | 5 | MC3 MC4 MC6 MM3 MM4 |
| DHP | 1 | LS5 |
| CDP | 1 | SF1 |
| BCDP | 8 | CC1 CA4 CA6 CE1 LS1 LS2 LS3 SS4 |
| BDHP | 7 | AS5 LG2 SS3 TE1 TT2 TT3 TT4 |
| ABDP | 3 | AR2 AR3 AT1 |
| DHKP | 2 | RT4 ST4 |
| CDKP | 2 | ST6 CA3 |
| BDKP | 2 | TM1 TM3 |
| DHMP | 1 | MC5 |
| BDMP | 1 | MM11 |
| BDHKP | 15 | AS1 AS2 RT2 SC1 ST1 TA1 TA2 TA3 TT1 TT5 WA1 WP1 WP2 WG1 WT2 |
| BCDKP | 7 | CA2 CQ1 CS1 CS2 CS3 FO3 SM1 |
| BDHMP | 4 | MC1 MC2 MM2 MM9 |
| BCDHP | 3 | CB1 CR1 TT7 |
| ABDKP | 1 | AC1 |
| BCDFP | 1 | CA5 |
| CDFMP | 1 | MM6 |
| BCDHKP | 5 | LG1 LW1 TT6 WP3 WT1 |
| BCDFKP | 4 | FO1 FO2 FO4 FR1 |
| BCDFMP | 3 | MM5 MM7 MM8 |
| BDHKMP | 1 | RT1 |
| (none) | 1 | K1 |
| BCDFHP | 1 | LW2 |
| BDHMPX | 1 | MM1 |
| BCDGHKP | 1 | AS3 |
| BCDFHKP | 1 | CA1 |
| ABCDFKP | 1 | FF1 |
| ABDFHKMP | 1 | MM10 |

## 4. What in chats needs Node, and what is plain protocol

### Plain protocol (no Node needed)

Every driver implements `AgentDriver` / `DriverSession` / `DriverSink` (`src/agents/driver.ts`), and every agent process is spawned by the server through `spawnAgent` (`src/chat/sessionLaunch.ts:277`: host env + `ouijitSessionEnv(id, token)` + sandbox launch).

| agent | process | wire | TS |
|---|---|---|---|
| ACP (`agent:'acp'`, the suite's fake agent) | `chat:acpCommand` split into argv, spawned with no args | newline-delimited JSON-RPC 2.0 on stdio (`initialize`, `session/new`, `session/load` if `loadSession`, `session/prompt`, `session/cancel` notification, `session/set_mode`, `session/set_model`; agent → client `session/update`, `session/request_permission`) | `src/agents/drivers/acp.ts` (599), `src/agents/jsonRpc.ts` |
| codex | `codex app-server`; one-shot `codex exec --ephemeral --skip-git-repo-check -s read-only <prompt>` | JSON-RPC on stdio | `codex.ts` :684, `codexMcp.ts` |
| pi | `pi --mode rpc`; one-shot `pi -p --no-session --no-tools <prompt>` | JSON lines on stdio; reads/writes pi's session files | `pi.ts` :691, `piMcp.ts`, `src/agents/piApprovals.ts` |
| opencode | `opencode serve --stdio --port <p> --hostname 127.0.0.1`; one-shot `opencode run <prompt>` | HTTP requests + SSE `GET /api/event` to that port | `opencode.ts` :711, `opencodeMcp.ts` |

What the fake ACP agent requires of any server (from `acceptance/harness/fakeAcp.ts`): spawn `chat:acpCommand`; env `OUIJIT_SESSION_ID` = chat id, `OUIJIT_API_TOKEN` = a live host token, `OUIJIT_API_URL`, `PATH` starting with `$HOME/.config/Ouijit/bin` (where the server installed `ouijit`); first prompt of each process carries the `<ouijit-cli-reference>` preamble; no `loadSession`, so every resume is `session/new`; `session/cancel` must be sent on interrupt; a chat is resumed after a restart by spawning a fresh process.

### Needs Node: the Claude driver

`src/agents/drivers/claude/{session,stream,mcp,history,transcript,index}.ts` (~1.9k lines) import `@anthropic-ai/claude-agent-sdk`:

| SDK use | where |
|---|---|
| `query({prompt: AsyncIterable<SDKUserMessage>, options})` with `cwd`, `pathToClaudeCodeExecutable`, `spawnClaudeCodeProcess`, `settingSources`, `settings.disabledMcpjsonServers`, `systemPrompt {preset:'claude_code', append}`, `includePartialMessages`, `extraArgs {'thinking-display':'summarized'}`, `enableFileCheckpointing`, `allowDangerouslySkipPermissions`, `canUseTool`, `effort`, `permissionMode`, `resume`, `forkSession` | `session.ts:204-240` |
| `Query` methods: `interrupt`, `setModel`, `setPermissionMode`, `rewindFiles`, `stopTask`, `supportedCommands`, `supportedModels`, `mcpServerStatus`, `setMcpServers`, MCP sign-in | `session.ts:246,365-403`, `mcp.ts:88-162` |
| `resolveSettings`, `filterEscalatingDefaultMode` (default permission mode) | `session.ts:196` |
| `getSessionMessages(sessionId, {dir, includeSystemMessages})` (history import) | `history.ts:14` |
| `SDKMessage` stream → nodes (types only) | `stream.ts` |

`spawnClaudeCodeProcess` (`session.ts:211`) hands the SDK's spawn request (command, args, env, cwd) to `context.spawn`, i.e. the server's `spawnAgent` with sandbox wrapping. The SDK then writes Claude Code stream-json control/user lines to that process's stdin and reads its stdout.

### Recorded Claude (`OUIJIT_E2E_CHAT`)

`src/ouid/main.ts:215-219` → `useRecordedAgents` (`src/chat/e2eAgent.ts:23-33`): loads `<name>.json`, `<name>.2.json`, … (one per agent process, in spawn order; format `src/chat/cassetteFormat.ts`: `{agent:'claude', version, entries:[{dir:'in'|'out', line, t?}], exit?}`), puts a stub `claude` that only prints the recorded version first on PATH (the driver's probe), sets `CLAUDE_CONFIG_DIR` to a temp dir, and replaces the host's `spawnProcess` with `replayingSpawn` (`src/chat/cassette.ts:263-420`). No `claude` process runs: the SDK talks to fake streams. Each recorded "out" line is released when the client has written enough lines and answered the request it follows; matching is loose (`signature()` :218), ids are remapped, gaps are paced up to 1.5 s, a spawn past the last cassette throws (CA4 depends on that). `OUIJIT_E2E_STUB_AGENTS=1` makes the server keep its launch PATH instead of the login shell's (`src/userEnv.ts:156-163`). Tests: CB1, CA1-6, CR1, CE1, MM5-8 (MM via `OUIJIT_E2E_CHAT=claude-owned` locally and `FAKE_REMOTE_CHAT=claude` on the remote).

### The boundary, exactly

The narrowest cut is at the `AgentDriver` interface, with process spawning kept in the server:

**Server → helper** (per Claude chat): `start(DriverContext)` minus `spawn`/`sink` — `{cwd, projectPath, sessionId, resume:{agentSessionId, fork}|null, mode?, instructions, preferences}` plus the claude binary path; then `prompt(UserInput{id,text,attachments})`, `send(input, 'steer'|'queue')`, `interrupt()`, `setModel`, `setEffort`, `setMode`, `rewind(userMessageId)`, `compact(instructions?)`, `stopBackground(taskId)`, `backgroundOutput(taskId)`, `clear()`, `close()`, `mcp.{refresh,add,remove,approve,signIn}`; `probe()`; answers to `ask` (a `ChatAnswer` for a request id); and, for each spawn the helper asked for, the spawned process's stdout/stderr bytes and its exit (code, signal).

**Helper → server**: `DriverSink` events — `node(ChatNode)`, `append(id, field, delta)`, `remove(ids)`, `read(userMessageId)`, `session(Partial<ChatSessionInfo>)`, `ask(request) → awaits ChatAnswer`, `history(nodes)`, `reset()`, `log(message, data)`, `relaunch()`; the `DriverSession.capabilities`; and `spawn({command, args, env, cwd})` requests, then stdin bytes and kill(signal) for each. Results/errors for each call.

With spawn on the server side, the sandbox launcher, the session token env and `refuseRealAgentInTests` stay in the server, and recorded replay can be served at that same spawn seam (the server answers the helper's spawn with a cassette-fed stream instead of a process), so `OUIJIT_E2E_CHAT` need not cross. If replay stays in the helper instead, `OUIJIT_E2E_CHAT`, `OUIJIT_E2E_CHAT_RECORD` and `OUIJIT_E2E_STUB_AGENTS` must be passed to it, along with the stub-`claude` PATH and `CLAUDE_CONFIG_DIR`. `getSessionMessages` reads Claude's own JSONL transcripts under `~/.claude/projects` and `resolveSettings` reads Claude settings files: both are helper-side unless reimplemented.

Also Node-coupled today, outside chats: the remote-machine payload (`ouid.cjs`, `node_modules/{better-sqlite3,koffi,…}`, `bin/ouijit.blob`, optional `node/bin/node` — `src/ouid/machines.ts:133-159, 598-659`), the CLI itself (`resources/bin/ouijit`, a Node SEA blob, which the server only copies into `$HOME/.config/Ouijit/bin`), and the fake agents/cassette replayer in the suite (run by the test, not the server).
