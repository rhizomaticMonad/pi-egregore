# pi-agent-contracts

Data-only contracts that let independently loaded Pi extensions describe work to
each other without importing each other's implementation: TypeScript types,
runtime validators, layout helpers and the versioned `pi.events` IDs for the
Egregore/Tasks dock (`./dock`), the Ask posted-question protocol
(`./posted`), semantic fullscreen-copy projections (`./copy`) and the
Portal-to-Composer attention summary plus the question/transport attention
protocol (`./attention`). No components, React-style callbacks, settings writers, or plan and
answer mutation live here — a consumer validates what it receives and renders it
itself. `rememberFrameCopy` is the conventional framed-surface adapter: rails,
side edges, inset and padding remain decoration while body cells are copyable.
The component still owns render lifecycle and the host still owns selection.
The attention contract carries counts and names, never prompts; the portal owns
Rex reads and the visit book, and Egregore owns only the Composer wording.
`ATTENTION` is the portal snapshot; `QUESTION_ATTENTION` is the separate Ask and
text-me transport protocol.
The repository owns these modules; compatibility is versioned by the
`:vN` suffix inside each event ID, so a new field shape is published as a new ID
rather than redefining an existing one.
