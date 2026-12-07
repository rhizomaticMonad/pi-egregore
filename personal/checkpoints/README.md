# Checkpoints

Per-turn workspace snapshots for `/tree` and `/fork`.

At every `turn_start`, before the model can change anything, the extension writes
the checkout's tree into a shadow git repository under the Pi agent directory
(`checkpoints/<session>/repo.git`). It stores the tree hash, the timestamp and
the session leaf that was current *before* the turn. `git add -A` respects
`.gitignore`, so ignored files are deliberately outside the snapshot.

When `/tree` selects a user message, or `/fork` forks before one, the extension
resolves the message's parent entry to the newest checkpoint at or before the
message, previews the added/modified/deleted files, and asks. It restores only
after an explicit yes; it removes files added after the checkpoint, writes the
files the tree contains, and leaves the conversation to Pi. `/clone` does not
restore (it starts at the current tip). A failed snapshot never blocks a turn; a
failed restore says so and cancels the navigation.

## Limits and privacy

- The shadow repository can contain secrets if the checkout has no `.gitignore`.
  It stays under the agent directory, is never pushed, and is pruned to the last
  200 turns per session.
- Ignored files, submodules and directories removed by a restore are not
  followed silently; a submodule is reported as skipped.
- Conversation history is not restored by this owner. Pi moves the session tree;
  this extension moves files.

Tests: `personal/checkpoints/snapshot.test.ts` covers snapshots, ignored files,
preview and restore against a real temporary repository, sidecar round-trip and
keying. The `/tree` and `/fork` hook wiring is cold-loaded by the personal
package test; a live navigation restore is not claimed by the automated suite.
