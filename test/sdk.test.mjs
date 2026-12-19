// Run: npm test (builds first)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import { Beepo, validate, verifySignature } from "../dist/index.js";

const secret = "beepo_sk_test";
const sign = (body, ts = Math.floor(Date.now() / 1000)) =>
  `t=${ts},v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;
const pressBody = (action_id, payload = { order: 1042 }) =>
  JSON.stringify({ event_id: "e1", event: "payment.failed", action_id, payload, user: "owner", timestamp: "0" });
const press = (body, sig = sign(body)) =>
  new Request("https://app.test/beepo", { method: "POST", body, headers: { "x-beepo-signature": sig } });

test("validate: title only is valid, bad fields explain themselves", () => {
  assert.deepEqual(validate({ title: "hi" }), []);
  const errs = validate({ event: "bad name", title: "", actions: [{ id: "x", label: "X", url: "http://no" }] });
  assert.equal(errs.length, 3);
  assert.match(errs.join(), /dotted name/);
});

test("validate: repeat needs high priority and 1m to 24h", () => {
  assert.deepEqual(validate({ title: "Disk full", priority: "high", repeat: { every: "10m", max: 3 } }), []);
  assert.deepEqual(validate({ title: "Disk full", priority: "high", repeat: { every: 600 } }), []);
  assert.match(validate({ title: "x", repeat: { every: "10m" } }).join(), /needs priority "high"/);
  assert.match(validate({ title: "x", priority: "high", repeat: { every: "10s" } }).join(), /repeat.every/);
  assert.match(validate({ title: "x", priority: "high", repeat: { every: "5m", max: 11 } }).join(), /repeat.max/);
});

test("validate: status is one of success, warning, error, info, and any priority goes with it", () => {
  assert.deepEqual(validate({ title: "Resolved", status: "success" }), []);
  assert.deepEqual(validate({ title: "Big payment", status: "success", priority: "high" }), []);
  assert.match(validate({ title: "x", status: "green" }).join(), /status:/);
});

test("send: dry run, missing token and server errors resolve without throwing", async () => {
  assert.deepEqual(await new Beepo({ dryRun: true }).send({ title: "x" }), { ok: true });
  const seen = [];
  const r = await new Beepo({ token: "", onError: (e) => seen.push(e) }).send({ title: "x" });
  assert.equal(r.ok, false);
  assert.match(r.error, /BEEPO_TOKEN/);
  assert.equal(seen.length, 1);
});

test("send: posts to the API with bearer token and idempotency key", async () => {
  const orig = globalThis.fetch;
  let got;
  globalThis.fetch = async (url, init) => {
    got = { url, init };
    return new Response(JSON.stringify({ id: "ev1", chat_id: "c1", thread_id: null }), { status: 202 });
  };
  try {
    const r = await new Beepo({ token: "beepo_tk_x" }).send({ title: "x", actions: [{ id: "refund", label: "Refund", payload: { order: 1 } }] });
    assert.deepEqual(r, { ok: true, id: "ev1", chatId: "c1", groupId: null, threadId: null, status: 202 });
    assert.equal(got.url, "https://api.beepo.dev/v1/events");
    assert.equal(got.init.headers.authorization, "Bearer beepo_tk_x");
    assert.ok(got.init.headers["idempotency-key"]);
  } finally {
    globalThis.fetch = orig;
  }
});

test("send: dedupeKey goes out as the Idempotency-Key, and a 409 comes back ok with duplicate", async () => {
  const orig = globalThis.fetch;
  const got = [];
  globalThis.fetch = async (url, init) => {
    got.push(init);
    return got.length === 1
      ? new Response(JSON.stringify({ id: "ev1", chat_id: "c1", thread_id: null }), { status: 202 })
      : new Response(JSON.stringify({ error: "duplicate idempotency key", duplicate: true, id: "ev1", chat_id: "c1", thread_id: null }), { status: 409 });
  };
  try {
    const beepo = new Beepo({ token: "beepo_tk_x" });
    const a = await beepo.send({ title: "Order 1043", dedupeKey: "order-1043" });
    const b = await beepo.send({ title: "Order 1043", dedupeKey: "order-1043" });
    assert.equal(a.duplicate, undefined);
    assert.deepEqual([b.ok, b.duplicate, b.id, b.status], [true, true, "ev1", 409]);
    assert.equal(got[0].headers["idempotency-key"], "order-1043");
    assert.equal(JSON.parse(got[0].body).dedupeKey, undefined);
  } finally {
    globalThis.fetch = orig;
  }
});

test("validate: dedupeKey is 1 to 128 chars", () => {
  assert.deepEqual(validate({ title: "x", dedupeKey: "order-1" }), []);
  assert.match(validate({ title: "x", dedupeKey: "k".repeat(129) }).join(), /dedupeKey/);
});

test("actions: routes verified presses to handlers", async () => {
  const beepo = new Beepo({ signingSecret: secret });
  const calls = [];
  const route = beepo.actions({
    refund: async (a) => void calls.push(a.payload.order),
    retry: () => ({ queued: true }),
    boom: () => {
      throw new Error("card declined");
    },
  });
  let res = await route(press(pressBody("refund")));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(calls, [1042]);
  res = await route(press(pressBody("retry")));
  assert.deepEqual(await res.json(), { queued: true });
  res = await route(press(pressBody("nope")));
  assert.equal(res.status, 404);
  res = await route(press(pressBody("boom")));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /card declined/);
  res = await route(press(pressBody("refund"), "t=1,v1=bad"));
  assert.equal(res.status, 401);
  const stale = pressBody("refund");
  res = await route(press(stale, sign(stale, Math.floor(Date.now() / 1000) - 600)));
  assert.equal(res.status, 401);
});

test("actions: an ask's answer never runs a button handler", async () => {
  const beepo = new Beepo({ signingSecret: secret });
  let ran = false;
  const route = beepo.actions({ refund: () => void (ran = true) });
  const ask = JSON.stringify({ ...JSON.parse(pressBody("refund")), kind: "ask" });
  const res = await route(press(ask));
  assert.equal(res.status, 400);
  assert.equal(ran, false);
  const button = JSON.stringify({ ...JSON.parse(pressBody("refund")), kind: "button" });
  assert.equal((await route(press(button))).status, 200);
  assert.equal(ran, true);
});

test("actions: missing secret gives a clear 500", async () => {
  const res = await new Beepo({ signingSecret: "" }).actions({}).call(null, press(pressBody("x")));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /BEEPO_SIGNING_SECRET/);
});

test("actions.express: works on a raw Node/Express request", async () => {
  const beepo = new Beepo({ signingSecret: secret });
  let order;
  const server = http.createServer(beepo.actions({ refund: ({ payload }) => void (order = payload.order) }).express);
  await new Promise((r) => server.listen(0, r));
  try {
    const body = pressBody("refund");
    const res = await fetch(`http://localhost:${server.address().port}/beepo`, {
      method: "POST",
      body,
      headers: { "x-beepo-signature": sign(body), "content-type": "application/json" },
    });
    assert.equal(res.status, 200);
    assert.equal(order, 1042);
  } finally {
    server.close();
  }
});

