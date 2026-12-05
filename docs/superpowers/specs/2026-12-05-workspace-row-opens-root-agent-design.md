# Workspace row opens its own session

Date: 2026-12-05
Size: small change

## Intent and why

One sidebar row stands for one workspace. Clicking that row today calls
`view.navigation.openWorkspace(reference)`, and Paseo answers that call by restoring the tab the
workspace was last left on. When a main agent has started several sub-agents, all of those
sub-agent sessions are tabs of the same workspace, so the row often lands on a sub-agent session
and there is no one-click way back to the main session; the user has to click the tab strip in the
right pane.

## Goal

Clicking a workspace row opens the workspace's main session (its root agent). Clicking a
sub-agent's own row still opens that sub-agent. Then every row opens the session the row stands
for.

## Non-goals

- No change to the pinned section: `client/sidebar/pinned-section.tsx` already opens the root agent
  when the pinned row has one.
- No new menu item for restoring the workspace's last tab. Empty workspaces keep
  `openWorkspace`, because an empty workspace has no agent to open.
- No change to which rows exist, to folding, to selection, or to the status marks.

## Decision

Approach A, picked by the user over two alternatives:

- B, keep the current press behaviour and add a "back to the main session" hover button or menu
  item. Rejected: the expected action stays behind a second step.
- C, restore the last tab when the row is outside the workspace and open the root agent when the
  row is already inside the workspace. Rejected: one row gives two different results depending on
  screen state the user has to remember.

## What changes

`client/tree/session-rows.tsx`, in the workspace row:

```ts
const open_ = () => {
  if (rootAgent) ctx.view.navigation.openAgent(rootAgent);
  else if (reference) ctx.view.navigation.openWorkspace(reference);
};
```

`rootAgent` is already computed on that row from `node.agentKey` through `ctx.agentRefs`, and the
row's provider mark, title fallback and pin already read from the same agent.

## Accepted cost

A workspace that holds more than one root agent (a second chat started in the same workspace) draws
only the first root agent as the row; the others are tabs with no rows. Clicking the row now
always opens the first root agent, so "resume the tab I last used" is gone for that case. The user
has not reported that case. If it becomes real, the escape hatch is a workspace-row menu item that
calls `openWorkspace` for "the tab I last used", added as its own change.

## Verification

- `npm run typecheck` and `npm test`.
- Manual, in Paseo: a workspace whose main agent started two sub-agents, with a sub-agent tab
  focused. Click the workspace row: the main session comes up. Click a sub-agent's row: that
  sub-agent comes up. Click an empty workspace's row: the workspace opens.

## Docs

- `OVERVIEW.md` and `OVERVIEW.zh-CN.md`: the line describing one row per workspace gains a clause
  that the row opens the workspace's first agent (the main session), not the last tab.
- `CHANGELOG.md`, under Unreleased: behaviour change.
