// Run: npm test (builds first)
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Beepo, toErrorInfo, errorFingerprint, scrubText, parseStack, trimStack } from "../dist/index.js";

/** Replaces fetch for one test and records every request body. */
function mockFetch(status = 202, body = { id: "ev1", chat_id: "c1", group_id: "g1" }) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), init });
    return new Response(JSON.stringify(body), { status, headers: { "retry-after": "1" } });
  };
  return { calls, restore: () => (globalThis.fetch = orig) };
}
const client = (o = {}) => new Beepo({ token: "beepo_tk_test", environment: "production", ...o });

test("sendError: defaults for event, title, priority, group and the error field", async () => {
  const m = mockFetch();
  try {
    const r = await client().sendError(new TypeError("Cannot read properties of undefined (reading 'id')"));
    assert.equal(r.ok, true);
    assert.match(r.fingerprint, /^[0-9a-f]{16}$/);
    const e = m.calls[0].body;
    assert.equal(e.event, "error.type_error");
    assert.equal(e.title, "TypeError: Cannot read properties of undefined (reading 'id')");
    assert.equal(e.priority, "high");
    assert.equal(e.group, `err-${r.fingerprint}`);
    assert.equal(e.topic, undefined);
    assert.equal(e.environment, "production");
    assert.equal(e.error.name, "TypeError");
    assert.equal(e.error.handled, true);
    assert.match(e.error.stack, /errors\.test\.mjs/);
    assert.match(e.error.runtime, /^node /);
  } finally {
    m.restore();
  }
});

test("sendError: options override defaults; topic sender keeps its topic", async () => {
  const m = mockFetch();
  try {
    const b = client();
    await b.sendError(new Error("x"), { title: "Charge failed", event: "charge.failed", priority: "normal", group: "order-1", data: { order: 1 } });
    assert.deepEqual(
      [m.calls[0].body.title, m.calls[0].body.event, m.calls[0].body.priority, m.calls[0].body.group, m.calls[0].body.data.order],
      ["Charge failed", "charge.failed", "normal", "order-1", 1],
    );
    await b.topic("billing").sendError(new Error("y"));
    assert.equal(m.calls[1].body.topic, "billing");
  } finally {
    m.restore();
  }
});

test("thrown values: Error props, cause chain, AggregateError, ErrorEvent, Response, string, object, undefined", async () => {
  const e = Object.assign(new Error("boom"), { code: "ECONNRESET", status: 502, password: "hunter2" });
  e.cause = new RangeError("inner", { cause: new Error("root") });
  const info = await toErrorInfo(e);
  assert.equal(info.code, "ECONNRESET");
  assert.deepEqual(info.props, { status: 502, password: "[hidden]" });
  assert.deepEqual(info.causes.map((c) => c.name), ["RangeError", "Error"]);

  const agg = await toErrorInfo(new AggregateError([new Error("a"), new TypeError("b")], "all failed"));
  assert.deepEqual(agg.causes.map((c) => c.name), ["Error (one of 2)", "TypeError (one of 2)"]);

  const ev = new Event("error");
  ev.error = new Error("connect ECONNREFUSED");
  const evi = await toErrorInfo(ev);
  assert.equal(evi.name, "Event");
  assert.equal(evi.causes[0].message, "connect ECONNREFUSED");
  assert.doesNotMatch(evi.message, /object/);

  const res = await toErrorInfo(new Response("nope", { status: 502, statusText: "Bad Gateway" }));
  assert.equal(res.name, "HTTPError");
  assert.match(res.message, /502 Bad Gateway/);

  const str = await toErrorInfo("plain string");
  assert.equal(str.message, "plain string");
  assert.match(str.stack, /captured where sendError\(\) was called/);

  const obj = await toErrorInfo({ reason: "bad", token: "abc" });
  assert.equal(obj.message, '{"reason":"bad","token":"[hidden]"}');

  assert.equal((await toErrorInfo(undefined)).message, "undefined was thrown");
  assert.equal((await toErrorInfo(null)).message, "null was thrown");
});

test("scrubbing: tokens, db passwords, cards, emails (unless kept), home folders", async () => {
  const s = scrubText("key sk_live_abcdefgh123 at postgres://app:s3cret@db/x card 4242 4242 4242 4242 by jan@shop.nl in /Users/adam/app/x.ts");
  assert.equal(s, "key [hidden] at postgres://app:[hidden]@db/x card [hidden] by [hidden] in ~/app/x.ts");
  assert.match(scrubText("jan@shop.nl", { emails: false }), /jan@shop\.nl/);
  const kept = await toErrorInfo(new Error("dup (email)=(jan@shop.nl)"), { scrub: { emails: false } });
  assert.match(kept.message, /jan@shop\.nl/);
  const off = await toErrorInfo(new Error("sk_live_abcdefgh123"), { scrub: false });
  assert.equal(off.message, "sk_live_abcdefgh123");
  const custom = await toErrorInfo(new Error("order ACME-1"), { scrub: (t) => t.replace(/ACME-\d+/g, "ACME-?") });
  assert.equal(custom.message, "order ACME-?");
});

test("fingerprint: ignores numbers, ids and line numbers; differs by frame", async () => {
  const stack = (line) => `Error: x\n    at charge (/app/src/charge.ts:${line}:5)\n    at node:internal/x:1:1`;
  const a = await errorFingerprint({ name: "Error", message: "user 42 not found", stack: stack(10) });
  const b = await errorFingerprint({ name: "Error", message: "user 43 not found", stack: stack(99) });
  const c = await errorFingerprint({ name: "Error", message: "user 42 not found", stack: stack(10).replace("charge (", "refund (") });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal((await toErrorInfo(new Error("x"), { fingerprint: "charge-failed" })).fingerprint, "charge-failed");
});

