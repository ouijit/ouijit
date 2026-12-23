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
