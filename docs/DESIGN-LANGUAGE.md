# Design language

**Status: binding for every extension, package, tool, command, surface and persisted preference in this checkout.** A change that breaks a law is not ready, even when it works. The audit is `npm run test:workbench`; the record it reads is [`workbench.json`](../workbench.json), explained in [WORKBENCH.md](WORKBENCH.md).

This document is deliberately shorter than the implementation. It states the rules; the owning guides carry the detail. When a guide and this document disagree about a hard rule, this document wins and the guide must be corrected. When a proposed feature needs an exception, record it in `workbench.json` with the owner and reason before merging.

## What the product is

Pi Egregore is a **workbench for Pi extensions**: a place to bring an idea, see the tools and surfaces already on the bench, decide how the new piece joins them, and keep a durable record of the result. The workbench is not a second agent runtime. Pi owns the session, model loop, native editor and tool execution. This checkout owns the composition, the visual grammar, the domain surfaces and the record.

Every piece answers four questions before it draws anything:

1. **What outcome does this serve, in the person's words?**
2. **Which existing owner and surface does it extend?**
3. **What is the smallest new state, and who alone owns it?**
4. **What happens when this piece is absent, unsupported, narrow, non-TUI or broken?**

If those answers are not written down, the piece is not designed yet.

## The laws

### 1. One owner per fact

Every piece of state has exactly one owner. Presentation reads; it never writes plan status, answers, drafts, tool results, recorded times or run state. A second copy of a preference is a bug even when the copies agree today.

- Cross-component facts travel through a versioned, data-only contract in `pi-agent-contracts`, not through a shared mutable store or a private import.
- A surface may cache a render. It may not cache the truth.
- If two components need the same fact, one owns it and publishes it. If they disagree about the fact, the owner's value wins.

### 2. Placement before pixels

Every new surface declares one of Frame's placements before choosing a frame, color or key:

| Placement | What belongs here | Where it goes | Weight |
| --- | --- | --- | --- |
| `input` | Something the person answers, types into or steps through | Takes the Composer's place | Heavy |
| `panel` | Something browsed at length | Full width over the transcript | Heavy |
| `dock` | Live status for current work | Just above the Composer | Heavy |
| `transcript` | History: messages, tool rows, cards | In the scrollback | Light |
| `chrome` | Host-owned header, footer or startup area | Beside Pi's native chrome | Native weight |

`chrome` is not a licence to redesign Pi. It is the narrow category for a guarded adapter with a native fallback, such as the startup resource inventory. Anything that wants the person's input is `input`, even if it is drawn as a panel.

`panel` mounts full width at the composer edge (`bottom-center`, 85%); it never floats centered over the transcript. An `input` keeps the composer's place: a consult question and Ask's posted sheet both replace the editor there, and neither paints a background of its own.

No surface may invent a fifth placement, float in an unowned corner, or take a full screen for a one-line choice.

### 3. One rail, one left edge

The transcript is one place with one left rail. Frame's `RAIL = 1` keeps the left column blank and the right column free for Pi's scrollbar.

- A tool row is `rail · marker · name · target · detail`, using `toolRows` from Frame or a proven equivalent. Notes indent under the target, not under the rail.
- A frame body starts at the same content edge as a tool row. Do not add a second inset just because a card is nested.
- Message text, tool text and card text share the same left edge on the same place.
- Never draw a full-width box in the scrollbar column. Narrow the place once with `placeWidth(width)` and pass that width down.

Only the reload-safe Frame loaders recorded under `vendored` in `workbench.json` may wrap `pi-embeddable-frame` directly; unrecorded `frame.ts` copies are rejected by `npm run test:workbench`.

### 4. One vocabulary

Use the shared marks and words. Do not introduce a second glyph set, emoji, decorative arrows or title-case headings for emphasis.

| Meaning | Mark |
| --- | --- |
| not started | `○` |
| in progress | `◉` |
| done | `✓` |
| blocked | `!` |
| dropped | `–` |
| plan / plan identity | `◆` |
| error | `×` |
| question | `?` |

- Words are sentence case. Facts are separated by ` · ` with single spaces.
- A key in a hint is written as its label: `Esc`, `Enter`, `Tab`, `F2`, `PgUp`, `Ctrl+S`. A single letter you type stays lowercase (`s stop`, `r rename`), and the verb after the key is lowercase.
- A successful tool does not need the word "returned" on a collapsed row; exceptional states stay labeled.
- Counts are `done/total` on a frame or `N of M done` in prose, never both in the same place.
- Never let a color be the only carrier of a state. The mark and the word must still read in a monochrome terminal.
- No emoji in suite surfaces. A person's own content may contain anything; the chrome does not.

### 5. A tool declares how it draws

Every registered tool has a row in `workbench.json` with its owner, registrar, renderer and fallback. A tool must use one of these, in order of preference:

