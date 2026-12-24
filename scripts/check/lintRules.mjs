/**
 * What oxlint has no rule for, misses, or takes 90ms to load the import graph
 * for. A plugin's rule costs most by having a file's syntax tree handed to it,
 * so each looks at the text first and skips a file that cannot break it.
 */
import * as path from 'node:path';

const rule = (couldBreak, visitors) => ({
  createOnce(context) {
    return { before: () => couldBreak(context.sourceCode.text, context.filename), ...visitors(context) };
  },
});

const EXTENSION = /\.(d\.)?[mc]?[jt]sx?$/;

/** The module a relative import names, however it is spelled. */
const moduleOf = (file, name) =>
  name.startsWith('.')
    ? path
        .resolve(path.dirname(file), name.replace(/\?.*$/, ''))
        .replace(EXTENSION, '')
        .replace(/\/index$/, '')
    : name;

const SRC = path.resolve(import.meta.dirname, '../../src');
const AGENTS = path.join(SRC, 'agents');
const PUBLIC = [AGENTS, path.join(AGENTS, 'model')];
const within = (folder, file) => file === folder || file.startsWith(folder + path.sep);

/**
 * src/agents is kept ready to publish as its own package: it imports nothing
 * else of ours, and the app reaches it only through its index and its
 * renderer-safe model.
 */
const agentsBoundary = rule(
  (text, file) => within(AGENTS, file) || /agents\//.test(text),
  (context) => {
    const check = (node, source) => {
      if (typeof source?.value !== 'string' || !source.value.startsWith('.')) return;
      const target = moduleOf(context.filename, source.value);
      const inside = within(AGENTS, context.filename);
      if (inside ? within(SRC, target) && !within(AGENTS, target) : within(AGENTS, target) && !PUBLIC.includes(target))
        context.report({
          node,
          message: inside
            ? 'src/agents imports nothing else under src'
            : 'src/agents is reached only through its index and its model',
        });
    };
    const bySource = (node) => check(node, node.source);
    return {
      ImportDeclaration: bySource,
      ExportNamedDeclaration: bySource,
      ExportAllDeclaration: bySource,
      ImportExpression: bySource,
      TSImportType: bySource,
      TSExternalModuleReference: (node) => check(node, node.expression),
      'CallExpression[callee.name="require"]': (node) => check(node, node.arguments[0]),
    };
  },
);

const isImport = ({ type }) => type === 'ImportDeclaration' || type === 'TSImportEqualsDeclaration';

