import process from "node:process";

/** @typedef {"brevo-email" | "brevo-contacts" | "n8n" | "facebook" | "google" | "irispay" | "cloudinary" | "external-image" | "web-push" | "notification-job"} Integration */

/** @type {readonly Integration[]} */
export const integrations = Object.freeze([
  "brevo-email", "brevo-contacts", "n8n", "facebook", "google", "irispay",
  "cloudinary", "external-image", "web-push", "notification-job",
]);

/** @param {Integration} integration */
export function deliveryAllowed(integration) {
  return integrations.includes(integration) && process.env.APP_ENV === "production";
}

export class IntegrationDisabledError extends Error {
  code = "INTEGRATION_DISABLED";

  /** @param {Integration} integration */
  constructor(integration) {
    super("INTEGRATION_DISABLED");
    this.integration = integration;
  }
}

/** @param {Integration} integration */
export function requireDelivery(integration) {
  if (!deliveryAllowed(integration)) throw new IntegrationDisabledError(integration);
}
