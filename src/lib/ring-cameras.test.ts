import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAppSnapsNextUrl,
  isIndoorCamera,
  isValidJpegBuffer,
  shouldSendPersonAlert,
} from "./ring-cameras";
import {
  buildCameraAlertEmailParts,
  buildFreeSmsBody,
  normalizeUsPhoneE164,
  sendFreeSmsAlert,
} from "./ring-alerts";
import { buildLedgerInput } from "./bucky-ledger";

test("buildCameraAlertEmailParts labels triggered and companion cameras safely", () => {
  const buf1 = Buffer.alloc(300, 1);
  const buf2 = Buffer.alloc(300, 2);
  const buf3 = Buffer.alloc(300, 3);

  const twoCam = buildCameraAlertEmailParts({
    primaryCameraName: "Anex Flood",
    primaryBuffer: buf1,
    timeEt: "Dec 30, 3:22 PM EST",
    companionSnapshots: [
      { cameraId: "2", cameraName: "Great Room", indoor: true, snapshotBuffer: buf2 },
    ],
  });
  assert.equal(twoCam.attachments.length, 2);
  assert.equal(twoCam.attachments[0].filename, "camera-1-anex-flood.jpg");
  assert.equal(twoCam.attachments[0].cid, "camera-snapshot");
  assert.equal(twoCam.attachments[1].filename, "camera-2-great-room.jpg");
  assert.equal(twoCam.attachments[1].cid, "companion-snapshot-1");
  assert.equal(twoCam.companionTextLine, "Other camera views attached: Great Room");
  const twoHtml = twoCam.htmlBlocks.join("\n");
  assert.match(twoHtml, /Triggered camera &mdash; Anex Flood:/);
  assert.match(twoHtml, /Other property cameras at Dec 30, 3:22 PM EST:/);
  assert.match(twoHtml, /Great Room<\/strong> \(Indoor\)/);

  const threeCam = buildCameraAlertEmailParts({
    primaryCameraName: "Great Room",
    primaryBuffer: buf2,
    timeEt: "Dec 30, 3:25 PM EST",
    companionSnapshots: [
      { cameraId: "1", cameraName: "Anex Flood", indoor: false, snapshotBuffer: buf1 },
      { cameraId: "3", cameraName: "Meadow / Front!", indoor: false, snapshotBuffer: buf3 },
    ],
  });
  assert.equal(threeCam.attachments.length, 3);
  assert.equal(threeCam.attachments[2].filename, "camera-3-meadow-front.jpg");
  assert.equal(threeCam.attachments[2].cid, "companion-snapshot-2");
  assert.equal(threeCam.companionTextLine, "Other camera views attached: Anex Flood, Meadow / Front!");
  assert.match(threeCam.htmlBlocks.join("\n"), /Meadow \/ Front!<\/strong> \(Outdoor\)/);
});

test("buildAppSnapsNextUrl builds Ring snapshot URLs with optional freshness params", () => {
  assert.equal(
    buildAppSnapsNextUrl(779105068),
    "https://app-snaps.ring.com/snapshots/next/779105068"
  );
  assert.equal(
    buildAppSnapsNextUrl("779105068", { force: true }),
    "https://app-snaps.ring.com/snapshots/next/779105068?extras=force"
  );
  assert.equal(
    buildAppSnapsNextUrl(779105068, {
      afterMs: 1798662000123.7,
      maxWaitMs: 5000.2,
      force: true,
    }),
    "https://app-snaps.ring.com/snapshots/next/779105068?after-ms=1798662000123&max-wait-ms=5000&extras=force"
  );
  assert.equal(
    buildAppSnapsNextUrl(779105068, {
      afterMs: 1798662000123,
      maxWaitMs: 4000,
    }),
    "https://app-snaps.ring.com/snapshots/next/779105068?after-ms=1798662000123&max-wait-ms=4000"
  );
});

test("isValidJpegBuffer rejects empty, short, and non-JPEG buffers", () => {
  assert.equal(isValidJpegBuffer(Buffer.alloc(0)), false);
  assert.equal(isValidJpegBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), false);
  assert.equal(isValidJpegBuffer(Buffer.alloc(500, 0x00)), false);
  assert.equal(isValidJpegBuffer(null), false);
  assert.equal(isValidJpegBuffer("not a buffer"), false);

  const fakeJpeg = Buffer.alloc(512, 0x11);
  fakeJpeg[0] = 0xff;
  fakeJpeg[1] = 0xd8;
  fakeJpeg[2] = 0xff;
  assert.equal(isValidJpegBuffer(fakeJpeg), true);
});

test("isIndoorCamera classifies Breadloaf Hill cameras accurately", () => {
  assert.equal(isIndoorCamera({ name: "Anex Flood", kind: "osprey_floodlight" }), false);
  assert.equal(isIndoorCamera({ name: "Great Room", kind: "stickup_cam_mini_v3" }), true);
  assert.equal(isIndoorCamera({ name: "Meadow", kind: "stickup_cam_v3" }), false);
  assert.equal(isIndoorCamera({ name: "Meadow View", kind: "stickup_cam_v3" }), false);
  assert.equal(isIndoorCamera({ name: "Front Meadow", kind: "stickup_cam_v3" }), false);
  assert.equal(isIndoorCamera({ name: "Front Porch", kind: "stickup_cam_mini_v3" }), false);
  assert.equal(isIndoorCamera({ name: "Back Hallway", kind: "stickup_cam" }), true);
  assert.equal(isIndoorCamera({ name: "Unnamed Cam", kind: "stickup_cam_mini_v3" }), true);
});

