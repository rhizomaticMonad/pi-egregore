# Migration record and rollback

**Current state (2026-10-25):** `~/.pi/agent/settings.json` loads `/Users/jordan/code/pi-egregore`. The old personal `~/.pi/agent/extensions/pi-home/` was deleted at the user's request and its exclusion removed; the old personal Tasks directory and its exclusion remain. No new backup was made for this cleanup. The migration steps below describe the **2026-10-09 historical switch**, not current settings or an executable rollback. Start a fresh Pi process after settings changes; do not load both generations concurrently.

## Composer dictation removal — Unreleased

`/dictate` and the Composer microphone have been removed with no replacement or compatibility alias. There is no preference or session migration. Existing speech model caches and system audio tools are left untouched.

## Notification sounds removal — Unreleased

`/sounds` and Egregore's automatic notification cues have been removed with no replacement or compatibility alias. `sounds.ts`, the bundled WAV assets and the sound tests are gone, and session start no longer probes or spawns an audio player, so a host without an audio backend no longer reports a playback warning or disables cues. There is no preference or session migration; no saved setting and no native audio configuration is changed.

## Plan Ledger in the personal package — Unreleased

`personal/plan-ledger/` is the authoritative Plan Ledger now. The shared settings exclude `extensions/plan-ledger/index.ts`, so a machine that still holds the old `~/.pi/agent/extensions/plan-ledger/` directory loads the release's copy only and cannot register `/plan` or its tools twice. The old directory is left in place, not deleted, until the release is active on that machine; do not re-add its entry and do not load both. Plan documents under `.pi/plans`, `/plan` session state, settings keys and model roles are unchanged.

## Pi Egregore rename — 2026-10-25

The canonical local checkout is now `~/code/pi-egregore`, the package name is `pi-egregore`, and the UI entry is `extensions/pi-egregore/index.ts`. Local compatibility symlinks at the former checkout and extension paths keep existing sessions and external references from immediately breaking; the manifest loads only the new entry. These local aliases are not a second installation.

`/egregore` is the primary settings command; `/workspace` remains an alias. Settings load in order: `pi-egregore.json`, `pi-workspace.json`, `pi-footer.json`. Save writes only the new primary. Malformed or future-version primaries fail closed rather than falling back silently. Ask uses the same lookup order. Historical event IDs, session records, archives, trust records and the hosted Git remote are unchanged.

For this machine, the existing appearance file was copied byte-for-byte to `~/.pi/agent/pi-egregore.json`; the original remains intact. The package paths in `settings.json` and active paths in `~/.pi/AGENTS.md` were updated. A settings backup is at `~/.pi/agent/settings.before-egregore-20261025.json.bak`. The configured `packages/chronomancer` directory was already absent before the move; only its parent reference was renamed, with no attempt to recreate it.

Restart Pi to use the new paths and setting authority. Existing trust decisions were not transferred or fabricated; a new-path approval may be requested by the host. To reverse the local naming change, close active processes and inspect changes made since migration before restoring settings or moving paths; the old appearance file is a snapshot, not an automatically synchronized backup of subsequent edits. The historical sections below retain the names and conditions from their dates.

## Pi 1.3.0 and Windows compatibility

