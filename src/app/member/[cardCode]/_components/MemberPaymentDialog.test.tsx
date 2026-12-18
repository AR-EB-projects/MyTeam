import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MemberPaymentDialog } from "./MemberPaymentDialog";

type Props = Parameters<typeof MemberPaymentDialog>[0];
const render = (clubSports: string | null) => renderToStaticMarkup(<MemberPaymentDialog {...{
  paymentModalOpen: true,
  member: { name: "Ава", clubSports },
  paymentModalYM: { year: 2026, month: 11 },
  calendarYear: 2026,
  getMonthState: () => "available",
  selectedPaymentDeleteMonths: [],
} as unknown as Props} />);

it.each(["Волейбол", "volleyball", "Voleyball"])("shows a volleyball for %s clubs", (sport) => {
  expect(render(sport)).toContain("🏐");
  expect(render(sport)).not.toContain("⚽");
});

it.each(["Футбол", null])("preserves the existing icon for %s", (sport) => {
  expect(render(sport)).toContain("⚽");
});

it("opens the full IRISPay link, not the short link", () => {
  const html = renderToStaticMarkup(<MemberPaymentDialog {...{
    paymentModalOpen: true,
    member: { name: "Ава", clubSports: null },
    paymentModalYM: { year: 2026, month: 11 },
    calendarYear: 2026,
    getMonthState: () => "available",
    selectedPaymentDeleteMonths: [],
    irisPayment: {
      status: "WAITING",
      amount: "85.00",
      currency: "EUR",
      qrUrl: "/api/members/card/irispay/payment/hash/qr",
      paymentLink: "https://paybyclick.irispay.bg/backend/pay/hash",
      shortPaymentLink: "https://pay.irispay.bg/short",
    },
  } as unknown as Props} />);

  expect(html).toContain('href="https://paybyclick.irispay.bg/backend/pay/hash"');
  expect(html).not.toContain("https://pay.irispay.bg/short");
});
