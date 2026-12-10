# Text Me (`personal/text-me`)

Optional companion extension that bridges a Pi session to a private [text-me gateway](../../ops/text-me/README.md) so you can get notified when a run settles or when Ask is waiting on you — and reply straight from your phone.

## Commands & Tool

| Entry | What it does |
| --- | --- |
| `/textme on` | Enable notifications for this session (persisted per session) and connect to the configured gateway |
| `/textme off` | Disconnect and disable notifications for this session |
| `/textme status` | Show machine name, gateway URL, connection state, session code, and any last error |
| `/textme test` | Send a test ping through the gateway |
| `text_me` tool | Always registered at load; sends a caption (and optional image up to 8 MB) when `/textme on` is active, and returns an error while off |

## Behavior & Contracts

- Listens to `QUESTION_ATTENTION` (`pi-agent-contracts/attention`) and forwards every waiting `consult` or posted question (`blocking` or `deferred`) while `/textme on` is active.
- Replies to a question notification are validated through Ask's answer protocol; replies to a settled run or `text_me` message arrive as ordinary user chat (slash commands are never expanded from remote text).
- Requires client config (`~/.pi/agent/text-me.json`) and a private tailnet gateway; see [ops/text-me/README.md](../../ops/text-me/README.md) for gateway installation, reply syntax, and security guidance.

## Tests

```sh
npm run test:text-me
```
