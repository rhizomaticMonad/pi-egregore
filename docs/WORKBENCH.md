# The workbench

**A workbench, not a pile of plugins.** You bring an idea; the bench already knows which tools are loaded, which surfaces they draw on, who owns each fact, where each preference is saved, and what happens when a piece is absent. The record is [`workbench.json`](../workbench.json). The hard visual and integration rules are in [DESIGN-LANGUAGE.md](DESIGN-LANGUAGE.md). The audit is `npm run test:workbench`.

This page explains how to use the bench without re-deriving the architecture each time. It is the first thing to read before adding an extension, a tool, a command or a surface.

## What the bench records

`workbench.json` is a reviewed fact, not a generated cache. It has nine parts:

| Part | What it answers |
| --- | --- |
| `packages` | Which Pi packages load, from which manifest, with which extension entries and required deploy commands. |
| `owners` | Which component owns which domain, state and lifecycle. |
| `surfaces` | Where each visible surface lives, its placement (`input`, `panel`, `dock`, `transcript`, `chrome`), its settings and its native fallback. |
| `tools` | Every registered tool, its owner, registrar, renderer, shell mode and fallback. |
| `commands` | Every registered command and its owner. |
| `settings` | Every persisted file, its owner, version, scope and save mode. |
| `nativeAdapters` | Every guarded Pi-native adaptation, its source, fallback and canary. |
| `previews` | Which real surface a preview module mounts. |
| `vendored` | The only permitted copies of shared primitives, with the reason. |

A change that adds, removes or renames any of these updates the record in the same commit. The audit fails when the record and the loaded extensions disagree.

## Walk the bench before you design

The sequence is deliberately boring. It is what keeps the person from having to explain the same stack again.

1. **Read the request literally.** Keep the person's words. Name the outcome and the observable finish line.
2. **Find the owners.** Search `workbench.json` for the nouns in the request: plans, questions, tasks, context, attention, appearance, settings. The owner table says who is allowed to change the fact.
3. **Find the surface.** Look at `surfaces` and the owning guide. Decide whether the idea is a new row in an existing surface, a new adapter on an existing surface, or genuinely a new surface.
4. **Find the settings authority.** If the idea persists anything, name the one file and version. If it wants a second live setting for an existing field, stop; that is a law violation.
5. **Find the fallback.** Read the surface's `fallback`. If the new behavior would break that path, the design is incomplete.
6. **Write the contract.** Owner, placement, content, state, settings, fallback, keys, mouse, lifecycle, evidence. Put it in the plan before code.
7. **Build the smallest slice.** Keep the native path working. Add the focused tests.
8. **Update the record and the owning guide.** Then run the audit.

If the bench record does not answer a question, that is a documentation defect. Fix the record in the same change instead of asking the person to remember.

## How the current stack fits

The bench is intentionally layered. Read it from the bottom up:

```text
Pi host: session, model loop, native editor, tool execution, MCP, resource loading
  └─ pi-agent-contracts: versioned data-only protocols (dock, posted questions, attention, copy, thought)
       └─ pi-frame: passive drawing/presentation primitives (no state, no input, no timers)
            └─ Egregore: Composer, chrome, dock host, transcript adapters, native adapters, /egregore
                 ├─ Tasks: plans, tasks, /tasks, fallback dock, transcript rows
                 ├─ Ask: consult, question_queue, answer sheet, posted state, transcript cards
                 └─ Plan Ledger: /plan, append-only plan document, plan tools, review, inspector
```

Beside the suite, the `personal` package loads portable extensions. They use the same laws and the same record, but they do not become suite owners just because they ship together:

- **Context** (`/context`): a panel over the transcript; local attribution only.
- **Pi Diff** (`/diff`): the repository workbench (Changes, Branches, Commits, Stash), the review stream, the activity ledger and this session's edit/write baselines.
- **Plan Ledger** (`/plan`): planning state and its own transcript surfaces; approval hands live status to Tasks.
- **Portal** (`/portal`): a Rex roster; it publishes attention and keeps its visit book, but Egregore owns the Composer presentation.
- **Rex orchestration** (`rex`, `irc`, `/rex`): spawning named subagents in Rex tabs under `pi-rex.json` v1's host/root/depth/model rules, plus the same-machine agent mailbox; Portal stays the read-only roster and attention owner.
- **Recall**: returns an interrupted prompt to the Composer through a one-row, non-capturing ghost band.
- **Text Me** (`/textme`, `text_me`): per-session iMessage attention; no visual surface.
- **At-path navigation** and **Session ID**: completion and `/sid`; no visual surface.

