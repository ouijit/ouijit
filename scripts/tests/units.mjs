/**
 * Splits a module into the code that runs when it loads and the body of each
 * function, so that a changed body concerns only the tests that entered it.
 * A function's name and parameters belong to whatever encloses it.
 */

import { createHash } from 'node:crypto';
import { parseSync } from 'vite';

export const hash = (text) => createHash('sha1').update(text).digest('base64url').slice(0, 14);

function functionBodies(code) {
  const { program, errors } = parseSync('module.js', code);
  if (errors.length) throw new Error(errors[0].message);
  const root = { start: 0, end: code.length, children: [] };
  const all = [];
  const visit = (node, parent) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parent);
      return;
    }
    if (typeof node.type !== 'string') return;
    const { body } = node;
    if (
      body &&
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression')
    ) {
      for (const key in node) if (key !== 'body') visit(node[key], parent);
      const block = body.type === 'BlockStatement' || body.type === 'FunctionBody';
      const unit = { block, start: block ? body.start + 1 : body.start, end: block ? body.end - 1 : body.end };
      unit.children = [];
      unit.index = all.length;
      all.push(unit);
      parent.children.push(unit);
      visit(block ? body.body : body, unit);
      return;
    }
    for (const key in node) visit(node[key], parent);
  };
  visit(program, root);
  return { root, all };
}

function ownText(code, unit) {
  let text = '';
  let at = unit.start;
  for (const child of unit.children) {
    text += `${code.slice(at, child.start)}\0`;
    at = child.end;
  }
  return text + code.slice(at, unit.end);
}

/** `{ skeleton, bodies }`: a hash for the code run on load, and `bodies[i] = [parent, nth, hash]`. */
export function unitsOf(code) {
  const { root, all } = functionBodies(code);
  const bodies = [];
  const visit = (unit, parent) =>
    unit.children.forEach((child, nth) => {
      bodies[child.index] = [parent, nth, hash(ownText(code, child))];
      visit(child, child.index);
    });
  visit(root, -1);
  return { skeleton: hash(ownText(code, root)), bodies };
}

const IN_MEMORY = (name, count) =>
  `var __at__;function __entered__(i){(__at__||(__at__=(globalThis.__entered??={})[${name}]??=new Uint8Array(${count})))[i]=1}`;

/** For a process that may be killed at any moment. */
export const AT_ONCE = (name, count) =>
  `var __at__;function __entered__(i){__at__||(__at__=new Uint8Array(${count}));if(!__at__[i]){__at__[i]=1;globalThis.__noteEntered(${name},i)}}`;

/** `code` with every function noting that it was entered, under `name`. */
export function instrument(code, name, noting = IN_MEMORY) {
  const { all } = functionBodies(code);
  if (!all.length) return code;
  const inserts = [];
  for (const unit of all) {
    if (unit.block) inserts.push([unit.start, 1, `__entered__(${unit.index});`]);
    else inserts.push([unit.start, 1, `(__entered__(${unit.index}),`], [unit.end, 0, ')']);
  }
  // At one offset an expression's end closes before the next begins, and the outer of two opens first.
  const order = inserts.map((insert, i) => [...insert, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[3] - b[3]);
  let out = '';
  let at = 0;
  for (const [offset, , text] of order) {
    out += code.slice(at, offset) + text;
    at = offset;
  }
  // Hoisted, since a circular import can call into a module before its first line has run.
  return `${out}${code.slice(at)}\n${noting(JSON.stringify(name), all.length)}`;
}

/**
 * Whether a test that entered `entered` of `before`'s bodies could notice that
 * the module is now `after`.
 */
export function affects(before, entered, after) {
  if (before.skeleton !== after.skeleton) return true;
  const children = new Map(after.bodies.map(([parent, nth], index) => [`${parent}.${nth}`, index]));
  const counterpart = new Map([[-1, -1]]);
  for (const index of entered) {
    const [parent, nth, own] = before.bodies[index];
    if (!counterpart.has(parent)) return true;
    const now = children.get(`${counterpart.get(parent)}.${nth}`);
    if (now === undefined || after.bodies[now][2] !== own) return true;
    counterpart.set(index, now);
  }
  return false;
}
