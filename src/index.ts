/**
 * @getbeepo/sdk: a tiny zero-dependency client for Beepo (https://beepo.dev).
 * Send events from your app to your phone, and handle the action buttons you tap.
 * Works anywhere with a global fetch: Node 18+, Cloudflare Workers, Bun, Deno, Next.js.
 */

export const DEFAULT_BASE_URL = "https://api.beepo.dev";
/** Header carrying the HMAC signature on action requests. */
export const SIGNATURE_HEADER = "x-beepo-signature";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Priority = "low" | "normal" | "high";
/** What a card means, shown as its color: success green, warning amber, error red, info blue. Independent of priority. */
export type Status = "success" | "warning" | "error" | "info";

/** Optional event typing: `new Beepo<{ "order.paid": { amount: number } }>()` types `data` per event name. */
export type EventMap = Record<string, Record<string, unknown> | undefined>;
/** Optional action typing: `new Beepo<Events, { refund: { order: number } }>()` types `payload` per action id. */
export type ActionMap = Record<string, Record<string, unknown> | undefined>;

/** A button on the notification. Tapping it POSTs a signed request to your action URL. */
export interface BeepoAction<Id extends string = string, Payload = Record<string, unknown> | undefined> {
  /** Stable id your handler switches on, e.g. "refund". ≤ 64 chars. */
  id: Id;
  /** Button text. ≤ 40 chars. */
  label: string;
  /** Sent back to your handler when the button is tapped, e.g. { order: 1042 }. ≤ 4 KB. */
  payload?: Payload;
  /** Ask "Run <label>?" before sending. Use for anything destructive. */
  confirm?: boolean;
  /** "danger" renders red, "primary" filled. */
  style?: "default" | "primary" | "danger";
  /** Override where this button POSTs. Defaults to the source's action URL, set in the Beepo app. https only. */
  url?: string;
}

/** One notification. Only `title` is required. */
export interface BeepoEvent<Name extends string = string, Data = Record<string, unknown> | undefined, Action = BeepoAction> {
  /** Dotted, stable name used for muting and counters, e.g. "user.signup". ≤ 64 chars. Defaults to "notification". */
  event?: Name;
  /** Push title: what happened, in plain words. ≤ 120 chars. */
  title: string;
  /** Body text, markdown subset. ≤ 4 KB. */
  message?: string;
  /** "high" for failures that need action, "low" for noisy info. Omit for normal. */
  priority?: Priority;
  /**
   * The card's color and chip: "success" (green, e.g. a resolved incident), "warning", "error" or "info".
   * Separate from priority, which sets how loud the push is. A success without a priority arrives quietly;
   * sent with the same `group` as an alert, it shows the whole group as resolved and stops its repeats.
   */
  status?: Status;
  /**
   * Routes the event by subject, e.g. "payments", "signups", "errors". Besides the source's own chat
   * (which shows all of its events), the event shows in every chat that follows this topic, from any
   * of your sources. Chats can follow several topics. Lowercase letters, digits, - _ and dots, ≤ 64 chars.
   */
  topic?: string;
  /**
   * Stable key that groups related events into one card, e.g. "order-1042": the chat shows the latest
   * event and you tap it to see them all. ≤ 128 chars. Omit and each event is its own card.
   */
  group?: string;
  /** @deprecated Renamed to `group`. Still works. */
  thread?: string;
  /** Key/value fields shown on the card, e.g. { amount: 250000, plan: "pro" }. ≤ 16 KB. Never put secrets here. */
  data?: Data;
  /** Up to 3 buttons. */
  actions?: Action[];
  /** https link opened by the card's "Open" button, e.g. the record in your admin. */
  url?: string;
  /** https image shown on the card. */
  image?: string;
  /** ISO 8601. Defaults to when Beepo receives it. */
  timestamp?: string;
  /** "production", "staging"… Defaults to the client's environment (BEEPO_ENV, then NODE_ENV). Cards show a chip when it isn't production. ≤ 32 chars. */
  environment?: string;
  /** Version or commit, e.g. "a1b2c3d". Defaults to the client's release (BEEPO_RELEASE, then common CI commit vars). ≤ 32 chars. */
  release?: string;
  /** Set by sendError(): name, message, stack, causes. Old app versions show title and message only. */
  error?: ErrorInfo;
  /**
   * Priority "high" only: push again every `every` ("90s", "10m", "1h" or seconds, 1 minute to 24 hours),
   * at most `max` more times (1 to 10, default 3), until someone presses a button, claims, replies or
   * opens the chat. Repeats are pushes, not new events.
   */
  repeat?: Repeat;
  /**
   * Your own key for this event, like `order-${id}` (1 to 128 chars). Beepo posts an event with a given key
   * once per source: a repeat resolves `ok` with `duplicate: true` and the first event's id. Keys are
   * remembered for 30 days. Without it, each send() gets a fresh key that only covers its own retries.
   */
  dedupeKey?: string;
}

/** How a high event repeats its push until someone acts. */
export interface Repeat {
  every: `${number}s` | `${number}m` | `${number}h` | number;
  max?: number;
}

const REPEAT_RE = /^(\d+)\s*(s|m|h)$/;
function repeatSeconds(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  const m = typeof v === "string" ? REPEAT_RE.exec(v.trim().toLowerCase()) : null;
  return m ? Number(m[1]) * ({ s: 1, m: 60, h: 3600 } as const)[m[2] as "s" | "m" | "h"] : null;
}

type ActionsOf<A extends ActionMap> = string extends keyof A
  ? BeepoAction
  : { [K in keyof A & string]: BeepoAction<K, A[K]> }[keyof A & string];

/** Fields `beepo.topic()` can preset for every event it sends. */
export type TopicDefaults = Pick<BeepoEvent, "group" | "priority" | "url" | "image">;

/** A sender with a preset topic (and optional group etc.). Fields passed to send() win over the presets. */
export interface TopicSender<E extends EventMap = EventMap, A extends ActionMap = ActionMap> {
  readonly topic: string;
  send(event: SendInput<E, A> | string): Promise<SendResult>;
  /** sendError() with this topic (and the presets). */
  sendError(thrown: unknown, options?: SendErrorOptions): Promise<SendErrorResult>;
}

/** What `send()` accepts, narrowed by the Beepo generics when you provide them. */
export type SendInput<E extends EventMap = EventMap, A extends ActionMap = ActionMap> = string extends keyof E
  ? BeepoEvent<string, Record<string, unknown> | undefined, ActionsOf<A>>
  : { [K in keyof E & string]: BeepoEvent<K, E[K], ActionsOf<A>> & { event: K } }[keyof E & string];

