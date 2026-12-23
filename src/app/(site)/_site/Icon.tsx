import { BadgePercent, BellRing, Calculator, CalendarDays, ChartColumn, CircleCheck, ClipboardList, CreditCard, MessagesSquare, Nfc, ShieldCheck, Smartphone } from "lucide-react";
import type { IconName } from "./content";

const ICONS = {
  card: CreditCard,
  bell: BellRing,
  calendar: CalendarDays,
  check: CircleCheck,
  nfc: Nfc,
  percent: BadgePercent,
  chart: ChartColumn,
  users: MessagesSquare,
  plan: ClipboardList,
  calc: Calculator,
  shield: ShieldCheck,
  phone: Smartphone,
} as const;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  const Component = ICONS[name];
  return <Component size={size} aria-hidden="true" strokeWidth={2} />;
}
