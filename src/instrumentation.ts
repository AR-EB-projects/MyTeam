export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { logDeliveryReport } = await import("./lib/push/deliveryReport");
    logDeliveryReport(process.env, new Date());
  }
}
