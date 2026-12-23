# ouid acceptance suite

Tests that check ouid only from outside: a spawned server, its socket protocol,
its HTTP API and the `ouijit` CLI. Nothing here imports `src/`, and
`contract.test.ts` fails if anything does, so the suite runs unchanged against
any implementation of the server.

```sh
npx vitest run --project acceptance
OUID_BIN=/path/to/ouid OUIJIT_CLI=/path/to/ouijit npx vitest run --project acceptance
```

With neither set, this checkout's ouid, holder and CLI are built first. A path
ending in `.js` or `.cjs` runs with Node; anything else is executed.

Beyond the routes and channels the app uses, the suite depends on what ouid
serves under `OUIJIT_E2E=1`: `e2e:api`, `e2e:token-for` and `ouid:shutdown`, and
`OUIJIT_E2E_CHAT` for recorded Claude conversations.

## Still in `src/__tests__`, waiting on a test hook

These 14 tests reach ouid through its internals because nothing outside can
yet set up what they need. ouid gets no test-only hooks on the beta branches.
Each moves here once the hook named for it exists. All paths are under
`src/__tests__/integration/`.

| Test                                                                                | Hook it needs                                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `githubListReads`: pr list says when it stopped short…                              | a fake `gh` ouid will run                                           |
| `githubListReads`: issue list pages by state…                                       | a fake `gh` ouid will run                                           |
| `cliAgentSurface`: trashing a task keeps its branch…                                | none now: every world has a Trash of its own                        |
| `automations/automationCli`: created, read, edited, … and deleted from the CLI      | none now: every world has a Trash of its own                        |
| `automations/triggers`: a schedule runs once for what came due while it was away…   | a clock the test sets                                               |
| `automations/runs`: a run the machine sleeps through…                               | a clock and power events the test sends                             |
| `automations/runs`: a run with a command alone runs with no agent… (its time limit) | a clock the test sets                                               |
| `automations/runs`: a run on `<agent>` (codex, pi, opencode)                        | recorded conversations for agents other than Claude                 |
| `automations/runs`: a run whose agent asks                                          | recorded conversations for agents other than Claude                 |
| `automations/runs`: a long history reads a page at a time…                          | runs started in the same millisecond, and a `before` for deliveries |
| `automations/runs`: a run that fails counts toward Degraded…                        | a run recorded by an older build                                    |
| `chat/chatFollowing`: following (a chat with no task is named by its first message) | a recorded title one-shot                                           |
| `chat/orchestration`: the Overview is kept current while watched…                   | a recorded title one-shot                                           |
| `chat/chatAuthority`: a sandboxed task agent at Whole board…                        | `e2e:token-for` taking a sandbox                                    |

A few other tests stay there for reasons outside ouid:

- `chat/chatOpen`'s model refusal needs a fake agent that advertises models.
- `chat/reportsBack`'s "older such follows go" and `ouid/goingBack`'s
  database copy need data written by an older release.
- `chat/chatAuthority`, `chat/chatOpen`, `chat/reportsBack`,
  `chat/chatFollowing` and `chat/orchestration` remain whole files, so they
  overlap the tests here until the cases above move.