The detailed ownership, data flow and compatibility boundary are in [ARCHITECTURE.md](ARCHITECTURE.md). The appearance rooms are in [SURFACES.md](SURFACES.md). The primitive contracts are in [PRIMITIVES.md](PRIMITIVES.md).

## Adding a piece to the bench

### A new tool

1. Choose the owner. A tool that changes plans belongs to Tasks or Plan Ledger; a tool that asks belongs to Ask; a tool that only reports belongs to its own extension.
2. Register it through the owner's existing registrar. Do not create a second extension entry just for one tool.
3. Decide how it draws:
   - a collapsed row through `toolRows` (`renderShell: "self"` if the tool owns the whole row);
   - an owner-approved adapter that preserves expansion and mouse;
   - native Pi rendering with a recorded reason.
4. Add the `tools` row to `workbench.json`.
5. Test call, result, expanded, failed and missing-result shapes. If the tool asks a question, it must use Ask's `consult` or `question_queue`; it may not draw its own question.

### A new command

1. Decide whether it is operational (a preference/control) or a surface entry. Operational commands save immediately and separately; appearance stays in `/egregore`.
2. Register it with the owner. Add the `commands` row.
3. Add it to the package's `egregoreSync.requiredCommands` if the deploy check must prove it loads.
4. Non-TUI behavior must be a notification or a plain-text result, not a failed custom component.

### A new surface

1. Pick a placement. The placement decides mounting, weight and height.
2. Reuse the owner's existing room or panel before creating a new one.
3. Declare the settings file/version or explicitly say "no persisted settings".
4. Declare the fallback and the lifecycle boundaries.
5. Add the `surfaces` row with `mount`, `fallback`, `settings` and a test path.
6. Build the pure row/frame test first, then the host integration test. Preview the real surface.

### A new extension

A new extension is the last resort. It is justified only when the piece has an independent install, lifecycle or state authority that cannot live in an existing owner. If it is justified:

- add the package/extension entry to `workbench.json`;
- add the owner, surfaces, tools, commands and settings it introduces;
- add its required deploy commands;
- add its cold-load, standalone and fallback tests;
- add it to the documentation index and the changelog;
- prove it does not register a second copy of an existing tool, command, settings field or surface.

## The audit

`npm run test:workbench` is a real test, not a linter with opinions. It:

- cold-loads every declared extension entry through the installed Pi host;
- compares the loaded tools and commands with `workbench.json`;
- checks each tool's renderer strategy and shell mode against its registration;
- checks every surface's placement, mount path and fallback;
- checks every settings file has one owner and a version where it claims one;
- checks the package `egregoreSync.requiredCommands` match the recorded commands;
- checks the design law and workbench are linked from `AGENTS.md` and the docs index;
- checks the host-shape canaries named by native adapters exist;
- checks every `ops/dev/preview/*.ts` module is recorded in `previews`, and rejects unrecorded `frame.ts` copies outside `vendored`.

A failure names the missing or drifted record and the file to update. If the host cannot load an extension, that is a failure too; the bench does not pass vacuously.

The audit does not prove visual quality, keyboard feel or live-terminal behavior. Those still require the real surface in a preview and the component's own tests. Report automated, isolated and hands-on evidence separately.

## The intake sentence

When a new idea arrives, the agent should be able to say one sentence before touching code:

> “This is a **\<new row / adapter / tool / surface / extension\>** on **\<owner\>**, drawn as **\<placement\>**, persisting **\<file/version or nothing\>**, with **\<fallback\>** as the native path, proven by **\<test\>**.”

If that sentence is incomplete, the bench has not been read yet.
