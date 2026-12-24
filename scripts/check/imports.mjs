import * as path from 'node:path';

/** An ESLint rule that reports nothing and hands `collect` every module a file names, types included. */
export const importsRule = (collect) => ({
  create(context) {
    const names = new Set();
    const add = (node) => {
      if (typeof node?.value === 'string') names.add(node.value);
    };
    return {
      ImportDeclaration: (node) => add(node.source),
      ExportNamedDeclaration: (node) => add(node.source),
      ExportAllDeclaration: (node) => add(node.source),
      ImportExpression: (node) => add(node.source),
      TSImportType: (node) => add(node.source ?? node.argument?.literal),
      TSExternalModuleReference: (node) => add(node.expression),
      'CallExpression[callee.name="require"]': (node) => add(node.arguments[0]),
      'Program:exit': () => collect(context.filename, [...names]),
    };
  },
});

const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json'];

/** The file under src a relative import names, or null. */
function resolved(from, name, files) {
  if (!name.startsWith('.')) return null;
  const target = path.posix.join(path.posix.dirname(from), name.replace(/\?.*$/, ''));
  const sources = target.replace(/\.(m|c)?js(x?)$/, '.$1ts$2');
  const candidates = [
    ...(sources === target ? [] : [sources, sources.replace(/\.ts$/, '.tsx')]),
    target,
    ...EXTENSIONS.map((extension) => target + extension),
    ...EXTENSIONS.map((extension) => `${target}/index${extension}`),
  ];
  return candidates.find((candidate) => files.has(candidate)) ?? null;
}

/** Each file's imports that are files under src. `known` keeps the answers for as long as `files` has the same names. */
export function graphOf(imports, files, known) {
  const graph = new Map();
  for (const [file, names] of imports) {
    if (!known.has(names)) {
      known.set(names, [...new Set(names.map((name) => resolved(file, name, files)).filter(Boolean))]);
    }
    graph.set(file, known.get(names));
  }
  return graph;
}

/** For every file that reaches one of `changed` or is one, the files that import it. */
export function importersOf(graph, changed) {
  const all = new Map();
  for (const [file, targets] of graph) {
    for (const target of targets) {
      if (!all.has(target)) all.set(target, []);
      all.get(target).push(file);
    }
  }
  const reached = new Set(changed);
  for (const file of reached) for (const importer of all.get(file) ?? []) reached.add(importer);
  return Object.fromEntries([...reached].map((file) => [file, all.get(file) ?? []]));
}

/** One cycle through each group of files that import each other. */
export function cycles(graph) {
  const order = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const found = [];
  const visit = (file) => {
    order.set(file, order.size);
    low.set(file, order.get(file));
    stack.push(file);
    onStack.add(file);
    for (const target of graph.get(file) ?? []) {
      if (!order.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (onStack.has(target)) low.set(file, Math.min(low.get(file), order.get(target)));
    }
    if (low.get(file) !== order.get(file)) return;
    const group = new Set();
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      group.add(member);
    } while (member !== file);
    if (group.size > 1 || graph.get(file)?.includes(file)) found.push(pathBack(graph, file, group));
  };
  for (const file of graph.keys()) if (!order.has(file)) visit(file);
  return found;
}

function pathBack(graph, start, group) {
  const from = new Map([[start, null]]);
  for (const file of from.keys()) {
    for (const target of graph.get(file) ?? []) {
      if (target === start) {
        const steps = [start];
        for (let step = file; step !== null; step = from.get(step)) steps.unshift(step);
        return steps;
      }
      if (group.has(target) && !from.has(target)) from.set(target, file);
    }
  }
  return [start];
}
