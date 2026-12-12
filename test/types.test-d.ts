// Type-level tests: `npm run typecheck`. Lines marked @ts-expect-error must fail to compile.
import { Beepo } from "../src/index";

type Events = { "order.paid": { amount: number }; "user.signup": { plan: string } };
type Actions = { refund: { order: number }; ban_user: { userId: string } };
const beepo = new Beepo<Events, Actions>();

beepo.send({ event: "order.paid", title: "Paid", data: { amount: 5 } });
beepo.send({ event: "order.paid", title: "Paid", actions: [{ id: "refund", label: "Refund", payload: { order: 1 } }] });
// @ts-expect-error unknown event name
beepo.send({ event: "order.typo", title: "x" });
// @ts-expect-error wrong data type for this event
beepo.send({ event: "order.paid", title: "x", data: { amount: "5" } });
// @ts-expect-error wrong payload for this action
beepo.send({ event: "order.paid", title: "x", actions: [{ id: "refund", label: "R", payload: { userId: "u" } }] });

beepo.actions({
  refund: ({ payload }) => payload.order.toFixed(),
  ban_user: ({ payload }) => payload.userId.toUpperCase(),
});
// @ts-expect-error handler for an action that doesn't exist
beepo.actions({ nope: () => {} });

// Untyped client accepts anything shaped right, and event is optional.
const loose = new Beepo();
loose.send({ title: "Hi" });
loose.actions({ anything: ({ payload }) => payload?.x });

// String shorthand and topic senders.
loose.send("Deploy finished");
beepo.topic("orders", { group: "order-1" }).send({ event: "order.paid", title: "Paid", data: { amount: 1 } });
// @ts-expect-error topic senders keep the event typing
beepo.topic("orders").send({ event: "order.typo", title: "x" });
// @ts-expect-error topic() presets only group/priority/url/image
beepo.topic("orders", { title: "x" });
