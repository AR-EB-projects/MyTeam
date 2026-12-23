import { expect, it } from "vitest";
import { readLeadResponse } from "./LeadForm";

it.each([
  ['{"success":true,"emailSent":true,"confirmationSent":true,"contactSynced":true}', true],
  ['{"success":true,"emailSent":true,"confirmationSent":false,"contactSynced":false}', true],
  ['{"emailSent":false,"confirmationSent":false,"contactSynced":false}', false],
  ['{"emailSent":true,"error":"Failed to send submission email"}', false],
  ['{"emailSent":true,"ok":false}', false],
  ['{"emailSent":true,"code":"REJECTED"}', false],
  ['{"emailSent":true,"code":"INTEGRATION_DISABLED","error":"Delivery disabled"}', false],
  ['{"success":false,"emailSent":true}', false],
  ['{"success":true}', false],
  ["null", false],
  ["unreadable", false],
] as const)("checks the submission email for %s", (body, accepted) => {
  let parsed: unknown = null;
  try { parsed = JSON.parse(body); } catch { parsed = null; }
  const outcome = readLeadResponse(true, parsed);
  if (accepted) {
    expect(outcome).toEqual({ sent: true });
  } else {
    expect(outcome).toEqual({ sent: false, message: body.includes("INTEGRATION_DISABLED") ? "Delivery disabled" : "" });
  }
});

it("rejects a failed HTTP response even with a confirmed email", () => {
  expect(readLeadResponse(false, { success: true, emailSent: true })).toEqual({ sent: false, message: "" });
});