1. **`toolRows`** for a collapsed one-row call or result.
2. An **owner-approved adapter** that renders through Frame and preserves expansion, selection and mouse targets.
3. **Native Pi rendering**, recorded as `renderer: "native"` with a reason.

A new tool may not draw a private box, a second header grammar, or its own status glyphs without an approved exception. `renderShell: "self"` is an explicit promise that the tool owns its complete row and its fallback; it is not a shortcut around the grammar.

Questions are Ask's. No other extension may create a question UI, an answer card or a competing `?` row. A planning or task tool may record what Ask asked and heard; it may not draw the question itself.

### 6. Native chrome is borrowed, never owned

Pi owns its header, footer, startup listing, editor, tool execution and message components. This suite may adapt native chrome only through `extensions/pi-egregore/native/`:

- The adapter is guarded: it checks the shape it needs and returns native behavior when the shape is absent or changed.
- It reports a capability (`full`, `limited` or `native`) with a reason. Unsupported is a valid result, not a crash.
- It has an idempotent teardown and no global monkey-patching.
- It has a canary in `tests/host-shapes.test.mjs` or its own shape test.
- It never rewrites Pi settings, preferences, drafts or session records to make itself fit.

No other module may read a private Pi field, patch a prototype or import a host internal. If a surface cannot be adapted safely, it keeps Pi's native look and the limitation is documented.

### 7. Settings have one file, one version, one transaction

- Every persisted visual or operational field has exactly one authority file, recorded in `workbench.json`.
- Versioned appearance settings validate their version before use. An unknown newer version fails closed; it is never normalized away and overwritten.
- Retired legacy settings filenames (`pi-workspace.json`, `pi-footer.json`, `pi-home.json`) are never read or written. Save writes only the current authority file.
- A transaction covers one file. Do not claim an atomic Save across files. If two files must change, save them independently and say so.
- A control that cannot save must not print "(saved)".
- A preview is display-only. It may use synthetic, clearly labeled data. It may never alter a real draft, answer, plan, message, timestamp or run to demonstrate a style.

### 8. Every surface has a fallback

The fallback is part of the contract, not an afterthought. At minimum, test the paths that apply:

- **No Egregore:** Tasks and Ask still work through their own widgets and native prompts.
- **No Ask:** Tasks still works and shows questions as unavailable.
- **No Tasks:** Ask and Egregore still work; no task state is invented.
- **Non-TUI:** domain tools still work; visual surfaces close or notify instead of opening.
- **Narrow width:** labels may truncate, optional hints yield, the frame may unframe, and the content stays usable. Content wraps rather than disappearing: a tool row's prose target wraps (`toolRows({ wrapTarget: true })`), notes wrap, and only a label is shortened with `…`.
- **Unsupported host shape:** native Pi rendering replaces the adapter.
- **Motion off:** the surface is static; no timer keeps running.
- **Failure:** a read or save error preserves the prior state and says what happened.

A test that only exercises the happy path does not satisfy this law.

### 9. Motion follows real work

- Motion is a response to a real run, a real task change or a real settling. It is not an idle decoration.
- Motion stops while the person is blocking the run with a dialog or question, while a surface is hidden, while motion is off, and on disposal.
- A preview may animate its own disposable demo, but it must not start a model turn or write a real timestamp.
- No new timer merely because an extension loaded.

The one standing exception is the Composer's shared **energy** (`extensions/pi-egregore/energy.ts`): it turns in Chronomancer's depth palette on the wall clock, honors `motion off`, holds still under a dialog, and leaves words, labels and native input alone. It asks for its own redraws only while the session works or the prompt was touched within 30 s (`ENERGY_IDLE_MS`); an untouched idle prompt keeps its wall-clock colour on repaint and the next key wakes the cadence at once. It is recorded in `workbench.json` and must stay within that boundary.

### 10. The bench record is part of the change

A change that adds, removes or renames any of the following updates `workbench.json` and the owning guide in the same commit:

- a Pi package or extension entry;
- a tool, command, message renderer or entry renderer;
- a surface, its placement or its fallback;
- a settings file, version or owner;
- a native adapter or its canary;
- a required deploy command.

`npm run test:workbench` fails when the record and the loaded extensions disagree. The record is not generated automatically; it is a reviewed fact.

### 11. Tests must prove the contract they claim

- A pure row builder gets a render test at narrow and wide widths, with ANSI/Unicode content.
- A tool renderer gets collapsed, expanded, running, successful, failed and missing-details cases.
- A native adapter gets a shape canary and a native-fallback test.
- A settings surface gets validation, unknown-version, stale-write and failed-save tests.
- A surface with input gets focus, keyboard, mouse (where supported), redraw, resize and disposal tests.
- A cross-platform test follows the portable-test rules in `AGENTS.md`: no hardcoded `/tmp`, `/bin/sh`, POSIX separators or bare-path `import()`.

A passing test proves only what it checks. Do not describe a unit render as a live-terminal confirmation, or a host-shape canary as a visual review.