const importsFirst = rule(
  (text) => {
    const code = text.search(/^(?!import\b|[\s/*}]).|^import\b.*;.*\S/m);
    return code >= 0 && /^import\b|;\s*import\b/m.test(text.slice(code + 1));
  },
  (context) => ({
    Program({ body }) {
      const code = body.findIndex((node) => !isImport(node) && !node.directive);
      if (code < 0) return;
      for (const node of body.slice(code))
        if (isImport(node)) context.report({ node, message: 'Import before any other code' });
    },
  }),
);

const noDuplicateImports = rule(
  (text) => {
    const names = [...text.matchAll(/\bfrom\s*['"]([^'"]+)|\bimport\s*['"]([^'"]+)/g)].map(([, a, b]) =>
      path.basename((a ?? b).replace(/\?.*$/, '')).replace(EXTENSION, ''),
    );
    return new Set(names).size < names.length || names.some((name) => /^(\.*|index)$/.test(name));
  },
  (context) => {
    const check = ({ body }) => {
      const seen = new Set();
      for (const node of body) {
        if (node.type !== 'ImportDeclaration') continue;
        const [first] = node.specifiers;
        // Neither a namespace nor a type's default import can share a declaration with named ones.
        const alone =
          node.specifiers.some(({ type }) => type === 'ImportNamespaceSpecifier') ||
          (node.importKind === 'type' && first?.type === 'ImportDefaultSpecifier');
        const module = moduleOf(context.filename, node.source.value);
        const key = `${module} ${node.importKind} ${alone && first.type}`;
        if (seen.has(key)) context.report({ node, message: `'${node.source.value}' is already imported above` });
        seen.add(key);
        if (node.specifiers.some(({ importKind }) => importKind === 'type')) seen.add(`${module} type false`);
      }
    };
    return { Program: check, TSModuleBlock: check };
  },
);

const isRead = (reference) =>
  reference.isRead() && !(reference.isWrite() && reference.identifier.parent.parent.type === 'ExpressionStatement');

/** oxlint passes over a parameter with a default when a later one is used. */
const noUnusedDefaults = rule(
  (text) => /[(,]\s*[\w$]+(\s*:[^;{]*?)?\s*=[^>=][^;{]*,/.test(text),
  (context) => {
    const check = (node) => {
      const defaults = node.params
        .map((param) => param.parameter ?? param)
        .filter(({ left }) => left?.type === 'Identifier');
      if (defaults.length === 0) return;
      for (const variable of context.sourceCode.getDeclaredVariables(node)) {
        const name = defaults.find(({ left }) => left === variable.identifiers[0])?.left;
        if (name && name.parent.parent === node && !/^_/.test(name.name) && !variable.references.some(isRead))
          context.report({ node: name, message: `'${name.name}' is never used` });
      }
    };
    return { FunctionDeclaration: check, FunctionExpression: check, ArrowFunctionExpression: check };
  },
);

/** no-unused-vars passes over type parameters and imports inside `declare global` and `declare module`. */
const noUnusedAmbient = rule(
  (text) => /\bdeclare (global|module|namespace)\b/.test(text),
  (context) => ({
    'Program:exit'() {
      for (const { variables } of context.sourceCode.scopeManager.scopes)
        for (const { name, defs, references } of variables) {
          const [def] = defs;
          if (references.length > 0 || /^_/.test(name)) continue;
          if (def?.type !== 'ImportBinding' && def?.node.type !== 'TSTypeParameter') continue;
          let { parent } = def.node;
          while (parent && parent.type !== 'TSModuleDeclaration') parent = parent.parent;
          if (parent) context.report({ node: def.node, message: `'${name}' is never used` });
        }
    },
  }),
);

const HOOK_WITH_DEPS = /^use(\w*Effect|Callback|Memo|ImperativeHandle)$/;
const CAST = /^TS(As|Satisfies|NonNull)Expression$/;

/** exhaustive-deps takes a cast dependency to be the plain value, where eslint-plugin-react-hooks warned. */
const plainDependencies = rule(
  (text) =>
    /\buse(\w*Effect|Callback|Memo|ImperativeHandle)\b/.test(text) &&
    /\[[^\]]*(!|\bas\b|\bsatisfies\b)[^\]]*\]/.test(text),
  (context) => ({
    CallExpression({ callee, arguments: args }) {
      const deps = args.at(-1);
      if (!HOOK_WITH_DEPS.test((callee.property ?? callee).name) || deps?.type !== 'ArrayExpression') return;
      for (const element of deps.elements)
        for (let node = element; node; node = node.object ?? node.expression)
          if (CAST.test(node.type))
            context.report({ node: element, message: 'Depend on the value itself, without a cast' });
    },
  }),
);

const signed = ({ type, operator, argument, value }) =>
  type === 'UnaryExpression' && /[+-]/.test(operator) ? Number(`${operator}1`) * Number(argument.value) : value;

const noDuplicateSignedEnumValues = rule(
  (text) => /\benum\b/.test(text),
  (context) => ({
    TSEnumDeclaration({ body }) {
      const seen = new Set();
      for (const { initializer } of body.members) {
        const value = initializer && signed(initializer);
        if (typeof value !== 'number' || Number.isNaN(value)) continue;
        if (seen.has(value)) context.report({ node: initializer, message: `Another member is ${value} too` });
        seen.add(value);
      }
    },
  }),
);

const noOptionalArrayCall = rule(
  (text) => /\bArray\s*\?\./.test(text),
  (context) => ({
    'CallExpression[optional=true][callee.name="Array"]'(node) {
      if (node.arguments.length !== 1 && !node.typeArguments) context.report({ node, message: 'Use an array literal' });
    },
  }),
);

const noAmbientVar = rule(
  (text) => /\b(module|namespace)\b[^]*\bvar\b/.test(text),
  (context) => ({
    'TSModuleDeclaration VariableDeclaration[kind="var"]'(node) {
      let owner = node.parent;
      while (owner.type !== 'TSModuleDeclaration') owner = owner.parent;
      if (owner.kind !== 'global') context.report({ node, message: 'Use let or const' });
    },
  }),
);

const TYPE = /^TS(TypeAlias|Interface)Declaration$/;

function isTypeof({ parent }) {
  while (parent.type === 'TSQualifiedName') parent = parent.parent;
  return parent.type === 'TSTypeQuery';
}

/** no-unused-vars counts a use of the type as a use of the value that shares its name. */
const noTypeOnlyValues = rule(
  (text) => {
    const types = new Set([...text.matchAll(/\b(?:type|interface) ([\w$]+)/g)].map(([, name]) => name));
    return (
      /\bdeclare (function|module)\b/.test(text) ||
      (types.size > 0 &&
        [...text.matchAll(/\b(?:const|let|var|function) ([\w$]+)/g)].some(([, name]) => types.has(name)))
    );
  },
  (context) => ({
    'Program:exit'() {
      for (const { type, block, variables } of context.sourceCode.scopeManager.scopes) {
        // Without an `export =`, everything in an ambient module is exported.
        if (type === 'tsModule' && !block.body.body.some((node) => node.type === 'TSExportAssignment')) continue;
        for (const { name, defs, references } of variables) {
          const values = defs.filter(({ node }) => !TYPE.test(node.type));
          const hidden =
            values.length < defs.length ||
            values.every((def) => def.type === 'FunctionName' && def.node.type === 'TSDeclareFunction');
          const exported = values.some(({ node }) =>
            /^Export/.test((node.parent.kind ? node.parent : node).parent.type),
          );
          if (!values.length || !hidden || exported || /^_/.test(name)) continue;
          if (
            !references.some(
              (reference) => reference.isValueReference && isRead(reference) && !isTypeof(reference.identifier),
            )
          )
            context.report({ node: values[0].node, message: `'${name}' is only used as a type` });
        }
      }
    },
  }),
);

export default {
  meta: { name: 'ouijit' },
  rules: {
    'agents-boundary': agentsBoundary,
    'imports-first': importsFirst,
    'no-duplicate-imports': noDuplicateImports,
    'no-unused-defaults': noUnusedDefaults,
    'no-type-only-values': noTypeOnlyValues,
    'no-unused-ambient': noUnusedAmbient,
    'plain-dependencies': plainDependencies,
    'no-duplicate-signed-enum-values': noDuplicateSignedEnumValues,
    'no-optional-array-call': noOptionalArrayCall,
    'no-ambient-var': noAmbientVar,
  },
};
