# Upstream: no frame before extensions are bound

**A change for Pi, carried here until it lands there.** Egregore replaces the header, the editor
and the footer, but Pi paints its own chrome first, so every launch showed one or two frames of
default Pi before the suite's chrome arrived. `ops/sync/prebind_paint.py` applies the change to
the installed Pi on every sync; this page is the record of what it does and why, so the module
can be deleted once Pi binds extensions before its first paint.

## What happens today

`InteractiveMode.init()` (in Pi's `packages/coding-agent/src/modes/interactive/interactive-mode.ts`)
does this, in order:

```ts
this.ui.start();                                      // terminal starts, first frame scheduled
…
await this.themeController.waitForTerminalColors();   // frame flushes: native editor + footer
if (this.shouldShowStartupHeader()) { … }             // splash header built
this.ui.requestRender();
const [fdPath] = await Promise.all([ensureTool("fd"), ensureTool("rg")]);   // frame flushes: splash
…
await this.rebindCurrentSession();                    // extensions bind, `session_start` fires
this.renderInitialMessages();
…
this.ui.renderNow();                                  // first frame that can carry extension chrome
```

Measured in a 160×50 pty on 1.8.0: the native editor and footer appear at 1.758 s, the splash at
1.830 s, the extension's chrome at 1.854 s — 96 ms of default Pi, 24 ms of it the splash.

Nothing in an extension can preempt it. The extension factory receives `pi`, not a context; the
first context arrives with `session_start`, which step 3 emits — after steps 1 and 2 have painted.
`project_trust` carries only `select/confirm/input/notify`; `resources_discover` is documented as
firing *after* `session_start`.

## The change

Add a render hold to `TuiBase` in `packages/tui/src/tui.ts`:

```ts
/** Frames wait in `renderHeld` until releaseRender(); renderNow() still paints through it. */
private renderHeld = false;

holdRender(): void {
    this.renderHeld = true;
    this.cancelRenderTimer();
}

releaseRender(): void {
    if (!this.renderHeld) return;
    this.renderHeld = false;
    if (this.renderRequested) {
        this.renderRequested = false;
        this.requestViewRender();
    }
}
```

and gate the three places a frame can escape — `scheduleRender()`'s early return, the callback in
`requestImmediateRender()`, and the timer callback inside `scheduleRender()` — each adding
`this.renderHeld ||` to its existing `this.stopped ||` guard.

Then hold around the two steps in `InteractiveMode.init()`:

```ts
this.ui.setSuspendSignalHandler(() => this.handleCtrlZ());
this.ui.holdRender();                    // ← added
this.ui.start();
…
await this.rebindCurrentSession();
this.ui.releaseRender();                 // ← added: the first frame already carries extension chrome
this.renderInitialMessages();
…
this.ui.renderNow();                     // still paints through the hold, as before
```

The interactive TUI reference is a `Proxy` over the live renderer, so `ctx.ui.holdRender()` and
`ctx.ui.releaseRender()` are reachable with no other plumbing.

## Why a hold rather than binding earlier

Binding before `ui.start()` would fire `session_start` while the terminal is not yet started —
extension hooks that write to the terminal would run against a closed surface — and Pi still
builds its splash afterwards (`headerContainer.addChild(this.builtInHeader)`), which would land on
top of an extension's custom header. Holding the frame leaves every ordering guarantee intact and
changes exactly one thing: *when the first frame is allowed out*.

## Why not `quietStartup: true`

`quietStartup: true` also removes Pi's header, and `shouldShowStartupDetails()` then makes
`showLoadedResources()` return early, so `[Context]`, `[Skills]`, `[Prompts]`, `[Extensions]` — and
any extension rows decorated into that container — disappear from startup. It also only removes
the 24 ms splash; the 72 ms native editor/footer frame precedes even the header and stays. The
hold removes the whole 96 ms and keeps the listing.

## Evidence it works

An installed 1.8.0 release with this change applied and captured in a 160×50 pty:

- the first distinct frame already carries the extension's header, the
  `[Context]`/`[Skills]`/`[Extensions]`/`[MCP]` listing and the framed composer;
- the raw stream contains **zero** occurrences of `v1.8.0`, `Pi can explain`, `escape interrupt`,
  `Press ctrl+o` and `0.0%/1.0M` — no splash, no native footer;
- distinct frames over a launch drop from 62 to 26.

## How it is carried here

`ops/sync/prebind_paint.py` finds the bundle chunks by a stable anchor (never by the
content-hashed file name), applies the edit with `.pre-prebind.bak` backups, refuses a bundle it
does not recognise, and is idempotent. `ops/sync/sync.py` runs it after the release's shared
configuration is applied and prints `Pre-bind paint: <status>`; a refusal or a missing Pi package
is reported and never fails a deploy. `pi update` installs a fresh release, so the next sync
re-applies it — which is the argument for landing this upstream and deleting the module.
