"use client";

import { useId, useState } from "react";
import { PRICE_CURRENCY, priceFor } from "./config";

const money = (value: number) => `${Math.round(value).toLocaleString("bg-BG")} ${PRICE_CURRENCY}`;
const clampNumber = (value: string, min: number, max: number) => {
  const number = Number.parseInt(value.replace(/\D/g, ""), 10);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
};

/** Example payback calculation from the MyTeam7 presentation. Everything is an estimate, and the page says so. */
export function Calculator() {
  const id = useId();
  const [kids, setKids] = useState("150");
  const [fee, setFee] = useState("30");
  const [points, setPoints] = useState(10);

  const kidsNumber = clampNumber(kids, 1, 2000);
  const feeNumber = clampNumber(fee, 1, 1000);
  const subscription = priceFor(kidsNumber);
  const extra = (kidsNumber * feeNumber * points) / 100;
  const feesToPay = Math.max(1, Math.ceil(subscription / feeNumber));
  const ratio = extra / subscription;

  return (
    <div className="s-calc">
      <div className="s-calc-inputs">
        <div className="s-field">
          <label htmlFor={`${id}-kids`}>Брой деца в клуба</label>
          <input id={`${id}-kids`} inputMode="numeric" autoComplete="off" value={kids} onChange={(event) => setKids(event.target.value.replace(/\D/g, "").slice(0, 4))} />
        </div>
        <div className="s-field">
          <label htmlFor={`${id}-fee`}>Месечна такса на дете (€)</label>
          <input id={`${id}-fee`} inputMode="numeric" autoComplete="off" value={fee} onChange={(event) => setFee(event.target.value.replace(/\D/g, "").slice(0, 4))} />
        </div>
        <div className="s-field">
          <label htmlFor={`${id}-points`}>С колко по-добра събираемост: <b>+{points} процентни пункта</b></label>
          <input id={`${id}-points`} type="range" min={2} max={20} step={1} value={points} onChange={(event) => setPoints(Number(event.target.value))} />
        </div>
      </div>
      <div className="s-calc-result" aria-live="polite">
        <p className="s-calc-big"><span>+{money(extra)}</span> месечно</p>
        <p className="s-calc-line">Абонамент за {kidsNumber} деца: <b>{money(subscription)} на месец</b></p>
        <p className="s-calc-line">Изплаща се с <b>{feesToPay} {feesToPay === 1 ? "платена такса" : "платени такси"}</b> на месец</p>
        {ratio >= 1 && <p className="s-calc-line">≈ <b>{ratio.toLocaleString("bg-BG", { maximumFractionDigits: 1 })} пъти</b> връщане на абонамента</p>}
        <p className="s-calc-note">Сметката е примерна. „+{points} процентни пункта“ означава, например, от 80% на {80 + points}% платени такси. Реалният резултат зависи от клуба.</p>
      </div>
    </div>
  );
}
