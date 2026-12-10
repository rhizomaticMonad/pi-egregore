# Primitive contracts

How to build a Tasks or Ask plugin against this suite without copying it. These
are the interfaces between independently loaded extensions; implementation
stays with its owner. Source of truth for the shared types is the `pi-agent-contracts` package,
imported as `pi-agent-contracts/dock`, `pi-agent-contracts/posted`,
`pi-agent-contracts/attention`, `pi-agent-contracts/copy`, and
`pi-agent-contracts/thought`.

A worked example is `examples/minimal-plan-dock`: one tool, one session entry,
one tool renderer, one validated snapshot, ~150 lines.

## What a primitive is here

A primitive is a Pi extension that:

- registers tools whose **parameters** are the public input contract;
- publishes versioned, **validated** events (`pi.events`) instead of exposing
  objects, components or callbacks;
- keeps state in **session entries** (`pi.appendEntry`) and its own preference
  file — never in this repository, and never in another component's store;
- works with the other components absent, falling back to its own UI.

Owning components: Tasks owns `tasks` and `/tasks`; Ask owns the question tools
and `/questions`; Egregore owns the editor, footer, transcript and the dock
that renders provider rows; Frame owns drawing primitives only.

## Ask contract

### Tools

| Tool | Mode | Parameters | Result `details` |
| --- | --- | --- | --- |
| `consult` | pauses for one to four answers; one question opens a focused form, several open a sequential form with Review | `{ questions: Array<{ question: string; label?: string; details?: string; options?: Option[]; multiSelect?: boolean; call?: Call }> }` (1–4) | `AskUserQuestionResultDetails` for one question, `BatchQuestionResultDetails` for several |
| `question_queue` | durable, does not pause | `{ op: "post" \| "list" \| "apply" \| "withdraw" \| "replace"; question?: Input; id?: string; revision?: integer ≥ 1; reason?: string; offset?: integer; limit?: integer 1–20 }` | `{ label, question, questions }` (no named type) |

