import { prisma } from "@/lib/prisma";
import {
  mailDeliveryConfigured,
  sendPropertyEmail,
  type PropertyEmailAttachment,
} from "@/lib/mail-delivery";

export interface CompanionCameraSnapshot {
  cameraId?: string;
  cameraName: string;
  indoor?: boolean;
  snapshotBuffer: Buffer;
}

const MAX_COMPANION_SNAPSHOTS = 5;

function sanitizeCameraSlug(cameraName: string): string {
  return (
    cameraName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "camera"
  );
}

export function buildCameraAlertEmailParts(input: {
  primaryCameraName: string;
  primaryBuffer: Buffer;
  primaryLabel?: string;
  timeEt: string;
  companionSnapshots?: CompanionCameraSnapshot[];
}): {
  attachments: PropertyEmailAttachment[];
  htmlBlocks: string[];
  companionTextLine: string | null;
} {
  const safePrimary = escapeHtml(input.primaryCameraName);
  const safeTime = escapeHtml(input.timeEt);
  const primaryLabel = input.primaryLabel || "Triggered camera";
  const companions = (input.companionSnapshots || [])
    .filter((c) => Buffer.isBuffer(c.snapshotBuffer) && c.snapshotBuffer.length > 0)
    .slice(0, MAX_COMPANION_SNAPSHOTS);

  const attachments: PropertyEmailAttachment[] = [
    {
      filename: `camera-1-${sanitizeCameraSlug(input.primaryCameraName)}.jpg`,
      content: input.primaryBuffer,
      contentType: "image/jpeg",
      cid: "camera-snapshot",
    },
  ];

  const htmlBlocks: string[] = [
    `<p style="margin:14px 0 6px;font-size:13px;color:#1c1917"><strong>${escapeHtml(primaryLabel)} &mdash; ${safePrimary}:</strong></p>`,
    `<p style="margin:0 0 8px"><img src="cid:camera-snapshot" alt="Snapshot from ${safePrimary}" style="max-width:100%;border-radius:8px;border:1px solid #d6d3d1" /></p>`,
  ];

  if (companions.length > 0) {
    htmlBlocks.push(
      `<hr style="border:none;border-top:1px solid #e7e5e4;margin:18px 0 12px" />`,
      `<p style="margin:0 0 8px;font-size:13px;color:#44403c"><strong>Other property cameras at ${safeTime}:</strong></p>`
    );

    companions.forEach((comp, idx) => {
      const cid = `companion-snapshot-${idx + 1}`;
      const safeCompName = escapeHtml(comp.cameraName);
      const locSuffix =
        typeof comp.indoor === "boolean"
          ? ` (${comp.indoor ? "Indoor" : "Outdoor"})`
          : "";

      attachments.push({
        filename: `camera-${idx + 2}-${sanitizeCameraSlug(comp.cameraName)}.jpg`,
        content: comp.snapshotBuffer,
        contentType: "image/jpeg",
        cid,
      });
      htmlBlocks.push(
        `<p style="margin:12px 0 6px;font-size:13px;color:#1c1917"><strong>${safeCompName}</strong>${escapeHtml(locSuffix)}</p>`,
        `<p style="margin:0 0 8px"><img src="cid:${cid}" alt="Companion snapshot from ${safeCompName}" style="max-width:100%;border-radius:8px;border:1px solid #d6d3d1" /></p>`
      );
    });
  }

  return {
    attachments,
    htmlBlocks,
    companionTextLine:
      companions.length > 0
        ? `Other camera views attached: ${companions.map((c) => c.cameraName).join(", ")}`
        : null,
  };
}

const DEFAULT_SANDY_PHONE = "(802) 522-0114";
const SMS_TIMEOUT_MS = 10_000;

function smsSenderName(): string {
  return process.env.TEXTBELT_SENDER_NAME?.trim() || "Jeremy Craig";
}

export const CAMERA_ALERT_OPTIONS = [
  "Contractor / plow / delivery — snooze alerts today",
  "Unrecorded family stay — I will add to calendar",
  "Unrecognized person — needs follow-up",
] as const;

