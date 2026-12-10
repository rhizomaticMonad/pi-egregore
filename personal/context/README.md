# `/context`

A framed Pi overlay for inspecting current context-window occupancy separately from cumulative session usage.

## Open

Run:

```text
/context
```

Loaded through `personal/package.json` (`personal/context/index.ts`). It mounts as a full-width bottom-anchored panel (`framePlacement("panel")` in `pi-embeddable-frame/primitives`), registers semantic copy projections (`rememberFrameCopy`), and sizes its height cleanly on both desktop and phone widths so the bottom hint bar is never clipped.

## Views

1. **Context** — current usage, usable headroom, compaction reserve, estimated source categories, and contributor details.
2. **Sources** — largest attributable current-context items, sorted by estimated tokens.
3. **Session** — recorded provider usage, model totals, tool calls/results, costs, and context edits across the append-only session.
4. **Compaction** — effective threshold settings, active/total compactions and branch summaries, and latest compaction metadata.

## Controls

- `1`–`4`: select a view
- `Left` / `Right` or `Tab`: change view
- `Up` / `Down`: focus a source (the meter dims the others) or scroll
- `Page Up` / `Page Down`: scroll by a page
- `r`: rebuild the snapshot in place; the meter eases from its current widths to the new ones
- `Q`, `Esc`, or `Ctrl-C`: close

### Meter

`meter.ts` is a terminal-cell port of fix-storage's `BarCanvas` (MIT, the fix-storage authors): one block of `●` dots per category, sized by its share of the context window, with a faint wash behind each block and a one-cell seam between blocks. Category colors are one OKHSL family fanned out from the theme accent, with neutral grays for overhead. Each dot's brightness class (dim, bright, white sparkle) and twinkle phase come from a stable position hash, so the texture shimmers without shifting. Widths ease toward their targets and light a white leading edge while they move; focus fades levels (selected 1.15, others 0.4). Free space is faint dots and the compaction reserve is a warm tail.

Motion runs at ~30 fps only while widths or focus are easing toward their targets, then stops completely once settled (and on close) so an open dashboard never spins an idle loop.

## Accounting semantics

- The headline current-context total comes from Pi's `getContextUsage()` when available.
- Per-category and per-contributor values are local estimates, proportionally fitted to that Pi total. They are not provider billing values.
- If Pi has no canonical estimate yet, the dashboard labels and uses its local estimate.
- **Free** means remaining space before the automatic-compaction threshold.
- **Reserve** is remaining threshold reserve, not content sent to the model.
- Session totals are historical recorded usage and include alternate branches. They intentionally do not share the current-context meter.
- Costs appear only when providers recorded them.
- Provider framing, image tokenization, extension serialization, cache behavior, and hidden provider overhead can make attribution differ from the request actually sent.
- The dashboard shows labels, roles, paths, sizes, timestamps, and estimates. It does not display message, tool-result, summary, shell-output, or hidden custom-message contents.

## Verification

```bash
npm run test:personal
```

The portable `node:test` suites under `personal/context/tests/` cold-load against the installed Pi host via `jiti`, verify `panel` placement and heavy frames, and render all four pages at desktop and phone widths. The meter tests cover easing, settling (no idle timer once settled), focus fades, in-place refresh, and the palette.