test("verifySignature: rejects tampered bodies", async () => {
  const body = pressBody("refund");
  assert.equal(await verifySignature({ body, signature: sign(body), secret }), true);
  assert.equal(await verifySignature({ body: body + " ", signature: sign(body), secret }), false);
});

test("validate: topic", () => {
  assert.deepEqual(validate({ title: "x", topic: "payments" }), []);
  assert.deepEqual(validate({ title: "x", topic: "Billing.Refunds" }), []);
  assert.match(validate({ title: "x", topic: "has space" }).join(), /topic/);
});

test("send: returns every chat the event landed in", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async (_u, init) => {
    assert.equal(JSON.parse(init.body).topic, "payments");
    return new Response(JSON.stringify({ id: "ev1", chat_id: "c1", chat_ids: ["c2", "c1"], topic: "payments", thread_id: null }), { status: 202 });
  };
  try {
    const r = await new Beepo({ token: "beepo_tk_x" }).send({ title: "Paid", topic: "payments" });
    assert.deepEqual(r, { ok: true, id: "ev1", chatId: "c1", chatIds: ["c2", "c1"], topic: "payments", groupId: null, threadId: null, status: 202 });
  } finally {
    globalThis.fetch = orig;
  }
});

test("send: string shorthand, beepo.topic() presets, thread becomes group", async () => {
  const orig = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (_u, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "e", chat_id: "c", group_id: "g" }), { status: 202 });
  };
  try {
    const b = new Beepo({ token: "beepo_tk_x" });
    assert.equal((await b.send("Deploy finished")).groupId, "g");
    const orders = b.topic("orders", { group: "order-1" });
    await orders.send({ title: "Placed" });
    await orders.send({ title: "Failed", priority: "high", group: "order-2" });
    await orders.send("Shipped");
    await b.send({ title: "Old", thread: "t-1" });
    assert.deepEqual(bodies, [
      { title: "Deploy finished" },
      { group: "order-1", topic: "orders", title: "Placed" },
      { group: "order-2", topic: "orders", title: "Failed", priority: "high" },
      { group: "order-1", topic: "orders", title: "Shipped" },
      { title: "Old", group: "t-1" },
    ]);
  } finally {
    globalThis.fetch = orig;
  }
});

test("setChat: PATCHes /v1/chat with the token; bad input and server errors resolve", async () => {
  const orig = globalThis.fetch;
  let got;
  globalThis.fetch = async (url, init) => {
    got = { url, init };
    return new Response(JSON.stringify({ chat: { id: "c1", name: "Deploys", icon: "🚀" } }), { status: 200 });
  };
  try {
    const r = await new Beepo({ token: "beepo_tk_x" }).setChat({ name: "Deploys", icon: "🚀" });
    assert.deepEqual(r, { ok: true, chat: { id: "c1", name: "Deploys", icon: "🚀" } });
    assert.equal(got.url, "https://api.beepo.dev/v1/chat");
    assert.equal(got.init.method, "PATCH");
    assert.equal(got.init.headers.authorization, "Bearer beepo_tk_x");
    assert.deepEqual(JSON.parse(got.init.body), { name: "Deploys", icon: "🚀" });
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "invalid chat settings", errors: [{ field: "icon", message: "nope" }] }), { status: 400 });
    const bad = await new Beepo({ token: "beepo_tk_x" }).setChat({ icon: "banana" });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /icon: nope/);
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal((await new Beepo({ token: "t" }).setChat({ icon: "http://x.dev/a.png" })).ok, false);
  assert.equal((await new Beepo({ token: "t" }).setChat({})).ok, false);
  assert.deepEqual(await new Beepo({ dryRun: true }).setChat({ icon: null }), { ok: true });
});
