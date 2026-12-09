import type { ConsoleLevel } from '@iskorka/engine-protocol';

import type { AstIndex, AstNode } from './ast.ts';

const EXPRESSION_TYPES = new Set([
  'Identifier', 'Literal', 'TemplateLiteral', 'TaggedTemplateExpression', 'ArrayExpression', 'ObjectExpression',
  'FunctionExpression', 'ArrowFunctionExpression', 'ClassExpression', 'CallExpression', 'NewExpression',
  'MemberExpression', 'ChainExpression', 'UnaryExpression', 'UpdateExpression', 'BinaryExpression',
  'LogicalExpression', 'ConditionalExpression', 'AssignmentExpression', 'SequenceExpression', 'AwaitExpression',
  'YieldExpression', 'ThisExpression', 'ParenthesizedExpression', 'ImportExpression', 'MetaProperty',
  'JSXElement', 'JSXFragment', 'TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression',
  'TSTypeAssertion', 'TSInstantiationExpression',
]);

const FUNCTION_TYPES = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration']);
const SCOPE_BOUNDARY_TYPES = new Set(['Program', 'ClassBody', 'StaticBlock', 'MethodDefinition']);
// Positions where an expression-typed node is really a binding, a key or a target.
const NON_VALUE_KEYS = new Set(['id', 'params', 'param', 'label', 'local', 'imported', 'exported', 'typeName']);

export type ProbeTarget =
  | { form: 'wrap'; node: AstNode }
  | { form: 'member-callee'; node: AstNode }
  /**
   * A member link probed inside an optional chain, with the chain going on
   * after it (`a?.b` followed by `()` or `.c`). `links` are
   * the member links from the first optional one up to `node`, exclusive;
   * `next` is the link that follows `node`.
   */
  | { form: 'chain-link'; node: AstNode; links: AstNode[]; next: AstNode }
  | { form: 'loop-bindings'; loop: AstNode; block: AstNode }
  | { form: 'console-call'; node: AstNode; level: ConsoleLevel }
  /** A user probe the instrument cannot place without changing what the code does. */
  | { form: 'unsupported'; node: AstNode; message: string };

const CONSOLE_LEVELS: ReadonlySet<string> = new Set<ConsoleLevel>(['log', 'info', 'warn', 'error', 'debug']);

/** Level of a plain `console.<level>(…)` call written in the tab code, if it is one. */
export function consoleCallLevel(call: AstNode): ConsoleLevel | undefined {
  const callee = call.callee as AstNode;
  if (call.optional === true || callee.type !== 'MemberExpression' || callee.computed === true || callee.optional === true) return undefined;
  const object = callee.object as AstNode;
  const property = callee.property as AstNode;
  if (object.type !== 'Identifier' || object.name !== 'console') return undefined;
  const level = property.name as string;
  return CONSOLE_LEVELS.has(level) ? (level as ConsoleLevel) : undefined;
}

function isStopNode(node: AstNode): boolean {
  return node.type.endsWith('Statement') || node.type.endsWith('Declaration') || FUNCTION_TYPES.has(node.type) || SCOPE_BOUNDARY_TYPES.has(node.type);
}

function isValueExpression(node: AstNode, index: AstIndex): boolean {
  if (!EXPRESSION_TYPES.has(node.type)) return false;
  const link = index.parentOf.get(node);
  if (!link) return false;
  const { parent, key } = link;
  if (NON_VALUE_KEYS.has(key)) return false;
  if (parent.type.endsWith('Pattern')) return false;
  if ((key === 'property' || key === 'key') && parent.computed !== true) return false;
  if (key === 'left' && (parent.type === 'AssignmentExpression' || parent.type === 'ForOfStatement' || parent.type === 'ForInStatement')) return false;
  if (key === 'argument' && parent.type === 'UpdateExpression') return false;
  return true;
}

function isCalleeOrTag(node: AstNode, index: AstIndex): boolean {
  const link = index.parentOf.get(node);
  return link !== undefined && ((link.parent.type === 'CallExpression' && link.key === 'callee') || (link.parent.type === 'TaggedTemplateExpression' && link.key === 'tag'));
}

/** The link that follows `node` in a chain of member reads and calls, if any. */
function nextChainLink(node: AstNode, index: AstIndex): AstNode | undefined {
  const link = index.parentOf.get(node);
  if (!link) return undefined;
  const { parent, key } = link;
  return (parent.type === 'MemberExpression' && key === 'object') || (parent.type === 'CallExpression' && key === 'callee') ? parent : undefined;
}

function isInsideOptionalChain(node: AstNode, index: AstIndex): boolean {
  let current = node;
  for (let next = nextChainLink(current, index); next; next = nextChainLink(current, index)) current = next;
  return index.parentOf.get(current)?.parent.type === 'ChainExpression';
}

/** `node` and the member reads and calls under it, outermost first. */
function linksDownFrom(node: AstNode): AstNode[] {
  const links: AstNode[] = [];
  for (let current = node; current.type === 'MemberExpression' || current.type === 'CallExpression'; ) {
    links.push(current);
    current = (current.type === 'MemberExpression' ? current.object : current.callee) as AstNode;
  }
  return links;
}

// A key the runtime can take as a value without evaluating code the chain may skip.
function isPlainMemberLink(link: AstNode): boolean {
  return link.type === 'MemberExpression' && (link.computed !== true || (link.property as AstNode).type === 'Literal');
}

