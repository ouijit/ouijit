# Automations: build plan

Builds `plans/automations-spec.md` on the ouid branch. Everything runs in ouid; the app only shows it.

## Shape

- `src/automations/` (ouid only):
  - `definition.ts`: the automation type, slug rules, the triggers' types and their words.
  - `folder.ts`: `~/Ouijit/automations/<slug>/` with `automation.md` (frontmatter, one JSON value per key so it
    stays YAML without a parser; the body is the instructions), `notes.md`, `reports/`.
  - `schedule.ts`: `--every 5m`, `--at 7:00`, `--cron`, the words ("Every day at 8:00") and the next time.
  - `intake.ts`: one path for every delivery: dedupe by id (24h), hourly cap, a pending list of 100, the log.
  - `runner.ts`: one run at a time; a fresh chat session with role `automation`, a preamble, the time limit,
    the outcome, notes kept per run, Degraded and Failed.
  - `scheduler.ts`, `events.ts`, `endpoint.ts` (the opt-in URL), `keepRunning.ts`.
- DB (migration 027): `automation_runs`, `automation_deliveries`, `automation_state` (secret hash, needs you,
  failures in a row, Inbox seen). Runs' transcripts are `chat_sessions` rows with role `automation`.
- The id is the slug, unique on its machine, and the name on the CLI.
- API: `automations` routes in `src/api/router.ts`; a standalone automation on another machine is reached by
  `?machine=ssh://<host>/`, so `runApi` forwards it like any `ssh://` project. `GET automations` joins
  `LISTED_ACROSS_MACHINES`.
- CLI: `src/cli/commands/automation.ts`, as the spec's section 7.

## Phases

1. **Data model and CLI.** Types, folder, migration and repo, routes, CLI group, docs (CLI_REFERENCE,
   cli.astro, llms.txt), seeds. Integration test of the CLI against a real DB and folder.
2. **Triggers and intake.** Intake, delivery log, `trigger` over the API, the runner (sessions for all four
   agents, preamble, payload as untrusted data, `report`, time limit, outcomes, notes history), Ouijit events
   (task moves, turn ends, asks, hook fails, PR changes from an ouid poll), the URL endpoint and its secret,
   keep-running with backoff.
3. **ouid scheduling.** The scheduler (machine time, catch-up after sleep with the rest skipped), restart
   recovery (a run cut off by ouid stopping counts as failed), retention (7 and 90 days), auto-pause.
4. **UI, per the mocks.** Automations view, rows in Projects/Machines/pins, the page (status sentence, Runs,
   Deliveries, Instructions, Triggers editing in place, Where it runs, Notes), run transcripts, Inbox,
   the New automation sheet, Chat's draft card.
