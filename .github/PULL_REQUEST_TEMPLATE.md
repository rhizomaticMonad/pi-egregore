## Summary

- What changed and why?

## Ownership & Workbench

- [ ] Updated `workbench.json` if any extension, tool, command, surface, settings file, native adapter, or preview module changed
- [ ] Updated the owning component README / docs
- [ ] Checked `docs/DESIGN-LANGUAGE.md` (heavy rules, phone/narrow widths, no idle animation loops)

## Verification

- [ ] `npm run typecheck`
- [ ] `npm run test:workbench`
- [ ] Relevant component test(s) / `npm test`
- [ ] `npm run pack:check` (if packaging or exports changed)
- [ ] Verified in a real terminal (desktop & narrow/phone width where UI changed)
