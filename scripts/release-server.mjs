import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';

/**
 * GitHub's release downloads and its API's list of releases, from files on this
 * computer, for what installs and updates Ouijit on Linux to be tested against.
 */
export async function serveReleases() {
  /** @type {{ version: string, files: string[] }[]} */
  const published = [];
  /** @type {string[]} */
  const requests = [];
  let url = '';
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '');
    const { pathname, searchParams } = new URL(request.url ?? '', url);
    if (pathname === '/repos/ouijit/ouijit/releases') {
      const list = searchParams.get('page') === '1' ? published.toReversed() : [];
      const releases = list.map(({ version, files }) => ({
        tag_name: `v${version}`,
        html_url: `${url}/v${version}`,
        draft: false,
        prerelease: version.includes('-'),
        assets: files.map((file) => ({
          name: path.basename(file),
          browser_download_url: `${url}/releases/download/v${version}/${path.basename(file)}`,
        })),
      }));
      return void response.end(JSON.stringify(releases));
    }
    const [, version, name] = /^\/releases\/(?:latest\/download|download\/v([^/]+))\/([^/]+)$/.exec(pathname) ?? [];
    const release = version ? published.findLast((one) => one.version === version) : published.at(-1);
    const file = release?.files.find((one) => path.basename(one) === name);
    if (!file || !fs.existsSync(file)) return void response.writeHead(404).end('Not Found');
    response.writeHead(200, { 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('the release server has no port');
  url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    requests,
    /** Publishes a version as the latest. @param {string} version @param {string[]} files */
    publish(version, files) {
      published.push({ version, files });
    },
    /** @returns {Promise<void>} */
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