test("stack: parses V8 and JavaScriptCore frames; trims long stacks", () => {
  const frames = parseStack("Error: x\n    at fn (/a/b.ts:1:2)\n    at /a/c.ts:3:4\nfoo@/a/d.ts:5:6\nnot a frame");
  assert.deepEqual(frames.map((f) => [f.fn, f.file, f.line]), [["fn", "/a/b.ts", 1], ["", "/a/c.ts", 3], ["foo", "/a/d.ts", 5]]);
  const long = ["Error: x", ...Array.from({ length: 100 }, (_, i) => `    at f${i} (/a/f.ts:${i}:1)`)].join("\n");
  const t = trimStack(long).split("\n");
  assert.equal(t.length, 46);
  assert.match(t[40], /… 56 more lines/);
});

test("sendError: silent in development unless dev: true", async () => {
  const m = mockFetch();
  try {
    const r = await client({ environment: "development" }).sendError(new Error("x"));
    assert.deepEqual(r, { ok: true, skipped: "development" });
    assert.equal(m.calls.length, 0);
    await client({ environment: "development" }).sendError(new Error("x"), { dev: true });
    assert.equal(m.calls.length, 1);
  } finally {
    m.restore();
  }
});

test("sendError: repeats within 2 s are counted locally and sent with the next one", async () => {
  const m = mockFetch();
  try {
    const b = client();
    const err = () => new Error("same");
    const throwIt = () => err();
    await b.sendError(throwIt());
    const r2 = await b.sendError(throwIt());
    assert.equal(r2.skipped, "repeat");
    assert.equal(m.calls.length, 1);
    b.recent.forEach((v) => (v.until = 0)); // pretend 2 s passed
    await b.sendError(throwIt());
    assert.equal(m.calls.length, 2);
    assert.equal(m.calls[1].body.error.repeat, 2);
  } finally {
    m.restore();
  }
});

test("sendError: not retried on 429 (send() is)", async () => {
  const m = mockFetch(429, { error: "rate limited" });
  try {
    const b = client({ retries: 2 });
    const r = await b.sendError(new Error("loop"));
    assert.equal(r.ok, false);
    assert.equal(m.calls.length, 1);
  } finally {
    m.restore();
  }
});

test("sendError: called from onError can't loop", async () => {
  const m = mockFetch(400, { error: "bad" });
  let inner;
  try {
    const b = client({ onError: async () => (inner = await b.sendError(new Error("from onError"))) });
    await b.sendError(new Error("first"));
    assert.equal((await inner).skipped, "loop");
    assert.equal(m.calls.length, 1);
  } finally {
    m.restore();
  }
});

test("send: adds environment and release", async () => {
  const m = mockFetch();
  try {
    await client({ release: "a1b2c3d" }).send({ title: "x" });
    assert.equal(m.calls[0].body.environment, "production");
    assert.equal(m.calls[0].body.release, "a1b2c3d");
  } finally {
    m.restore();
  }
});

test("wrap: Workers handler reports with waitUntil and still fails the request", async () => {
  const m = mockFetch();
  try {
    const waits = [];
    const worker = new Beepo({ environment: "production" }).wrap({
      async fetch(req) {
        if (new URL(req.url).pathname === "/ok") return new Response("fine");
        throw new Error("handler broke");
      },
      other: 1,
    });
    const env = { BEEPO_TOKEN: "beepo_tk_env" };
    const ctx = { waitUntil: (p) => waits.push(p) };
    assert.equal(await (await worker.fetch(new Request("https://x.test/ok"), env, ctx)).text(), "fine");
    await assert.rejects(worker.fetch(new Request("https://x.test/pay", { method: "POST" }), env, ctx), /handler broke/);
    await Promise.all(waits);
    assert.equal(worker.other, 1);
    assert.equal(m.calls.length, 1);
    assert.equal(m.calls[0].init.headers.authorization, "Bearer beepo_tk_env");
    assert.equal(m.calls[0].body.data.route, "POST /pay");
    assert.equal(m.calls[0].body.error.handled, false);
  } finally {
    m.restore();
  }
});

test("wrap: plain async function rethrows after sending", async () => {
  const m = mockFetch();
  try {
    const job = client().wrap(async function nightly() {
      throw new Error("job failed");
    });
    await assert.rejects(job(), /job failed/);
    assert.equal(m.calls[0].body.data.function, "nightly");
  } finally {
    m.restore();
  }
});

test("express(): reports and calls next(err)", async () => {
  const m = mockFetch();
  try {
    let passed;
    const err = new Error("route broke");
    client().express()(err, { method: "GET", originalUrl: "/orders/1?x=1" }, {}, (e) => (passed = e));
    assert.equal(passed, err);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(m.calls[0].body.data.route, "GET /orders/1");
  } finally {
    m.restore();
  }
});

test("captureErrors(): the process still exits with code 1 after the error is sent", async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      got.push(JSON.parse(b));
      res.writeHead(202, { "content-type": "application/json" }).end('{"id":"e1"}');
    });
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const script = `
    import { Beepo } from ${JSON.stringify(new URL("../dist/index.js", import.meta.url).href)};
    new Beepo({ token: "beepo_tk_x", baseUrl: ${JSON.stringify(url)}, environment: "production" }).captureErrors();
    setTimeout(() => { throw new Error("crash in timer"); }, 10);
  `;
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (c) => (stderr += c));
  const code = await new Promise((r) => child.on("exit", r));
  server.close();
  assert.equal(code, 1);
  assert.match(stderr, /crash in timer/);
  assert.equal(got.length, 1);
  assert.equal(got[0].error.handled, false);
  assert.equal(got[0].data.caught_by, "uncaughtException");
});
