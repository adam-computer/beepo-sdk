// BEEPO_TOKEN=beepo_tk_... npm run example   (BEEPO_URL overrides https://api.beepo.dev)
import { Beepo } from "../dist/index.js";

const beepo = new Beepo({ onError: (e) => console.error("beepo failed:", e.message) });

const n = Math.floor(1000 + Math.random() * 9000);
console.log(
  await beepo.send({
    event: "order.paid",
    title: `New order #${n}`,
    message: "Paid with **QRIS**",
    group: `order-${n}`,
    data: { amount: 250000, currency: "IDR", items: 3 },
    actions: [{ id: "refund", label: "Refund", style: "danger", confirm: true, payload: { order: n } }],
  }),
);
