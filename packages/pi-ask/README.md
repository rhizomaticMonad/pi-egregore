# pi-ask

share context, seek the seams, and make a decision.
call out the unknown!

**TLDR:** (yes the juice is worth the squeeze)

- ask for more questions and you shall receive!
- pause every waiting question to ask your own; no draft or decision is spent
- regenerate remaining questions based on answers and notes (if q1 changes direction, that context carries forward)
- ask for clarity between questions (never answer a question you don't understand!)
- stop anytime and submit only what you've answered (you're free!)
- arrive with a call, not a menu: one option, why it wins now, what it buys later
- shared understanding, fewer assumptions; ask when the answer changes the path

- already interested? check out [installation](#installation)! hope you enjoy :)

**Usage:**
- best for work where understanding grows as decisions compound
  - dictation in the notes + regeneration is good for getting the thoughts out
- the most fruitful conversations happen at the edge of shared understanding

## everything underneath is vibed but the above is Lived

Ask lets the agent bring you into a decision: a focused question when it can't continue without you, or a posted question you can answer later while it keeps working.

- **`consult`** asks one to four questions and waits. One question opens a focused form; several open a sequential form with a Review screen.
- **The terminal sees the wait.** A consult sheet declares Pi's blocked program status (OSC 7501, kind `question`) while it waits — `Waiting for your answer`, or `3 questions waiting` for a batch — so Rex, `/portal` and the Composer's attention row can show which agent is waiting on you. It clears when the sheet answers, skips, cancels or closes. A posted question does not claim it, because the agent keeps working.
- **`question_queue`** posts a question for later. It appears at the top of the Tasks dock; your answers reach the agent as one message.

### Answering posted questions

- **One sheet.** `Alt+A`, a click on a dock question, or `/questions <id>` opens every waiting question as tabs, blocking ones first, starting on the one you picked. The summary, inbox, sheet and outcome all take the composer's place, so moving between them never changes place and nothing floats over the transcript.
- **The list reads like a list.** `/questions` groups questions by what they ask of you — *Waiting on you*, *Can wait*, and *Not sent yet* when a saved answer has not reached the agent. Each row is the question itself, wrapped rather than cut, with the internal id kept out of the way; the row under your cursor says what the question is for.
- **Choosing is answering.** Enter or a number on an option answers and moves to the next waiting question. A lone question sends immediately; with several, Review appears when they are all answered, or on `Ctrl+Enter`.
- **Send what you have.** Review sends the answered and skipped questions; the rest stay open with their drafts. Closing the sheet keeps every draft and sends nothing.
- **Choices first.** Under the question is one line saying what it is for and what waits. F2 → *Why this is asked* shows the reason, boundary and linked work.
- **Pause and ask first.** `Ctrl+?` (or F2 → *Pause and ask first*) closes the sheet without answering or skipping anything. Your question reaches the agent with the whole waiting set and your drafts; the agent answers, then replaces or withdraws only the questions it changed. Reopen with `Alt+A` and everything is still waiting.
- **Rework the set.** `Ctrl+R` (F2 → *Regenerate unanswered questions*) asks the agent to revise the waiting questions using your drafts and notes, without submitting an answer.
- **It comes to you.** A posted question opens as a summary frame in the composer's place the moment it is posted — blocking or not, because a question the agent can work around still waits on you. Enter, a click or F2 opens the answer sheet; Escape dismisses it and nothing is sent. While you are typing a draft or another panel owns the screen it waits instead: one notice names `Alt+A`, and the next free moment opens it. It also opens every waiting question over the attention protocol, so a paired transport can reach you away from the terminal.
- **One record.** The transcript shows a single *Your answer(s)* card: each question, a purple **Answer** label and what you chose. Delivery status lives in `/questions`.
- **How often the agent asks** is yours to set: `/egregore` → Ask → Question frame → **How often to ask**. *Only when needed* asks when it is blocked or before something hard to undo. *Balanced* (the default) also asks at real forks and on taste, naming or scope. *Curious* also checks in at milestones.

## Answering

- **One Enter answers** a single-choice question. In a multi-question form, Enter picks an answer and Enter again moves on; Review confirms the whole form.
- **Something else…** opens a box for your own answer.
- **+ Note** adds context to an answer: press `+` on a choice, or Tab from a written answer.
- **Ask back** with Ctrl+? when you don't understand the question. In a consult, the agent answers and asks again only if it still matters. In a posted sheet, the whole set stays waiting and nothing is answered or skipped.
- **Skip** with Ctrl+S. A skip is never taken as consent.
- **Regenerate or rework** (in F2 More, or Ctrl+R) asks the agent to rewrite the questions you haven't answered, using the answers and notes you have given. Posted questions use the same path as a rework request.
- **Submit what you have.** In Review you can send the answered questions and leave the rest.
- **On a phone or a short terminal** the sheet folds into one scrolling column: the question, its details, the call and every choice share one window, with `+ Note` and the footer pinned. The counted `↑/↓ N more` rows page the sheet when tapped, and so do a swipe, the wheel, `PgUp`/`PgDn` or `Alt+↑`/`Alt+↓`. Tapping a choice answers it — the same rule as Enter — and tapping a multi-choice row toggles it.

Every decision question opens with **My call**: the option the agent would pick, why it wins now, what it buys later, and the bet (reversible, confidence, what would flip it). The cursor starts on that option, so Enter takes the call and one arrow disagrees. Alternatives carry a one-line **tradeoff** instead of their own endorsement; the option the call names can carry its own cost too, and it stays on the list rather than replacing it. **My call: none** is allowed when nothing genuinely wins, but it must bring the cheap test that would settle the choice. Old transcripts keep their earlier suggestion lines; new questions never offer the four-kind badge.

In Pi's fullscreen TUI, Ask declares semantic copy metadata through the shared contracts package, so supported question shells copy prompts, choices, notes and written answers without frame rails or action hints. Unknown or stale rows retain native copy. Regular terminal selection remains terminal-owned.

### Best usage: ask when inquiry is worth the interruption

Good questions change what happens next. The agent should look up what it can find itself, decide reversible spec detail and show the assumption, and ask when the answer changes the next action, when only you hold the value, or before something hard to undo. At a real fork it arrives with a call and says what it would do without an answer. A plan for substantial work is a good moment to ask whether to adjust it.

## Keyboard controls

The footer shows the keys that apply right now; F2 More lists everything else.

| Key | Does |
| --- | --- |
| Up/Down | Move through choices |
| PgUp/PgDn | Read a clipped question, or page the whole sheet on a short terminal |
| Alt+Up/Down | Read one more line of a clipped question |
| Enter | Answer, confirm, save, continue or submit, as the footer says |
| Space | Toggle an option in a multiple-choice question |
| Left/Right | Previous or next question (inside text, move the cursor) |
| Ctrl+Left/Right | Previous or next question, even while typing |
| `+` / Tab | Open the note for this answer |
| Shift+Enter | New line in a text box |
| Ctrl+Enter | Open Review (multi-question) or submit while editing a note |
| Ctrl+S | Skip this question (or restore it) |
| Ctrl+? | Pause and ask first (posted), or ask the agent what it means (consult) |
| Ctrl+R | Regenerate or rework unanswered questions |
| Ctrl+C | Clear the answer or selection; in a note, discard the edit |
| Esc | Go back one level; at the top, close (asks first if you've entered anything) |
| F2 | More actions, including collapse, clear and discard |

**Pointer.** A click on a choice answers it (single-select) or toggles it (multi-select); a click on `+ Note` opens the note, and a click on a counted `N more` row pages the sheet. The wheel scrolls the region under the pointer: the whole sheet on a phone-sized terminal, the question or the choices on a roomy one.

**Collapse.** The top-right **Collapse** label shrinks the panel to a full-width summary frame holding only the active question, the set's progress and its controls, so you can read the transcript above it. The frame's own **Expand** corner, a click anywhere on it, or Enter brings the panel back. It never holds an editor, so it cannot answer for you. From the automatic offer, collapsing returns to the same summary with your drafts and active question kept; F2 → *Collapse to compact box* does the same by keyboard. Explicit `Alt+A` and `/questions` opens start on the sheet itself. The box edge eases in both directions — down onto the summary and back up to the whole panel — so the surface slides instead of jumping; `motion off` settles it at once, and a key or click during the slide lands it first.

## Tool parameters

### consult

```json
{
  "questions": [
    {
      "question": "Prototype on SQLite and swap later, or start Postgres-shaped?",
      "label": "Database",
      "options": [
        { "label": "SQLite" },
        { "label": "Postgres", "tradeoff": "Parity now, plus a server to run now." }
      ],
      "call": {
        "option": "SQLite",
        "why": "This month's bottleneck is iteration, not concurrency.",
        "buys": "A demo that runs anywhere; Postgres stays a one-line swap.",
        "reversible": true,
        "confidence": "high",
        "revisit": "above ~10 concurrent writers"
      }
    },
    { "question": "What should the release notes emphasize?", "label": "Notes" }
  ]
}
```

- `questions`: one to four. Each has `question`, an optional short `label`, optional `details`, and `options` for a decision (omit `options` for a written answer). `multiSelect: true` allows several options.
- A decision question carries one `call`: `option` (an exact option label, or `null` with `test`), `why`, `buys`, `reversible`, `confidence` (`low`, `medium` or `high`) and `revisit`. The tool rejects a single-select question without one.
- An option has a `label` and optional `value`, `description` and `tradeoff`. `tradeoff` says what choosing it costs; it is never a second endorsement.
- Results report each answer, note, skip or question back. A status of `regenerate` or `clarification_requested` asks the agent to rework or explain before asking again.

The earlier `ask_user_question` and `ask_questions` names stay registered (hidden from the model) so older sessions still render.

### question_queue

One tool with an `op`:

| `op` | Parameters |
| --- | --- |
| `post` | `question` with `question`, `urgency` (`blocking` or `deferred`), `why`, `boundary` (what waits, what continues), and optional `details`, `options`, `call`, `multiSelect`, `planId`, `taskIds` |
| `list` | Optional `offset` and `limit` (up to 20) |
| `withdraw` | `id`, its current `revision` from `list`, and a `reason` |
| `replace` | `id`, `revision`, `reason` and the new `question` |

`/questions` opens the inbox (answered history included); `/questions q1` opens the sheet on that question; `/questions retry q1 q2` resends answers that didn't reach the agent, as one message. Limits: 100 questions and 1 MiB per branch.

## Outside the terminal UI

In print, JSON or RPC mode, `consult` returns `unavailable` instead of prompting. `question_queue` can still post and list; answering needs the terminal UI.

## Privacy

Questions, answers and notes become part of the session and are sent to your model provider like any message. Ask makes no network requests of its own.

## Installation

### As part of this suite

The Egregore suite loads Ask; see the [install guide](../../docs/INSTALL.md). Don't register Ask separately as well.

### Standalone from this checkout

```sh
# From the suite repository root, instead of (not as well as) the suite
npm ci
pi install "$PWD/packages/pi-ask"
```

This loads Ask alone. Frame and the shared contracts package resolve through the checkout's dependencies. Start a fresh Pi process after updating.

## Development

From the suite root, with a compatible Pi installed:

```sh
npm run test:ask
npm run typecheck --workspace=pi-ask
npm run pack:check --workspace=pi-ask
```

`PI_ASK_HOST_MODULES` can point the tests at a specific Pi `node_modules`. There is no build step: Pi loads the TypeScript directly.

## Contributing

Issues, focused pull requests and terminal compatibility reports are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed; see [LICENSE](LICENSE).
