#!/usr/bin/env node
// Usage: node scripts/wait-for-job.mjs <job>
//
// Waits for another job of this GitHub Actions run, and exits 0 only when it
// succeeded. For a job that has work to do before it needs the other's result,
// which `needs` would hold back from the start.

const POLL_MS = Number(process.env.WAIT_FOR_JOB_POLL_MS ?? 10_000);
const TIMEOUT_MS = Number(process.env.WAIT_FOR_JOB_TIMEOUT_MS ?? 30 * 60_000);

const name = process.argv[2];
const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN } = process.env;
if (!name || !GITHUB_TOKEN || !GITHUB_RUN_ID) throw new Error('Usage: wait-for-job.mjs <job>, with GITHUB_TOKEN set');

// An attempt that re-runs only failed jobs lists the earlier attempt's successes too.
const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;

async function findJob() {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return (await response.json()).jobs.find((job) => job.name === name);
}

const deadline = Date.now() + TIMEOUT_MS;
while (Date.now() < deadline) {
  const job = await findJob().catch((error) => console.log(`Asking again: ${error.message}`));
  if (job?.status === 'completed') {
    console.log(`${name}: ${job.conclusion}`);
    process.exit(job.conclusion === 'success' ? 0 : 1);
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
console.error(`${name} did not finish within ${TIMEOUT_MS / 60_000} minutes`);
process.exit(1);
