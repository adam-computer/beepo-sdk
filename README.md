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

## License

MIT
