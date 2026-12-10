// BEEPO_TOKEN=ntf_... npm run example   (BEEPO_URL overrides https://api.beepo.dev)
import { createNotifier } from "../dist/index.js";

const beepo = createNotifier({
  onError: (e) => console.error("beepo failed:", e.message, e.details ?? ""),
});

const n = Math.floor(1000 + Math.random() * 9000);
const res = await beepo.send({
  event: "order.paid",
  title: `New order #${n}`,
  message: "Paid with **QRIS**",
  thread: `order-${n}`,
  data: { amount: 250000, currency: "IDR", items: 3 },
  actions: [{ id: "ack", label: "Acknowledge", url: "https://httpbin.org/post", style: "primary" }],
});
console.log(res);
