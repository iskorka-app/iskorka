export interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface ParentLink {
  parent: AstNode;
  key: string;
}

export interface AstIndex {
  parentOf: Map<AstNode, ParentLink>;
  /** Every node, keyed by its end offset; used to find what ends at a probe anchor. */
  nodesByEnd: Map<number, AstNode[]>;
  /** Block statements keyed by the offset of their opening brace. */
  blocksByStart: Map<number, AstNode>;
  /** Every call expression, in source order of their start. */
  calls: AstNode[];
  /** Every loop statement (for, for-in, for-of, while, do-while). */
  loops: AstNode[];
}

export const LOOP_TYPES: ReadonlySet<string> = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);

export function isAstNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string' && typeof (value as AstNode).start === 'number';
}

export function indexAst(program: AstNode): AstIndex {
  const parentOf = new Map<AstNode, ParentLink>();
  const nodesByEnd = new Map<number, AstNode[]>();
  const blocksByStart = new Map<number, AstNode>();
  const calls: AstNode[] = [];
  const loops: AstNode[] = [];

  const link = (child: unknown, parent: AstNode, key: string): void => {
    if (child === null || typeof child !== 'object' || typeof (child as AstNode).type !== 'string') return;
    parentOf.set(child as AstNode, { parent, key });
    visit(child as AstNode);
  };

  // Hot path (runs for every node of every draft on each keystroke): plain
  // for…in and inline checks instead of Object.entries and helper calls.
  function visit(node: AstNode): void {
    const sameEnd = nodesByEnd.get(node.end);
    if (sameEnd) sameEnd.push(node);
    else nodesByEnd.set(node.end, [node]);
    if (node.type === 'BlockStatement') blocksByStart.set(node.start, node);
    if (node.type === 'CallExpression') calls.push(node);
    else if (LOOP_TYPES.has(node.type)) loops.push(node);

    for (const key in node) {
      const value = node[key];
      if (value === null || typeof value !== 'object') continue;
      if (Array.isArray(value)) {
        for (const child of value) link(child, node, key);
      } else {
        link(value, node, key);
      }
    }
  }
  visit(program);
  return { parentOf, nodesByEnd, blocksByStart, calls, loops };
}
