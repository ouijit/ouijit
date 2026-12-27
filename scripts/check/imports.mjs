import * as fs from 'node:fs';
import * as path from 'node:path';

const IMPORT = /\b(?:from|import|require)\s*\(?\s*(?:\/\*.*?\*\/\s*)?['"`](\.[^'"`\n]*)['"`]/g;
const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];

/** What each file under `folder` imports from it, types and dynamic imports included. */
export function importGraph(folder) {
  const files = new Set(
    fs
      .readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name)),
  );

  const resolve = (from, name) => {
    const target = path.resolve(path.dirname(from), name.replace(/\?.*$/, ''));
    const source = target.replace(/\.([mc]?)js(x?)$/, '.$1ts$2');
    return [
      source,
      source.replace(/\.ts$/, '.tsx'),
      target,
      ...EXTENSIONS.flatMap((extension) => [target + extension, path.join(target, `index${extension}`)]),
    ].find((candidate) => files.has(candidate));
  };

  return new Map(
    [...files].map((file) => {
      if (!EXTENSIONS.includes(path.extname(file))) return [file, []];
      const names = new Set([...fs.readFileSync(file, 'utf8').matchAll(IMPORT)].map(([, name]) => name));
      return [file, [...names].map((name) => resolve(file, name)).filter(Boolean)];
    }),
  );
}

/** One cycle through each file where a walk of the graph meets its own path again. */
export function cycles(graph) {
  const found = [];
  const done = new Set();
  const trail = [];
  const visit = (file) => {
    if (done.has(file)) return;
    const start = trail.indexOf(file);
    if (start >= 0) {
      found.push([...trail.slice(start), file]);
      return;
    }
    trail.push(file);
    for (const target of graph.get(file)) visit(target);
    trail.pop();
    done.add(file);
  };
  for (const file of graph.keys()) visit(file);
  return found;
}

/**
 * src/agents is kept ready to publish as its own package: it imports nothing
 * else of ours, and the app reaches it only through its index and its
 * renderer-safe model.
 */
export function acrossAgents(graph, src) {
  const agents = path.join(src, 'agents') + path.sep;
  const open = new Set(['index.ts', 'model.ts', 'registry.ts'].map((name) => agents + name));
  return [...graph].flatMap(([file, targets]) =>
    targets
      .filter((target) => file.startsWith(agents) !== target.startsWith(agents) && !open.has(target))
      .map((target) => [file, target]),
  );
}
