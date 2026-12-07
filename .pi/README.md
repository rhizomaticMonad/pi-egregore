# Project-local Pi files

Files here load only when Pi runs in this checkout, and only after Pi is told to trust this folder (Pi asks once, `--approve` trusts for one run, `/trust` saves the decision). Commands added here appear in the editor after `/reload`.

## Tracking

`.gitignore` ignores `.pi/` because Pi writes runtime state (`settings.json`, `sessions`, trust and auth files) there, and the Plan Ledger keeps plan documents under `.pi/plans`. Only this file is un-ignored, because it is shared tooling rather than personal preference. Add an un-ignore rule for a new shared resource instead of committing the whole directory.
