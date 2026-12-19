import { describe, expect, test } from 'vitest';
import { mac, readReport, ResumeScanner } from '../ouid/resume';

// The spec's own examples, with its token and clock.
const TOKEN = 'dummy-token-replace-me';
const NOW = 1795543200;
const sign = (body: string) => `${body}:mac=${mac(body, TOKEN)}`;

describe('OSC 7577 reports', () => {
  test("read as the spec's examples say, valid and invalid", () => {
    const read = (body: string) => readReport(body, TOKEN, NOW);
    expect(
      read(
        'pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b',
      ),
    ).toEqual({
      kind: 'set',
      pid: 74877,
      time: NOW,
      argv: ['nvim', '-S', '/home/user/.local/state/nvim/sessions/8f2c1d.vim'],
      cwd: null,
    });
    expect(
      read('pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93'),
    ).toEqual({ kind: 'clear', pid: 74877, time: NOW });
    expect(
      read(
        'pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1',
      ),
    ).toMatchObject({ kind: 'set', argv: ['lazygit'], cwd: '/home/user/src/project' });
    expect(
      read(
        'pid=90412:time=1795543200:argv=cmVzdW1lLXdyYXA=,c3No,ZGV2Ym94:mac=e76149d0ba54a83570ffab0583867dacdfa23928ba9d18604f0badea88b62b65',
      ),
    ).toMatchObject({ kind: 'set', pid: 90412, argv: ['resume-wrap', 'ssh', 'devbox'] });

    const T = `time=${NOW}`;
    const ignored = [
      `pid=74877:${T}:argv=bnZpbQ==:mac=${'0'.repeat(64)}`,
      `pid=74877:${T}:argv=bnZpbQ==`,
      `mac=${mac(`pid=74877:${T}:argv=bnZpbQ==`, TOKEN)}:pid=74877:${T}:argv=bnZpbQ==`,
      sign('pid=74877:time=1000000000:argv=bnZpbQ=='),
      sign('pid=74877:argv=bnZpbQ=='),
    ];
    for (const body of ignored) expect(read(body).kind, body).toBe('ignored');
    const rejected = [
      sign(`pid=74877:${T}:argv=Li9ydW4uc2g=`),
      sign(`pid=74877:${T}:argv=bnZpbQ==:clear=1`),
      sign(`pid=74877:${T}:argv=bnZpbQ==:cwd=cHJvamVjdA==`),
      sign(`pid=74877:${T}:argv=bnZpbQ==:need=later`),
    ];
    for (const body of rejected) expect(read(body), body).toMatchObject({ kind: 'rejected', pid: 74877 });
  });

  test('are found in output however it is split, and an aborted or oversized one is dropped', () => {
    const bodies: string[] = [];
    const scanner = new ResumeScanner((body) => bodies.push(body));
    const report = `\x1b]7577;${sign(`pid=1:time=${NOW}:clear=1`)}\x1b\\`;
    const stream = `before${report}\x1b]7577;cut\x18off\x1b]0;title\x07\x1b]7577;${'x'.repeat(9000)}\x07after${report}`;
    for (let i = 0; i < stream.length; i += 7) scanner.feed(stream.slice(i, i + 7));
    expect(bodies).toEqual([sign(`pid=1:time=${NOW}:clear=1`), sign(`pid=1:time=${NOW}:clear=1`)]);
  });
});