export interface BeepoOptions {
  /** Source token (beepo_tk_..., older tokens ntf_...). Defaults to process.env.BEEPO_TOKEN. Server only: never ship it in a browser or app. */
  token?: string;
  /**
   * Publishable key (beepo_pk_...): send-only, safe to ship in a browser or mobile app. Turn it on in the app
   * on the source's page. Action buttons, high priority, and links (url, image) outside the source's allowed link
   * domains are taken off its events (the event
   * still arrives; SendResult.warnings and a console warning say what went), sendError() defaults to normal priority,
   * and setChat() is refused. Its groups are kept apart from the server's, and its cards show "From app".
   * Used when no token is given.
   */
  publishableKey?: string;
  /** Verifies action requests. Defaults to process.env.BEEPO_SIGNING_SECRET. Found in the app under Chat settings. */
  signingSecret?: string;
  /** API base URL. Defaults to process.env.BEEPO_URL, then https://api.beepo.dev. */
  baseUrl?: string;
  /** Per-attempt timeout in ms. Default 5000. Use ~2000 in request handlers. */
  timeoutMs?: number;
  /** Retries on network errors, 429 and 5xx. Default 2. */
  retries?: number;
  /** Validate and log instead of sending. Handy outside production. */
  dryRun?: boolean;
  /** Called on any send or action-handler failure. send() never throws, so log here. */
  onError?: (err: BeepoError) => void;
  /** Added to every event. Default env BEEPO_ENV, then NODE_ENV. sendError() sends nothing in "development" unless { dev: true }. */
  environment?: string;
  /** Added to every event. Default env BEEPO_RELEASE, then VERCEL_GIT_COMMIT_SHA, CF_PAGES_COMMIT_SHA, GITHUB_SHA (first 12 chars). */
  release?: string;
}

/** What send() resolves to. Check `ok`; it never throws. */
export interface SendResult {
  ok: boolean;
  id?: string;
  /** The source's chat. */
  chatId?: string;
  /** Every chat the event shows in: the source's chat plus chats following its topic. */
  chatIds?: string[];
  topic?: string | null;
  /** Id of the event's group, when it has one. */
  groupId?: string | null;
  /** @deprecated Same as groupId. */
  threadId?: string | null;
  status?: number;
  error?: string;
  /** True when an event with the same dedupeKey was already posted: nothing new was made, `id` is the first one's. */
  duplicate?: boolean;
  /**
   * What Beepo took off the event before storing it. Only with a publishable key, which can't send
   * action buttons, url, image or high priority: the event still arrives without them.
   */
  warnings?: { field: string; message: string }[];
}

/** The verified body Beepo POSTs when a button is tapped. */
export interface ActionRequest<Id extends string = string, Payload = Record<string, unknown> | null> {
  event_id: string;
  /** Event name, e.g. "payment.failed". */
  event: string;
  action_id: Id;
  /**
   * "button" for a button press, "ask" for the answer to an ask with a callback URL (both are signed
   * with the same secret). Missing on presses from Beepo before 2026-12-19.
   */
  kind?: "button" | "ask";
  /** The action's payload from send(), or null. */
  payload: Payload;
  user: string;
  /** Unix seconds, as a string. */
  timestamp: string;
}

/** Handler for one action id. Return nothing for `{ ok: true }`, an object to reply with JSON, or a Response. Throw to mark the action failed. */
export type ActionHandler<Id extends string = string, Payload = Record<string, unknown> | null> = (
  action: ActionRequest<Id, Payload>,
) => unknown | Promise<unknown>;

export type ActionHandlers<A extends ActionMap = ActionMap> = string extends keyof A
  ? Record<string, ActionHandler>
  : { [K in keyof A & string]?: ActionHandler<K, A[K] extends undefined ? null : A[K]> };

/** A fetch-style route handler (Next.js route, Workers, Hono, Bun, Deno) with an `.express` adapter. */
export interface ActionsRoute {
  (req: Request): Promise<Response>;
  /** Express / Node http handler. Mount it before express.json(), or use express.text({ type: "*\/*" }). */
  express: (req: any, res: any) => Promise<void>;
}

/** The chat's preset line icons. Any single emoji or an https:// picture URL works too. */
export type ChatIconPreset = "cart" | "card" | "user" | "rocket" | "alert" | "box" | "mail" | "chart" | "bell" | "code" | "calendar" | "heart";

/** setChat(): the source's own chat. Leave a field out to keep it. */
export interface ChatSettings {
  /** 1 to 60 chars. Also renames the source. */
  name?: string;
  /** A preset, one emoji ("🛒"), an https:// URL of a PNG/JPEG/WebP ≤ 1 MB, or null for automatic. */
  icon?: ChatIconPreset | (string & {}) | null;
}

export type SetChatResult =
  | { ok: true; chat?: { id: string; name: string; icon: string | null } }
  | { ok: false; status?: number; error: string };

