# Audit: plan-ledger, findings and resolution

Every finding below was recorded in the plan ledger as it was discovered. The
ledger numbers run `F1`–`F9` plus `R1`; the execution plan's "F10" was a
numbering slip, and `F6` is the re-appended copy of `F4` after a concurrent
write tore the document (see R1) — one finding, two ids.

Status: **fixed** (proven by the named test), **accepted** (behaviour is
intentional), **deferred** (real, out of scope).

## F1 — target inventory

Ten TypeScript modules, six test files. No action; it is the baseline the other
findings are measured against.

## F2 — the fence matched substrings, not commands

`DENY_PATTERNS` ran on the raw command string before tokenization.

- The editor rule matched the *path segment* `code`, so every repository under
  `~/code` was unreadable via bash in plan mode. Reproduced live.
- `\b(mv|cp|rm|mkdir|…)\b` matched arguments, so `grep rm src/` and
  `rg 'mkdir'` were blocked.
- `\bdd\b` and `\btee\b` matched filenames and words.
- `env npm test` passed because only `tokens[0]` was checked; `git branch feat`
  created a branch; `npm audit fix` was allowed.

**Fixed (S1).** `checkBash` now lexes segments and words with quote provenance,
resolves `env`/`command`/`nice`/`timeout` wrappers (depth 3, refusing deeper
nesting), and applies the allowlist and subcommand rules to the resolved head.
Structural denies (redirect, `$()`, backticks, `${`) only fire outside quotes;
`find` args, `sed -i`, `sort -o`, `git branch`, and `npm audit fix` are checked
explicitly.

Proof: `test/guard.test.ts` — "allows paths and arguments that merely look like
commands", "looks through wrappers to the real command", "blocks the subcommands
that write". 17 tests, including `ls ~/code/x` (allowed) and
`env env env env rm -rf x` (blocked).

## F3 — visual language of pi-egregore

Mapped the single-owner vocabulary, Frame glyphs, separators, casing, keys, the
deliberate replacement of `ui.select`, and the dock contract.

**Adopted.** Encoded as D1–D3 in the ledger; implemented in `presentation.ts`,
`frame.ts`, `panel.ts`, `inspector.ts`.

Proof: `test/presentation.test.ts` ("marks are the single vocabulary"),
`test/frame.test.ts`.

## F4 / F6 — dead code and a settings API that does not exist

- `pi.updateSettings` does not exist; `saveSetting` always returned false and the
  `(saved)` suffix was unreachable, while the README claimed persistence.
- `approvedEntries` was written and never read.
- `planModeNudge()` was never called.
- `state.status` never advanced past `approved`.

**Fixed (S3, S5).**

- `saveSetting` deleted; `/plan model` is documented as session-scoped.
- `approvedEntries` now feeds `detectEntryDrift`, which appends an `R … drift`
  entry when the ledger shrinks after approval.
- `planModeNudge` fires from `agent_end` when a planning turn ends without a `P`
  entry, capped at two, reset by `plan_propose`.
- `plan_step` advances `plan:meta` through `approved → executing → done`
  (`metaStatusAfter`), and superseded steps leave the denominator (`progress`).