`options` items use the exported `OptionSchema`: `{ label: string; value?: string; description?: string; tradeoff?: string }`. Optional `call` (`CallSchema`) carries the agent's explicit recommendation (`{ option, why, buys?, reversible?, confidence?, revisit? }`); legacy `recommended` / `suggestion` option fields remain accepted on input via `normalizeOptions`. `Input` is `{ question; details?; options?; multiSelect?; call?;
urgency: "blocking" | "deferred"; why; boundary; planId?; taskIds? }`, where `why`
and `boundary` are required: a durable question must say what waits.

`status` is one of `"answered" | "skipped" | "cancelled" | "unavailable" | "regenerate" | "clarification_requested"`.
A multi-question `consult` reports per-question skips through `skippedQuestionIndexes`, not a
batch status. Both pausing tools return `unavailable` outside an interactive TUI.

### Events

| Key | ID | Direction |
| --- | --- | --- |
| `POSTED.probe` | `pi-ask:posted:v1:probe` | consumer → Ask: publish your questions |
| `POSTED.update` | `pi-ask:posted:v1:update` | Ask → consumers: `QuestionSnapshot` |
| `POSTED.open` | `pi-ask:posted:v1:open` | consumer → Ask: open question `id` at `revision` |
| `POSTED.needed` | `pi-ask:posted:v1:needed` | consumer → Ask: linked work reached, make it blocking |
| `POSTED.catalogueProbe` | `pi-tasks:links:v1:probe` | Ask → Tasks: publish your plan catalogue |
| `POSTED.catalogue` | `pi-tasks:links:v1:update` | Tasks → consumers: `TaskCatalogue` |
| `POSTED.interaction` | `pi-egregore:interaction:v1` | any → all: `{ sessionId, id, active }`, an overlay is open |

`QuestionSnapshot = { version: 1; sessionId: string; available: boolean; questions: QuestionProjection[]; fault?: string }`.
`QuestionProjection` carries `id, revision, question, urgency ("blocking" | "deferred"), state, boundary, planId?, taskIds, responseStatus?, consequence?, replacementId?, neededNow?`.
`QuestionOpen = { version: 1; sessionId; id; revision }`.
`TaskCatalogue = { version: 1; sessionId; available; attentionHosted?; plans: { id, taskIds, title?, tasks?: { id, title }[] }[] }`.

Consumers validate with `isQuestionSnapshot` and `isTaskCatalogue` and filter on
`sessionId`; unknown or malformed payloads are ignored, not repaired.

### Delivered answers

An answer reaches the agent as a custom **message**, `customType: "pi-ask:answer-v1"`,
with `{ triggerTurn: true, deliverAs: "steer" }`, `display: true`, and
`details: { version: 2, questions, submissions }`, where each submission is
`{ id, submissionRevision }`. Older messages carry `{ label, question, id,
submissionRevision }` and remain readable. The `submissionRevision` distinguishes a
fresh submission from an already-delivered one.
`pi-ask:posted-v1` entries persist the question book; `pi-ask:posted-context-v1`
is hidden context, never a user message.

### Paused questions

**Pause and ask** and **rework** reach the agent as a custom **message**,
`customType: "pi-ask:pause-v1"`, with `{ triggerTurn: true, deliverAs: "steer" }`,
`display: true`, and `details: { version: 1, kind: "ask" | "rework", question?, activeId?, questions }`.
The questions stay in `awaiting`; drafts are persisted before the message and no
`PostedResponse` is created. This is an explicit non-answer: the agent answers the
person's question or reworks the set, then uses `question_queue replace/withdraw`
with the current revisions. Only the person can answer or skip.

### Stage machine

`awaiting → submitted → delivered → applied`. A saved draft keeps a question
`awaiting`; `withdrawn` and `replaced` are reachable from `awaiting` only.

| Transition | Guard |
| --- | --- |
| new → `awaiting` | `post` |
| `awaiting` → `awaiting` | `draft` saves the validated draft; revision increments |
| `awaiting` → `awaiting` | `needed` escalates an unresolved deferred question to blocking |
| `awaiting` → `submitted` | a response exists; `submissionRevision = revision + 1`; draft is dropped |
| `submitted` → `delivered` | the message was delivered |
| `delivered` → `applied` | response status is `answered` and a consequence is recorded |
| `awaiting` → `replaced` | a replacement question is posted, `replacementId` points forward |
| `awaiting` → `withdrawn` | a reason is recorded |

A final question never retains an editable draft. Once a response is recorded,
`withdraw` and `replace` are rejected: deliver it, or leave the question open.
A legacy record with a response on a final stage remains readable; a record that
already contains a final draft fails validation and needs a branch change or an
explicit migration. The transitions are not accepted again. `unresolved` means
`awaiting | submitted`; a delivered answer is resolved.

**Skipped, clarification and unavailable are not approval.** The skip text says
the answer "remains unknown, not agreement or consent"; only a delivered
`answered` response may be reported applied, and `apply` on anything else throws.
Tasks are never completed automatically as a consequence of an answer.

## Tasks contract

### Tool

`tasks` accepts `op: "plans" | "create" | "select" | "rename" | "archive" | "list" | "add" | "update"`,
plus optional `planId`, `title`, `items`, `id`, flat update fields
(`status`, `phase`, `doneWhen`, `dependsOn`, `reason`, `note`, `evidence`),
grouped or string-valued `changes` (which also accepts `blockerOwner` and `unblockWhen`),
`offset`, and `limit`. `executionMode: "sequential"`, `renderShell: "self"`.

Reads: `plans` and `list`. Writes apply to live state (and fail closed when history is unreadable).

Result `details` by branch:

- `plans` → `{ plans, plan? }`, where each plan is the `planInfo()` return shape `{ id, title, current, state, counts, createdAt, updatedAt }` with `state: "open" | "closed" | "completed" | "archived"`;
- everything else → `{ plan?, planId?, title? }`.

### Storage

| Key | Record | Status |
| --- | --- | --- |
| `pi-tasks:plans-v2` | `PlanBook` `version: 4` | written |
| `pi-tasks:plan-v1` | `Plan` `version: 1` | read-only legacy, migrated in memory |

The `plans-v2` key is kept even though the record is version 4 so an older reader
sees an unsupported version and fails closed instead of restoring stale data.
Versions 2 and 3 carried a requirement ledger; it is validated on restore, then
discarded.

```ts
Task      = { id, title, status, phase, doneWhen, dependsOn, reason, note, noteBy, evidence, userClosed, updatedBy, updatedAt }
Status    = "pending" | "active" | "blocked" | "done" | "cancelled"
Plan      = { version: 1, revision, nextId, tasks, userCleared }
PlanBook  = { version: 4, revision, nextPlanId, selectedId, plans, userCleared }
SavedPlan = { id, title, state, createdAt, updatedAt, closedAt, archivedAt, archivedBy }
```

A plan closes when every task is `done` or `cancelled`; there is no coverage
state.

### Dock provider contract

| Key | ID | Direction |
| --- | --- | --- |
| `DOCK.probe` | `pi-home:dock:v1:probe` | provider → host: `{ version: 1, sessionId }` |
| `DOCK.host` | `pi-home:dock:v1:host` | host → providers: `DockHost` |
| `DOCK.update` | `pi-home:dock:v1:update` | provider → host: `DockSnapshot` |
| `DOCK.ack` | `pi-home:dock:v1:ack` | host → provider: `DockAck { version: 1, sessionId, id, mounted }` |

`DockHost = { version: 1; sessionId; available: boolean; colors?: DockColors }`.
`DockSnapshot = { version: 1; sessionId; id; title; rows: DockRow[]; hint?; summary?; more?; overview?: TaskOverview; kind?: "checklist" | "panel" }`,
`DockRow = { text, tone? }` with `tone: "text" | "muted" | "accent" | "success" | "warning" | "error"`.
`TaskOverview` carries `revision, planId?, total, done, blocked, cancelled, activeId?, activeRef?, activeTitle?, questions?`. `activeId` is the Tasks task id; `activeRef` is the generic provider item id, so a Plan Ledger step (`S3`) can use the same checklist frame.
Helpers: `isSnapshot`, `isHost`, `validOverview`, `cleanText`, `wrapDockRows`, `layoutDock`, `fitDock`, `MAX_DOCK_ROWS`.

A snapshot carries a provider's whole open list, not one screenful: the host
bounds physical rows with `layoutDock`/`fitDock` against the terminal. The wire
bound is `MAX_DOCK_ROWS` (202) — Tasks' 100-task limit, one phase header per
task, and the two leading question rows — so `isSnapshot` refuses only an
unbounded payload. A refused snapshot is answered with `DOCK.ack`
`mounted: false`, and the host withdraws that provider's rows: silence is never
a mount, or the last accepted plan stays frozen on screen.

The wire IDs keep the historical `pi-home:dock:v1` prefix; the owner is now
Egregore. A provider that receives no `DOCK.host` must render its own fallback —
`mounted` starts `false` and only a host `DockAck` sets it.

## Attention contract

`/portal` owns Rex reads and the per-session/block visit book; Egregore owns only
the Composer wording. The snapshot is data, not a second roster: names and counts,
never prompts or model output.

| Key | ID | Direction |
| --- | --- | --- |
| `ATTENTION.request` | `pi-portal:attention:v1:request` | consumer → portal: `AttentionRequest` |
| `ATTENTION.update` | `pi-portal:attention:v1:update` | portal → consumers: `AttentionSnapshot` |

`QUESTION_ATTENTION` is a separate data-only contract for Ask's question
surface and the text-me gateway; it is not the portal snapshot.

| Key | ID | Direction |
| --- | --- | --- |
| `QUESTION_ATTENTION.update` | `pi-agent-contracts:attention:v1:update` | question surface → transport: `AttentionUpdate` |
| `QUESTION_ATTENTION.reply` | `pi-agent-contracts:attention:v1:reply` | transport → question surface: `AttentionReply` |
| `QUESTION_ATTENTION.ack` | `pi-agent-contracts:attention:v1:ack` | question surface → transport: `AttentionAck` |

The question transport validates both envelopes; a malformed or stale reply is
rejected rather than applied. The portal's `ATTENTION` events and these events
share the module but never the same event ID, so both surfaces can load
together.

```ts
AttentionSnapshot = { version: 1; sessionId: string; available: boolean; at: number;
  agents: AttentionAgent[]; counts: AttentionCounts; fault?: string }