export class BeepoError extends Error {
  status?: number;
  details?: unknown;
  constructor(message: string, status?: number, details?: unknown) {
    super(message);
    this.name = "BeepoError";
    this.status = status;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const TOPIC_RE = /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$/;
const EVENT_RE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
const size = (v: unknown) => JSON.stringify(v)?.length ?? 0;

/** Returns a list of problems with an event (empty = valid), without sending it. Messages say how to fix each one. */
export function validate(e: BeepoEvent<string, any, any>): string[] {
  const errs: string[] = [];
  if (!e || typeof e !== "object") return ["event must be an object like { title: \"New signup\" }"];
  if (e.event != null && (typeof e.event !== "string" || !EVENT_RE.test(e.event) || e.event.length > 64))
    errs.push(`event: use a dotted name like "order.paid" (letters, digits, - and _), ≤ 64 chars; got ${JSON.stringify(e.event)}`);
  if (typeof e.title !== "string" || !e.title || e.title.length > 120) errs.push("title: required string, 1 to 120 chars");
  if (e.message != null && (typeof e.message !== "string" || e.message.length > 4096)) errs.push("message: string, ≤ 4096 chars");
  if (e.priority != null && !["low", "normal", "high"].includes(e.priority)) errs.push(`priority: "low" | "normal" | "high"`);
  if (e.status != null && !["success", "warning", "error", "info"].includes(e.status)) errs.push(`status: "success" | "warning" | "error" | "info"`);
  if (e.topic != null && (typeof e.topic !== "string" || !TOPIC_RE.test(e.topic.trim().toLowerCase()) || e.topic.length > 64))
    errs.push(`topic: a name like "payments" or "billing.refunds" (letters, digits, - _ and dots), ≤ 64 chars; got ${JSON.stringify(e.topic)}`);
  for (const k of ["group", "thread"] as const)
    if (e[k] != null && (typeof e[k] !== "string" || !e[k] || e[k]!.length > 128)) errs.push(`${k}: string, 1 to 128 chars`);
  if (e.data != null && (typeof e.data !== "object" || Array.isArray(e.data))) errs.push("data: must be a plain object");
  else if (e.data != null && size(e.data) > 16 * 1024) errs.push("data: ≤ 16 KB as JSON");
  for (const k of ["url", "image"] as const)
    if (e[k] != null && !String(e[k]).startsWith("https://")) errs.push(`${k}: must start with https://`);
  if (e.repeat != null) {
    const s = typeof e.repeat === "object" ? repeatSeconds(e.repeat.every) : null;
    if (s === null || s < 60 || s > 86_400) errs.push(`repeat.every: 1m to 24h, like "10m" or 600`);
    if (e.repeat.max != null && (!Number.isInteger(e.repeat.max) || e.repeat.max < 1 || e.repeat.max > 10)) errs.push("repeat.max: whole number, 1 to 10");
    if (e.priority !== "high") errs.push(`repeat: needs priority "high"`);
  }
  if (e.dedupeKey != null && (typeof e.dedupeKey !== "string" || !e.dedupeKey || e.dedupeKey.length > 128))
    errs.push("dedupeKey: string, 1 to 128 chars, like \"order-1042\"");
  for (const k of ["environment", "release"] as const)
    if (e[k] != null && (typeof e[k] !== "string" || !e[k] || e[k]!.length > 32)) errs.push(`${k}: string, 1 to 32 chars`);
  if (e.error != null) {
    const x = e.error;
    if (typeof x !== "object" || typeof x.name !== "string" || typeof x.message !== "string" || typeof x.fingerprint !== "string")
      errs.push("error: object with name, message and fingerprint (use sendError() to build it)");
    else if (size(x) > 24 * 1024) errs.push("error: ≤ 24 KB as JSON");
  }
  if (e.actions != null) {
    if (!Array.isArray(e.actions) || e.actions.length > 3) errs.push("actions: array of at most 3 buttons");
    else
      e.actions.forEach((a: BeepoAction, i: number) => {
        if (!a?.id || typeof a.id !== "string" || a.id.length > 64) errs.push(`actions.${i}.id: required string, ≤ 64 chars`);
        if (!a?.label || typeof a.label !== "string" || a.label.length > 40) errs.push(`actions.${i}.label: required string, ≤ 40 chars`);
        if (a?.url != null && !String(a.url).startsWith("https://")) errs.push(`actions.${i}.url: must start with https:// (or leave it out to use the source's action URL)`);
        if (a?.payload != null && size(a.payload) > 4 * 1024) errs.push(`actions.${i}.payload: ≤ 4 KB as JSON`);
      });
  }
  return errs;
}

// ---------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function subtle(): Promise<SubtleCrypto> {
  if (globalThis.crypto?.subtle) return globalThis.crypto.subtle;
  const id = "node:crypto"; // Node 18 has no global WebCrypto; a variable keeps bundlers and tsc from resolving it
  const m: any = await import(/* @vite-ignore */ /* webpackIgnore: true */ id);
  return m.webcrypto.subtle;
}

/**
 * Low-level check of an X-Beepo-Signature header. Prefer `beepo.actions()` or `beepo.verify()`.
 * Pass the raw body exactly as received. False on a bad, missing or stale (> toleranceSec, default 300) signature.
 */
/** String shorthand becomes { title }; the deprecated `thread` becomes `group`. */
function normalize<T>(input: T | string): T {
  if (typeof input === "string") return { title: input } as T;
  if (!input || typeof input !== "object") return input as T;
  const { thread, ...rest } = input as any;
  return (thread != null && rest.group == null ? { ...rest, group: thread } : rest) as T;
}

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

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** One error in a cause chain. */
export interface ErrorCause {
  name: string;
  message: string;
  stack?: string;
}

/** The `error` field on an event: what sendError() sends. Other languages can post it over HTTP. */
export interface ErrorInfo extends ErrorCause {
  /** `err.code` when it is a string or number, e.g. "ECONNRESET". */
  code?: string;
  /** Other own fields of the error (status, detail…), scrubbed, ≤ 2 KB. */
  props?: Record<string, unknown>;
  /** error.cause chain (or an AggregateError's errors), up to 5. */
  causes?: ErrorCause[];
  /** Groups repeats: same fingerprint = same error. ≤ 64 chars. */
  fingerprint: string;
  /** false when caught by captureErrors() or wrap() (nobody handled it). */
  handled: boolean;
  /** e.g. "node 22.11.0", "workerd", "bun 1.2.0". */
  runtime?: string;
  /** How many times it happened since the last send (the SDK counts repeats within 2 s itself). */
  repeat?: number;
}

/** Scrubbing for sendError(): `false` turns it off; a function adds your own rule after the built-in ones. */
export type ScrubOption = boolean | { emails?: boolean } | ((text: string) => string);

/** Options for sendError(). Everything send() takes, plus error-only options. Every field is optional. */
export interface SendErrorOptions extends Partial<Omit<BeepoEvent, "thread">> {
  /** Your own key for grouping repeats, e.g. "charge-failed". Default: computed from name, message and your top frame. */
  fingerprint?: string;
  /** Default true. captureErrors() and wrap() send false. */
  handled?: boolean;
  /** Hides secrets, card numbers and emails before sending (default on). `{ emails: false }` keeps emails. */
  scrub?: ScrubOption;
  /** Send even when the environment is "development". Default false. */
  dev?: boolean;
}

export interface SendErrorResult extends SendResult {
  fingerprint?: string;
  /** Why nothing was sent: "development" (silent in dev), "repeat" (counted locally, sent with the next one), "loop" (sendError called from inside sendError). */
  skipped?: "development" | "repeat" | "loop";
}

const HIDDEN = "[hidden]";
const SECRET_KEY = /(secret|token|passw(or)?d|^pwd$|api[-_]?key|^auth$|authorization|cookie|signature|private[-_]?key|credential|card[-_]?(number|num|no)$|^pan$|^cvc$|^cvv$|iban|^ssn$)/i;
const EMAIL_KEY = /e[-_]?mail(_address)?$/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const TOKENS: RegExp[] = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bwhsec_[A-Za-z0-9]{8,}\b/g,
  /\bbeepo_(?:tk|sk)_[A-Za-z0-9_-]{8,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];
const DB_URL = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi;
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
const HOME = /(\/(?:Users|home)\/)[^/\s]+\//g;

function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl && (d *= 2) > 9) d -= 9;
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Hides token shapes, passwords in URLs, Luhn-valid card numbers, emails (unless `emails: false`) and home folder names in text. */
export function scrubText(s: string, opts: { emails?: boolean } = {}): string {
  let out = s;
  for (const re of TOKENS) out = out.replace(re, HIDDEN);
  out = out.replace(DB_URL, `$1${HIDDEN}@`);
  if (opts.emails !== false) out = out.replace(EMAIL, HIDDEN);
  out = out.replace(CARD, (m) => {
    const d = m.replace(/\D/g, "");
    return d.length >= 13 && d.length <= 19 && luhn(d) ? HIDDEN : m;
  });
  return out.replace(HOME, "~/");
}

