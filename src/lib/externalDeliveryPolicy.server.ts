import "server-only";
import { IntegrationDisabledError, type Integration } from "./externalDeliveryPolicy.mjs";

export { deliveryAllowed, requireDelivery, IntegrationDisabledError, integrations } from "./externalDeliveryPolicy.mjs";
export type { Integration } from "./externalDeliveryPolicy.mjs";

const messages: Record<Integration, string> = {
  "brevo-email": "Изпращането на имейли е изключено в тази среда. Имейл не е изпратен.",
  "brevo-contacts": "Достъпът до контактите е изключен в тази среда.",
  n8n: "Външното изпращане е изключено в тази среда.",
  facebook: "Facebook е изключен в тази среда.",
  google: "Достъпът до Google е изключен в тази среда.",
  irispay: "Онлайн плащанията са изключени в тази среда.",
  cloudinary: "Качването на снимки е изключено в тази среда.",
  "external-image": "Достъпът до външни изображения е изключен в тази среда.",
  "web-push": "Push известията са изключени в тази среда. Известие не е изпратено.",
  "notification-job": "Автоматичните известия са изключени в тази среда.",
};

export function disabledResponse(integration: Integration, fields: Record<string, unknown> = {}) {
  return Response.json({ error: messages[integration], code: "INTEGRATION_DISABLED", ...fields }, { status: 503 });
}

export function disabledErrorResponse(error: unknown) {
  if (error instanceof IntegrationDisabledError) return disabledResponse(error.integration);
  return null;
}
