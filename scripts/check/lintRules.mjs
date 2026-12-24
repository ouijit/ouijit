/**
 * What oxlint's own rules miss, and two of its import rules, which would load
 * every file's imports first. Handing a file's syntax tree to a plugin is what
 * costs, so each rule skips a file whose text, once formatted, shows it is not broken.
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

const isImport = ({ type }) => type === 'ImportDeclaration' || type === 'TSImportEqualsDeclaration';

const importsFirst = rule(
  (text) => {
    const code = text.search(/^(?!import\b|[\s/*}])./m);
    return code >= 0 && text.includes('\nimport ', code);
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

/** What an import cannot share a declaration with: a namespace and a type's default stand apart from named ones. */
const kindOf = (type, namespace, alone) =>
  `${type ? 'type' : 'value'} ${namespace ? '*' : type && alone ? 'default' : ''}`;

const noDuplicateImports = rule(
  (text, file) => {
    const seen = new Set();
    for (const [, type, names, name] of text.matchAll(
      /^\s*import\s+(type\s+(?!from\b|,))?([^'"]*?)\s*(?:from\s*)?['"]([^'"]+)['"]/gm,
    )) {
      const module = moduleOf(file, name);
      const key = `${module} ${kindOf(type, names.includes('*'), !/[{]/.test(names))}`;
      if (seen.has(key)) return true;
      seen.add(key);
      if (/\btype\s/.test(names)) seen.add(`${module} ${kindOf(true)}`);
    }
    return false;
  },
  (context) => {
    const check = ({ body }) => {
      const seen = new Set();
      for (const node of body) {
        if (node.type !== 'ImportDeclaration') continue;
        const is = (wanted) => node.specifiers.some(({ type }) => type === wanted);
        const module = moduleOf(context.filename, node.source.value);
        const kind = kindOf(node.importKind === 'type', is('ImportNamespaceSpecifier'), is('ImportDefaultSpecifier'));
        const key = `${module} ${kind}`;
        if (seen.has(key)) context.report({ node, message: `'${node.source.value}' is already imported above` });
        seen.add(key);
        if (node.specifiers.some(({ importKind }) => importKind === 'type')) seen.add(`${module} ${kindOf(true)}`);
      }
    };
    return { Program: check, TSModuleBlock: check };
  },
);

const isRead = (reference) =>
  reference.isRead() && !(reference.isWrite() && reference.identifier.parent.parent.type === 'ExpressionStatement');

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

const saysExports = ({ type, declaration }) =>
  type === 'TSExportAssignment' ||
  type === 'ExportAllDeclaration' ||
  (type === 'ExportDefaultDeclaration' && declaration.type === 'Identifier') ||
  (type === 'ExportNamedDeclaration' && !declaration);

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
        // An ambient module exports everything it declares, unless it says what it exports.
        if (type === 'tsModule' && !block.body.body.some(saysExports)) continue;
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
    'imports-first': importsFirst,
    'no-duplicate-imports': noDuplicateImports,
    'no-type-only-values': noTypeOnlyValues,
    'no-unused-ambient': noUnusedAmbient,
    'plain-dependencies': plainDependencies,
    'no-duplicate-signed-enum-values': noDuplicateSignedEnumValues,
    'no-optional-array-call': noOptionalArrayCall,
    'no-ambient-var': noAmbientVar,
  },
};
