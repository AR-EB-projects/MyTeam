/** Public website settings. Everything a person must check or fill in is here, in one place. */

export const BRAND = "MyTeam7";

export const CONTACT = {
  phone: "0896 495 254",
  phoneHref: "tel:+359896495254",
  email: "office@myteam7.com",
  viberHref: "viber://chat?number=%2B359896495254",
};

/**
 * Company details required by the Electronic Commerce Act (чл. 4 ЗЕК).
 * Empty fields are not shown. Fill them in before going live.
 */
export const COMPANY: { name: string; eik: string; address: string } = {
  name: "Май Тийм 7 ЕООД",
  eik: "209055838",
  address: "с. Войводиново",
};

/**
 * Prices from the MyTeam7 presentation 2026 (monthly, for the whole club, by number of children).
 * The time-limited free setup offer is not shown here on purpose: it would need changing when it ends.
 */
export const PRICE_CURRENCY = "€";
export const PRICE_TIERS: { label: string; max: number | null; price: number }[] = [
  { label: "до 50 деца", max: 50, price: 35 },
  { label: "50 – 100 деца", max: 100, price: 44 },
  { label: "100 – 200 деца", max: 200, price: 53 },
  { label: "200 – 300 деца", max: 300, price: 62 },
  { label: "над 300 деца", max: null, price: 71 },
];
export const PRICE_EXTRAS: { title: string; price: string; note: string }[] = [
  { title: "Смарт карта MyTEAM", price: "15 € / 20 €", note: "еднократно, плаща се от родителя" },
  { title: "Поддръжка на дигитален профил / карта", price: "5 €", note: "годишно, след 12-ия месец" },
  { title: "Разработка по заявка", price: "По оферта", note: "доработка според нуждите на клуба" },
];

/** Monthly price for a club with this many children. */
export function priceFor(kids: number): number {
  return (PRICE_TIERS.find((tier) => tier.max === null || kids <= tier.max) ?? PRICE_TIERS[PRICE_TIERS.length - 1]).price;
}

/** Show the "Powered by" line in the footer. */
export const POWERED_BY = "moozuk22";

export const TRIAL_DAYS = 30;
