import * as fs from 'node:fs';
import * as path from 'node:path';
import { IDENTITY } from '../../../appIdentities.mjs';
import { packLinuxArchive } from '../../../../scripts/pack-linux-archive.mjs';
import { serveReleases as startServer } from '../../../../scripts/release-server.mjs';
import { compiled } from '../../fakeExecutable';

/**
 * Stands in for the app: answers --check-install with the version in the folder
 * it is in, unless a file there says it is broken, and otherwise stays open
 * until it is ended.
 */
const APP_SOURCE = `
#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  char dir[4096], file[4200], line[64] = "";
  ssize_t n = readlink("/proc/self/exe", dir, sizeof dir - 1);
  if (n < 0) return 3;
  dir[n] = 0;
  *strrchr(dir, '/') = 0;
  for (int i = 1; i < argc; i++) {
    int removes = !strcmp(argv[i], "--remove-background-item");
    if (!removes && strcmp(argv[i], "--check-install")) continue;
    snprintf(file, sizeof file, "%s/broken", dir);
    if (!access(file, F_OK)) { fprintf(stderr, "stand-in cannot start\\n"); return 1; }
    if (removes) return 0;
    snprintf(file, sizeof file, "%s/version-of-app", dir);
    FILE *f = fopen(file, "r");
    if (!f || !fgets(line, sizeof line, f)) return 4;
    puts(line);
    return 0;
  }
  for (;;) pause();
}
`;

export interface ReleaseServer {
  url: string;
  requests: string[];
  /** As the latest. */
  publish(version: string, options?: { broken?: boolean }): { archive: string; manifest: string };
  close(): Promise<void>;
}

/** A packaged folder as the build makes it, small. */
export function packagedApp(dir: string, version: string, { broken = false } = {}): string {
  const packaged = path.join(dir, 'ouijit-linux-x64');
  const file = (name: string, contents: string, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(packaged, name)), { recursive: true });
    fs.writeFileSync(path.join(packaged, name), contents, { mode });
  };
  fs.rmSync(packaged, { recursive: true, force: true });
  fs.mkdirSync(packaged, { recursive: true });
  fs.copyFileSync(compiled(APP_SOURCE), path.join(packaged, 'ouijit'));
  fs.chmodSync(path.join(packaged, 'ouijit'), 0o755);
  file('version-of-app', version);
  if (broken) file('broken', '');
  file('resources/app/package.json', JSON.stringify({ name: 'ouijit', version }));
  file('resources/app/icon.png', 'icon');
  file('resources/ouid/bin/ouijit-holder', '#!/bin/sh\n', 0o755);
  file('resources/ouid/ouid.cjs', '');
  return packaged;
}

/** A server of releases, each published as the release workflow does, with small apps packed in `dir`. */
export async function serveReleases(dir: string): Promise<ReleaseServer> {
  const server = await startServer();
  return {
    ...server,
    publish(version, options) {
      const packaged = packagedApp(path.join(dir, 'packaged', version), version, options);
      const [archive, manifest] = packLinuxArchive(packaged, path.join(dir, 'releases', version), {
        identity: IDENTITY,
        arch: 'x64',
        version,
        level: '-0',
      });
      server.publish(version, [archive, manifest]);
      return { archive, manifest };
    },
  };
}
