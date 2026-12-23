"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { ArrowRight, CircleCheck } from "lucide-react";
import { hasExplicitFailure } from "@/lib/push/deliveryDisplay";

type Field = "club" | "name" | "email" | "phone" | "kids";
const FIELDS: { id: Field; label: string; type: string; autoComplete: string; inputMode?: "numeric" | "tel" | "email"; placeholder: string }[] = [
  { id: "club", label: "Име на клуба", type: "text", autoComplete: "organization", placeholder: "Например: СК Звезда" },
  { id: "name", label: "Вашето име", type: "text", autoComplete: "name", placeholder: "Име и фамилия" },
  { id: "email", label: "Имейл", type: "email", autoComplete: "email", inputMode: "email", placeholder: "ime@primer.bg" },
  { id: "phone", label: "Телефон", type: "tel", autoComplete: "tel", inputMode: "tel", placeholder: "0888 123 456" },
  { id: "kids", label: "Приблизителен брой деца", type: "text", autoComplete: "off", inputMode: "numeric", placeholder: "Например: 120" },
];
const EMPTY = { club: "", name: "", email: "", phone: "", kids: "" };

function validate(form: typeof EMPTY, consent: boolean): Partial<Record<Field | "consent", string>> {
  const errors: Partial<Record<Field | "consent", string>> = {};
  if (!form.club.trim()) errors.club = "Въведете името на клуба.";
  if (!form.name.trim()) errors.name = "Въведете името си.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) errors.email = "Въведете валиден имейл.";
  const digits = form.phone.replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 13) errors.phone = "Въведете валиден телефон.";
  if (!/^\d{1,5}$/.test(form.kids.trim())) errors.kids = "Въведете брой деца с цифри.";
  if (!consent) errors.consent = "Нужно е съгласие, за да се свържем с Вас.";
  return errors;
}

/** Same success rule as the API's other clients: the submission email must be confirmed. */
export function readLeadResponse(ok: boolean, result: unknown): { sent: true } | { sent: false; message: string } {
  const body = result && typeof result === "object" ? result as { emailSent?: unknown; code?: unknown; error?: unknown } : null;
  if (ok && !hasExplicitFailure(result) && body?.emailSent === true) return { sent: true };
  return { sent: false, message: body?.code === "INTEGRATION_DISABLED" && typeof body.error === "string" ? body.error : "" };
}

export function LeadForm() {
  const id = useId();
  const [form, setForm] = useState(EMPTY);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field | "consent", string>>>({});
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [serverError, setServerError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found = validate(form, consent);
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`${id}-${first}`)?.focus();
      return;
    }
    setState("sending");
    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, club: form.club.trim(), name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim(), kids: form.kids.trim() }),
      });
      const outcome = readLeadResponse(response.ok, await response.json().catch(() => null));
      if (outcome.sent) {
        setState("sent");
        setForm(EMPTY);
        setConsent(false);
      } else {
        setServerError(outcome.message);
        setState("error");
      }
    } catch {
      setServerError("");
      setState("error");
    }
  };

  if (state === "sent") {
    return (
      <div className="s-form-done" role="status">
        <CircleCheck size={40} aria-hidden="true" />
        <h3>Благодарим Ви!</h3>
        <p>Получихме запитването и ще се свържем с Вас до 24 часа. Изпратихме потвърждение на имейла Ви.</p>
        <button type="button" className="s-btn s-btn--ghost" onClick={() => setState("idle")}>Ново запитване</button>
      </div>
    );
  }

  return (
    <form className="s-form" noValidate onSubmit={submit} aria-describedby={`${id}-note`}>
      <div className="s-form-grid">
        {FIELDS.map((field) => (
          <div key={field.id} className={`s-field${field.id === "club" ? " s-field--wide" : ""}`}>
            <label htmlFor={`${id}-${field.id}`}>{field.label}</label>
            <input
              id={`${id}-${field.id}`}
              name={field.id}
              type={field.type}
              autoComplete={field.autoComplete}
              inputMode={field.inputMode}
              placeholder={field.placeholder}
              value={form[field.id]}
              maxLength={field.id === "kids" ? 5 : 120}
              aria-invalid={errors[field.id] ? true : undefined}
              aria-describedby={errors[field.id] ? `${id}-${field.id}-error` : undefined}
              onChange={(event) => { setForm({ ...form, [field.id]: event.target.value }); if (errors[field.id]) setErrors({ ...errors, [field.id]: undefined }); }}
            />
            {errors[field.id] && <p className="s-field-error" id={`${id}-${field.id}-error`}>{errors[field.id]}</p>}
          </div>
        ))}
      </div>
      <div className="s-consent">
        <input
          id={`${id}-consent`}
          type="checkbox"
          checked={consent}
          aria-invalid={errors.consent ? true : undefined}
          aria-describedby={errors.consent ? `${id}-consent-error` : undefined}
          onChange={(event) => { setConsent(event.target.checked); if (errors.consent) setErrors({ ...errors, consent: undefined }); }}
        />
        <label htmlFor={`${id}-consent`}>
          Съгласен/на съм MyTeam7 да използва тези данни, за да се свърже с мен за демото и офертата. Повече в <Link href="/privacy">Политиката за поверителност</Link>.
        </label>
      </div>
      {errors.consent && <p className="s-field-error" id={`${id}-consent-error`}>{errors.consent}</p>}
      {state === "error" && <p className="s-form-error" role="alert">{serverError || "Запитването не беше изпратено. Опитайте пак или ни се обадете."}</p>}
      <button type="submit" className="s-btn s-btn--primary s-btn--lg s-form-submit" disabled={state === "sending"}>
        {state === "sending" ? "Изпращане…" : <>Заявете безплатно демо <ArrowRight size={18} aria-hidden="true" /></>}
      </button>
      <p className="s-form-note" id={`${id}-note`}>Без обвързване. Отговаряме до 24 часа.</p>
    </form>
  );
}
