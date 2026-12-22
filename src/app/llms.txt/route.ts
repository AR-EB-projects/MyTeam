import { BRAND, CONTACT, PRICE_EXTRAS, PRICE_TIERS, TRIAL_DAYS } from "../(site)/_site/config";
import { SITE_URL } from "../(site)/_site/siteUrl.server";
import { CLUBS, CLUB_SPORTS } from "../(site)/_site/clubs";
import { ADDONS, DEFINITION, FAQ, FEATURES } from "../(site)/_site/content";

// A plain-text summary for AI assistants (llmstxt.org), built from the same texts as the website.
export const dynamic = "force-static";

export function GET() {
  const lines = [
    `# ${BRAND}`,
    "",
    `> ${DEFINITION}`,
    "",
    `Език: български. Пазар: България. Безплатен период: ${TRIAL_DAYS} дни, без обвързване.`,
    "",
    "## Цени (месечен абонамент за целия клуб, според броя на децата)",
    ...PRICE_TIERS.map((tier) => `- ${tier.label}: ${tier.price} € на месец`),
    ...PRICE_EXTRAS.map((extra) => `- ${extra.title}: ${extra.price} (${extra.note})`),
    "",
    `## Клубове, които използват ${BRAND} (${CLUBS.length} клуба, ${CLUB_SPORTS.length} спорта)`,
    ...CLUBS.map((club) => `- ${club.name} – ${club.sport}${club.city ? `, ${club.city}` : ""}`),
    "",
    "## Страници",
    `- [Функции](${SITE_URL}/funkcii): подробно описание на функциите`,
    `- [За родители](${SITE_URL}/za-roditeli): клубна NFC карта, плащания, известия`,
    `- [Цени](${SITE_URL}/ceni): абонаментни нива и примерна сметка`,
    `- [Въпроси и отговори](${SITE_URL}/vaprosi)`,
    `- [За нас](${SITE_URL}/zashto)`,
    "",
    "## Функции",
    ...FEATURES.map((feature) => `- ${feature.title}: ${feature.how}`),
    "",
    "## Допълнителни модули",
    ...ADDONS.map((feature) => `- ${feature.title}: ${feature.how}`),
    "",
    "## Въпроси и отговори",
    ...FAQ.flatMap((item) => [`### ${item.q}`, item.a, ""]),
    "## Контакт",
    `- Телефон: ${CONTACT.phone}`,
    `- Имейл: ${CONTACT.email}`,
    `- Демо: ${SITE_URL}/#demo`,
    "",
  ];
  return new Response(lines.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