test("normalizeUsPhoneE164 formats US phone numbers and rejects invalid values", () => {
  assert.equal(normalizeUsPhoneE164("(802) 522-0114"), "+18025220114");
  assert.equal(normalizeUsPhoneE164("1-802-522-0114"), "+18025220114");
  assert.equal(normalizeUsPhoneE164("802.522.0114"), "+18025220114");
  assert.equal(normalizeUsPhoneE164("12345"), null);
  assert.equal(normalizeUsPhoneE164(""), null);
});

test("buildFreeSmsBody omits URLs and domains on the free Textbelt tier", () => {
  const freeBody = buildFreeSmsBody({
    cameraName: "Great Room",
    classification: "person",
    timeEt: "Dec 30, 2:15 PM EST",
    paidKeyConfigured: false,
    siteOrigin: "https://breadloafhill.com",
  });
  assert.doesNotMatch(freeBody, /https?:\/\//i);
  assert.doesNotMatch(freeBody, /\.com\b/i);
  assert.match(freeBody, /Great Room/);
  assert.match(freeBody, /person/);

  const paidBody = buildFreeSmsBody({
    cameraName: "Anex Flood",
    classification: "vehicle",
    timeEt: "Dec 30, 2:15 PM EST",
    paidKeyConfigured: true,
    siteOrigin: "https://breadloafhill.com",
  });
  assert.match(paidBody, /https:\/\/breadloafhill\.com\/cameras/);
});

test("sendFreeSmsAlert posts normalized E.164 phone and handles Textbelt responses", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};
  const result = await sendFreeSmsAlert(
    {
      phone: "(802) 522-0114",
      message: "Breadloaf Hill Alert: test message without links.",
      apiKey: "",
    },
    {
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ success: true, quotaRemaining: 0 });
      },
    }
  );
  assert.equal(capturedUrl, "https://textbelt.com/text");
  assert.equal(capturedBody.phone, "+18025220114");
  assert.equal(capturedBody.key, "textbelt");
  assert.deepEqual(result, { sent: true, quotaRemaining: 0 });

  const failed = await sendFreeSmsAlert(
    {
      phone: "(802) 522-0114",
      message: "Another alert",
    },
    {
      fetchImpl: async () =>
        Response.json({ success: false, error: "Only one test message allowed per day." }),
    }
  );
  assert.equal(failed.sent, false);
  assert.match(failed.error || "", /one test message/i);
});

test("shouldSendPersonAlert honors stay privacy, snooze, cooldown, and classification", () => {
  const now = new Date("2026-12-30T19:00:00Z");

  assert.equal(
    shouldSendPersonAlert({
      classification: "person",
      confidence: 0.9,
      stayActive: true,
      snoozedUntil: null,
      lastPersonAlertAt: null,
      now,
    }),
    false
  );
  assert.equal(
    shouldSendPersonAlert({
      classification: "person",
      confidence: 0.9,
      stayActive: false,
      snoozedUntil: new Date("2026-12-31T05:00:00Z"),
      lastPersonAlertAt: null,
      now,
    }),
    false
  );
  assert.equal(
    shouldSendPersonAlert({
      classification: "person",
      confidence: 0.9,
      stayActive: false,
      snoozedUntil: null,
      lastPersonAlertAt: new Date("2026-12-30T18:15:00Z"),
      now,
    }),
    false
  );
  assert.equal(
    shouldSendPersonAlert({
      classification: "wildlife",
      confidence: 0.95,
      stayActive: false,
      snoozedUntil: null,
      lastPersonAlertAt: null,
      now,
    }),
    false
  );
  assert.equal(
    shouldSendPersonAlert({
      classification: "clear",
      confidence: 0.99,
      stayActive: false,
      snoozedUntil: null,
      lastPersonAlertAt: null,
      now,
    }),
    false
  );
  assert.equal(
    shouldSendPersonAlert({
      classification: "person",
      confidence: 0.4,
      stayActive: false,
      snoozedUntil: null,
      lastPersonAlertAt: null,
      now,
    }),
    false
  );
  assert.equal(
    shouldSendPersonAlert({
      classification: "person",
      confidence: 0.9,
      stayActive: false,
      snoozedUntil: null,
      lastPersonAlertAt: new Date("2026-12-30T16:00:00Z"),
      now,
    }),
    true
  );
});

test("read-only camera inspection tool skips write-ledger entries", () => {
  assert.equal(
    buildLedgerInput("check_cameras", {}, { success: true, cameras: [] }, "Sandy"),
    null
  );
  assert.equal(
    buildLedgerInput("get_background_work_status", {}, { success: true }, "Sandy"),
    null
  );
});
