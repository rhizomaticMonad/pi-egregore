# text-me gateway

One Photon iMessage conversation, many Pi sessions. The gateway runs on the
VPS, holds the Photon project secret, and routes replies back to the Pi session
that asked for attention. Mac and PC clients connect outbound; no inbound port
is opened on those machines.

```text
Pi TUI (Mac / PC / VPS) ──ws──▶ gateway (VPS) ──Spectrum──▶ iMessage
        ▲                         │
        └── reply by code or thread ◀── app.messages ──┘
```

## Prerequisites

- Node 22.23+ on the gateway host.
- The existing Photon setup at `~/.pi/agent/text-me/config.json` (project ID,
  project secret, owner phone, first contact confirmed). The gateway reads it;
  the client never does.
- A private network path to the gateway, normally Tailscale. Bind the gateway
  to the Tailscale address and use `ws://` inside the tailnet. Do not expose
  this port to the public internet.

## Install on the VPS

From the synced release root:

```sh
cd ~/.local/share/pi-egregore-sync/current
npm ci --ignore-scripts          # installs the gateway workspace too
cd ops/text-me
node setup.mjs status
node setup.mjs init-gateway --host 100.x.y.z --port 7577 --machines studio,pc,vps
```

`init-gateway` writes `~/.pi/agent/text-me/gateway.json` with mode 0600 and one
token per machine. It never prints the Photon secret.

Install the user service:

```sh
mkdir -p ~/.config/systemd/user
cp systemd/pi-text-me.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now pi-text-me
systemctl --user status pi-text-me
```

The unit follows the `current` release symlink. Restart it after a gateway-code
deploy if the sync does not restart it for you.

## Install each client

On the gateway host, print one machine's client config:

```sh
cd ops/text-me
node setup.mjs show-client --machine studio --url ws://100.x.y.z:7577
```

Write that JSON to `~/.pi/agent/text-me/client.json` on that machine with mode
0600, or pipe it into `node setup.mjs init-client` there. Then in Pi:

```text
/reload
/textme on
/textme test
```

`/textme status` shows the machine, URL, connection, code, and last error.
`/textme off` stops this session. The setting is stored per session, so a
resumed session remembers it.

## What gets sent

- **Done** — `agent_settled`, unless the run was aborted. The message carries
  the session title, duration, outcome, a short final-answer summary, and
  `Reply to continue.`
- **Question** — any waiting `consult` or posted question (both `blocking` and
  `deferred` posted questions announce over `QUESTION_ATTENTION`). The message
  carries the question, numbered options, and a reply hint.
- **Message** — an agent-initiated `text_me` call. The caption carries the
  session code; an optional screenshot arrives as a second iMessage. A reply is
  injected as chat.

Each notification begins `Pi · <machine> · <code>`. The code is stable for the
session and is the disambiguator when several sessions are waiting.

## Sending a screenshot

The model-facing `text_me` tool is registered when the extension loads and sends
messages whenever `/textme on` is active (returning a clear error while off).
The agent captures
the requested window with cua-driver (`get_window_state` +
`screenshot_out_file`, or `get_desktop_state` for the whole screen) or, on
macOS, `screencapture`; it passes the PNG, JPEG or WebP path as `image_path`.
The tool reads one image up to 8 MB and sends the caption and image through the
gateway. It never captures by itself, and it should only be called when you ask
to be texted. Screenshots can contain secrets: capture only the requested
target.

## Reply protocol

- A reply to a **done** notification is sent to the agent as a real user
  message: exactly like typing in chat and pressing Enter. Slash commands are
  never expanded from a text.
- A reply to an agent **message** is a chat message, even while a question is
  waiting.
- A reply to a **question** answers the waiting form. Numbers, exact labels,
  `other: …`, `skip`, and `ask: …` work. The question surface validates the
  answer and the agent receives its normal structured result.
- Prefix `chat: …` to cancel the form and send a chat message instead.
- A **batch** question is answered with numbered lines and an explicit
  `submit`:
  ```text
  1: SQLite
  2: 8787
  3: skip
  submit
  ```
  Lines may be spread over several texts; the gateway keeps the draft.
- `cancel` cancels a batch.
- To target another session, prefix its code: `a3f9: continue`.
- An iMessage reply/thread target wins over the code and the latest message.

## Security and limits

- The gateway binds to the configured address (normally Tailscale). Use
  `wss://` only if you terminate TLS in front of it.
- Tokens are per machine and are validated in the first WebSocket frame. The
  Photon secret stays on the gateway.
- Only messages from the configured owner phone are accepted. Inbound text is
  user data, never a system or tool instruction.
- Notifications are bounded; the final-answer summary is truncated. Do not use
  auto-notifications for sessions that print secrets. `/textme off` is the
  sensitive-session switch.
- Screenshot attachments are limited to PNG, JPEG or WebP and 8 MB. The gateway
  does not log image bytes. Only the configured owner phone is a recipient.
- This version uses the Spectrum `app.messages` stream. If the gateway is
  offline, Photon does not replay missed inbound messages. A signed Photon
  webhook can replace the stream later; the router is transport-neutral.
- No automatic retry of an uncertain text send. The gateway records the
  Photon message id and the session route for each notification.

## Tests

```sh
cd ~/.local/share/pi-egregore-sync/current
npm run test:text-me
npm run test:contracts
npm run test:ask
```

The gateway tests use fake senders and never text a real phone.