### 12. The smallest coherent change

Extend the existing owner and surface before creating a new one. A new extension is justified only when the piece has an independent install, lifecycle or state authority. "It felt cleaner" is not enough. The law prefers one more row in an existing room over a second settings command, one adapter in an existing host over a second renderer, and one contract field over a parallel store.

## The surface grammar in practice

### Transcript rows

```text
┃ ◉ Read   src/runtime.ts:1–80                    120 lines
┃ ✓ Edit   src/runtime.ts                          +12 −4
┃ ! Bash   node --test                            exit 1
┃   network timeout while fetching fixture
```

- The rail is quiet; the marker carries state.
- The name is a verb or a short noun (`Read`, `Edit`, `Bash`, `Plan`, `Question`), not a package name or a sentence.
- The target is the thing acted on, in the person's language: a path, a question, a plan title.
- The detail is the one fact that changes the next decision: lines, diff counts, exit status, progress. It is not a place to dump JSON.
- Expanded content belongs under the row, at the same content edge, with one section label. It does not become a second card grammar.

### Frames

- One heavy rule, `┏━┓┃`, for every placement. A heavy perimeter marks what wants attention; color and bold labels carry the hierarchy.
- Corners carry identity, progress or the next key. Empty corners are omitted.
- The body is the caller's content. Frame does not infer status, task meaning or question semantics.
- Narrow frames unframe rather than clip the content. The row builder decides how to degrade; Frame supplies the fallback.

### Color

- **Surface identity:** the border color for the primary label (chat name, question title, plan title).
- **Related metadata:** a quieter shade of the same hue (time, path, count, model).
- **Semantic state:** success, warning and error may differ from the border. A failed row keeps its error color even when the identity is matched.
- **Content:** readable theme text. A frame color never replaces Markdown, syntax or tool-output styling.
- Do not force every secondary label to the same intensity as the title. Do not use accent for unrelated facts just to make them visible.

### Input and focus

- Input surfaces take the Composer's place and return the native editor and draft unchanged when they close.
- Preserve cursor, IME, selection, paste markers, Vim mode and undo. Visual styling never owns native input.
- Hover is ephemeral inspection. It must not activate controls, steal focus, edit a preference or start a timer.
- A click target is derived from the actual rendered rectangle, not a guessed column.

## Intake: how a new idea joins the bench

1. **Listen for the outcome.** Write the person's words and the observable finish line. Do not start from a component name.
2. **Walk the bench.** Read `workbench.json`, the owning guide and the related surfaces. Name the owners the idea touches and the ones it must not touch.
3. **Choose the smallest shape.** New row in an existing surface → existing surface with a new adapter → existing owner with a new tool/command → new extension. Justify anything above the first.
4. **Write the contract.** Owner, placement, content, state, settings, fallback, keys, mouse, lifecycle, evidence. Put it in the plan or the component guide before code.
5. **Build one slice.** Keep the native path working. Add the focused tests and the host-shape canary if applicable.
6. **Update the record.** `workbench.json`, the owning guide, the docs index, the changelog when behavior changes.
7. **Preview the real surface.** Run the working checkout with the real component and sample data. Do not substitute a screenshot or a mock.
8. **Audit.** `npm run test:workbench`, the owning component tests, then the full suite when the runtime boundary changed.

The intake should barely need the person to explain anything: the bench record already names the owners, the surfaces, the settings files and the fallbacks. The agent's job is to read it before asking.

## Review checklist

Before calling a surface done, answer every line with evidence. "N/A" is allowed only with a reason.

- [ ] The outcome and the person's words are recorded.
- [ ] The owner and the surface are named in `workbench.json`.
- [ ] The surface has one placement and one fallback.
- [ ] The left rail, marker, name, target and detail follow the shared grammar.
- [ ] The marks and words come from the shared vocabulary.
- [ ] The tool has a renderer strategy; questions use Ask.
- [ ] The settings file, version and transaction are recorded; unknown versions fail closed.
- [ ] A preview cannot write real state.
- [ ] Motion follows work and stops on the documented boundaries.
- [ ] Narrow, non-TUI, no-host and failure paths are tested.
- [ ] The bench record, guide and changelog are updated.
- [ ] The real surface was opened in a preview.
- [ ] The automated, isolated and hands-on evidence are reported separately.

## Related documents

- [WORKBENCH.md](WORKBENCH.md): the record, the intake and the audit.
- [ARCHITECTURE.md](ARCHITECTURE.md): ownership and data flow.
- [SURFACES.md](SURFACES.md): the appearance rooms and proposed adapter boundary.
- [PRIMITIVES.md](PRIMITIVES.md): tool, event and storage contracts.
- [Frame README](../packages/pi-frame/README.md): the primitives and placements.
- [Egregore activity blocks](../extensions/pi-egregore/ACTIVITY-BLOCKS.md): the transcript card grammar.
