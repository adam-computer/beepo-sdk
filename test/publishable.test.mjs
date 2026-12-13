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

test("buttons and high priority are refused before sending", async () => {
  const m = mockFetch();
  const seen = [];
  try {
    const beepo = new Beepo({ publishableKey: PK, onError: (e) => seen.push(e) });
    let r = await beepo.send({ title: "x", actions: [{ id: "a", label: "A", url: "https://example.com/a" }] });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.match(r.error, /action buttons/);
    r = await beepo.send({ title: "x", priority: "high" });
    assert.equal(r.status, 403);
    r = await beepo.send({ title: "x", url: "https://example.com" });
    assert.match(r.error, /url/);
    assert.equal(m.calls.length, 0);
    assert.equal(seen.length, 3);
  } finally {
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
