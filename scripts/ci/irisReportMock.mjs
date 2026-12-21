// Preload for the isolated reconciliation CLI test only.
import "./testNetwork.mts";
import { registerHooks, syncBuiltinESMExports } from "node:module";
syncBuiltinESMExports();

const counts = { clients: 0, queries: 0, requests: 0, normal: 0, repayable: 0 };
const payments = [false, true].map((repayable, index) => ({
  id: String(index),
  playerId: "synthetic",
  paymentHash: String(index),
  orderId: String(index),
  status: "WAITING",
  amount: "20.00",
  currency: "EUR",
  paidFor: "2026-01-01",
  paidThrough: null,
  rawCreatePayload: { createOptions: { repayable } },
}));
globalThis.mockIrisClient = class {
  constructor() {
    counts.clients++;
    this.irisPayment = { findMany: async () => { counts.queries++; return payments; } };
    this.paymentLog = { findMany: async () => { counts.queries++; return []; } };
  }
  async $disconnect() {}
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@prisma/client") {
      return { url: "data:text/javascript,export const PrismaClient=globalThis.mockIrisClient", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
globalThis.fetch = async (input, options) => {
  counts.requests++;
  if (String(input).includes("/status/repayable/") && options.headers["X-Location-Key"]) counts.repayable++;
  else if (String(input).includes("/status/")) counts.normal++;
  else throw new Error("Unexpected request");
  if (process.env.MOCK_DENY_AFTER_FIRST === "1") process.env.APP_ENV = "ci";
  return Response.json({ status: "WAITING", currency: "EUR", sum: 20 });
};
process.on("exit", () => console.error("COUNTS " + JSON.stringify(counts)));
