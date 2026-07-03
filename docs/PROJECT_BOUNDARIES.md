# Project Boundaries

This repository is `openclaw-doubao-realtime`.

It only provides the `doubao-realtime` realtime voice provider for OpenClaw Talk mode.

It must not own:

- Telegram Mini App pages or browser audio clients
- Telegram Bot API call-card delivery
- Tailscale Serve phone-test setup
- Telegram call profile routing
- `doubao-telegram-call` plugin metadata or tools

Those concerns live in the separate companion project:

```text
openclaw-doubao-telegram-call
```

The companion may request this provider through OpenClaw Talk by setting `providerId: "doubao-realtime"`, but it does not import or register provider code.