The development lock now selects Pi 1.3.0. Windows portability changes affect test fixtures, the packed CLI smoke test and Git-child shutdown; they do not migrate personal settings, appearance files or sessions. Optional pi-vim 0.14.2 needs an explicit user undo-key alias on Windows/WSL as described in [installation](INSTALL.md#optional-pi-vim-0142-on-windows). The suite never writes that alias automatically. Existing users should update the checkout, run `npm ci` and the full test pipeline, then start a fresh Pi process.

## Home name retirement and Workspace ownership

The active suite now loads `extensions/pi-workspace/index.ts`, not `extensions/pi-home/index.ts`. `workspace-runtime.ts` owns session mounts, transcript adapters and the optional Tasks dock. `composer-controls.ts` owns `/composer`; `composer-preferences.ts` owns its operational preference reader/writer. `/workspace` and its single appearance transaction remain Workspace-owned. Tasks, Ask, Frame and optional Chronomancer keep their existing domain ownership and fallbacks. `/home` is retired, not a second registered alias.

Existing `pi-home.json` is a **read-only fallback** when `pi-composer.json` is absent. Opening or restarting writes neither file; the next explicit `/composer` control save writes only `pi-composer.json`. Existing visual `pi-workspace.json`, legacy `pi-footer.json`, task entries, recap consent and sessions are unchanged. The durable `pi-home:timing-v1`, `pi-home:activity-recap-v1` and dock-v1 wire IDs remain compatibility identifiers, not active Home ownership. The shared bridge source is now `lib/workspace-dock.ts`.

Per-mount surface scopes make queued old components inert before context invalidation; teardown also detaches mounts, restores native/Vim adapters and disposes temporary previews synchronously. The paint guard resolves Pi's actual renderer receiver so identity-based restoration works through the forwarding TUI reference and cannot accumulate old wrappers. No native draft, model/tool execution or Tasks reconciliation semantics are changed.

The existing live settings already load the suite root, so no `settings.json` change is needed. **Close Pi and start a fresh process** after this source/entry refactor; an old process may retain the removed module paths and cached implementation. Do not re-enable the deleted personal Home extension or load both generations. Source edits preserve the checkout's pre-existing uncommitted work; no live preferences or sessions were migrated or deleted.

## Tasks checklist payload migration

Tasks writes plan-library payload version **4** under the existing `pi-tasks:plans-v2` custom-entry key; version 3 was an intermediate requirement-ledger release. Version-2/3 libraries and single-plan v1 entries migrate in memory; opening, reading and reloading do not rewrite session history. Existing plans keep tasks, outcomes, IDs, user locks, selection and archives. The retired requirement ledger is validated, then discarded; no coverage is invented. The next successful mutation persists v4. This changes session data, not `pi-tasks.json` or live Pi settings.

The stable entry key is deliberate: older readers reject the unknown payload version rather than skip new entries and overwrite them using stale data. Do not downgrade and reset an unreadable plan library as a workaround. Unknown versions or malformed records fail closed. Test with an isolated session before live use; the running Pi process retains its old tool schema until reload or restart.

## Posted-question rollout

The approved Tasks–Ask thread adds `question_queue` and `/questions`, one priority-ordered work list, and Ask overlays above Tasks. Existing Tasks payload version 4 is unchanged. Ask's new version-1 `pi-ask:posted-v1` entries store branch-local questions, unsubmitted drafts, explicit responses, delivery and application reports. Older synchronous question history is not migrated into invented posted records. Invalid/future queue versions fail closed; no reset or automatic response replay occurs on reload.

No package entry, dependency, live `settings.json`, or appearance preference was changed. Existing `/workspace` validators and transaction remain authoritative. Use `/reload` or a fresh Pi process to adopt source/tool changes; a fresh process avoids retained cached modules. **Enter opens task details; E edits; H opens the plan library; questions lead the one work list.** Existing synchronous Ask behavior remains intact. Rolling back source does not erase posted entries; an older version may not understand them. Preserve session files and unrelated user edits. No downgrade/reset or installation migration is authorized by this rollout.

## Proportionate harness guidance

The Tasks stopping guidance and Ask answer handoff require no additional schema, session, preference, or installation migration. The single-question skip result now explicitly preserves unknown consent; its structured status remains `skipped`. Reload the extensions or start a fresh Pi process to adopt updated guidance; a fresh process also picks up global context-file instructions. No live settings were changed. The evaluation kit is development-only and does not start model runs; see `eval/harness/README.md` in the source checkout. Roll back only these guidance/test/documentation edits if needed, preserving unrelated uncommitted work and existing task history.

## Planned phases

1. **Record a baseline:** run `npm ci`, `npm test`, package dry-runs and the isolated terminal checklist in [ACCEPTANCE.md](ACCEPTANCE.md). Record compatible Pi and dependency versions. Review this repository's tracked-file list for private data. Automated checks and partial isolated terminal review are recorded; physical IME, visual legibility and authenticated interactions still need human observation.
2. **Build the suite package (done in source):** the private root manifest lists Home, Tasks and the existing Ask entry directly. The packed root bundles only Frame as a runtime library; standalone Frame and Ask packages remain available. The package smoke test installs a tarball in an isolated `PI_CODING_AGENT_DIR`, checks that a single Pi package is declared, starts a real offline Pi RPC process to verify package-owned commands, cold-loads the three extension entry points twice with unique tool/command names, and cold-loads Tasks without Home. The existing Tasks tests cover its no-Home widget fallback. This does not exercise a real interactive reload.
3. **Compatibility (partly tested at migration time):** the packed loader test checked `/home`, `/footer` (since renamed `/workspace`), `/tasks`, `tasks`, `ask_user_question`, and `ask_questions`. Unit tests cover cached/old Frame exports and standalone Tasks; an isolated interactive Pi checked `/reload`, saved settings, fullscreen mouse, regular-mode keyboard, light/dark, narrow/wide and an optional pi-vim load. An authenticated turn, physical IME and human visual/selection review remain open. Preserve preferences at their current locations; versioned Ask and Transcript settings reject unknown future versions instead of silently replacing them.
4. **Switch one live installation (done):** a private backup was made outside Git. Only the two package declarations and two exact extension exclusions changed in live settings; Home/Tasks source, preferences, sessions and task entries remained in place. A separate cold Pi RPC process and interactive terminal verified suite commands, `/footer`, `/tasks` and `/reload` without a model call. The backup's `ROLLBACK.md` documents the inverse change.
5. **Grow customization (updated since migration):** `/workspace` retains its native Composer preview and hosts focused Tasks, Ask and Transcript rooms with synthetic display-only samples. Composer, Tasks presentation, Ask visuals and Home transcript metadata share one atomic `pi-workspace.json` Save/Undo/Discard transaction (`pi-footer.json` is a legacy read fallback); Ask keeps ownership of answer semantics and Tasks of plans/history. A separate public surface-registration API and independent preference files have not been added.

## What changed and how to reverse it

1. The original `settings.json`, the old Home/Tasks source directories and the existing `pi-home.json` and `pi-tasks.json` were copied to a restricted backup outside discovery paths. `pi-footer.json` did not exist. No credentials or sessions were copied. The backup preserves the checkout revision and the original and new settings checksums.
2. The Frame/Ask package entries were replaced with **one** absolute suite path. At the time, exact exclusions for the old Home and Tasks entries prevented auto-loading without moving files that an already-running Pi process might still use. The personal Home directory and its exclusion have since been removed; the Tasks exclusion remains.
3. A separate fresh offline Pi process loaded one suite-owned `/home`, `/footer`, `/tasks`, `/recaps` and `/composer-preview`; its resource list included Home, Tasks, Ask and the existing pi-vim. A no-session terminal session opened Composer and `/footer` at wide/narrow sizes, opened `/tasks`, reloaded and reopened `/footer`. The live Home/Tasks preference bytes were unchanged; the absent footer preference stayed absent. This does **not** establish physical IME, human visual/motion comfort, real drag selection, authenticated turns or successful rollback of the live installation.
4. **Historical rollback procedure—not safe to run unchanged:** The original backup's `ROLLBACK.md` reflects migration-day paths. The old personal Home directory is now deleted, so restoring the old settings alone cannot re-enable it. If rollback is requested, inventory current files and settings and design a fresh procedure; do not overwrite current preferences or sessions.

The currently running Pi conversation may still hold the previous extension modules; close it and start a **new Pi process** for ordinary use. This record does not authorize publishing, further migrations or preference rewrites. The suite remains a **private local/packed package**, not a published release. Host Pi libraries remain peers; packed Frame is a declared bundled runtime dependency.
