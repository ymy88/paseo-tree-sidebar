// Which session pressing a workspace row opens.
import type { AgentRef, WorkspaceRef } from "@getpaseo/plugin/client";

/** The part of the host's client-owned navigation a workspace row uses. */
export interface RowNavigation {
  openAgent(ref: AgentRef): void;
  openWorkspace(ref: WorkspaceRef): void;
}

/**
 * A workspace row stands for the workspace's root agent, so pressing the row opens that agent's
 * session. Paseo's `openWorkspace` would instead restore the tab the workspace was last left on,
 * and with sub-agents running those tabs are their sessions, so the row would often land somewhere
 * else. Only a workspace with no agent of its own has nothing else to open.
 */
export function openWorkspaceRow(
  navigation: RowNavigation,
  rootAgent: AgentRef | null | undefined,
  reference: WorkspaceRef | null | undefined,
): void {
  if (rootAgent) navigation.openAgent(rootAgent);
  else if (reference) navigation.openWorkspace(reference);
}