export function normalizeUsPhoneE164(raw: string): string | null {
  const digits = raw.replace(/\D+/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

function siteOrigin(): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  return railwayDomain ? `https://${railwayDomain}` : "https://breadloafhill.com";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function formatEasternTimestamp(date: Date): string {
  return date.toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

export function buildFreeSmsBody(input: {
  cameraName: string;
  classification: string;
  timeEt: string;
  paidKeyConfigured: boolean;
  siteOrigin?: string;
}): string {
  const label = input.classification === "vehicle" ? "vehicle activity" : "a person";
  const sender = smsSenderName();
  if (!input.paidKeyConfigured) {
    // Textbelt blocks URLs unless the API key is explicitly whitelisted.
    return `Breadloaf Hill Alert (${sender}): ${input.cameraName} spotted ${label} (${input.timeEt}) with no stay on the calendar. Check your email or the Ring app for the camera photo.`;
  }
  const base = (input.siteOrigin || siteOrigin()).replace(/\/$/, "");
  return `Breadloaf Hill Alert (${sender}): ${input.cameraName} spotted ${label} (${input.timeEt}) with no stay on the calendar. View snapshot: ${base}/cameras`;
}

export async function sendFreeSmsAlert(
  input: {
    phone: string;
    message: string;
    apiKey?: string;
  },
  options: { fetchImpl?: typeof globalThis.fetch } = {}
): Promise<{ sent: boolean; quotaRemaining?: number; error?: string }> {
  const normalizedPhone = normalizeUsPhoneE164(input.phone);
  if (!normalizedPhone) {
    return { sent: false, error: "Invalid US phone number" };
  }
  const fetcher = options.fetchImpl || globalThis.fetch;
  const key = (input.apiKey ?? process.env.TEXTBELT_API_KEY)?.trim() || "textbelt";

  try {
    const response = await fetcher("https://textbelt.com/text", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        phone: normalizedPhone,
        sender: smsSenderName(),
        message: input.message,
        key,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(SMS_TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => null)) as {
      success?: boolean;
      quotaRemaining?: number;
      error?: string;
    } | null;
    if (!response.ok || !data?.success) {
      return {
        sent: false,
        quotaRemaining: typeof data?.quotaRemaining === "number" ? data.quotaRemaining : undefined,
        error: data?.error || `HTTP ${response.status}`,
      };
    }
    return {
      sent: true,
      quotaRemaining: typeof data.quotaRemaining === "number" ? data.quotaRemaining : undefined,
    };
  } catch (error) {
    return {
      sent: false,
      error: error instanceof Error ? error.message : "SMS delivery failed",
    };
  }
}

export async function resolveSandyContact(): Promise<{
  phone: string | null;
  emailList: string[];
}> {
  const member = await prisma.familyMember
    .findFirst({
      where: {
        OR: [
          { displayName: { equals: "Sandy", mode: "insensitive" } },
          { name: { equals: "Sandy", mode: "insensitive" } },
          { name: { startsWith: "Sandy ", mode: "insensitive" } },
        ],
      },
      select: { email: true, phone: true },
    })
    .catch(() => null);

  const rawPhone =
    process.env.RING_ALERT_PHONE?.trim() ||
    member?.phone?.trim() ||
    DEFAULT_SANDY_PHONE;
  const phone = normalizeUsPhoneE164(rawPhone);

  const envEmail = process.env.RING_ALERT_EMAIL?.trim();
  if (envEmail) {
    const parsed = envEmail
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    if (parsed.length > 0) return { phone, emailList: parsed };
  }

  if (member?.email?.trim()) {
    return { phone, emailList: [member.email.trim().toLowerCase()] };
  }

  const fallback = (process.env.BUCKY_NOTIFICATION_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return { phone, emailList: fallback };
}

export async function sendSandyCameraAlert(input: {
  event: {
    id: string;
    cameraName: string;
    classification: string;
    summary: string;
    createdAt: Date;
    clipPath?: string | null;
  };
  snapshotBuffer: Buffer;
  companionSnapshots?: CompanionCameraSnapshot[];
}): Promise<{ channels: string[]; questionId: string }> {
  const timeEt = formatEasternTimestamp(input.event.createdAt);
  const origin = siteOrigin();
  const camerasUrl = `${origin}/cameras`;
  const questionsUrl = `${origin}/assistant?tab=questions`;

  const question = await prisma.buckyQuestion.create({
    data: {
      question: `Do you recognize this ${input.event.classification} at ${input.event.cameraName} (${timeEt})?`,
      context: `No stay is on the Breadloaf Hill calendar right now.\n\nCamera observation: ${input.event.summary}\n\nIf this is a contractor, plow, or delivery, tap snooze to pause alerts for the rest of the day.`,
      targetPerson: "Sandy",
      questionType: "camera_alert",
      sourceType: "camera_event",
      sourceId: input.event.id,
      sourceLabel: `${input.event.cameraName} · ${timeEt}`,
      options: [...CAMERA_ALERT_OPTIONS],
    },
  });

  const channels: string[] = [];
  const { phone, emailList } = await resolveSandyContact();
  const paidKeyConfigured = Boolean(process.env.TEXTBELT_API_KEY?.trim());

  if (phone && paidKeyConfigured) {
    const allowUrls = process.env.TEXTBELT_ALLOW_URLS === "true";
    const smsText = buildFreeSmsBody({
      cameraName: input.event.cameraName,
      classification: input.event.classification,
      timeEt,
      paidKeyConfigured: allowUrls,
      siteOrigin: origin,
    });
    const smsResult = await sendFreeSmsAlert({ phone, message: smsText });
    if (smsResult.sent) {
      channels.push("sms");
      console.log(`[Ring Alerts] SMS sent to Sandy (quota remaining: ${smsResult.quotaRemaining ?? "unknown"})`);
    } else {
      console.warn(`[Ring Alerts] SMS skipped/failed: ${smsResult.error}`);
    }
  }

  if (mailDeliveryConfigured() && emailList.length > 0) {
    try {
      const safeName = escapeHtml(input.event.cameraName);
      const safeTime = escapeHtml(timeEt);
      const safeSummary = escapeHtml(input.event.summary);
      const hasClipNote = input.event.clipPath
        ? " A 12-second video clip is saved on Breadloaf Hill."
        : "";
      const emailParts = buildCameraAlertEmailParts({
        primaryCameraName: input.event.cameraName,
        primaryBuffer: input.snapshotBuffer,
        primaryLabel: "Triggered camera",
        timeEt,
        companionSnapshots: input.companionSnapshots,
      });
      const textLines = [
        "Hi Sandy,",
        "",
        `${input.event.cameraName} detected ${input.event.classification} activity on ${timeEt} while no stay is on the Breadloaf Hill calendar.`,
        "",
        `What the camera saw: ${input.event.summary}${hasClipNote}`,
      ];
      if (emailParts.companionTextLine) {
        textLines.push(emailParts.companionTextLine);
      }
      textLines.push(
        "",
        `View the camera archive & clip: ${camerasUrl}`,
        `Answer or snooze alerts for today: ${questionsUrl}`
      );
      await sendPropertyEmail({
        displayName: "Breadloaf Hill",
        to: emailList,
        subject: `Breadloaf Hill Camera Alert: ${input.event.cameraName} (${timeEt})`,
        text: textLines.join("\n"),
        html: [
          `<p>Hi Sandy,</p>`,
          `<p><strong>${safeName}</strong> detected <strong>${escapeHtml(input.event.classification)}</strong> activity on ${safeTime} while no stay is on the Breadloaf Hill calendar.</p>`,
          `<p><strong>What the camera saw:</strong> ${safeSummary}${escapeHtml(hasClipNote)}</p>`,
          ...emailParts.htmlBlocks,
          `<p><a href="${camerasUrl}">Open Property Cameras &amp; Archive</a> &middot; <a href="${questionsUrl}">Respond or Snooze Alerts Today</a></p>`,
        ].join("\n"),
        headers: {
          "Auto-Submitted": "auto-generated",
          "X-Breadloaf-Notification": "camera-alert",
        },
        attachments: emailParts.attachments,
      });
      channels.push("email");
      console.log(
        `[Ring Alerts] Email with ${emailParts.attachments.length} snapshot(s) sent to ${emailList.length} recipient(s)`
      );
    } catch (error) {
      console.error("[Ring Alerts] Email alert failed:", error);
    }
  }

  return { channels, questionId: question.id };
}

export async function sendTestCameraAlertToSandy(input: {
  cameraName: string;
  snapshotBuffer: Buffer;
  companionSnapshots?: CompanionCameraSnapshot[];
}): Promise<{
  emailSent: boolean;
  emailRecipientCount: number;
  smsSent: boolean;
  smsConfigured: boolean;
  smsError?: string;
}> {
  const timeEt = formatEasternTimestamp(new Date());
  const origin = siteOrigin();
  const camerasUrl = `${origin}/cameras`;
  const { phone, emailList } = await resolveSandyContact();
  const paidKeyConfigured = Boolean(process.env.TEXTBELT_API_KEY?.trim());

  let smsSent = false;
  let smsError: string | undefined;

  if (phone && paidKeyConfigured) {
    const allowUrls = process.env.TEXTBELT_ALLOW_URLS === "true";
    const sender = smsSenderName();
    const smsText = allowUrls
      ? `Breadloaf Hill Test (${sender}): Camera alerts are live (${input.cameraName}, ${timeEt}). View cameras: ${camerasUrl}`
      : `Breadloaf Hill Test (${sender}): Camera alerts are live (${input.cameraName}, ${timeEt}). Check your email or the Ring app for the camera photo.`;
    const smsResult = await sendFreeSmsAlert({
      phone,
      message: smsText,
    });
    smsSent = smsResult.sent;
    smsError = smsResult.error;
  }

  let emailSent = false;
  let emailRecipientCount = 0;

  if (mailDeliveryConfigured() && emailList.length > 0) {
    try {
      const safeName = escapeHtml(input.cameraName);
      const safeTime = escapeHtml(timeEt);
      const emailParts = buildCameraAlertEmailParts({
        primaryCameraName: input.cameraName,
        primaryBuffer: input.snapshotBuffer,
        primaryLabel: "Primary camera",
        timeEt,
        companionSnapshots: input.companionSnapshots,
      });
      const textLines = [
        "Hi Sandy,",
        "",
        `This is a test camera alert from Breadloaf Hill (${input.cameraName}, ${timeEt}).`,
        "When no stay is on the calendar and someone or an arriving vehicle is spotted, you will receive an email like this with snapshots from all connected cameras attached.",
      ];
      if (emailParts.companionTextLine) {
        textLines.push(emailParts.companionTextLine);
      }
      textLines.push("", `Open Property Cameras: ${camerasUrl}`);
      await sendPropertyEmail({
        displayName: "Breadloaf Hill",
        to: emailList,
        subject: `[Test] Breadloaf Hill Camera Alert (${timeEt})`,
        text: textLines.join("\n"),
        html: [
          `<p>Hi Sandy,</p>`,
          `<p>This is a <strong>test camera alert</strong> from Breadloaf Hill (<strong>${safeName}</strong>, ${safeTime}).</p>`,
          `<p>When no stay is on the calendar and someone or an arriving vehicle is spotted, you will receive an email like this with snapshots from all connected cameras attached.</p>`,
          ...emailParts.htmlBlocks,
          `<p><a href="${camerasUrl}">Open Property Cameras &amp; Archive</a></p>`,
        ].join("\n"),
        headers: {
          "Auto-Submitted": "auto-generated",
          "X-Breadloaf-Notification": "camera-alert-test",
        },
        attachments: emailParts.attachments,
      });
      emailSent = true;
      emailRecipientCount = emailList.length;
    } catch (error) {
      console.error("[Ring Alerts] Test email failed:", error);
    }
  }

  return {
    emailSent,
    emailRecipientCount,
    smsSent,
    smsConfigured: paidKeyConfigured,
    smsError,
  };
}
