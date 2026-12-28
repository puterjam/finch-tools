export type SplitAxis = 'row' | 'column';
export type SplitDirection = 'right' | 'left' | 'down' | 'up';

export interface LeafNode {
  kind: 'leaf';
  id: string;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  axis: SplitAxis;
  first: LayoutNode;
  second: LayoutNode;
  ratio: number;
}

export type LayoutNode = LeafNode | SplitNode;

export function containsLeaf(node: LayoutNode, id: string): boolean {
  return node.kind === 'leaf' ? node.id === id : containsLeaf(node.first, id) || containsLeaf(node.second, id);
}

export function firstLeaf(node: LayoutNode): string {
  return node.kind === 'leaf' ? node.id : firstLeaf(node.first);
}

export function splitLeaf(
  node: LayoutNode,
  targetId: string,
  newLeafId: string,
  splitId: string,
  direction: SplitDirection,
): LayoutNode {
  if (node.kind === 'leaf') {
    if (node.id !== targetId) return node;
    const existing: LeafNode = { ...node };
    const added: LeafNode = { kind: 'leaf', id: newLeafId };
    const newFirst = direction === 'left' || direction === 'up';
    return {
      kind: 'split',
      id: splitId,
      axis: direction === 'left' || direction === 'right' ? 'row' : 'column',
      first: newFirst ? added : existing,
      second: newFirst ? existing : added,
      ratio: 0.5,
    };
  }
  if (containsLeaf(node.first, targetId)) {
    return { ...node, first: splitLeaf(node.first, targetId, newLeafId, splitId, direction) };
  }
  if (containsLeaf(node.second, targetId)) {
    return { ...node, second: splitLeaf(node.second, targetId, newLeafId, splitId, direction) };
  }
  return node;
}

/** Remove one leaf and collapse its parent. Returns undefined for the last leaf. */
export function removeLeaf(node: LayoutNode, targetId: string): LayoutNode | undefined {
  if (node.kind === 'leaf') return node.id === targetId ? undefined : node;
  if (node.first.kind === 'leaf' && node.first.id === targetId) return node.second;
  if (node.second.kind === 'leaf' && node.second.id === targetId) return node.first;
  if (containsLeaf(node.first, targetId)) {
    const first = removeLeaf(node.first, targetId);
    return first ? { ...node, first } : node.second;
  }
  if (containsLeaf(node.second, targetId)) {
    const second = removeLeaf(node.second, targetId);
    return second ? { ...node, second } : node.first;
  }
  return node;
}

export function clampSplitRatio(ratio: number, available: number, minimum: number): number {
  const minRatio = available > minimum * 2 ? minimum / available : 0.1;
  return Math.max(minRatio, Math.min(1 - minRatio, ratio));
}

export function collectLeaves(node: LayoutNode, out: string[] = []): string[] {
  if (node.kind === 'leaf') out.push(node.id);
  else {
    collectLeaves(node.first, out);
    collectLeaves(node.second, out);
  }
  return out;
}

export function maxSequence(node: LayoutNode, prefix: string): number {
  let max = 0;
  const check = (id: string) => {
    if (!id.startsWith(prefix)) return;
    const value = Number(id.slice(prefix.length));
    if (Number.isInteger(value) && value > max) max = value;
  };
  const walk = (current: LayoutNode) => {
    check(current.id);
    if (current.kind === 'split') {
      walk(current.first);
      walk(current.second);
    }
  };
  walk(node);
  return max;
}

const VALID_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_PERSISTED_LEAVES = 16;

function renameLeaf(node: LayoutNode, fromId: string, toId: string): LayoutNode {
  if (node.kind === 'leaf') return node.id === fromId ? { kind: 'leaf', id: toId } : node;
  return {
    ...node,
    first: renameLeaf(node.first, fromId, toId),
    second: renameLeaf(node.second, fromId, toId),
  };
}

/**
 * Validate an untrusted persisted layout tree and ensure it contains a `main`
 * leaf so the initial pane can attach to it without spawning an orphan PTY.
 */
export function sanitizeLayout(raw: unknown): LayoutNode | undefined {
  const leafIds = new Set<string>();
  const splitIds = new Set<string>();

  const parse = (value: unknown, depth: number): LayoutNode | undefined => {
    if (depth > 12 || !value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (record.kind === 'leaf') {
      if (typeof record.id !== 'string' || !VALID_ID.test(record.id) || leafIds.has(record.id)) return undefined;
      if (leafIds.size >= MAX_PERSISTED_LEAVES) return undefined;
      leafIds.add(record.id);
      return { kind: 'leaf', id: record.id };
    }
    if (record.kind === 'split') {
      if (typeof record.id !== 'string' || !VALID_ID.test(record.id) || splitIds.has(record.id)) return undefined;
      if (record.axis !== 'row' && record.axis !== 'column') return undefined;
      const ratio = Number(record.ratio);
      if (!Number.isFinite(ratio)) return undefined;
      splitIds.add(record.id);
      const first = parse(record.first, depth + 1);
      const second = parse(record.second, depth + 1);
      if (!first || !second) return undefined;
      return {
        kind: 'split',
        id: record.id,
        axis: record.axis,
        ratio: Math.max(0.1, Math.min(0.9, ratio)),
        first,
        second,
      };
    }
    return undefined;
  };

  const parsed = parse(raw, 0);
  if (!parsed) return undefined;
  if (containsLeaf(parsed, 'main')) return parsed;
  return renameLeaf(parsed, firstLeaf(parsed), 'main');
}