AttentionAgent = { blockId: string; name: string;
  state: "blocked" | "error" | "done" | "working" | "idle" | "unknown";
  attention: "waiting" | "unread" | "read" | "working" | "idle" | "unknown";
  kind?: "question" | "permission" | "auth"; message?: string; tabLabel: string;
  current: boolean; updatedAt: number }
AttentionCounts = { waiting: number; unread: number; read: number; working: number;
  failed: number; idle: number }
```

`waiting` is blocked on the person; `unread` is a finished or failed report newer
than its recorded visit; `read` is the same report already seen. Consumers call
`isAttentionSnapshot`, filter on `sessionId`, and keep their local state when
`available` is false or no snapshot arrives. `attentionSummary` is the compact
Composer wording; the caller owns colour and placement. A portal writes the visit
book atomically per block and ignores a malformed visit: the safe side is unread,
never a claimed read.

## Thought & external-launcher contract

`pi-agent-contracts/thought` connects an external thought manager (such as Chronomancer / `rune-weaver`) or workspace multiplexer to a spawned Pi session ("one Pi terminal per thought") without runtime coupling between repos.

| Key | ID | Direction |
| --- | --- | --- |
| `THOUGHT.probe` | `pi-thought:v1:probe` | consumer → launcher/runtime: publish current thought context |
| `THOUGHT.context` | `pi-thought:v1:context` | launcher/runtime → consumers: `ThoughtContext` |
| `THOUGHT.status` | `pi-thought:v1:status` | runtime/portal → consumers & out-of-process status file: `ThoughtStatus` |

Bootstrap environment variables parsed by `readThoughtEnv`: `CHRONOMANCER_THOUGHT_ID` / `PI_THOUGHT_ID`, `CHRONOMANCER_THOUGHT_TITLE` / `PI_THOUGHT_TITLE`, `CHRONOMANCER_WORMHOLE` / `PI_THOUGHT_WORMHOLE`, `CHRONOMANCER_DAY` / `PI_THOUGHT_DAY`, `PI_THOUGHT_LAUNCHER`, and optional `PI_THOUGHT_STATUS_DIR` (atomic JSON status files for Chronomancer's Orbit badges). `AttentionAgent.blockId` accepts `block:`, `thought:`, `pane:`, and `agent:` prefixes so non-Rex launchers can participate in Composer attention alongside Rex.

## Compatibility rules

1. **IDs carry `:vN`.** An ID is never reused for a different payload shape.
2. **Compatible additions:** a new optional field, a new `op`, a new event, or a
   new row `tone`. Consumers ignore unknown fields and unknown `op` values.
3. **Breaking changes need `:vN+1`:** renaming, removing or redefining a field or
   `op`, or changing a validator to reject something it previously accepted.
4. **Consumers validate.** Use the exported guards (`isSnapshot`, `isHost`,
   `isQuestionSnapshot`, `isTaskCatalogue`, `validOverview`) on every inbound
   payload, and drop what fails. Never trust `sessionId` from another session.
5. **Probes are always answered.** A host answers every `DOCK.probe` with a
   `DockHost`, including `available: false` when it cannot render; a provider
   probes on session start and republishes when a host appears. Neither waits for
   the other to be loaded.
6. **Never assume the other component is loaded.** No direct imports across
   component directories: shared shapes come from `pi-agent-contracts` only.
7. **A display contract changes no state.** Snapshots and projections are
   read-only views; nothing here writes plans, answers or preferences.

## Host internals

Egregore reads these private symbols and degrades gracefully when one is
missing. `tests/host-shapes.test.mjs` asserts every one of them, naming the file
to update. Nothing outside Egregore's adapters may read them.

A plugin author should reach for `pi.registerToolRenderer` first: it is the
supported seam for replacing how a tool call is drawn, it needs no private
access, and Pi wraps renderer components in a `MouseRegion` that toggles
`expanded` for you. This suite keeps its transcript card on guarded internals
instead, for a measured reason: Pi prepends an empty row to every self-shell
renderer and wraps default-shell renderers in a padded, tinted Box, so the same
card occupies 4 rows through the resolver where it occupies 3 today, and every
card would gain a blank row regardless of the user's density preference. The
suite's card is also one frame across call and result, which Pi renders as two
sibling slots. Copy the seam when your surface can be drawn per call and per
result; copy nothing from the patch path.

| Symbol | Read by | Fallback when missing |
| --- | --- | --- |
| `ToolExecutionComponent.prototype.render/handleMouse/invalidate` | `activity-blocks.ts` | native tool card |
| `ToolExecutionComponent` own `args`, `result`, `expanded`, `isPartial`, `cwd` | `activity-blocks.ts` | native tool card |
| `Container.prototype.render` and Pi 1.6 `childLines` layout | `native/selection.ts`, `native/shapes.ts` | native selection text |
| `TuiAltScreen.prototype.getSelectionBounds/getSelectionColumns/getActiveSelectionText` | `native/selection.ts` | native selection text |
| Pi 1.6 rendered overlay layout records | `native/selection.ts` | native selection text |
| `TuiAltScreen.prototype.render/doRender`, `TuiMainScreen.prototype.doRender`, instance `terminal.write/hideCursor/showCursor` | `paint-guard.ts` | unclipped repaint |
| `UserMessageComponent` / `AssistantMessageComponent` prototype `render`, assistant own `lastMessage`, `isStreaming`, `contentContainer.children` | `native-message-adapter.ts`, `sent-messages.ts` | native message layout |
| `create*ToolDefinition("")` factories, compared by identity | `activity-blocks.ts` | every card stays native |

Upgrade procedure: run `node --test tests/host-shapes.test.mjs` against the new
host. A failure names the symbol and the file; update that adapter, keep the
fallback working, then re-run `npm test`.
