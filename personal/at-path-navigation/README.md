# at-path-navigation

`@` completion that stays in the folder you are in.

Pi's `@` search walks the tree and ranks every match together, so a partial name
can surface a deep file ahead of the sibling you meant. This provider wraps Pi's
completion and, for a plain `@` token, lists only the current segment's direct
children — exact match first, then prefix, substring and fuzzy, directories
before files. Selecting a directory completes as `@dir/`, so the next listing is
scoped to its children.

- `@@query` delegates to Pi's recursive fuzzy search and keeps the `@@` marker on
  the results.
- `@"space dir/…"` quotes paths with spaces while typing; accepting a directory
  leaves the cursor inside the closing quote.
- Files complete with a trailing space; directories do not, so the menu can be
  reopened in place.
- When pi-fff is loaded, its own `@` mention autocomplete is switched to
  tools-only before pi-fff restores session state, the same way a hand-installed
  copy did. Hosts without pi-fff get no `fff-mode` entries.

## Continuous navigation

Pi's editor closes the completion menu after accepting any suggestion. An editor
that owns input can call `handleContinuousAtDirectorySelection` from its
`handleInput` and reopen the listing immediately after Tab or Enter accepts a
directory — one keystroke per level instead of two. The Composer only decorates
the native editor's render and pi-vim installs its own editor, so neither calls
the helper today; it is exported and tested for whichever editor adopts it.

## Tests

```sh
npm run test:personal
# Or run just this extension's suite:
node --import jiti/register --test personal/at-path-navigation/tests/*.test.ts
```
