# Ouijit

## Comments

The default is none. Prefer code that needs none: a better name, a smaller
function, or a clearer structure explains itself and cannot fall out of date.
If a comment's value would disappear by fixing the code, fix the code.

A comment has to earn its place against a standing cost — it dates, it gets
skimmed, and every weak one makes the next reader trust the strong ones less.
So the test is not "is this true and on topic". It is "would a competent reader
get this wrong without it, and would that cost them something". Anything a
reader works out in the seconds it takes to read the code below it is not worth
writing down. A comment longer than the code it sits above is almost never the
right call. In doubt, write nothing.

The categories below are necessary, not sufficient — fitting one is what makes
a comment eligible, not what makes it worth writing:

- A constraint from outside — git, GitHub's API, the DOM, SQLite, an agent
  CLI's flags. ("git's ref store is a filesystem, so a ref at
  `refs/ouijit/pr/12` blocks one at `refs/ouijit/pr/12/base`.")
- An invariant that spans more than one place, and what breaks without it.
- Why the obvious approach is not the one taken — only when a reader would
  otherwise change the code to it.
- What is not visible from here: which process it runs in, what a caller has to
  guarantee, what has to change alongside it.

Not that:

- Development history — what broke, what an earlier version did, what was
  tried. It dates immediately and belongs in the pull request.
- Taste — "reads better", "the noisiest thing on the page". Nothing to act on.
- The alternative you rejected, named to justify the code against it — "per
  spawn, not process.env", "a map rather than an array". Nobody was going to
  write the other one. It belongs in the commit message.
- Reasoning that fits any code — DRY, "single source of truth", "so the two
  cannot disagree". True of anything written once, so it says nothing about
  this.
- Anything the code already says. A comment restating a signature is a naming
  problem wearing a disguise.
- Guessing how a user feels about the result.
- Where it is called from, or how often. A caller changes that without touching
  this file.

Delete a comment rather than rewrite a weak one. Shortening a comment that
should not exist still leaves a comment that should not exist.

## Checks

- `node --run check` — types, lint, formatting and imports (cycles, and the
  boundary around src/agents). `npm run check` is the same, slower to start.
- `npm run test:changed` — the tests that anything changed since they last
  passed could affect, whether by an import, a file they read or a function they
  entered. Add part of a path for only those files. It leaves a server running
  for ten minutes, for this worktree only; `-- --stop` ends it.
- `npm run gate` — `check`, `docs:check` and `test:changed` at once. Run it once,
  when the work is done. `npm run gate -- --full` runs every test, as CI does.
- `npm run test:e2e` — on its own, when a change reaches a real window. It runs
  the tests that ran code you have since changed; `-- --full` runs them all, as
  CI does. Nothing it launches shows on the screen. The packaged smokes do show
  a Dock icon, and on a Mac they refuse to run without `OUIJIT_DOCK_ICON=1`.

## Tests

Few and comprehensive beats many and narrow. One test that walks a behaviour
end to end is easier to read, and easier to keep true, than a wall of
one-assertion tests. Fold related cases together, and name a test after the
behaviour it pins rather than the function it calls.

Avoid mocks. The `integration` project runs against real git repos and real
databases under a tmpdir, and most of what is worth testing can be reached that
way — try it before reaching for `vi.mock`. A mocked module is code the suite
stops checking, so mocking one of ours means a regression inside it still
passes.

Where something genuinely cannot run — the network, a spawned agent CLI, the
clock — mock at that boundary and no further in, and make the fake honour the
real contract (`gh pr list --json` returning only the fields asked for), which
catches what a `mockResolvedValue` cannot.

Under jsdom that includes the terminal: `renderer` tests stub `terminalActions`
and `terminalReact` because xterm cannot construct there, and
`electron-log/renderer` because importing it hangs. Those are boundaries rather
than licence to mock our own modules, and they are why a renderer test can pass
while the spawn it stubbed is broken — behaviour that only shows up in a real
window belongs in `e2e/`.

Treat the mocks already in the suite as debt rather than as precedent. The
direction is cassettes — record a real interaction once and replay it, so the
fixture cannot drift from the contract the way a hand-written fake does. None
exist yet; adding a mock is a step away from that, so it should be the option
left after the others fail.

Assert on behaviour, not on the shape it is stored in. A test that reads the
persisted JSON or a private key format fails when those change and passes when
the behaviour breaks.

A fake CLI is written with `writeFakeExecutable` (`src/__tests__/fakeExecutable.ts`)
and takes its paths from the environment or `$0`. macOS checks every new
executable file on its first run, one at a time across the machine, so a fresh
one per test is slow, and times out while other tasks are testing too.

