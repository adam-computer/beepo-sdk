// NOTIFY_URL=https://notifier.<you>.workers.dev NOTIFY_TOKEN=ntf_... npm run example
import { createNotifier } from "../dist/index.js";

const notify = createNotifier({
  baseUrl: process.env.NOTIFY_URL,
  token: process.env.NOTIFY_TOKEN,
  onError: (e) => console.error("notify failed:", e.message, e.details ?? ""),
});

const n = Math.floor(1000 + Math.random() * 9000);
const res = await notify.send({
  event: "order.paid",
  title: `New order #${n}`,
  message: "Paid with **QRIS**",
  thread: `order-${n}`,
  data: { amount: 250000, currency: "IDR", items: 3 },
  actions: [{ id: "ack", label: "Acknowledge", url: "https://httpbin.org/post", style: "primary" }],
});
console.log(res);
