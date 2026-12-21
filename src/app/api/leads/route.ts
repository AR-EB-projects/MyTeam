import { syncBrevoContact } from "@/lib/brevoContacts";
import { deliveryAllowed, disabledResponse } from "@/lib/externalDeliveryPolicy.server";
import { NextRequest, NextResponse } from "next/server";
import {
  escapeHtml,
  sendBrevoEmail,
  buildLeadConfirmationContent,
} from "@/lib/email";
import { resolveAppBaseUrl } from "@/lib/appBaseUrl";

export const runtime = "nodejs";

type LeadPayload = {
  club?: unknown;
  name?: unknown;
  email?: unknown;
  phone?: unknown;
  kids?: unknown;
};

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function buildSubmissionNotificationContent(
  club: string,
  name: string,
  email: string,
  phone: string,
  kids: string
) {
  const htmlContent = `
    <h2>Ново запитване от формата</h2>
    <p><strong>Клуб:</strong> ${escapeHtml(club)}</p>
    <p><strong>Име:</strong> ${escapeHtml(name)}</p>
    <p><strong>Имейл:</strong> ${escapeHtml(email)}</p>
    <p><strong>Телефон:</strong> ${escapeHtml(phone)}</p>
    <p><strong>Брой деца:</strong> ${escapeHtml(kids)}</p>
  `;

  const textContent = [
    "Ново запитване от формата",
    `Клуб: ${club}`,
    `Име: ${name}`,
    `Имейл: ${email}`,
    `Телефон: ${phone}`,
    `Брой деца: ${kids}`,
  ].join("\n");

  return { htmlContent, textContent };
}

async function sendSubmissionNotificationEmail(
  apiKey: string,
  senderEmail: string,
  senderName: string,
  notifyTo: string,
  club: string,
  name: string,
  email: string,
  phone: string,
  kids: string
): Promise<boolean> {
  const { htmlContent, textContent } = buildSubmissionNotificationContent(
    club,
    name,
    email,
    phone,
    kids
  );

  return sendBrevoEmail(apiKey, {
    senderEmail,
    senderName,
    toEmail: notifyTo,
    subject: `Ново запитване: ${club}`,
    htmlContent,
    textContent,
    replyToEmail: email,
    replyToName: name,
  });
}

async function sendLeadConfirmationEmail(
  apiKey: string,
  senderEmail: string,
  senderName: string,
  logoUrl: string,
  name: string,
  email: string,
  videoUrl: string
): Promise<boolean> {
  const { htmlContent, textContent } = buildLeadConfirmationContent(logoUrl, name, videoUrl);

  return sendBrevoEmail(apiKey, {
    senderEmail,
    senderName,
    toEmail: email,
    toName: name,
    subject: "Получихме Вашето запитване - MyTeam",
    htmlContent,
    textContent,
    replyToEmail: process.env.BREVO_NOTIFY_TO?.trim() ?? senderEmail,
    replyToName: senderName,
  });
}

export async function POST(request: NextRequest) {
  let body: LeadPayload;
  try {
    body = (await request.json()) as LeadPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const club = asTrimmedString(body.club);
  const name = asTrimmedString(body.name);
  const email = asTrimmedString(body.email);
  const phone = asTrimmedString(body.phone);
  const kids = asTrimmedString(body.kids);

  if (!club || !name || !email || !phone || !kids) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }

  if (!deliveryAllowed("brevo-email")) {
    return disabledResponse("brevo-email", { success: false, emailSent: false, confirmationSent: false, contactSynced: false });
  }
  const apiKey = process.env.BREVO_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { error: "Brevo is not configured on the server" },
      { status: 500 }
    );
  }

  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim() ?? "";
  const senderName = process.env.BREVO_SENDER_NAME?.trim() || "MyTeam";
  const notifyTo = process.env.BREVO_NOTIFY_TO?.trim() ?? "";
  if (!senderEmail || !notifyTo) {
    return NextResponse.json(
      { error: "Brevo email settings are missing" },
      { status: 500 }
    );
  }

  const baseUrl = resolveAppBaseUrl(request);
  const logoUrl = `${baseUrl}/myteam-logo.webp`;
  const videoUrl = `${baseUrl}/?video=1`;

  const emailSent = await sendSubmissionNotificationEmail(
    apiKey,
    senderEmail,
    senderName,
    notifyTo,
    club,
    name,
    email,
    phone,
    kids
  );
  if (!emailSent) {
    return NextResponse.json(
      { error: "Failed to send submission email" },
      { status: 502 }
    );
  }

  const confirmationSent = deliveryAllowed("brevo-email") && await sendLeadConfirmationEmail(
    apiKey,
    senderEmail,
    senderName,
    logoUrl,
    name,
    email,
    videoUrl
  );

  const shouldSyncContacts = process.env.BREVO_SYNC_CONTACTS?.trim() === "true";
  let contactSynced = false;
  if (shouldSyncContacts) {
    contactSynced = await syncBrevoContact(apiKey, club, name, email, phone, kids);
  }

  return NextResponse.json({
    success: true,
    emailSent: true,
    confirmationSent,
    contactSynced,
    lead: { club, name, email, phone, kids },
  });
}
