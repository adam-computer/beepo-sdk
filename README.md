# @getbeepo/sdk

Send events from your app to your phone with [Beepo](https://beepo.dev), and handle the buttons you tap. Zero dependencies, fully typed, works anywhere with `fetch` (Node 18+, Next.js, Cloudflare Workers, Bun, Deno).

**Docs:** [docs.beepo.dev](https://docs.beepo.dev) · [Quickstart](https://docs.beepo.dev/quickstart) · [SDK reference](https://docs.beepo.dev/sdk) · [HTTP API](https://docs.beepo.dev/api)

```bash
npm i @getbeepo/sdk
```

Using Flutter or Dart? Use [`beepo` on pub.dev](https://pub.dev/packages/beepo) ([repo](https://github.com/adam-computer/beepo-dart), [guide](https://docs.beepo.dev/sdk/flutter)).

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
| `status` | `success` \| `warning` \| `error` \| `info` | The card's color (green, amber, red, blue), separate from priority. A `success` with an alert's `group` marks it resolved |
| `topic` | | Routes by subject, e.g. `payments`, `signups`. See [Topics](#topics) |
| `group` | | Stable key that folds related events into one card, e.g. `order-1042` (was `thread`, which still works) |
| `data` | | Key/value fields shown on the card, ≤ 16 KB |
| `url` | https | Opened by the card's **Open** button |
| `image` | https | Shown on the card |
| `actions` | ≤ 3 | Buttons, see below |
| `repeat` | `high` only | `{ every: "10m", max: 3 }` pushes again until someone acts (button, claim, reply, or opening the chat) |
| `dedupeKey` | string | Your own key, like `order-1042`: Beepo posts it once. A repeat resolves `ok` with `duplicate: true` and the first event's `id`. Remembered 30 days |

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

## Errors

Error alerts without the Sentry setup. `sendError()` takes anything that was thrown and sends a card with the name, message, a readable stack and the cause chain. Secrets, card numbers and emails are hidden before anything leaves your app. Repeats of the same error fold into one card ("×50") and one push.

```ts
try {
  await chargeCard(order);
} catch (err) {
  await beepo.sendError(err, { title: `Charge failed for #${order.id}`, data: { order: order.id } });
  throw err;
}
```

Defaults: event `error.<name>` (e.g. `error.type_error`), title `TypeError: message`, priority `high`, group `err-<fingerprint>`, no topic. Any option `send()` takes overrides them, plus `fingerprint` (your own grouping key), `handled`, `scrub` (`false`, `{ emails: false }` or a function) and `dev`.

Catch what nobody caught:

```ts
beepo.captureErrors(); // Node: uncaughtException + unhandledRejection, then the process still exits

export default beepo.wrap({ fetch, scheduled }); // Cloudflare Workers: reports with waitUntil, then rethrows

app.use(beepo.express()); // Express error middleware, after your routes

// Next.js instrumentation.ts
export const onRequestError = (err: unknown) => beepo.sendError(err, { handled: false });

// Hono
app.onError((err, c) => { c.executionCtx.waitUntil(beepo.sendError(err)); return c.text("Internal error", 500); });
```

`sendError()` sends nothing when the environment is `development` (pass `dev: true` to test it), and isn't retried on 429, so a crash loop can't amplify. Your token is a secret, so don't ship it to a browser or mobile app. Use a publishable key there (next section).

## Browser and mobile apps: publishable keys

The token is a secret. In code that ships to people's browsers or phones, use the source's **publishable key** (`beepo_pk_…`) instead. Turn it on in the Beepo app on the source's page (Sources › your source › Publishable key).

```ts
const beepo = new Beepo({ publishableKey: "beepo_pk_…" });
beepo.captureErrors(); // window "error" and "unhandledrejection"
beepo.send({ event: "app.crash", title: "Crash on the checkout screen" });
```

It sends plain events only. Action buttons are taken off, `url` and `image` too unless they are on the source's **allowed link domains** (set on the same page, like `ayoayo.id`), and `priority: "high"` becomes `normal`; the event still arrives, and `result.warnings` plus a one-time console warning say what was removed. `sendError()` defaults to `normal` with it, and `setChat()` is refused. Its groups are kept apart from your server's, and its cards show a "From app" chip. Each device can send about 30 events a minute and the key stops at its daily cap (1,000 a day by default, set on the same page), so a leaked key can't use up your quota. Anyone can read the key, so treat its events as unverified and send payments, signups and anything with buttons from your server. See [Publishable keys](https://docs.beepo.dev/guides/sources-and-tokens#publishable-keys).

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
| `token` | `process.env.BEEPO_TOKEN` | Source token (server only) |
| `publishableKey` | | Send-only `beepo_pk_` key for browser and mobile apps; used when there is no token |
| `signingSecret` | `process.env.BEEPO_SIGNING_SECRET` | Verifies action requests |
| `baseUrl` | `process.env.BEEPO_URL` or `https://api.beepo.dev` | |
| `timeoutMs` | `5000` | Per attempt; use ~2000 inside request handlers |
| `retries` | `2` | On network errors, 429 and 5xx |
| `dryRun` | `false` | Validate and log instead of sending |
| `onError` | | Called with a `BeepoError` on any failure |
| `environment` | `BEEPO_ENV`, then `NODE_ENV` | Added to every event; cards show a chip when it isn't production |
| `release` | `BEEPO_RELEASE`, then `VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `GITHUB_SHA` | Added to every event; error cards show "first seen in" |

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
