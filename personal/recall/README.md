# Recall

One press of `Escape` interrupts a run. Recall puts the prompt that started that
run back into the Composer, above whatever you typed while the agent was
working. Edit it, resend it, or leave it there.

```text
  ✻ working …  (Esc to interrupt)
  ┏━ Composer ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
  ┃ explain why the cache invalidation misses the second key  ┃
  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

Recall only reacts after the abort. It does not replace the editor or intercept
keys, so Egregore's double-`Escape` (`/paths`), Pi's `doubleEscapeAction` and
pi-vim's insert-to-normal `Escape` behave as before. A steer sent mid-run is
left to Pi's own queue restoration; the run's starting prompt is the one that
comes back.

The prompt does not appear all at once. A one-row ghost compresses inside the
Composer's input row and drops away, then the exact text lands. The band is a
non-capturing overlay, so input and pi-vim stay live. It is skipped when the
Composer's saved `motion` is `off`, the terminal is too small, or the draft is
taller than four lines; the restore is then instant.

The aborted turn stays in the transcript. Recall never rewinds, removes or edits
the conversation. If the prompt was an image-only message there is no text to
restore, and Recall stays quiet. A prompt that another extension transformed is
restored as the text you typed, before that transformation.

## Tests

```sh
npm run test:recall
```

`npm run test:personal` cold-loads the package through Pi's extension loader.
