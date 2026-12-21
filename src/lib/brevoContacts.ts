import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";

const BREVO_CONTACTS_ENDPOINT = "https://api.brevo.com/v3/contacts";

function parseListIds(raw: string): number[] {
  return raw
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
}

function normalizePhoneToE164(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("+")) {
    const normalized = `+${trimmed.slice(1).replace(/\D/g, "")}`;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  }

  const digitsOnly = trimmed.replace(/\D/g, "");
  if (!digitsOnly) return null;

  // 00XXXXXXXX -> +XXXXXXXX
  if (digitsOnly.startsWith("00")) {
    const normalized = `+${digitsOnly.slice(2)}`;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  }

  // BG local numbers like 08XXXXXXXX -> +3598XXXXXXXX
  if (digitsOnly.startsWith("0")) {
    const normalized = `+359${digitsOnly.slice(1)}`;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  }

  // BG mobile entered without leading 0, e.g. 89XXXXXXX
  if (digitsOnly.length === 9) {
    const normalized = `+359${digitsOnly}`;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  }

  const normalized = `+${digitsOnly}`;
  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

function addCustomAttribute(
  attrs: Record<string, string>,
  envKey: string,
  value: string
) {
  const brevoAttrName = process.env[envKey]?.trim();
  if (brevoAttrName && value) {
    attrs[brevoAttrName] = value;
  }
}

export async function syncBrevoContact(
  apiKey: string,
  club: string,
  name: string,
  email: string,
  phone: string,
  kids: string
): Promise<boolean> {
  if (!deliveryAllowed("brevo-contacts")) return false;
  const listIds = parseListIds(process.env.BREVO_LEAD_LIST_IDS ?? "");
  const normalizedPhone = normalizePhoneToE164(phone);
  const attributes: Record<string, string> = {
    FIRSTNAME: name,
  };
  if (normalizedPhone) {
    attributes.SMS = normalizedPhone;
  }
  addCustomAttribute(attributes, "BREVO_ATTR_CLUB", club);
  addCustomAttribute(attributes, "BREVO_ATTR_KIDS", kids);
  addCustomAttribute(attributes, "BREVO_ATTR_PHONE", phone);

  const headers = {
    "Content-Type": "application/json",
    "api-key": apiKey,
  };
  const payload = {
    email,
    attributes,
    updateEnabled: true,
    listIds: listIds.length > 0 ? listIds : undefined,
  };

  if (!deliveryAllowed("brevo-contacts")) return false;
  let response = await fetch(BREVO_CONTACTS_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    let errorJson: unknown = null;
    const errorText = await response.text();
    try {
      errorJson = JSON.parse(errorText) as unknown;
    } catch {
      // Keep raw text logging below if parsing fails.
    }

    const duplicateIdentifiers =
      typeof errorJson === "object" &&
      errorJson !== null &&
      "metadata" in errorJson &&
      typeof (errorJson as { metadata?: unknown }).metadata === "object" &&
      (errorJson as { metadata?: { duplicate_identifiers?: unknown } }).metadata !== null &&
      Array.isArray(
        (errorJson as { metadata?: { duplicate_identifiers?: unknown } }).metadata
          ?.duplicate_identifiers
      )
        ? (
            (errorJson as {
              metadata?: { duplicate_identifiers?: unknown[] };
            }).metadata?.duplicate_identifiers ?? []
          )
            .filter((entry): entry is string => typeof entry === "string")
        : [];

    const hasSmsDuplicate = duplicateIdentifiers.includes("SMS");
    if (hasSmsDuplicate && "SMS" in attributes) {
      const retryAttributes = { ...attributes };
      delete retryAttributes.SMS;

      if (!deliveryAllowed("brevo-contacts")) return false;
      response = await fetch(BREVO_CONTACTS_ENDPOINT, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...payload,
          attributes: retryAttributes,
        }),
      });
    } else {
      console.error("Brevo lead sync failed:", errorText);
    }
  }

  if (!response.ok) {
    const brevoError = await response.text();
    console.error("Brevo lead sync failed:", brevoError);
    return false;
  }

  return true;
}
