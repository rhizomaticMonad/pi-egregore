# pi-agent-contracts

Data-only contracts that let independently loaded Pi extensions describe work to each other without importing each other's implementation: TypeScript types, runtime validators, layout helpers, and versioned `pi.events` IDs.

No components, callbacks, settings writers, or plan/answer mutations live here — a consumer validates what it receives and renders it itself.

## Subpaths

| Subpath | Purpose | Key exports |
| --- | --- | --- |
| `pi-agent-contracts/dock` | Egregore / Tasks / Plan Ledger dock protocol (`kind?: "checklist" \| "panel"`, `TaskOverview`) | `DOCK`, `isSnapshot`, `isHost`, `validOverview`, `wrapDockRows`, `layoutDock`, `fitDock`, `MAX_DOCK_ROWS` |
| `pi-agent-contracts/posted` | Ask posted-question snapshots, Tasks link catalogue, and non-blocking overlay interaction tags | `POSTED`, `isQuestionSnapshot`, `isTaskCatalogue`, `isInteractionEvent` |
| `pi-agent-contracts/attention` | Portal-to-Composer multi-agent attention (`ATTENTION`, supporting `block:`, `thought:`, `pane:`, `agent:` IDs) and Ask-to-transport notifications (`QUESTION_ATTENTION`) | `ATTENTION`, `QUESTION_ATTENTION`, `isAttentionSnapshot`, `isQuestionAttentionUpdate` |
| `pi-agent-contracts/copy` | Semantic fullscreen-copy cell projections (`rememberFrameCopy` marks rails, edges, inset, and padding as decoration while keeping body cells copyable) | `CopyLines`, `rememberFrameCopy`, `projectFrameCopy`, `projectRailCopy` |
| `pi-agent-contracts/thought` | One-terminal-per-thought launcher protocol (Chronomancer, Rex, tmux) for auto-naming thought sessions and publishing out-of-process status JSON | `THOUGHT`, `isThoughtContext`, `isThoughtStatus`, `readThoughtEnv`, `thoughtBadge`, `thoughtStatusFilename` |

Compatibility is versioned by the `:vN` suffix inside each event ID, so a breaking field shape is published under a new ID rather than redefining an existing one.
