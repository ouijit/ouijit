import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

type Job = { name: string; status: string; conclusion: string | null };

const script = path.resolve(import.meta.dirname, '../../scripts/wait-for-job.mjs');
let server: http.Server;

/** Answers each poll with the next listing, and the last one from then on. */
async function waitFor(name: string, listings: (Job[] | number)[]) {
  const asked: string[] = [];
  server = http.createServer((request, response) => {
    const listing = listings[Math.min(asked.length, listings.length - 1)];
    asked.push(request.url!);
    if (typeof listing === 'number') return void response.writeHead(listing).end();
    response.end(JSON.stringify({ jobs: listing }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const code = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [script, name],
      {
        env: {
          GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_RUN_ID: '7',
          GITHUB_RUN_ATTEMPT: '2',
          GITHUB_TOKEN: 't',
          WAIT_FOR_JOB_POLL_MS: '10',
          WAIT_FOR_JOB_TIMEOUT_MS: '1500',
        },
      },
      (error) => resolve(error?.code ?? 0),
    ),
  );
  return { code, asked };
}

const job = (name: string, status: string, conclusion: string | null = null): Job => ({ name, status, conclusion });

describe('wait-for-job', () => {
  afterEach(() => void server.close());

  test('waits through a job that has yet to start and an API error, then passes on success', async () => {
    const { code, asked } = await waitFor('create-draft', [
      [job('test / checks', 'in_progress')],
      502,
      [job('create-draft', 'queued')],
      [job('create-draft', 'completed', 'success')],
    ]);
    expect(code).toBe(0);
    expect(asked).toHaveLength(4);
    expect(asked[0]).toBe('/repos/o/r/actions/runs/7/attempts/2/jobs?per_page=100');
  });

  test.each(['failure', 'cancelled', 'skipped', 'timed_out', null])(
    'fails on a job that ended %s',
    async (conclusion) => {
      const { code } = await waitFor('create-draft', [[job('create-draft', 'completed', conclusion)]]);
      expect(code).toBe(1);
    },
  );

  test('fails when the job never finishes or is not in the run', async () => {
    const { code } = await waitFor('create-draft', [[job('create-drafts', 'completed', 'success')]]);
    expect(code).toBe(1);
  });
});
