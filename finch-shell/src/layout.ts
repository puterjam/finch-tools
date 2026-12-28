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
