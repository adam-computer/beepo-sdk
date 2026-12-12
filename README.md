# @getbeepo/sdk

Send events from your app to your phone with [Beepo](https://beepo.dev), and handle the buttons you tap. Zero dependencies, fully typed, works anywhere with `fetch` (Node 18+, Next.js, Cloudflare Workers, Bun, Deno).

**Docs:** [docs.beepo.dev](https://docs.beepo.dev) · [Quickstart](https://docs.beepo.dev/quickstart) · [SDK reference](https://docs.beepo.dev/sdk) · [HTTP API](https://docs.beepo.dev/api)

```bash
npm i @getbeepo/sdk
```

```bash
# .env (both are in the Beepo app: create a chat, then Chat settings)
BEEPO_TOKEN=beepo_tk_...         # sends events
BEEPO_SIGNING_SECRET=beepo_sk_... # only needed if you use action buttons
```

## Send an event

```ts
import { Beepo } from "@getbeepo/sdk";

export const beepo = new Beepo(); // reads BEEPO_TOKEN from the environment

beepo.send({ title: "New signup", data: { plan: "pro" } });
beepo.send("Deploy finished"); // a plain string is the title
```

`send()` never throws, so you can fire and forget it right after the thing happened. It resolves to `{ ok: true, id }` or `{ ok: false, error }`, and failures also go to `onError`. Retries reuse one idempotency key, so an event is never posted twice.

| Field | | |
| --- | --- | --- |
| `title` | **required** | What happened, ≤ 120 chars |
| `event` | default `"notification"` | Dotted name like `order.paid`, used for muting and counters |
| `message` | | Body text (markdown subset), ≤ 4 KB |
| `priority` | `low` \| `normal` \| `high` | `high` for things that need action |
| `topic` | | Routes by subject, e.g. `payments`, `signups`. See [Topics](#topics) |
| `group` | | Stable key that folds related events into one card, e.g. `order-1042` (was `thread`, which still works) |
| `data` | | Key/value fields shown on the card, ≤ 16 KB |
| `url` | https | Opened by the card's **Open** button |
| `image` | https | Shown on the card |
| `actions` | ≤ 3 | Buttons, see below |

## Topics

Every source has its own chat with all of its events. Add a `topic` to also route an event by subject, across apps:

```ts
beepo.send({ event: "user.signup", topic: "signups", title: "New signup" });
```

Or preset the topic (and a group) once:

```ts
const orders = beepo.topic("orders", { group: `order-${order.id}` });
await orders.send({ title: "Order placed" });
await orders.send({ title: "Payment failed", priority: "high" }); // same card
```

Without a topic, an event shows only in its source's chat. In the app, make a chat that follows one or more topics (for example **Signups**, or **Money** following `payments` and `refunds`). It shows events with those topics from all your sources, or only from the ones you pick (for example `signups` and `payments` from one app). A source's chat can follow topics too. Each chat has its own name, mute and push rules; an event that shows in several chats pushes once. Action buttons still go to the action URL of the source that sent the event.

## Chat name and icon

Give the source's chat a name and an icon from your code: a preset (`cart`, `rocket`, `alert`…), one emoji, or an https URL of a square PNG, JPEG or WebP (≤ 1 MB; copied once). `null` goes back to automatic.

```ts
await beepo.setChat({ name: "Deploys", icon: "🚀" });
```

Like `send()`, it never throws and resolves to `{ ok: true }` or `{ ok: false, error }`.

## Action buttons

Add buttons with any id you like. When you tap one, Beepo POSTs a signed request to your **action URL** (set once per source in the app, under Chat settings) with the action's `payload`.

```ts
beepo.send({
  event: "payment.failed",
  title: "Payment failed for #1042",
  priority: "high",
  actions: [
    { id: "retry", label: "Retry", style: "primary", payload: { order: 1042 } },
    { id: "refund", label: "Refund", style: "danger", confirm: true, payload: { order: 1042 } },
  ],
});
```

One route handles every button. It checks the signature for you:

```ts
// Next.js: app/api/beepo/route.ts (also Workers, Hono via c.req.raw, Bun, Deno)
export const POST = beepo.actions({
  retry: async ({ payload }) => retryPayment(payload.order),
  refund: async ({ payload }) => refundOrder(payload.order),
});
```

```ts
// Express: mount before express.json()
app.post("/beepo/actions", beepo.actions({ refund: async ({ payload }) => refundOrder(payload.order) }).express);
```

A handler gets `{ action_id, payload, event, event_id, user, timestamp }`. Return nothing (or an object, or a `Response`) for success; throw to mark the action failed on the card. Unknown ids get a 404 and bad signatures a 401. A button can still set its own `url` to override the action URL.

## Typed events (optional)

```ts
type Events = { "order.paid": { amount: number }; "user.signup": { plan: string } };
type Actions = { refund: { order: number } };

export const beepo = new Beepo<Events, Actions>();
beepo.send({ event: "order.paid", title: "Paid", data: { amount: 49 } }); // data and payload are checked
beepo.actions({ refund: ({ payload }) => refundOrder(payload.order) });   // payload: { order: number }
```

## Options

`new Beepo({ ... })`, all optional:

| Option | Default | |
| --- | --- | --- |
| `token` | `process.env.BEEPO_TOKEN` | Source token |
| `signingSecret` | `process.env.BEEPO_SIGNING_SECRET` | Verifies action requests |
| `baseUrl` | `process.env.BEEPO_URL` or `https://api.beepo.dev` | |
| `timeoutMs` | `5000` | Per attempt; use ~2000 inside request handlers |
| `retries` | `2` | On network errors, 429 and 5xx |
| `dryRun` | `false` | Validate and log instead of sending |
| `onError` | | Called with a `BeepoError` on any failure |

Also exported: `validate(event)` returns a list of problems without sending, `beepo.verify(req)` verifies a request for custom routing, and `verifySignature({ body, signature, secret })` is the low-level check.

## Using with AI coding tools

This package ships [`llms.txt`](./llms.txt), a complete, compact reference written for coding agents. Point your agent at it, or paste this prompt into Claude Code, Cursor or Copilot:

```text
Add Beepo push notifications to this app with @getbeepo/sdk.
Read node_modules/@getbeepo/sdk/llms.txt first and follow it exactly.
Find the moments the owner would want on their phone (signups, payments, failures),
list them with file and line, and ask me which to add before changing code.
```

## Upgrading from 0.2

`createNotifier()` still works and returns a `Beepo`. `verifyActionRequest()` is replaced by `beepo.actions()` or `beepo.verify()`. Action `url` is now optional, and `payload` is new.

## License

MIT