const UNSUPPORTED_CHAIN_PROBE = 'in an optional chain a magic comment can follow only property reads; put it after the whole chain';

// Wrapping a prefix of an optional chain cuts the chain: `a?.b /*?*/ .c` would
// read `.c` of undefined when `a` is null. Only links from the first `?.` on can
// short-circuit, so they are rewritten (see the chain-link form); before that
// the plain forms are exact.
function chainTarget(node: AstNode, index: AstIndex): ProbeTarget | undefined {
  const next = nextChainLink(node, index);
  if (!next || !isInsideOptionalChain(node, index)) return undefined;
  const links = linksDownFrom(node);
  const deepestOptional = links.findLastIndex((link) => link.optional === true);
  if (deepestOptional === -1) return undefined;
  const rewritten = links.slice(0, deepestOptional + 1).reverse();
  if (!rewritten.every(isPlainMemberLink)) return { form: 'unsupported', node, message: UNSUPPORTED_CHAIN_PROBE };
  return { form: 'chain-link', node, links: rewritten.slice(0, -1), next };
}

// The anchor is the exclusive end offset of the code a probe points at. Among
// nodes ending exactly there, climb to the outermost value expression, but
// never past a function or a statement: `x => x * 2 /*?*/` probes `x * 2`.
export function expressionEndingAt(anchor: number, index: AstIndex): ProbeTarget | undefined {
  const candidates = index.nodesByEnd.get(anchor);
  if (!candidates || candidates.length === 0) return undefined;
  // Children are indexed after their parents, so on equal starts (`users` and
  // its ExpressionStatement without a semicolon) the later node is the deeper one.
  let node: AstNode = candidates.reduce((deepest, current) => (current.start >= deepest.start ? current : deepest));
  let best: AstNode | undefined;
  for (;;) {
    if (isStopNode(node)) break;
    if (isValueExpression(node, index)) best = node;
    const link = index.parentOf.get(node);
    if (!link || link.parent.end !== anchor) break;
    node = link.parent;
  }
  if (!best) return undefined;
  const chain = chainTarget(best, index);
  if (chain) return chain;
  const isMember = best.type === 'MemberExpression' && best.optional !== true;
  return isMember && isCalleeOrTag(best, index) ? { form: 'member-callee', node: best } : { form: 'wrap', node: best };
}

// `/*?*/ {`: the block decides what to show — the condition of an if/while,
// or the loop variables at the start of each iteration of a for loop.
export function blockFormTarget(blockStart: number, index: AstIndex): ProbeTarget | undefined {
  const block = index.blocksByStart.get(blockStart);
  if (!block) return undefined;
  const link = index.parentOf.get(block);
  if (!link) return undefined;
  const { parent, key } = link;
  if ((parent.type === 'IfStatement' && key === 'consequent') || (parent.type === 'WhileStatement' && key === 'body')) {
    return { form: 'wrap', node: parent.test as AstNode };
  }
  if (key === 'body' && (parent.type === 'ForStatement' || parent.type === 'ForOfStatement' || parent.type === 'ForInStatement')) {
    return { form: 'loop-bindings', loop: parent, block };
  }
  return undefined;
}

export function collectBindingNames(pattern: AstNode, names: string[]): void {
  if (pattern.type === 'Identifier') names.push(pattern.name as string);
  else if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties as AstNode[]) collectBindingNames((property.type === 'RestElement' ? property.argument : property.value) as AstNode, names);
  } else if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements as Array<AstNode | null>) if (element) collectBindingNames(element, names);
  } else if (pattern.type === 'AssignmentPattern') collectBindingNames(pattern.left as AstNode, names);
  else if (pattern.type === 'RestElement') collectBindingNames(pattern.argument as AstNode, names);
}

/** Source text of the value a loop-bindings probe records, or undefined if the loop declares nothing. */
export function loopBindingsExpression(loop: AstNode): string | undefined {
  const declaration = (loop.type === 'ForStatement' ? loop.init : loop.left) as AstNode | null;
  if (!declaration || declaration.type !== 'VariableDeclaration') return undefined;
  const names: string[] = [];
  for (const declarator of declaration.declarations as AstNode[]) collectBindingNames(declarator.id as AstNode, names);
  if (names.length === 0) return undefined;
  return names.length === 1 ? names[0] : `{ ${names.join(', ')} }`;
}

/** Names the module scope of the tab code binds itself (declarations, imports, exports). */
export function topLevelBindings(program: AstNode): Set<string> {
  const names: string[] = [];
  const fromDeclaration = (declaration: AstNode | null | undefined): void => {
    if (!declaration) return;
    if (declaration.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as AstNode[]) collectBindingNames(declarator.id as AstNode, names);
    } else if (declaration.id && (declaration.id as AstNode).type === 'Identifier') {
      names.push((declaration.id as AstNode).name as string);
    }
  };
  for (const statement of program.body as AstNode[]) {
    if (statement.type === 'ImportDeclaration') {
      for (const specifier of (statement.specifiers as AstNode[]) ?? []) names.push((specifier.local as AstNode).name as string);
    } else if (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') {
      fromDeclaration(statement.declaration as AstNode | null);
    } else {
      fromDeclaration(statement);
    }
  }
  return new Set(names);
}
