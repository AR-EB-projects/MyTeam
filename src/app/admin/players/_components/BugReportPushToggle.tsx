"use client";

import { useEffect, useState } from "react";
import { hasExplicitFailure, PushDeliveryDisabledError, throwIfPushDisabled } from "@/lib/push/deliveryDisplay";
import {
  detectIPhoneSafari,
  getCompatiblePushSubscription,
  isStandaloneMode,
  registerServiceWorker,
} from "@/lib/push/browser";
import { BellIcon } from "./PlayersIcons";

const API = "/api/admin/bug-reports/push-subscription";

type State = "checking" | "unsupported" | "off" | "on";

function supportsPush() {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function errorText(body: { error?: unknown } | null, fallback: string) {
  return typeof body?.error === "string" && body.error ? body.error : fallback;
}

/**
 * Turns on or off a push on this device for each new problem report.
 * Turning it off keeps the browser subscription, because other features use it too.
 */
export function BugReportPushToggle({ deliveryDisabled }: { deliveryDisabled: boolean }) {
  const [laterDisabled, setLaterDisabled] = useState(false);
  const blocked = deliveryDisabled !== false || laterDisabled;
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!supportsPush()) {
      // Wait one tick, so the state does not change during the first render.
      const timer = setTimeout(() => setState("unsupported"), 0);
      return () => clearTimeout(timer);
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const registration = blocked ? await navigator.serviceWorker.getRegistration() : await registerServiceWorker();
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription || Notification.permission !== "granted") {
          if (!controller.signal.aborted) setState("off");
          return;
        }
        const response = await fetch(`${API}?${new URLSearchParams({ endpoint: subscription.endpoint })}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = (await response.json().catch(() => null)) as { isActive?: unknown; deliveryDisabled?: unknown } | null;
        if (!controller.signal.aborted) {
          if (response.ok && body?.deliveryDisabled === true) setLaterDisabled(true);
          setState(response.ok && body?.isActive === true && (body.deliveryDisabled === undefined || body.deliveryDisabled === true) ? "on" : "off");
        }
      } catch {
        if (!controller.signal.aborted) setState("off");
      }
    })();
    return () => controller.abort();
  }, [deliveryDisabled]);

  const enable = async () => {
    if (blocked) return;
    if (detectIPhoneSafari() && !isStandaloneMode()) {
      setError("На iPhone известията работят само след „Добави към началния екран“ и отваряне на приложението от иконата.");
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setError("Известията са спрени в браузъра. Разрешете ги в настройките на сайта и опитайте отново.");
      return;
    }
    const registration = await registerServiceWorker();
    const keyResponse = await fetch("/api/push/public-key", { cache: "no-store" });
    if (!keyResponse.ok) {
      throwIfPushDisabled(await keyResponse.json().catch(() => null));
      throw new Error("Известията не са настроени на сървъра.");
    }
    const { publicKey } = (await keyResponse.json()) as { publicKey: string };
    const subscription = await getCompatiblePushSubscription(registration, publicKey);
    const response = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || hasExplicitFailure(body) || body?.isActive !== true) {
      throwIfPushDisabled(body);
      throw new Error(errorText(body, "Известията не бяха включени. Опитайте отново."));
    }
    setState("on");
    setMessage("Известията са включени. Ще получите известие за всеки нов сигнал на това устройство.");
  };

  const disable = async () => {
    const registration = blocked ? await navigator.serviceWorker.getRegistration() : await registerServiceWorker();
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      const response = await fetch(API, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || hasExplicitFailure(body) || body?.isActive !== false) {
        throw new Error(errorText(body, "Известията не бяха изключени. Опитайте отново."));
      }
    }
    setState("off");
    setMessage("Известията за нови сигнали са изключени на това устройство.");
  };

  const toggle = async () => {
    if (busy || state === "checking" || state === "unsupported") return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await (state === "on" ? disable() : enable());
    } catch (err) {
      if (err instanceof PushDeliveryDisabledError) setLaterDisabled(true);
      setError(err instanceof Error && err.message ? err.message : "Нещо се обърка. Опитайте отново.");
    } finally {
      setBusy(false);
    }
  };

  const on = state === "on" && !blocked;
  const label =
    state === "unsupported"
      ? "Известия за сигнали: не се поддържат"
      : busy
        ? on
          ? "Изключване…"
          : "Включване…"
        : on
          ? "Известия за сигнали: включени"
          : "Включи известия за сигнали";

  return (
    <div className="mp-push-toggle">
      <button
        type="button"
        className={`mp-reports-btn mp-push-toggle-btn${on ? " mp-push-toggle-btn--on" : ""}`}
        aria-pressed={state === "on" || state === "off" ? on : undefined}
        aria-busy={state === "checking" || busy}
        disabled={busy || state === "checking" || state === "unsupported" || (blocked && state !== "on")}
        onClick={() => void toggle()}
      >
        <BellIcon filled={on} />
        {blocked ? state === "on" ? "Премахни регистрацията за сигнали" : "Известията за сигнали са изключени" : state === "checking" ? "Известия за сигнали" : label}
      </button>
      {blocked && <p className="mp-push-toggle-note">Push известията са изключени в тази среда.</p>}
      {state === "unsupported" && (
        <p className="mp-push-toggle-note">Този браузър не поддържа известия или страницата не е отворена през HTTPS.</p>
      )}
      {on && !message && !error && <p className="mp-push-toggle-note">Натиснете, за да ги изключите на това устройство.</p>}
      {message && (
        <p className="mp-push-toggle-note" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="mp-push-toggle-note mp-push-toggle-note--error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