`scripts/tests` records what each test file used when it passes, and leaves it
out until some of that changes. A failure is never recorded, so a file runs
again until it passes, a flaky one included. It sees modules, functions entered,
files and folders looked at, and commands named by a path in the repo. A test
that depends on anything else of the machine, such as another tool on `PATH` or
an environment variable, has to have it added to the key in
`scripts/tests/records.mjs`.

Imports go at the top of the file, above `vi.mock` and `vi.hoisted` — vitest
hoists those itself, so nothing has to move to accommodate them.

Don't test `src/db/migrations/*` — not for a new column, not for
re-runnability. A test that chains the earlier migrations to rebuild the prior
schema duplicates that schema and drifts from it, and the runner exercises the
real thing on every launch. Cover migration-backed behaviour where it is used,
if it needs covering at all.

Where a test goes, per `vitest.config.ts`:

- `src/__tests__/*.test.ts` — `unit`, node environment.
- `src/__tests__/integration/**` — `integration`, real git repos and databases
  under a tmpdir.
- `src/__tests__/renderer/**/*.test.tsx` — `renderer`, jsdom.
- `e2e/*.test.ts` — Playwright, driving a real Electron window.
- `npm run smoke:packaged` — a packaged build, launched with a fresh `HOME`
  and driven through its bundled CLI; the release workflow runs it on each
  platform's build.
- `npm run smoke:ouid` — macOS: ouid alone, installed from the packaged
  build into a throwaway userData and run headless as the launchd job the app
  starts, for 35 s. Run it on any build before it is handed over: nothing else
  runs that build's `Ouijit Server.app`. It keeps a Linear key in the login
  Keychain and removes it; `--skip-keychain` leaves that out.
  `npm run smoke:update` (after `npm run make`) goes on to install the zip
  over a copy of the app through the local update feed and Squirrel's own
  ShipIt, installs its ouid, and checks the new ouid takes back the old one's
  terminal; the release workflow runs that on each Mac build.
- `npm run smoke:upgrade` (after `npm run make`) — macOS: the published v1.12.0,
  given data in a throwaway home, updated to this build by its own ShipIt, then
  put back; the data has to survive both ways and the server has to remove
  itself once the stable app is back.
- `npm run check:update-install -- <installed> <update.zip>...` — macOS: builds
  made with `OUIJIT_UPDATE_CHECK=1 npm run make` (their own bundle id), each
  installed over the last by the running app's own Squirrel and ShipIt, as
  Restart does; the bundle has to keep its path and the app relaunch from it.
- `npm run smoke:linux -- <zip|deb> --update=<newer>` — Linux, under
  `xvfb-run`: the server runs as a systemd user unit, survives the app quitting
  and an update, and is gone once the app is uninstalled.
  A `.deb` is installed with `sudo apt-get`, and every file in it has to be
  readable by the user running this. CI and the release workflow run it on the
  `.deb`.
- `npm run update:serve` — serves `out/make`'s zip as an update feed on this
  computer, and prints the `launchctl setenv` that points an installed build's
  Check for Updates… at it.
- `npm run smoke:chat` — the packaged build in `out/` (after `npm run package`),
  driven over Chromium's debugging port since its fuses shut Playwright's
  Electron launcher out. It runs a real Chat turn, so it needs Claude Code
  signed in, and is run by hand before a release rather than in CI.

## Pull requests

A pull request's title is `type(scope): summary`, as in `fix(github): detect PRs opened after the task terminal spawned`. The type is one of feat, fix, chore, docs, test, perf, refactor or ci. The summary is lowercase, imperative, about 60 characters, and names one change, with no "and" clauses; the detail goes in the body. The squash merge makes the title main's commit message.

A pull request that changes the UI shows it in its description, with
screenshots or a recording from the real app.

That media goes on the `pr-assets` branch, one folder per pull request, and
never on the PR branch or `main`: a squash merge carries whatever the branch
holds into `main`. `pr-assets` is never merged.

```sh
scripts/pr-assets.sh <pr-number> shot.png flow.webm
```

It commits the files to `pr-assets` under `<pr-number>/` without touching the
worktree, pushes, and prints a link to each by that commit's SHA:
`https://github.com/ouijit/ouijit/blob/<sha>/<pr-number>/<file>?raw=true`.
Link by SHA, never by branch name, so later commits to `pr-assets` cannot break
it. From a sandbox, the push needs `ouijit ask run --wait -- scripts/pr-assets.sh …`.
