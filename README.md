# @getbeepo/sdk

Tiny, zero-dependency TypeScript client for [Beepo](https://beepo.dev): send events from your app straight to your phone. Works anywhere with a global `fetch` (Node 18+, Cloudflare Workers, Bun, Deno).

```bash
npm i @getbeepo/sdk
```

## Usage

```ts
import { createNotifier } from "@getbeepo/sdk";

// Reads BEEPO_TOKEN (and optional BEEPO_URL) from the environment by default.
export const beepo = createNotifier({ token: process.env.BEEPO_TOKEN, timeoutMs: 2000, retries: 2 });

await beepo.send({
  event: "order.paid",            // required: dotted, stable name, ≤ 64 chars
  title: "New order #1042",       // required: push title, ≤ 120 chars
  message: "Paid with **QRIS**",  // optional: markdown subset, ≤ 4 KB
  priority: "high",               // optional: low | normal | high
  thread: "order-1042",           // optional: groups related events, ≤ 128 chars
  data: { amount: 250000, currency: "IDR" }, // optional: ≤ 16 KB
});
```

`send()` never throws. It resolves to `{ ok: true, id, chatId, threadId }` or `{ ok: false, status, error }`, and failures also go to `onError`. Retries reuse one idempotency key, so an event is never posted twice.

## Options

| Option | Default | |
| --- | --- | --- |
| `token` | `process.env.BEEPO_TOKEN` | Source token (`ntf_...`) from the Beepo app |
| `baseUrl` | `process.env.BEEPO_URL` or `https://api.beepo.dev` | API base URL |
| `timeoutMs` | `5000` | Per-attempt timeout |
| `retries` | `2` | Retries on network errors, 429 and 5xx |
| `dryRun` | `false` | Validate and log instead of sending |
| `onError` | | Called with a `NotifyError` on failure |

## Event fields

Beyond the fields above: `actions` (up to 3 buttons, `{ id, label, url, confirm?, style? }`), `url` and `image` (https only), and `timestamp` (ISO 8601). Use `validate(event)` to check an event without sending it.

## Action buttons

Each action is a button on the notification. When it's tapped (after a confirm dialog if `confirm: true`), Beepo POSTs `{ event_id, action_id, user, timestamp }` to the action's `url`, signed with your source's signing secret (in the app under Chat settings). Any 2xx reply marks the action done on the card; anything else, or no reply within 10 s, marks it failed.

```ts
beepo.send({
  event: "payment.failed",
  title: "Payment failed for #1042",
  url: "https://admin.example.com/orders/1042", // "Open" link
  actions: [
    { id: "retry", label: "Retry", url: "https://api.example.com/beepo/actions?order=1042", style: "primary" },
    { id: "refund", label: "Refund", url: "https://api.example.com/beepo/actions?order=1042", style: "danger", confirm: true },
  ],
});
```

Verify the request before acting on it. With a fetch-style `Request` (Workers, Hono, Next.js, Bun, Deno):

```ts
import { verifyActionRequest } from "@getbeepo/sdk";

export async function POST(req: Request) {
  const action = await verifyActionRequest(req, process.env.BEEPO_SIGNING_SECRET!);
  if (!action) return new Response("bad signature", { status: 401 });
  const order = new URL(req.url).searchParams.get("order");
  if (action.action_id === "refund") await refund(order);
  return Response.json({ ok: true });
}
```

With Express or anything that gives you the raw body:

```ts
import { verifySignature } from "@getbeepo/sdk";

app.post("/beepo/actions", express.text({ type: "*/*" }), async (req, res) => {
  const ok = await verifySignature({ body: req.body, signature: req.get("x-beepo-signature"), secret: process.env.BEEPO_SIGNING_SECRET! });
  if (!ok) return res.status(401).end();
  const { action_id } = JSON.parse(req.body);
  // ...
  res.json({ ok: true });
});
```

Signatures older than 5 minutes are rejected (`toleranceSec` to change).

## License

MIT
