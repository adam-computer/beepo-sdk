/**
 * @getbeepo/sdk: a tiny zero-dependency client for the Beepo ingest API.
 * Works anywhere with a global fetch: Node 18+, Cloudflare Workers, Bun, Deno.
 */

export const DEFAULT_BASE_URL = "https://api.beepo.dev";

export type Priority = "low" | "normal" | "high";

export interface NotifyAction {
  id: string;
  label: string;
  /** https URL that receives a signed POST when the button is tapped. */
  url: string;
  confirm?: boolean;
  style?: "default" | "primary" | "danger";
}

export interface NotifyEvent {
  /** Dotted, stable name, e.g. "user.signup". ≤ 64 chars. */
  event: string;
  /** Push title. ≤ 120 chars. */
  title: string;
  /** Markdown subset, ≤ 4 KB. */
  message?: string;
  priority?: Priority;
  /** Groups related events, e.g. "order-1042". ≤ 128 chars. */
  thread?: string;
  data?: Record<string, unknown>;
  actions?: NotifyAction[];
  url?: string;
  image?: string;
  /** ISO 8601. Defaults to receive time. */
  timestamp?: string;
}

export interface NotifyOptions {
  /** Source token (ntf_...). Defaults to process.env.BEEPO_TOKEN. */
  token?: string;
  /** API base URL. Defaults to process.env.BEEPO_URL, then https://api.beepo.dev. */
  baseUrl?: string;
  timeoutMs?: number;
  retries?: number;
  /** Validate and log instead of sending. */
  dryRun?: boolean;
  onError?: (err: NotifyError) => void;
}

export interface NotifyResult {
  ok: boolean;
  id?: string;
  chatId?: string;
  threadId?: string | null;
  status?: number;
  error?: string;
}

export class NotifyError extends Error {
  status?: number;
  details?: unknown;
  constructor(message: string, status?: number, details?: unknown) {
    super(message);
    this.name = "NotifyError";
    this.status = status;
    this.details = details;
  }
}

const EVENT_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

export function validate(e: NotifyEvent): string[] {
  const errs: string[] = [];
  if (!e || typeof e !== "object") return ["event must be an object"];
  if (typeof e.event !== "string" || !EVENT_RE.test(e.event) || e.event.length > 64)
    errs.push("event: dotted name like order.paid, ≤ 64 chars");
  if (typeof e.title !== "string" || !e.title || e.title.length > 120) errs.push("title: required, ≤ 120 chars");
  if (e.message != null && (typeof e.message !== "string" || e.message.length > 4096)) errs.push("message: ≤ 4 KB");
  if (e.priority != null && !["low", "normal", "high"].includes(e.priority)) errs.push("priority: low | normal | high");
  if (e.thread != null && (typeof e.thread !== "string" || !e.thread || e.thread.length > 128)) errs.push("thread: ≤ 128 chars");
  if (e.data != null && JSON.stringify(e.data).length > 16 * 1024) errs.push("data: ≤ 16 KB");
  if (e.actions != null && (!Array.isArray(e.actions) || e.actions.length > 3)) errs.push("actions: at most 3");
  for (const k of ["url", "image"] as const)
    if (e[k] != null && !String(e[k]).startsWith("https://")) errs.push(`${k}: https only`);
  e.actions?.forEach((a, i) => {
    if (!a?.url?.startsWith("https://")) errs.push(`actions.${i}.url: https only`);
  });
  return errs;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uuid = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const env = (k: string): string | undefined => (globalThis as any).process?.env?.[k] || undefined;

export function createNotifier(opts: NotifyOptions = {}) {
  const base = (opts.baseUrl ?? env("BEEPO_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const token = opts.token ?? env("BEEPO_TOKEN");
  const timeoutMs = opts.timeoutMs ?? 5000;
  const retries = opts.retries ?? 2;

  const fail = (err: NotifyError): NotifyResult => {
    try {
      opts.onError?.(err);
    } catch {}
    return { ok: false, status: err.status, error: err.message };
  };

  /** Sends one event. Never throws: failures resolve to { ok: false } and go to onError. */
  async function send(event: NotifyEvent): Promise<NotifyResult> {
    const errs = validate(event);
    if (errs.length) return fail(new NotifyError(`invalid event: ${errs.join("; ")}`, 400, errs));
    if (opts.dryRun) {
      console.log("[beepo dry-run]", JSON.stringify(event));
      return { ok: true };
    }
    if (!token) return fail(new NotifyError("missing token"));

    const idempotencyKey = uuid(); // same key on every retry, so retries never double-post
    let last: NotifyError = new NotifyError("not sent");
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await sleep(Math.min(4000, 250 * 2 ** attempt) * (0.5 + Math.random()));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${base}/v1/events`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify(event),
          signal: ctrl.signal,
        });
        const body: any = await res.json().catch(() => ({}));
        if (res.status === 202 || res.status === 409)
          return { ok: true, id: body.id, chatId: body.chat_id, threadId: body.thread_id, status: res.status };
        last = new NotifyError(body.error ?? `HTTP ${res.status}`, res.status, body.errors);
        if (res.status === 429) {
          const ra = Number(res.headers.get("retry-after"));
          if (ra > 0) await sleep(Math.min(ra, 10) * 1000);
          continue;
        }
        if (res.status < 500) break; // 4xx: don't retry
      } catch (e) {
        last = new NotifyError(`network error: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    }
    return fail(last);
  }

  return { send };
}

export default createNotifier;

/** Body that Beepo POSTs to an action's url when its button is tapped. */
export interface ActionPayload {
  event_id: string;
  action_id: string;
  user: string;
  /** Unix seconds, as a string. */
  timestamp: string;
}

export const SIGNATURE_HEADER = "x-beepo-signature";

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function subtle(): Promise<SubtleCrypto> {
  if (globalThis.crypto?.subtle) return globalThis.crypto.subtle;
  const id = "node:crypto"; // Node 18 has no global WebCrypto; variable keeps bundlers and tsc from resolving it
  const m: any = await import(/* @vite-ignore */ /* webpackIgnore: true */ id);
  return m.webcrypto.subtle;
}

/**
 * Checks the x-beepo-signature header of an action request.
 * Pass the raw request body exactly as received (not re-serialized JSON).
 * Resolves to false on a bad or missing signature, or one older than toleranceSec (default 300).
 */
export async function verifySignature(opts: {
  body: string;
  signature: string | null | undefined;
  secret: string;
  toleranceSec?: number;
}): Promise<boolean> {
  const parts = Object.fromEntries(
    String(opts.signature ?? "")
      .split(",")
      .map((p) => p.trim().split("=") as [string, string]),
  );
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!t || !v1 || !opts.secret) return false;
  if (Math.abs(Date.now() / 1000 - t) > (opts.toleranceSec ?? 300)) return false;
  const s = await subtle();
  const enc = new TextEncoder();
  const key = await s.importKey("raw", enc.encode(opts.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = toHex(await s.sign("HMAC", key, enc.encode(`${parts.t}.${opts.body}`)));
  if (expected.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ v1.charCodeAt(i);
  return diff === 0;
}

/**
 * Verifies a fetch-style Request (Workers, Bun, Deno, Hono, Next route handlers)
 * and returns its parsed payload, or null if the signature is invalid.
 */
export async function verifyActionRequest(req: Request, secret: string, toleranceSec?: number): Promise<ActionPayload | null> {
  const body = await req.text();
  const ok = await verifySignature({ body, signature: req.headers.get(SIGNATURE_HEADER), secret, toleranceSec });
  return ok ? (JSON.parse(body) as ActionPayload) : null;
}