/** Deep copy with secret keys hidden and every string passed through scrubText(). */
export function scrubValue(v: unknown, opts: { emails?: boolean } = {}, key?: string, depth = 0): unknown {
  const empty = v === null || v === undefined || v === "";
  if (key && !empty && (SECRET_KEY.test(key) || (opts.emails !== false && EMAIL_KEY.test(key)))) return HIDDEN;
  if (typeof v === "string") return scrubText(v, opts);
  if (depth > 6) return "[…]";
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, opts, undefined, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubValue(x, opts, k, depth + 1)]));
  return v;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const snake = (s: string) =>
  s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase().slice(0, 58) || "error";

/** Where the code runs, for the card's runtime chip. */
export function runtimeName(): string | undefined {
  const g = globalThis as any;
  if (g.Bun?.version) return `bun ${g.Bun.version}`;
  if (g.Deno?.version?.deno) return `deno ${g.Deno.version.deno}`;
  if (g.navigator?.userAgent === "Cloudflare-Workers") return "workerd";
  if (g.process?.versions?.node) return `node ${g.process.versions.node}`;
  return undefined;
}

/** Trims a stack: drops the project root and file://, keeps the first 40 and last 5 lines, ≤ 8 KB. */
export function trimStack(stack: string | undefined, max = 8 * 1024): string | undefined {
  if (!stack) return undefined;
  let s = stack.replace(/file:\/\//g, "");
  let cwd: string | undefined;
  try {
    cwd = (globalThis as any).process?.cwd?.();
  } catch {}
  if (cwd && cwd.length > 1) s = s.split(cwd.endsWith("/") ? cwd : `${cwd}/`).join("");
  let lines = s.split("\n");
  if (lines.length > 46) lines = [...lines.slice(0, 40), `    … ${lines.length - 45} more lines`, ...lines.slice(-5)];
  s = lines.join("\n");
  while (s.length > max && lines.length > 2) {
    lines.splice(lines.length - 2, 1);
    s = lines.join("\n");
  }
  return s.length > max ? s.slice(0, max) : s;
}

/** A stack frame: function name (may be empty) and file without line or column. */
export interface StackFrame {
  fn: string;
  file: string;
  line?: number;
  col?: number;
  raw: string;
}

const V8_FRAME = /^\s*at (?:(?:async )?(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/;
const JSC_FRAME = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/;

/** Parses V8 (`at fn (file:1:2)`) and JavaScriptCore/Firefox (`fn@file:1:2`) stack lines. Lines it can't read are skipped. */
export function parseStack(stack: string | undefined): StackFrame[] {
  if (!stack) return [];
  const out: StackFrame[] = [];
  for (const raw of stack.split("\n")) {
    const m = V8_FRAME.exec(raw) ?? JSC_FRAME.exec(raw);
    if (m) out.push({ fn: m[1] ?? "", file: m[2], line: Number(m[3]), col: Number(m[4]), raw: raw.trim() });
  }
  return out;
}

/** True for frames from your own code: not node_modules, node:/internal, the runtime or this SDK. */
export const isOwnFrame = (f: StackFrame) =>
  !/node_modules|^node:|^internal\/|^native$|<anonymous>|@getbeepo\/sdk|beepo-sdk\/dist|\[native code\]/.test(f.file);

/** Replaces numbers, ids, UUIDs, hex and quoted values with ?, so "user 42 not found" and "user 43 not found" group together. */
export const normalizeMessage = (m: string) =>
  m
    .replace(/(["'`]).*?\1/g, "?")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "?")
    .replace(/\b(?:0x)?[0-9a-f]{8,}\b/gi, "?")
    .replace(/\d+/g, "?")
    .slice(0, 500);

/** First 16 hex chars of SHA-256 over name, normalized message and the top own frame (function@file, no line). */
export async function errorFingerprint(e: Pick<ErrorInfo, "name" | "message" | "stack">): Promise<string> {
  const top = parseStack(e.stack).find(isOwnFrame);
  const file = top?.file.replace(/^.*\/(?=[^/]+$)/, "") ?? "";
  const input = `${e.name}|${normalizeMessage(e.message)}|${top ? `${top.fn}@${file}` : ""}`;
  const s = await subtle();
  return toHex(await s.digest("SHA-256", new TextEncoder().encode(input))).slice(0, 16);
}

const SKIP_PROPS = new Set(["name", "message", "stack", "cause", "errors", "code"]);

function causeOf(v: unknown, scrub: (s: string) => string): ErrorCause {
  const i = describe(v, scrub, 0);
  return { name: i.name, message: i.message, ...(i.stack ? { stack: cut(i.stack, 4096) } : {}) };
}

function describe(v: unknown, scrub: (s: string) => string, depth: number): Omit<ErrorInfo, "fingerprint" | "handled"> & { captured?: boolean } {
  const g = globalThis as any;
  if (v instanceof Error || (v && typeof v === "object" && typeof (v as any).message === "string" && typeof (v as any).name === "string" && !(g.Event && v instanceof g.Event))) {
    const e = v as Error & { code?: unknown; cause?: unknown; errors?: unknown[] };
    const info: Omit<ErrorInfo, "fingerprint" | "handled"> = {
      name: cut(String(e.name || "Error"), 120),
      message: cut(scrub(String(e.message ?? "")), 2000),
      ...(e.stack ? { stack: trimStack(scrub(String(e.stack))) } : {}),
    };
    if (typeof e.code === "string" || typeof e.code === "number") info.code = cut(String(e.code), 64);
    const props: Record<string, unknown> = {};
    for (const k of Object.keys(e)) if (!SKIP_PROPS.has(k)) props[k] = (e as any)[k];
    if (Object.keys(props).length) {
      let json = "";
      try {
        json = JSON.stringify(props);
      } catch {}
      if (json && json.length <= 2048) info.props = JSON.parse(json);
      else if (json) info.props = { note: "props over 2 KB left out" };
    }
    if (depth === 0) {
      const causes: ErrorCause[] = [];
      if (Array.isArray(e.errors)) for (const x of e.errors.slice(0, 5)) causes.push({ ...causeOf(x, scrub), name: `${causeOf(x, scrub).name} (one of ${e.errors.length})` });
      let c = e.cause;
      while (c !== undefined && c !== null && causes.length < 5) {
        causes.push(causeOf(c, scrub));
        c = (c as any)?.cause;
      }
      if (causes.length) info.causes = causes;
    }
    return info;
  }
  if (g.Event && v instanceof g.Event) {
    const ev = v as any;
    const inner = ev.error ?? undefined;
    const msg = ev.message || inner?.message || `${ev.type || "error"} event`;
    const info: Omit<ErrorInfo, "fingerprint" | "handled"> = { name: ev.constructor?.name || "Event", message: cut(scrub(String(msg)), 2000) };
    if (inner && depth === 0) info.causes = [causeOf(inner, scrub)];
    return info;
  }
  if (g.Response && v instanceof g.Response) {
    const r = v as Response;
    let path = "";
    try {
      path = r.url ? new URL(r.url).pathname : "";
    } catch {}
    return { name: "HTTPError", message: `HTTP ${r.status} ${r.statusText}${path ? ` ${path}` : ""}`.trim() };
  }
  const here = new Error().stack?.split("\n").slice(1).filter((l) => !/@getbeepo\/sdk|beepo-sdk\/dist|beepo-sdk\/src/.test(l)).join("\n");
  if (typeof v === "string") return { name: "Error", message: cut(scrub(v), 2000), stack: trimStack(here), captured: true };
  if (v && typeof v === "object") {
    let json = "";
    try {
      json = JSON.stringify(scrubValue(v));
    } catch {
      json = String(v);
    }
    return { name: "Error", message: cut(json, 1024), stack: trimStack(here), captured: true };
  }
  return { name: "Error", message: `${String(v)} was thrown`, stack: trimStack(here), captured: true };
}

/** Turns anything that was thrown into the `error` field, scrubbed and trimmed. */
export async function toErrorInfo(thrown: unknown, opts: { scrub?: ScrubOption; handled?: boolean; fingerprint?: string } = {}): Promise<ErrorInfo> {
  const sc = opts.scrub ?? true;
  const base = sc === false ? (s: string) => s : (s: string) => scrubText(s, typeof sc === "object" ? sc : {});
  const scrub = typeof sc === "function" ? (s: string) => sc(base(s)) : base;
  const { captured, ...info } = describe(thrown, scrub, 0);
  if (info.props && sc !== false) info.props = scrubValue(info.props, typeof sc === "object" ? sc : {}) as Record<string, unknown>;
  if (captured && info.stack) info.stack = `(captured where sendError() was called, not thrown)\n${info.stack}`;
  const fingerprint = cut(opts.fingerprint ?? (await errorFingerprint(info)), 64);
  return { ...info, fingerprint, handled: opts.handled ?? true, runtime: runtimeName() };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uuid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const env = (k: string): string | undefined => (globalThis as any).process?.env?.[k] || undefined;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * The Beepo client. Create it once and reuse it.
 *
 * @example
 * import { Beepo } from "@getbeepo/sdk";
 * export const beepo = new Beepo(); // reads BEEPO_TOKEN and BEEPO_SIGNING_SECRET from the environment
 *
 * beepo.send({
 *   event: "payment.failed",
 *   title: "Payment failed for #1042",
 *   priority: "high",
 *   actions: [{ id: "refund", label: "Refund", style: "danger", confirm: true, payload: { order: 1042 } }],
 * });
 *
 * // app/api/beepo/route.ts: one route handles every button
 * export const POST = beepo.actions({
 *   refund: async ({ payload }) => refundOrder(payload.order),
 * });
 */
const MISSING_TOKEN = "missing token: set BEEPO_TOKEN, or pass { token } (server) or { publishableKey } (browser, app) to new Beepo()";
const isPublishable = (t: string | undefined) => !!t?.startsWith("beepo_pk_");


export class Beepo<E extends EventMap = EventMap, A extends ActionMap = ActionMap> {
  constructor(private readonly opts: BeepoOptions = {}) {}

  /** Repeats of one fingerprint within 2 s, counted here and sent with the next occurrence. */
  private recent = new Map<string, { until: number; extra: number }>();
  /** Set while onError runs, so sendError() called from onError can't loop. */
  private reporting = false;

  /** The environment added to every event: option, then BEEPO_ENV, then NODE_ENV. */
  get environment(): string | undefined {
    const v = this.opts.environment ?? env("BEEPO_ENV") ?? env("NODE_ENV");
    return v ? v.slice(0, 32) : undefined;
  }
  /** The release added to every event: option, then BEEPO_RELEASE, then CI commit vars (first 12 chars). */
  get release(): string | undefined {
    const v = this.opts.release ?? env("BEEPO_RELEASE") ?? (env("VERCEL_GIT_COMMIT_SHA") ?? env("CF_PAGES_COMMIT_SHA") ?? env("GITHUB_SHA"))?.slice(0, 12);
    return v ? v.slice(0, 32) : undefined;
  }

  private get token() {
    return this.opts.token ?? this.opts.publishableKey ?? env("BEEPO_TOKEN");
  }
  /** True when events go out with a publishable key (beepo_pk_...). */
  get publishable(): boolean {
    return isPublishable(this.token);
  }
  private get secret() {
    return this.opts.signingSecret ?? env("BEEPO_SIGNING_SECRET");
  }
  private get base() {
    return (this.opts.baseUrl ?? env("BEEPO_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  }
  /** Fields already warned about (console.warn once per field, so a busy app doesn't flood the console). */
  private warned = new Set<string>();
  private warnOnce(warnings: { field: string; message: string }[]) {
    const fresh = warnings.filter((w) => !this.warned.has(w.field));
    if (!fresh.length) return;
    for (const w of fresh) this.warned.add(w.field);
    console.warn(`[beepo] sent, but ${fresh.map((w) => w.message).join("; ")}`);
  }
  private report(err: BeepoError) {
    if (this.reporting) return;
    this.reporting = true;
    try {
      this.opts.onError?.(err);
    } catch {
    } finally {
      this.reporting = false;
    }
  }

  /**
   * Sends one event. Never throws: failures resolve to { ok: false, error } and go to onError,
   * so it's safe to call without await (fire-and-forget) right after the thing happened.
   *
   * @example
   * beepo.send("New signup");
   * beepo.send({ event: "user.signup", title: "New signup", topic: "signups", data: { plan: "pro" } });
   */
  /**
   * A sender that presets `topic` (and optionally `group`, `priority`, `url`, `image`) on every event.
   *
   * @example
   * const orders = beepo.topic("orders", { group: `order-${id}` });
   * await orders.send({ title: "Order placed" });
   * await orders.send({ title: "Payment failed", priority: "high" }); // same card
   */
  topic(topic: string, defaults: TopicDefaults = {}): TopicSender<E, A> {
    return {
      topic,
      send: (input) => {
        const e = normalize(input);
        return this.send({ ...defaults, topic, ...e } as SendInput<E, A>);
      },
      sendError: (thrown, options = {}) => this.sendError(thrown, { ...defaults, topic, ...options }),
    };
  }

  async send(input: SendInput<E, A> | string): Promise<SendResult> {
    return this.post(normalize(input) as BeepoEvent<string, any, any>, { retry429: true });
  }

  private async post(
    input: BeepoEvent<string, any, any>,
    o: { retry429: boolean; token?: string; environment?: string; release?: string },
  ): Promise<SendResult> {
    const environment = o.environment ?? this.environment;
    const release = o.release ?? this.release;
    const event = {
      ...(environment ? { environment } : {}),
      ...(release ? { release } : {}),
      ...input,
    };
    const fail = (err: BeepoError): SendResult => {
      this.report(err);
      return { ok: false, status: err.status, error: err.message };
    };
    const errs = validate(event as BeepoEvent<string, any, any>);
    if (errs.length) return fail(new BeepoError(`invalid event: ${errs.join("; ")}`, 400, errs));
    if (this.opts.dryRun) {
      console.log("[beepo dry-run]", JSON.stringify(event));
      return { ok: true };
    }
    const token = o.token ?? this.token;
    if (!token) return fail(new BeepoError(MISSING_TOKEN));

    const retries = this.opts.retries ?? 2;
    const timeoutMs = this.opts.timeoutMs ?? 5000;
    // Your dedupeKey, or a fresh key that stays the same on every retry, so retries never double-post.
    // Sent as the Idempotency-Key header, which every Beepo API version reads.
    const { dedupeKey, ...payload } = event as typeof event & { dedupeKey?: string };
    const idempotencyKey = dedupeKey ?? uuid();
    let last = new BeepoError("not sent");
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await sleep(Math.min(4000, 250 * 2 ** attempt) * (0.5 + Math.random()));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${this.base}/v1/events`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": idempotencyKey },
          body: JSON.stringify(payload),
          signal: ctrl.signal,
        });
        const body: any = await res.json().catch(() => ({}));
        const warnings = Array.isArray(body.warnings) && body.warnings.length ? (body.warnings as { field: string; message: string }[]) : undefined;
        if (warnings) this.warnOnce(warnings);
        if (res.status === 202 || res.status === 409)
          return {
            ...(warnings ? { warnings } : {}),
            ok: true,
            id: body.id,
            chatId: body.chat_id,
            ...(body.chat_ids ? { chatIds: body.chat_ids } : {}),
            ...(body.topic !== undefined ? { topic: body.topic } : {}),
            groupId: body.group_id ?? body.thread_id,
            threadId: body.group_id ?? body.thread_id,
            status: res.status,
            ...(res.status === 409 ? { duplicate: true } : {}),
          };
        const detail = Array.isArray(body.errors) && body.errors.length
          ? `: ${body.errors.map((x: any) => `${x.field || "body"}: ${x.message}`).join("; ")}`
          : "";
        last = new BeepoError(`${body.error ?? `HTTP ${res.status}`}${detail}`, res.status, body.errors);
        if (res.status === 401)
          last.message += isPublishable(token)
            ? " (check the publishable key; turn it on or rotate it on the source's page in the app)"
            : " (check BEEPO_TOKEN; rotate it in the app if lost)";
        if (res.status === 429) {
          // A publishable key's daily cap lasts until midnight UTC: retrying won't help.
          if (!o.retry429 || body.daily_cap != null) break;
          const ra = Number(res.headers.get("retry-after"));
          if (ra > 0) await sleep(Math.min(ra, 10) * 1000);
          continue;
        }
        if (res.status < 500) break; // other 4xx: retrying won't help
      } catch (e) {
        last = new BeepoError(`network error: ${(e as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    }
    return fail(last);
  }

  /**
   * Sends an error: anything that was thrown becomes a card with name, message, readable stack and
   * cause chain. Secrets, card numbers and emails are hidden first. Repeats of the same error fold
   * into one card ("×50") and one push. Never throws. Sends nothing when the environment is
   * "development" (pass `dev: true` to send anyway). Not retried on 429, so a crash loop can't amplify.
   *
   * Defaults: event `error.<name>` (e.g. error.type_error), title "TypeError: message", priority high,
   * group `err-<fingerprint>`, no topic. Every one can be overridden.
   *
   * @example
   * try {
   *   await chargeCard(order);
   * } catch (err) {
   *   await beepo.sendError(err, { title: `Charge failed for #${order.id}`, data: { order: order.id } });
   *   throw err;
   * }
   */
  async sendError(thrown: unknown, options: SendErrorOptions = {}): Promise<SendErrorResult> {
    return this.errorWith(thrown, options, {});
  }

  private async errorWith(
    thrown: unknown,
    options: SendErrorOptions,
    o: { token?: string; environment?: string; release?: string },
  ): Promise<SendErrorResult> {
    if (this.reporting) return { ok: true, skipped: "loop" };
    try {
      const { fingerprint: fp, handled, scrub, dev, ...rest } = options;
      const environment = rest.environment ?? o.environment ?? this.environment;
      if (environment === "development" && !dev) return { ok: true, skipped: "development" };
      const info = await toErrorInfo(thrown, { scrub, handled, fingerprint: fp });
      const now = Date.now();
      const seen = this.recent.get(info.fingerprint);
      if (seen && now < seen.until) {
        seen.extra++;
        return { ok: true, skipped: "repeat", fingerprint: info.fingerprint };
      }
      if (this.recent.size > 200) this.recent.clear();
      this.recent.set(info.fingerprint, { until: now + 2000, extra: 0 });
      if (seen?.extra) info.repeat = 1 + seen.extra;
      const title = cut(info.message ? `${info.name}: ${info.message.replace(/\s+/g, " ")}` : info.name, 120);
      const event: BeepoEvent<string, any, any> = {
        event: `error.${snake(info.name)}`,
        title,
        ...(info.message ? { message: cut(info.message, 4096) } : {}),
        // A publishable key can't send high priority.
        priority: isPublishable(o.token ?? this.token) ? "normal" : "high",
        group: `err-${info.fingerprint}`,
        ...rest,
        error: info,
      };
      const r = await this.post(event, { retry429: false, ...o, environment });
      return { ...r, fingerprint: info.fingerprint };
    } catch (e) {
      const err = new BeepoError(`sendError failed: ${(e as Error)?.message ?? e}`);
      this.report(err);
      return { ok: false, error: err.message };
    }
  }

  /**
   * Reports errors nobody caught. Call once at startup. Node: uncaughtException and unhandledRejection;
   * after sending (at most 2 s) the error is thrown again, so the process still exits with code 1 and
   * your process manager restarts it, unless you have your own handlers (then they decide). Workers,
   * Deno, browsers-like runtimes: the global "unhandledrejection" event. Returns a function that stops it.
   *
   * @example
   * import { beepo } from "./lib/beepo";
   * beepo.captureErrors();
   */
  captureErrors(options: SendErrorOptions = {}): () => void {
    const g = globalThis as any;
    const proc = g.process;
    const send = (err: unknown, kind: string) =>
      Promise.race([
        this.sendError(err, { ...options, handled: false, data: { caught_by: kind, ...(options.data ?? {}) } }),
        sleep(2000),
      ]);
    if (proc?.on && proc?.versions?.node && !g.Deno) {
      let dying = false;
      const onException = (err: unknown) => {
        const alone = proc.listenerCount("uncaughtException") === 1;
        void send(err, "uncaughtException").finally(() => {
          if (!alone || dying) return;
          dying = true;
          stop();
          setTimeout(() => {
            throw err;
          });
        });
      };
      const onRejection = (reason: unknown) => {
        const alone = proc.listenerCount("unhandledRejection") === 1;
        void send(reason, "unhandledRejection").finally(() => {
          if (!alone || dying) return;
          dying = true;
          stop();
          setTimeout(() => {
            throw reason;
          });
        });
      };
      const stop = () => {
        proc.off("uncaughtException", onException);
        proc.off("unhandledRejection", onRejection);
      };
      proc.on("uncaughtException", onException);
      proc.on("unhandledRejection", onRejection);
      return stop;
    }
    if (typeof g.addEventListener === "function") {
      const onRejection = (e: any) => void send(e?.reason ?? e, "unhandledrejection");
      const onError = (e: any) => void send(e?.error ?? e, "error");
      g.addEventListener("unhandledrejection", onRejection);
      g.addEventListener("error", onError);
      return () => {
        g.removeEventListener("unhandledrejection", onRejection);
        g.removeEventListener("error", onError);
      };
    }
    return () => {};
  }

  /**
   * Wraps a Cloudflare Workers handler object ({ fetch, scheduled, queue }) or any async function.
   * When it throws, the error is sent (with ctx.waitUntil when there is one, plus the route, cron or
   * queue name) and thrown again, so the request still fails and Cloudflare still logs it as before.
   * In Workers it also reads BEEPO_TOKEN, BEEPO_ENV and BEEPO_RELEASE from the env binding.
   *
   * @example
   * export default beepo.wrap({
   *   async fetch(req, env, ctx) { ... },
   *   async scheduled(controller, env, ctx) { ... },
   * });
   */
  wrap<T>(handler: T, options: SendErrorOptions = {}): T {
    const report = (err: unknown, data: Record<string, unknown>, envArg: any, ctx: any) => {
      const vars = envArg && typeof envArg === "object" ? envArg : {};
      const p = this.errorWith(
        err,
        { ...options, handled: false, data: { ...data, ...(options.data ?? {}) } },
        {
          token: this.opts.token ?? (typeof vars.BEEPO_TOKEN === "string" ? vars.BEEPO_TOKEN : undefined),
          environment: this.opts.environment ?? (typeof vars.BEEPO_ENV === "string" ? vars.BEEPO_ENV : undefined),
          release: this.opts.release ?? (typeof vars.BEEPO_RELEASE === "string" ? vars.BEEPO_RELEASE : undefined),
        },
      );
      if (typeof ctx?.waitUntil === "function") ctx.waitUntil(p);
      return p;
    };
    if (typeof handler === "function") {
      const fn = handler as unknown as (...a: any[]) => any;
      return (async function (this: any, ...args: any[]) {
        try {
          return await fn.apply(this, args);
        } catch (e) {
          await report(e, { function: fn.name || "anonymous" }, args[1], args[2]);
          throw e;
        }
      }) as unknown as T;
    }
    if (!handler || typeof handler !== "object") return handler;
    const h = handler as any;
    const out: any = Object.create(Object.getPrototypeOf(h));
    Object.assign(out, h);
    const what: Record<string, (args: any[]) => Record<string, unknown>> = {
      fetch: ([req]) => {
        let path = "";
        try {
          path = new URL(req.url).pathname;
        } catch {}
        return { route: `${req?.method ?? "GET"} ${path}` };
      },
      scheduled: ([c]) => ({ cron: c?.cron ?? "scheduled" }),
      queue: ([b]) => ({ queue: b?.queue ?? "queue" }),
    };
    for (const [k, describeArgs] of Object.entries(what)) {
      if (typeof h[k] !== "function") continue;
      const orig = h[k];
      out[k] = async function (this: any, ...args: any[]) {
        try {
          return await orig.apply(this ?? h, args);
        } catch (e) {
          // Don't block the response on the report when waitUntil can carry it.
          const p = report(e, describeArgs(args), args[1], args[2]);
          if (typeof args[2]?.waitUntil !== "function") await p;
          throw e;
        }
      };
    }
    return out as T;
  }

  /**
   * Express error middleware: reports the error with the route, then passes it on with next(err).
   * Add it after your routes, before your own error handler.
   *
   * @example
   * app.use(beepo.express());
   */
  express(options: SendErrorOptions = {}): (err: unknown, req: any, res: any, next: (err?: unknown) => void) => void {
    return (err, req, _res, next) => {
      const path = String(req?.originalUrl ?? req?.url ?? "").split("?")[0];
      void this.sendError(err, { ...options, handled: false, data: { route: `${req?.method ?? ""} ${path}`.trim(), ...(options.data ?? {}) } });
      next(err);
    };
  }

  /**
   * Names and brands this source's own chat. `icon` is a preset ("cart", "rocket"…), one emoji
   * ("🛒"), an https:// URL of a PNG/JPEG/WebP of at most 1 MB (copied once; square works best),
   * or null for automatic. Never throws: resolves to { ok: false, error } like send().
   *
   * @example
   * await beepo.setChat({ name: "Deploys", icon: "🚀" });
   */
  async setChat(chat: ChatSettings): Promise<SetChatResult> {
    const fail = (err: BeepoError): SetChatResult => {
      this.report(err);
      return { ok: false, status: err.status, error: err.message };
    };
    const errs: string[] = [];
    if (chat.name != null && (typeof chat.name !== "string" || !chat.name.trim() || chat.name.length > 60)) errs.push("name: string, 1 to 60 chars");
    if (chat.icon != null && (typeof chat.icon !== "string" || !chat.icon || chat.icon.length > 2048 || chat.icon.startsWith("http://")))
      errs.push(`icon: a preset name ("cart"), one emoji ("🛒"), an https:// picture URL, or null`);
    if (chat.name === undefined && chat.icon === undefined) errs.push("pass name and/or icon");
    if (errs.length) return fail(new BeepoError(`invalid chat settings: ${errs.join("; ")}`, 400, errs));
    if (this.opts.dryRun) {
      console.log("[beepo dry-run] setChat", JSON.stringify(chat));
      return { ok: true };
    }
    const token = this.token;
    if (!token) return fail(new BeepoError(MISSING_TOKEN));
    if (isPublishable(token))
      return fail(new BeepoError("a publishable key can't change the chat: call setChat() from your server with the source token, or set it in the app", 403));
    const ctrl = new AbortController();
    // A picture URL is fetched by the server, so allow a little more than one event takes.
    const timer = setTimeout(() => ctrl.abort(), Math.max(this.opts.timeoutMs ?? 5000, 10_000));
    try {
      const res = await fetch(`${this.base}/v1/chat`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(chat),
        signal: ctrl.signal,
      });
      const body: any = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, chat: body.chat };
      const detail = Array.isArray(body.errors) && body.errors.length ? `: ${body.errors.map((x: any) => `${x.field || "body"}: ${x.message}`).join("; ")}` : "";
      return fail(new BeepoError(`${body.error ?? `HTTP ${res.status}`}${detail}`, res.status, body.errors));
    } catch (e) {
      return fail(new BeepoError(`network error: ${(e as Error).message}`));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Verifies a fetch-style action request and returns its body, or null if the signature is bad.
   * Reads the body, so don't read it before calling this. Prefer `actions()` unless you need custom routing.
   */
  async verify(req: Request): Promise<ActionRequest | null> {
    const secret = this.secret;
    if (!secret) throw new BeepoError("missing signing secret: set BEEPO_SIGNING_SECRET or pass { signingSecret } to new Beepo()");
    const body = await req.text();
    const ok = await verifySignature({ body, signature: req.headers.get(SIGNATURE_HEADER), secret });
    return ok ? (JSON.parse(body) as ActionRequest) : null;
  }

  /**
   * One route for every action button: verifies the signature, then calls the handler matching `action_id`.
   * Returns a fetch handler (Next.js `export const POST`, Workers, Hono `c.req.raw`, Bun, Deno) with `.express` for Express.
   * Point the source's action URL (Beepo app → Chat settings) at this route.
   *
   * Replies: 401 bad signature, 404 no handler for that id, 500 handler threw (the card shows "failed"), else 200.
   *
   * @example
   * export const POST = beepo.actions({
   *   refund: async ({ payload }) => { await refundOrder(payload.order); },
   *   ban_user: async ({ payload }) => banUser(payload.userId),
   * });
   * // Express: app.post("/beepo/actions", beepo.actions({ ... }).express);
   */
  actions(handlers: ActionHandlers<A>): ActionsRoute {
    const route = (async (req: Request): Promise<Response> => {
      if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
      let action: ActionRequest | null;
      try {
        action = await this.verify(req);
      } catch (e) {
        this.report(e as BeepoError);
        return json({ error: (e as Error).message }, 500);
      }
      if (!action) return json({ error: "bad signature" }, 401);
      // An ask's answer is signed like a press, but it is not one: never run a button handler for it.
      if (action.kind === "ask") return json({ error: "this is an ask's answer, not a button press; point callback_url at its own route" }, 400);
      const handler = (handlers as Record<string, ActionHandler | undefined>)[action.action_id];
      if (!handler) return json({ error: `no handler for action "${action.action_id}"` }, 404);
      try {
        const out = await handler(action);
        if (out instanceof Response) return out;
        return json(out && typeof out === "object" ? out : { ok: true });
      } catch (e) {
        const err = new BeepoError(`action "${action.action_id}" failed: ${(e as Error)?.message ?? e}`, 500, e);
        this.report(err);
        return json({ error: err.message }, 500);
      }
    }) as ActionsRoute;
    route.express = (req, res) => toNode(route, req, res);
    return route;
  }
}

async function toNode(route: (req: Request) => Promise<Response>, req: any, res: any) {
  let raw: string;
  const dec = new TextDecoder();
  if (typeof req.rawBody === "string") raw = req.rawBody;
  else if (req.rawBody instanceof Uint8Array) raw = dec.decode(req.rawBody);
  else if (typeof req.body === "string") raw = req.body;
  else if (req.body instanceof Uint8Array) raw = dec.decode(req.body);
  else if (req.body && typeof req.body === "object") {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "body was already parsed as JSON, so the signature can't be checked; mount this route before express.json() or use express.text({ type: \"*/*\" })" }));
    return;
  } else {
    raw = "";
    const d = new TextDecoder();
    for await (const c of req) raw += typeof c === "string" ? c : d.decode(c, { stream: true });
    raw += d.decode();
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers ?? {})) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
  const out = await route(new Request(`http://localhost${req.originalUrl ?? req.url ?? "/"}`, { method: req.method, headers, body: raw }));
  res.statusCode = out.status;
  out.headers.forEach((v, k) => res.setHeader(k, v));
  res.end(await out.text());
}

// ---------------------------------------------------------------------------
// 0.2 compatibility
// ---------------------------------------------------------------------------

/** @deprecated Use `new Beepo(opts)`. */
export function createNotifier(opts: BeepoOptions = {}) {
  return new Beepo(opts);
}
/** @deprecated Use `beepo.verify(req)` or `beepo.actions()`. */
export async function verifyActionRequest(req: Request, secret: string, toleranceSec?: number): Promise<ActionRequest | null> {
  const body = await req.text();
  const ok = await verifySignature({ body, signature: req.headers.get(SIGNATURE_HEADER), secret, toleranceSec });
  return ok ? (JSON.parse(body) as ActionRequest) : null;
}
/** @deprecated Renamed to BeepoEvent. */
export type NotifyEvent = BeepoEvent;
/** @deprecated Renamed to BeepoAction. */
export type NotifyAction = BeepoAction;
/** @deprecated Renamed to BeepoOptions. */
export type NotifyOptions = BeepoOptions;
/** @deprecated Renamed to SendResult. */
export type NotifyResult = SendResult;
/** @deprecated Renamed to ActionRequest. */
export type ActionPayload = ActionRequest;
/** @deprecated Renamed to BeepoError. */
export const NotifyError = BeepoError;

export default Beepo;
