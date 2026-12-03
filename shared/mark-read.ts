// Which unread agents a "Mark as read" covers: the row's own agent and every agent below it.
import { rowAgents, type ProjectTree, type TreeNode } from "./tree";

/** Unread agent keys in these rows and below them, each once, in tree order. */
export function unreadAgentsIn(nodes: readonly TreeNode[], unread: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      for (const agent of rowAgents(node)) {
        if (unread.has(agent) && !seen.has(agent)) {
          seen.add(agent);
          out.push(agent);
        }
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/** Every row by key, for looking a row up from a menu. */
export function indexNodes(blocks: readonly ProjectTree[]): ReadonlyMap<string, TreeNode> {
  const map = new Map<string, TreeNode>();
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      map.set(node.key, node);
      walk(node.children);
    }
  };
  for (const block of blocks) walk(block.roots);
  return map;
}