Proof: `grep -r updateSettings` returns nothing; `test/smoke.mjs` ("a silent
planning turn gets one nudge", "nudges stop at two and there is no third");
`test/ledger.test.ts` ("metaStatusAfter walks approved → executing → done",
"progress excludes superseded steps from the denominator").

## F5 / R1 — concurrent writes tore the document

Two `plan_append` calls in one block shared a temp path
(`<file>.tmp-<pid>-<Date.now()>`): the first `rename` published a half-written
file, the second failed with `ENOENT`, and the ledger lost an entry. Reproduced
live, and it damaged this plan document (F4's body ends with a fragment of
another entry).

**Fixed (S2).** Per-path promise chain (`withFileLock`), a unique
`crypto.randomUUID()` temp suffix, `updateTextFileAtomic(path, transform)` as the
only mutation API, and a post-write guard that refuses a document whose ledger
entry count decreased. Every tool and `/plan refine` goes through
`runtime.mutateDoc`.

Proof: `test/concurrency.test.ts` — 40 parallel appends yield `F1`…`F40` with all
forty bodies intact; a stale replace is refused; a throwing transform leaves the
lock usable; 20 whole-file bursts leave no temp files. `test/state.test.ts` —
`moveTextFile` moves without an orphan and refuses to clobber.

## F7 — test gaps

The suite asserted intended rules, not an adversarial sample, and had no UI
assertions (`ctx.ui` was stubbed).

**Fixed.** Added adversarial guard cases, `concurrency.test.ts`, UI
assertions in `smoke.mjs` (framed widget, status glyph, cleared surfaces), and
width-invariant tests for every renderer (`panel`, `inspector`, `presentation`,
`frame`, `render`) at 120/80/40/20. A spy test asserts no TUI flow calls
`ctx.ui.select/confirm/input`; only the non-TUI protocol fallbacks remain. The
suite now runs in the checkout's `npm test` (`test:ledger`) on the three-OS
matrix; no local git hook runs it.

## F8 — UI audit, item by item

| # | Finding | Resolution |
|---|---|---|
| 1 | Approval screen never showed the plan | The panel renders Goal, Done-when, Steps, notes, and inline issues |
| 2 | Three modals to approve | One panel; handoff and model are fields (D4) |
| 3 | No reject/abandon path | `X` abandons after a confirm and sets `status: abandoned` |
| 4 | Whole plan dumped into the transcript | Collapsed execution card; `e` expands |
| 5 | No theme usage | `paintFrom` / `frameThemeFrom` adapt the live theme; no raw hex |
| 6 | Emoji and a second glyph set | `PLAN_MARKS` only; `⏸ ☐ ▶ ☑ ⛔ ⤫` deleted |
| 7 | Unbounded single-line widget | `planFrame` with a row budget, blocked pinned, overflow row |
| 8 | Stale widget leak | `clearSurfaces` clears both widget ids on every mode change |
| 9 | Tool calls printed paragraphs | One-row `renderResult` with expandable detail |
| 10 | No "what is happening now" | Active step in the frame and status line; `◆ exec … ◉ S3` |
| 11 | Flat 60-item model picker | Framed list grouped by provider, `◆` current, `●` recommended |

Proof: `test/presentation.test.ts`, `test/panel.test.ts`, `test/inspector.test.ts`,
`test/render.test.ts`, and the smoke assertions for the live widget and status.

## F9 — external research

Plan-mode UX in Claude Code, Codex, Cursor, Amp, OpenCode, Aider and others
(41 sources, `~/.pi/plan-mode-ux-research.md`). What changed the design:
handoff and permission are one decision in mature tools (→ D4); never block
reading the plan (→ the panel scrolls and keeps the transcript); one live step
block, not a screen (→ the dock contract); per-step comments are unclaimed in
terminals (→ review notes); `Shift+Tab` is the consensus toggle but pi binds it
to thinking (→ keep `Ctrl+Alt+P`, documented).

## D4 — ask about taste and direction

Directed mid-execution: plan mode should encourage asking about taste and
direction, not merely permit it. `prompt.ts` now instructs asking early about
scope edges, naming, output shape, risk posture and what "done" means; batching
2–4 questions; never asking what exploration answers; and treating a skip as an
assumption, not consent. The questions themselves use Ask's `consult`; Plan
Ledger records each `Q`/`A` in the ledger from the tool result instead of
maintaining a second picker. (Earlier builds registered `plan_ask` with its own
ChoiceDialog; that duplication is gone.)

Proof: `prompt.ts` "Asking is expected work…", `tools.ts`
`recordConsultResult`, `index.ts` `tool_result` hook, and the smoke test's
Q1/A1 from a `consult` result.

## Accepted

- **The fence is heuristic.** It is a guard rail, not a sandbox; the OS sandbox
  is the boundary. Documented in README.
- **`<16`-column degradation.** Frames drop to plain rows rather than failing.
- **Dock hosting is opportunistic.** Without a host the widget path is used.

## Deferred

- **Git hook**: `npm test` runs the suite in CI, but no local hook does.
- **Live TUI dogfood** beyond the smoke harness: the plan was executed in this
  session with the pre-fix module loaded, so `S1`–`S10` are proven by tests and
  the harness, not by a terminal session of the new panel.
- **Mouse/click on dock rows** (`DockRow.ref` is published but unused).
