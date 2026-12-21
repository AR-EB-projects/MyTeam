// Synthetic data for the end-to-end tests. Every value is invented.
// The seed script (scripts/seed-synthetic.mjs) writes it, and the tests read it.

export const E2E_PORT = 3100;
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const SYNTHETIC_PROVIDERS = {
  BREVO_API_KEY: "synthetic",
  BREVO_SENDER_EMAIL: "sender@example.invalid",
  BREVO_NOTIFY_TO: "recipient@example.invalid",
  BREVO_SYNC_CONTACTS: "true",
  N8N_WEBHOOK_URL: "https://example.invalid/webhook",
};

// Test-only passwords. They protect nothing but the disposable CI database.
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || "e2e-admin-password";
export const COACH_PASSWORD = process.env.E2E_COACH_PASSWORD || "e2e-coach-password";

export const clubA = {
  id: "e2e00000-0000-4000-8000-00000000000a",
  name: "Тест клуб Алфа",
  groups: {
    one: { id: "e2e00000-0000-4000-8000-0000000000a1", name: "Алфа деца" },
    two: { id: "e2e00000-0000-4000-8000-0000000000a2", name: "Алфа юноши" },
  },
  players: {
    ivan: { id: "e2e00000-0000-4000-8000-000000000a01", name: "Иван Тестов", card: "E2EA0001", group: "one" },
    maria: { id: "e2e00000-0000-4000-8000-000000000a02", name: "Мария Пробна", card: "E2EA0002", group: "two" },
  },
  sessions: {
    one: "e2e00000-0000-4000-8000-00000000a5e1",
    two: "e2e00000-0000-4000-8000-00000000a5e2",
  },
};

export const clubB = {
  id: "e2e00000-0000-4000-8000-00000000000b",
  name: "Тест клуб Бета",
  groups: {
    one: { id: "e2e00000-0000-4000-8000-0000000000b1", name: "Бета деца" },
  },
  players: {
    petar: { id: "e2e00000-0000-4000-8000-000000000b01", name: "Петър Бетов", card: "E2EB0001", group: "one" },
  },
  sessions: {
    one: "e2e00000-0000-4000-8000-00000000b5e1",
  },
};

export const coachGroupScopeKey = (groupId) => `coach_group:${groupId}`;

/** Tomorrow in Europe/Sofia, as yyyy-mm-dd. The planning rules use this time zone. */
export function sofiaTomorrow(now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
