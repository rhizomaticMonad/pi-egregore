# Egregore dock v1

A small optional integration contract, not a replacement UI framework. Runtime definitions live in the `pi-agent-contracts` workspace package (`pi-agent-contracts/dock`), outside either extension directory. This suite is checkout-loaded; the old personal-agent directory is not its runtime authority. Egregore or Tasks can be disabled independently without deleting the shared adapter.

## Ownership

Egregore owns editor/header/footer composition and its above-editor widget. A provider owns its state, commands, tool behavior, and fallback widget. Providers send **display data**, not components, callback code, or terminal escape sequences.

The first consumer is `pi-tasks`. Egregore works without it; Tasks works without Egregore. Disabling Tasks withdraws its rows and disables its own behavior. Disabling Egregore announces unavailability so providers can use their native views.

## Event handshake

Use `pi.events`:

| Channel | Payload / effect |
| --- | --- |
| `pi-home:dock:v1:probe` | Provider asks whether a host is installed |
| `pi-home:dock:v1:host` | `{ version: 1, sessionId, available, colors? }` |
| `pi-home:dock:v1:update` | `{ version: 1, sessionId, id, title, rows, hint?, summary?, more?, overview?, kind? }` |
| `pi-home:dock:v1:ack` | `{ version: 1, sessionId, id, mounted }` |

`rows` contains `{ text, tone?, kind?, ref? }`; tone is `text`, `muted`, `accent`, `success`, `warning`, or `error`, optional `kind` is `"question" | "header" | "task"`, and optional `ref` identifies a clickable/focusable item (such as a posted question ID or plan step). Optional `kind` on the snapshot (`"checklist" | "panel"`) tells the host whether to apply the checklist frame budget (`"checklist"` is used by Tasks and Plan Ledger). An empty rows array withdraws the provider's panel; the host may keep the most recent Tasks snapshot (for the composer active-task hint) while `mounted` stays false, so nothing is drawn. The optional color map includes those six roles plus `base` and `panel`, as concrete six-digit hex colors.

Register handlers during factory loading; publish only with an active session context. Probe on session start, and republish on an available-host announcement. Egregore also announces when enabled/disabled or its look changes. This handles either extension startup order. Use a stable namespaced provider ID and the current `ctx.sessionManager.getSessionId()`; reject other sessions and unknown protocol versions.

After an acknowledgement, suppress your own fallback while `mounted` is true. A rejected `update` is acknowledged with `mounted: false` (and the host withdraws the rows it can no longer vouch for), so a provider must not treat silence as a mount. On host unavailability, immediately show your fallback again. Remove your rows on shutdown. Pi owns event subscription teardown at runtime replacement; each extension must still release its own UI/resources and stop using old contexts.

## Bounds and semantics

- The host accepts at most six provider IDs, in insertion order.
- A snapshot carries the provider's **whole open list**, not one screenful: the host decides what fits. Optional `more` is the number of additional records the provider itself omitted from those rows; optional `summary` is a short, quiet right-aligned header label.
- The wire bound is `MAX_DOCK_ROWS` (202) exported by `pi-agent-contracts/dock`: Tasks' 100-task plan limit, one phase header per task, and the two question rows that lead the list. It exists only to stop an unbounded payload, so it must clear the largest list a provider can legitimately produce — a producer limit must stay below it. `isSnapshot` rejects anything larger.
- Every snapshot uses one wrapping rule. `wrapDockRows` gives each row the lines its own text needs: a row renders whole or yields to the budget, so a narrow pane shows fewer tasks instead of shorter ones. Questions and the active row claim their lines first, and kept rows keep their source order. Only a row taller than the entire dock is cut, and its last line then ends in an ellipsis. There is no provider-selected focus or compact layout: `title`, `summary`, `rows`, `hint` and `more` are shown as sent.
- `fitDock` reserves a `+ N more · <hint>` row only when necessary, including both host-hidden and provider-omitted rows in the count. Do not send an overflow message as a data row as well. It is the row-count helper for a host that lays rows out itself; `layoutDock` is the line-aware path both shipped hosts use.
- Generic non-checklist providers share a bounded row budget scaled to the terminal (`4`–`9` rows, shared across multiple providers) and supply a command hint for full details.
- Checklist providers (`kind: "checklist"`, such as Tasks and Plan Ledger) own a **fixed** share of the pane in both hosts: `taskDockBudget` in `lib/task-frame.ts` gives them the title rail, up to eight task rows, and the hint rail (`TASK_DOCK_ROWS = 10`). They do not grow with the terminal or the transcript, so the work stays visible while the conversation keeps the rest; a plan taller than that keeps its recorded active row and counts the remainder in `+ N more`. Only a pane too short to leave the editor its rows reduces the checklist further. There is no size-triggered fold to a summary line.
- `mounted` means the host accepted ownership of the display, **not** a guarantee that every row is visible at every terminal size.
- Widgets and text never mutate task state. A row saying “done” is not a verification event.
- Terminal controls are stripped and text is measured/clipped by terminal-cell width.
- The current version has no action callbacks, arbitrary per-provider layout, reserved transcript sidebar, priority arbitration, or shared state database. Add those only for a concrete need.

The bus is local to trusted extensions in the same pi process. Provider IDs are not authenticated, and this is not a sandbox/security boundary.
