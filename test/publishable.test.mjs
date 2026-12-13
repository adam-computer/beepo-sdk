// Run: npm test (builds first)
import { test } from "node:test";
import assert from "node:assert/strict";
import { Beepo } from "../dist/index.js";

const PK = "beepo_pk_example";

function mockFetch(status = 202, body = { id: "ev1", chat_id: "c1" }, headers = {}) {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify(body), { status, headers });
  };
  return { calls, restore: () => (globalThis.fetch = orig) };
}

test("publishableKey sends plain events with the key", async () => {
  const m = mockFetch();
  try {
    const beepo = new Beepo({ publishableKey: PK });
    assert.equal(beepo.publishable, true);
    const r = await beepo.send({ event: "app.crash", title: "Crash", priority: "normal" });
    assert.equal(r.ok, true);
    assert.equal(m.calls[0].init.headers.authorization, `Bearer ${PK}`);
  } finally {
    m.restore();
  }
});

test("a token wins over the publishable key", () => {
  assert.equal(new Beepo({ token: "beepo_tk_x", publishableKey: PK }).publishable, false);
});

test("buttons, links and high priority are sent; the server's warnings come back and are logged once", async () => {
  const warnings = [{ field: "actions", message: "action buttons were removed" }, { field: "priority", message: "high priority was lowered to normal" }];
  const m = mockFetch(202, { id: "ev1", chat_id: "c1", warnings });
  const logged = [];
  const orig = console.warn;
  console.warn = (...a) => logged.push(a.join(" "));
  try {
    const beepo = new Beepo({ publishableKey: PK });
    const ev = { title: "x", priority: "high", actions: [{ id: "a", label: "A", url: "https://example.com/a" }] };
    let r = await beepo.send(ev);
    assert.equal(r.ok, true);
    assert.deepEqual(r.warnings, warnings);
    assert.equal(m.calls[0].body.priority, "high");
    r = await beepo.send(ev);
    assert.deepEqual(r.warnings, warnings);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /action buttons were removed/);
  } finally {
    console.warn = orig;
    m.restore();
  }
});

test("setChat is refused with a publishable key", async () => {
  const m = mockFetch();
  try {
    const r = await new Beepo({ publishableKey: PK }).setChat({ name: "x" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(m.calls.length, 0);
  } finally {
    m.restore();
  }
});

test("sendError defaults to normal priority with a publishable key", async () => {
  const m = mockFetch();
  try {
    await new Beepo({ publishableKey: PK, environment: "production" }).sendError(new TypeError("boom"));
    assert.equal(m.calls[0].body.priority, "normal");
    await new Beepo({ token: "beepo_tk_x", environment: "production" }).sendError(new RangeError("boom2"));
    assert.equal(m.calls[1].body.priority, "high");
  } finally {
    m.restore();
  }
});

test("the daily cap (429 with daily_cap) isn't retried; a turned-off key says so", async () => {
  let m = mockFetch(429, { error: "this publishable key reached its daily cap", daily_cap: 1000 }, { "retry-after": "1" });
  try {
    const r = await new Beepo({ publishableKey: PK }).send({ title: "x" });
    assert.equal(r.status, 429);
    assert.equal(m.calls.length, 1);
  } finally {
    m.restore();
  }
  m = mockFetch(401, { error: "this publishable key is turned off" });
  try {
    const r = await new Beepo({ publishableKey: PK }).send({ title: "x" });
    assert.match(r.error, /publishable key; turn it on/);
  } finally {
    m.restore();
  }
});
