export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { logDeliveryReport } = await import("./lib/push/deliveryReport");
    const { deliveryAllowed, integrations } = await import("./lib/externalDeliveryPolicy.server");
    logDeliveryReport(process.env, new Date());
    const decisions = Object.fromEntries(integrations.map(integration => [integration, deliveryAllowed(integration)]));
    const requiredSettings = [
      "BREVO_API_KEY", "BREVO_SENDER_EMAIL", "BREVO_NOTIFY_TO", "N8N_WEBHOOK_URL",
      "FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET", "FACEBOOK_APP_URL", "FACEBOOK_TOKEN_ENCRYPTION_KEY",
      "GOOGLE_SERVICE_ACCOUNT_EMAIL", "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY",
      "IRISPAY_BASE_URL", "IRISPAY_MERCHANT_KEY", "IRISPAY_WEBHOOK_SECRET", "APP_BASE_URL", "CLOUDINARY_CLOUD_NAME",
      "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET", "CRON_SECRET",
    ];
    const present = Object.fromEntries(requiredSettings.map(name => [name, Boolean(process.env[name]?.trim())]));
    console.info(new Date().toISOString(), "[integrations]", { decisions, present });
  }
}
