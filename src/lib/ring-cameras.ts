import { execFile } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type { RingApi, RingCamera } from "ring-client-api";
import { prisma } from "@/lib/prisma";
import { sha256 } from "@/lib/archive-integrity";
import { getOpenAIClient, withRetry } from "@/lib/openai-client";
import { MODELS } from "@/lib/ai-models";
import { propertyTodayDateKey } from "@/lib/maintenance-contract";
import { generateId } from "@/lib/utils";
import { sendSandyCameraAlert, type CompanionCameraSnapshot } from "@/lib/ring-alerts";

const execFileAsync = promisify(execFile);

const UPLOADS_DIR = path.join(process.cwd(), "public", "uploads");
const RING_CONNECTION_ID = "default";
const RING_SYSTEM_ID = "breadloaf-hill-hub";
const RING_DISPLAY_NAME = "Breadloaf Hill Hub";
const SNAPSHOT_CACHE_MS = 45_000;
const SNAPSHOT_RETRY_DELAYS_MS = [2_000, 2_500, 3_000];
const HISTORY_POLL_INTERVAL_MS = 8_000;
const HISTORY_MAX_AGE_MS = 180_000;
const HISTORY_SEEN_LIMIT = 500;
const MOTION_DEBOUNCE_MS = 60_000;
const DEFAULT_ALERT_COOLDOWN_MINUTES = 90;
const CLIP_DURATION_SECONDS = 12;
const CLIP_TIMEOUT_MS = 28_000;
const RETENTION_DAYS = 60;
const PRUNE_INTERVAL_MS = 12 * 60 * 60 * 1000;
const STATUS_REDISCOVER_MS = 60_000;
const BACKGROUND_REDISCOVER_MS = 10 * 60_000;
const COMPANION_FRESH_TIMEOUT_MS = 6_000;

const INDOOR_NAME_PATTERN =
  /\b(great\s*room|living|kitchen|indoor|interior|bedroom|loft|hallway|basement)\b/i;
const OUTDOOR_NAME_PATTERN =
  /\b(driveway|flood|annex|anex|forest|meadow|front|porch|barn|woods|exterior|outdoor)\b/i;

const KNOWN_CAMERA_KINDS = new Set([
  "doorbot",
  "doorbell",
  "doorbell_v3",
  "doorbell_v4",
  "doorbell_v5",
  "doorbell_scallop",
  "doorbell_scallop_lite",
  "doorbell_graham_cracker",
  "lpd_v1",
  "lpd_v2",
  "lpd_v4",
  "jbox_v1",
  "cocoa_doorbell",
  "cocoa_doorbell_v2",
  "cocoa_doorbell_v3",
  "stickup_cam",
  "stickup_cam_v3",
  "stickup_cam_v4",
  "stickup_cam_elite",
  "stickup_cam_lunar",
  "stickup_cam_mini",
  "stickup_cam_mini_v2",
  "stickup_cam_mini_v3",
  "stickup_cam_long_fin",
  "cocoa_camera",
  "cocoa_spotlight",
  "cocoa_floodlight",
  "floodlight_v2",
  "floodlight_pro",
  "spotlightw_v2",
  "spotlightb_v2",
  "hp_cam_v1",
  "hp_cam_v2",
  "osprey_floodlight",
  "onvif_camera",
]);

const DOORBOT_KIND_PATTERN = /^(doorbot|doorbell|lpd|jbox|cocoa_doorbell)/;

const MotionAnalysisSchema = z.object({
  classification: z.enum(["person", "vehicle", "wildlife", "clear"]),
  species: z.string().nullable(),
  summary: z.string(),
  confidence: z.number().min(0).max(1),
});

export type MotionAnalysis = z.infer<typeof MotionAnalysisSchema>;

export interface CameraInfo {
  id: string;
  name: string;
  kind: string;
  model: string;
  indoor: boolean;
  isOffline: boolean;
  powerMode: "wired" | "battery" | "unknown";
}

export type SnapshotSource = "ring-fresh" | "webrtc-live" | "ring-latest" | "cache";

export interface LiveSnapshotResult {
  buffer: Buffer;
  capturedAtMs: number;
  ringTimeMillis: number | null;
  source: SnapshotSource;
}

interface SnapshotCacheEntry {
  buffer: Buffer;
  fetchedAt: number;
  capturedAtMs: number;
  ringTimeMillis: number | null;
  source: SnapshotSource;
}

interface RingGlobalState {
  api: RingApi | null;
  initPromise: Promise<RingApi | null> | null;
  camerasById: Map<string, RingCamera>;
  cameraInfos: CameraInfo[];
  snapshotCache: Map<string, SnapshotCacheEntry>;
  lastGoodSnapshots: Map<string, SnapshotCacheEntry>;
  inFlightSnapshots: Map<string, Promise<LiveSnapshotResult>>;
  motionDebounce: Map<string, number>;
  subscribedCameraIds: Set<number>;
  pushRegisteredIds: Set<number>;
  seenEventIds: Set<string>;
  historyPollerTimer: ReturnType<typeof setInterval> | null;
  historySeeded: boolean;
  historyPollInFlight: boolean;
  lastDiscoveredAt: number;
  discoverInFlight: Promise<RingCamera[]> | null;
  testArmedUntil: number | null;
  watcherStarted: boolean;
  lastPrunedAt: number;
  ffmpegAvailable: boolean | null;
  lastError: string | null;
}

const globalForRing = globalThis as unknown as {
  __breadloafRingState?: RingGlobalState;
};

function state(): RingGlobalState {
  if (!globalForRing.__breadloafRingState) {
    globalForRing.__breadloafRingState = {
      api: null,
      initPromise: null,
      camerasById: new Map(),
      cameraInfos: [],
      snapshotCache: new Map(),
      lastGoodSnapshots: new Map(),
      inFlightSnapshots: new Map(),
      motionDebounce: new Map(),
      subscribedCameraIds: new Set(),
      pushRegisteredIds: new Set(),
      seenEventIds: new Set(),
      historyPollerTimer: null,
      historySeeded: false,
      historyPollInFlight: false,
      lastDiscoveredAt: 0,
      discoverInFlight: null,
      testArmedUntil: null,
      watcherStarted: false,
      lastPrunedAt: 0,
      ffmpegAvailable: null,
      lastError: null,
    };
  }
  return globalForRing.__breadloafRingState;
}

// ─── Pure helpers (unit-tested) ──────────────────────────────────

export function buildAppSnapsNextUrl(
  cameraId: string | number,
  options: { force?: boolean; afterMs?: number; maxWaitMs?: number } = {}
): string {
  const params = new URLSearchParams();
  if (typeof options.afterMs === "number" && Number.isFinite(options.afterMs)) {
    params.set("after-ms", String(Math.trunc(options.afterMs)));
  }
  if (typeof options.maxWaitMs === "number" && Number.isFinite(options.maxWaitMs)) {
    params.set("max-wait-ms", String(Math.trunc(options.maxWaitMs)));
  }
  if (options.force) {
    params.set("extras", "force");
  }
  const qs = params.toString();
  return `https://app-snaps.ring.com/snapshots/next/${cameraId}${qs ? `?${qs}` : ""}`;
}

export function isValidJpegBuffer(buf: unknown): buf is Buffer {
  return (
    Buffer.isBuffer(buf) &&
    buf.length > 200 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8
  );
}

export function isIndoorCamera(input: { name: string; kind?: string }): boolean {
  if (INDOOR_NAME_PATTERN.test(input.name)) return true;
  if (OUTDOOR_NAME_PATTERN.test(input.name)) return false;
  return Boolean(input.kind && input.kind.toLowerCase().includes("mini"));
}

export function shouldSendPersonAlert(input: {
  classification: string;
  confidence: number;
  stayActive: boolean;
  snoozedUntil: Date | null | undefined;
  lastPersonAlertAt: Date | null | undefined;
  now?: Date;
  cooldownMinutes?: number;
}): boolean {
  if (input.stayActive) return false;
  if (input.classification !== "person" && input.classification !== "vehicle") {
    return false;
  }
  if (input.confidence < 0.55) return false;
  const now = input.now ?? new Date();
  if (input.snoozedUntil && input.snoozedUntil.getTime() > now.getTime()) {
    return false;
  }
  const cooldownMs = (input.cooldownMinutes ?? DEFAULT_ALERT_COOLDOWN_MINUTES) * 60_000;
  if (
    input.lastPersonAlertAt &&
    now.getTime() - input.lastPersonAlertAt.getTime() < cooldownMs
  ) {
    return false;
  }
  return true;
}

export function armNextMotionTest(minutes = 10): string {
  const s = state();
  const safeMinutes = Number.isFinite(minutes)
    ? Math.min(Math.max(minutes, 1), 60)
    : 10;
  const until = Date.now() + safeMinutes * 60_000;
  s.testArmedUntil = until;
  return new Date(until).toISOString();
}

export function disarmMotionTest(): void {
  state().testArmedUntil = null;
}

// ─── Configuration & Calendar checks ────────────────────────────

export function ringConfigured(): boolean {
  return Boolean(process.env.RING_REFRESH_TOKEN?.trim());
}

export async function hasActiveStayNow(now = new Date()): Promise<boolean> {
  const todayKey = propertyTodayDateKey(now);
  const startOfDay = new Date(`${todayKey}T00:00:00.000Z`);
  const endOfDay = new Date(`${todayKey}T23:59:59.999Z`);
  const stay = await prisma.stay.findFirst({
    where: {
      checkIn: { lte: endOfDay },
      checkOut: { gte: startOfDay },
      NOT: { status: { equals: "cancelled", mode: "insensitive" } },
    },
    select: { id: true },
  });
  return Boolean(stay);
}

async function loadRingAuthState(): Promise<{
  refreshToken: string;
  pushCredentials: unknown;
} | null> {
  const envToken = process.env.RING_REFRESH_TOKEN?.trim() || "";
  const envHash = envToken ? sha256(Buffer.from(envToken, "utf8")) : null;

  const existing = await prisma.ringConnection
    .findUnique({ where: { id: RING_CONNECTION_ID } })
    .catch(() => null);

  if (existing && (!envHash || existing.seedTokenHash === envHash)) {
    return {
      refreshToken: existing.refreshToken,
      pushCredentials: existing.pushCredentials,
    };
  }

  if (!envToken) return null;

  await prisma.ringConnection
    .upsert({
      where: { id: RING_CONNECTION_ID },
      create: {
        id: RING_CONNECTION_ID,
        refreshToken: envToken,
        seedTokenHash: envHash,
      },
      update: {
        refreshToken: envToken,
        seedTokenHash: envHash,
        lastError: null,
      },
    })
    .catch((err) => {
      console.error("[Ring] Failed to seed RingConnection row:", err);
    });

  return { refreshToken: envToken, pushCredentials: null };
}

async function persistRotatedToken(newRefreshToken: string): Promise<void> {
  const envToken = process.env.RING_REFRESH_TOKEN?.trim() || "";
  const envHash = envToken ? sha256(Buffer.from(envToken, "utf8")) : null;
  await prisma.ringConnection
    .upsert({
      where: { id: RING_CONNECTION_ID },
      create: {
        id: RING_CONNECTION_ID,
        refreshToken: newRefreshToken,
        seedTokenHash: envHash,
      },
      update: {
        refreshToken: newRefreshToken,
      },
    })
    .catch((err) => {
      console.error("[Ring] Failed to persist rotated refresh token:", err);
    });
}

async function persistPushCredentials(credentials: unknown): Promise<void> {
  if (!credentials) return;
  await prisma.ringConnection
    .update({
      where: { id: RING_CONNECTION_ID },
      data: { pushCredentials: credentials as Prisma.InputJsonValue },
    })
    .catch((err) => {
      console.error("[Ring] Failed to persist push credentials:", err);
    });
}

function normalizePowerMode(cam: RingCamera): CameraInfo["powerMode"] {
  const raw = cam.data?.settings?.power_mode;
  if (raw === "wired") return "wired";
  if (raw === "battery") return "battery";
  if (cam.operatingOnBattery) return "battery";
  return cam.hasBattery ? "unknown" : "wired";
}

function toCameraInfo(cam: RingCamera): CameraInfo {
  const kind = String((cam.data as { kind?: string })?.kind || cam.deviceType || "camera");
  return {
    id: String(cam.id),
    name: cam.name || `Camera ${cam.id}`,
    kind,
    model: cam.model || kind,
    indoor: isIndoorCamera({ name: cam.name || "", kind }),
    isOffline: Boolean(cam.isOffline),
    powerMode: normalizePowerMode(cam),
  };
}

function looksLikeCameraKind(kind: string): boolean {
  if (!kind) return false;
  if (KNOWN_CAMERA_KINDS.has(kind)) return true;
  if (kind.startsWith("chime") || kind.startsWith("intercom") || kind.includes("bridge")) {
    return false;
  }
  return /cam|doorbell|doorbot|floodlight|spotlight/i.test(kind);
}

interface V3DeviceRaw {
  id: number;
  kind?: string;
  description?: string;
  location_id?: string;
  owned?: boolean;
  settings?: Record<string, unknown>;
  battery_life?: number | string | null;
  health?: { battery_percentage?: number | string | null } & Record<string, unknown>;
  [key: string]: unknown;
}

async function discoverCameras(api: RingApi): Promise<RingCamera[]> {
  const s = state();
  if (s.discoverInFlight) return s.discoverInFlight;

  const promise = (async () => {
    const prevIds = new Set(s.camerasById.keys());
    const { RingCamera: RingCameraCtor } = await import("ring-client-api");

    const ownedCameras: RingCamera[] = [];
    const knownIds = new Set<number>();

    // Use fetchRingDevices() instead of api.getCameras() so we never spawn a
    // competing empty PushReceiver inside ring-client-api's fetchAndBuildLocations().
    try {
      const deviceData = await api.fetchRingDevices();
      for (const data of deviceData.allCameras || []) {
        if (!data || typeof data.id !== "number") continue;
        if (knownIds.has(data.id)) continue;
        const kind = String((data as { kind?: string }).kind || "");
        const isDoorbot =
          deviceData.doorbots.includes(data as typeof deviceData.doorbots[number]) ||
          deviceData.authorizedDoorbots.includes(data as typeof deviceData.authorizedDoorbots[number]) ||
          DOORBOT_KIND_PATTERN.test(kind);
        ownedCameras.push(new RingCameraCtor(data, isDoorbot, api.restClient, false));
        knownIds.add(data.id);
      }
    } catch (err) {
      console.warn("[Ring] Legacy fetchRingDevices() failed, trying v3 discovery:", err);
    }

    const sharedOnly: RingCamera[] = [];

    try {
      const devResp = await api.restClient.request<{ devices?: V3DeviceRaw[] }>({
        url: "https://api.ring.com/device_info/v3/devices",
        timeout: 15_000,
      });
      const devices = devResp?.devices || [];
      for (const raw of devices) {
        if (!raw || typeof raw.id !== "number") continue;
        if (knownIds.has(raw.id)) continue;
        const kind = String(raw.kind || "");
        if (!looksLikeCameraKind(kind)) continue;

        const normalized: V3DeviceRaw = {
          ...raw,
          settings: raw.settings || {},
        };
        if (
          (normalized.battery_life === undefined || normalized.battery_life === null) &&
          normalized.health?.battery_percentage !== undefined &&
          normalized.health?.battery_percentage !== null
        ) {
          const pct = Number(normalized.health.battery_percentage);
          if (Number.isFinite(pct)) normalized.battery_life = pct;
        }

        const isDoorbot = DOORBOT_KIND_PATTERN.test(kind);
        const cam = new RingCameraCtor(
          normalized as unknown as ConstructorParameters<typeof RingCameraCtor>[0],
          isDoorbot,
          api.restClient,
          false
        );
        sharedOnly.push(cam);
        knownIds.add(raw.id);
      }
    } catch (err) {
      console.warn("[Ring] v3 device_info discovery failed:", err);
    }

    const allCameras = [...ownedCameras, ...sharedOnly];
    s.camerasById = new Map(allCameras.map((c) => [String(c.id), c]));
    s.cameraInfos = allCameras.map(toCameraInfo);
    s.lastDiscoveredAt = Date.now();

    if (prevIds.size > 0) {
      const added = s.cameraInfos.filter((c) => !prevIds.has(c.id));
      if (added.length > 0) {
        console.log(
          `[Ring] Newly discovered camera(s): ${added.map((c) => c.name).join(", ")}`
        );
      }
    }

    const unregistered = allCameras.filter((c) => !s.pushRegisteredIds.has(c.id));
    if (unregistered.length > 0) {
      try {
        const apiInternal = api as unknown as {
          registerPushReceiver?: (cams: RingCamera[], intercoms: unknown[]) => Promise<void>;
        };
        if (typeof apiInternal.registerPushReceiver === "function") {
          await apiInternal.registerPushReceiver(allCameras, []);
          for (const c of allCameras) s.pushRegisteredIds.add(c.id);
          console.log(
            `[Ring] Registered unified push receiver for ${allCameras.length} camera(s)`
          );
        }
      } catch (err) {
        console.error("[Ring] Failed to register push receiver:", err);
      }
    }

    for (const cam of allCameras) {
      if (s.subscribedCameraIds.has(cam.id)) continue;
      s.subscribedCameraIds.add(cam.id);

      cam.subscribeToMotionEvents().catch((err) => {
        console.warn(`[Ring] Motion subscribe failed for ${cam.name}:`, err);
      });

      cam.onNewNotification.subscribe((notification) => {
        const category = (notification as { android_config?: { category?: string } })?.android_config?.category || "unknown";
        console.log(`[Ring] Push notification on ${cam.name}: ${category}`);
      });

      cam.onMotionStarted.subscribe(() => {
        console.log(`[Ring] Motion started on ${cam.name}`);
        void handleCameraMotion(cam).catch((err) => {
          console.error(`[Ring] Motion handler failed for ${cam.name}:`, err);
        });
      });
    }

    return allCameras;
  })();

  s.discoverInFlight = promise;
  try {
    return await promise;
  } finally {
    if (s.discoverInFlight === promise) {
      s.discoverInFlight = null;
    }
  }
}

async function getRingApi(): Promise<RingApi | null> {
  const s = state();
  if (s.api) return s.api;
  if (s.initPromise) return s.initPromise;

  s.initPromise = (async () => {
    try {
      const auth = await loadRingAuthState();
      if (!auth) {
        s.lastError = "RING_REFRESH_TOKEN is not configured";
        return null;
      }

      const { RingApi: RingApiCtor } = await import("ring-client-api");
      const api = new RingApiCtor({
        refreshToken: auth.refreshToken,
        systemId: RING_SYSTEM_ID,
        controlCenterDisplayName: RING_DISPLAY_NAME,
      });

      if (auth.pushCredentials) {
        const rc = api.restClient as unknown as {
          _internalOnly_pushNotificationCredentials?: unknown;
        };
        rc._internalOnly_pushNotificationCredentials = auth.pushCredentials;
      }

      api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
        void persistRotatedToken(newRefreshToken);
        const rc = api.restClient as unknown as {
          _internalOnly_pushNotificationCredentials?: unknown;
        };
        if (rc._internalOnly_pushNotificationCredentials) {
          void persistPushCredentials(rc._internalOnly_pushNotificationCredentials);
        }
      });

      s.api = api;
      await api.restClient.getSession().catch((err) => {
        console.warn("[Ring] getSession warning:", err);
      });
      await discoverCameras(api);
      startV3HistoryPoller(api);
      s.lastError = null;

      await prisma.ringConnection
        .update({
          where: { id: RING_CONNECTION_ID },
          data: { lastConnectedAt: new Date(), lastError: null },
        })
        .catch(() => {});

      console.log(
        `[Ring] Connected — discovered ${s.cameraInfos.length} camera(s): ${s.cameraInfos.map((c) => c.name).join(", ") || "none"}`
      );
      return api;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      s.lastError = message;
      console.error("[Ring] Failed to initialize RingApi:", message);
      await prisma.ringConnection
        .update({
          where: { id: RING_CONNECTION_ID },
          data: { lastError: message.slice(0, 500) },
        })
        .catch(() => {});
      return null;
    } finally {
      s.initPromise = null;
    }
  })();

  return s.initPromise;
}

export function ensureRingMotionWatcher(): void {
  const s = state();
  if (s.watcherStarted) return;
  if (!ringConfigured()) return;
  s.watcherStarted = true;
  void getRingApi();
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseEventTimeMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw < 10_000_000_000 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum)) {
      return asNum < 10_000_000_000 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

interface V3HistoryEvent {
  event_id?: string | number;
  source_id?: string | number;
  start_time?: string | number;
  cv?: {
    detection_type?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function recordSeenEventId(eventId: string): void {
  const s = state();
  s.seenEventIds.add(eventId);
  while (s.seenEventIds.size > HISTORY_SEEN_LIMIT) {
    const oldest = s.seenEventIds.values().next().value;
    if (oldest === undefined) break;
    s.seenEventIds.delete(oldest);
  }
}

async function pollV3MotionHistory(api: RingApi): Promise<void> {
  const s = state();
  if (s.historyPollInFlight) return;
  if (Date.now() - s.lastDiscoveredAt > BACKGROUND_REDISCOVER_MS) {
    await discoverCameras(api).catch((err) => {
      console.warn("[Ring] Background rediscovery warning:", err);
    });
  }
  if (s.camerasById.size === 0) return;

  const armed = Boolean(s.testArmedUntil && s.testArmedUntil > Date.now());
  if (!armed && s.historySeeded) {
    const stayActive = await hasActiveStayNow().catch(() => false);
    if (stayActive) return;
  }

  s.historyPollInFlight = true;
  try {
    const ids = Array.from(s.camerasById.keys());
    const url = `https://api.ring.com/evm/v3/history/devices?source_ids=${encodeURIComponent(ids.join(","))}&limit=10&event_types=motion`;
    const resp = await api.restClient.request<{ events?: V3HistoryEvent[] }>({
      url,
      timeout: 10_000,
    });
    const events = Array.isArray(resp?.events) ? resp.events : [];

    if (!s.historySeeded) {
      for (const ev of events) {
        if (ev?.event_id !== undefined && ev?.event_id !== null) {
          recordSeenEventId(String(ev.event_id));
        }
      }
      s.historySeeded = true;
      console.log(
        `[Ring] Seeded v3 motion history poller (${events.length} prior event(s))`
      );
      return;
    }

    const ordered = [...events].reverse();
    const now = Date.now();
    for (const ev of ordered) {
      if (ev?.event_id === undefined || ev?.event_id === null) continue;
      const eventId = String(ev.event_id);
      if (s.seenEventIds.has(eventId)) continue;
      recordSeenEventId(eventId);

      const startMs = parseEventTimeMs(ev.start_time);
      if (startMs !== null && now - startMs > HISTORY_MAX_AGE_MS) {
        continue;
      }

      const cam = s.camerasById.get(String(ev.source_id ?? ""));
      if (!cam) continue;

      const cvType = ev.cv?.detection_type ?? "none";
      console.log(
        `[Ring] Detected v3 motion event ${eventId} on ${cam.name} (start=${ev.start_time}, cv=${cvType})`
      );
      await handleCameraMotion(cam).catch((err) => {
        console.error(`[Ring] v3 motion handler failed for ${cam.name}:`, err);
      });
    }
  } catch (err) {
    console.warn(
      "[Ring] v3 motion history poll warning:",
      err instanceof Error ? err.message : String(err)
    );
  } finally {
    s.historyPollInFlight = false;
  }
}

function startV3HistoryPoller(api: RingApi): void {
  const s = state();
  if (s.historyPollerTimer) return;
  void pollV3MotionHistory(api);
  const timer = setInterval(() => {
    void pollV3MotionHistory(api);
  }, HISTORY_POLL_INTERVAL_MS);
  timer.unref?.();
  s.historyPollerTimer = timer;
}

function extractRingTimeMillis(resp: unknown): number | null {
  const val = (resp as { timeMillis?: unknown } | null)?.timeMillis;
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : null;
}

async function captureSingleFrameFallback(cam: RingCamera): Promise<Buffer | null> {
  if (!(await isFfmpegAvailable())) return null;
  const tmpPath = path.join(os.tmpdir(), `ring-frame-${cam.id}-${Date.now()}.jpg`);
  let liveCall: Awaited<ReturnType<RingCamera["streamVideo"]>> | null = null;
  let sub: { unsubscribe: () => void } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    liveCall = await cam.streamVideo({
      audio: ["-an"],
      video: ["-vcodec", "mjpeg", "-pix_fmt", "yuvj420p", "-strict", "unofficial"],
      output: ["-frames:v", "1", "-q:v", "3", "-f", "image2", "-y", tmpPath],
    });
    const session = liveCall;
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error("WebRTC single-frame capture timed out"));
      }, 15_000);
      sub = session.onCallEnded.subscribe({
        next: () => resolve(),
        error: (err) => reject(err),
        complete: () => resolve(),
      });
    });

    const buf = await readFile(tmpPath);
    const bufLen = buf.length;
    if (isValidJpegBuffer(buf)) {
      console.log(
        `[Ring Snapshot] ${cam.name}: OK (${bufLen}B, webrtc fallback)`
      );
      return buf;
    }
    console.warn(
      `[Ring Snapshot] ${cam.name}: WebRTC fallback produced invalid buffer (${bufLen}B)`
    );
    return null;
  } catch (err) {
    console.warn(
      `[Ring Snapshot] ${cam.name}: WebRTC fallback failed:`,
      err instanceof Error ? err.message : String(err)
    );
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    if (sub) {
      try {
        (sub as { unsubscribe: () => void }).unsubscribe();
      } catch {}
    }
    if (liveCall) {
      try {
        liveCall.stop();
      } catch {}
    }
    await unlink(tmpPath).catch(() => {});
  }
}

async function fetchFreshCameraJpeg(
  cam: RingCamera,
  api: RingApi,
  options: { requireFresh?: boolean; prevEntry?: SnapshotCacheEntry } = {}
): Promise<LiveSnapshotResult> {
  const prevEntry = options.prevEntry;

  if (options.requireFresh) {
    const afterMs = prevEntry?.ringTimeMillis
      ? prevEntry.ringTimeMillis + 1
      : Date.now() - 10_000;
    let lastReason = "no newer frame";

    const freshAttempts: Array<{
      force: boolean;
      maxWaitMs: number;
      timeout: number;
      delayBeforeMs: number;
    }> = [
      { force: true, maxWaitMs: 5_000, timeout: 10_000, delayBeforeMs: 0 },
      { force: false, maxWaitMs: 4_000, timeout: 9_000, delayBeforeMs: 1_500 },
    ];

    for (let i = 0; i < freshAttempts.length; i++) {
      const attempt = freshAttempts[i];
      if (attempt.delayBeforeMs > 0) {
        await sleep(attempt.delayBeforeMs);
      }
      try {
        const resp: unknown = await api.restClient.request<Buffer>({
          url: buildAppSnapsNextUrl(cam.id, {
            afterMs,
            maxWaitMs: attempt.maxWaitMs,
            force: attempt.force,
          }),
          responseType: "buffer",
          headers: { accept: "image/jpeg" },
          allowNoResponse: true,
          timeout: attempt.timeout,
        });
        if (isValidJpegBuffer(resp) && (!prevEntry || !resp.equals(prevEntry.buffer))) {
          const ringTimeMillis = extractRingTimeMillis(resp);
          console.log(
            `[Ring Snapshot] ${cam.name}: OK fresh (${resp.length}B, attempt ${i + 1})`
          );
          return {
            buffer: resp,
            capturedAtMs: ringTimeMillis ?? Date.now(),
            ringTimeMillis,
            source: "ring-fresh",
          };
        }
        const len = Buffer.isBuffer(resp) ? resp.length : -1;
        lastReason =
          len > 200 ? "returned unchanged frame" : `invalid/empty snapshot (${len}B)`;
        console.warn(
          `[Ring Snapshot] ${cam.name}: fresh attempt ${i + 1} ${lastReason}`
        );
      } catch (err) {
        lastReason = err instanceof Error ? err.message : String(err);
        console.warn(
          `[Ring Snapshot] ${cam.name}: fresh attempt ${i + 1} failed: ${lastReason}`
        );
      }
    }

    const fallback = await captureSingleFrameFallback(cam);
    if (fallback) {
      return {
        buffer: fallback,
        capturedAtMs: Date.now(),
        ringTimeMillis: prevEntry?.ringTimeMillis ?? null,
        source: "webrtc-live",
      };
    }

    try {
      const latestResp: unknown = await api.restClient.request<Buffer>({
        url: buildAppSnapsNextUrl(cam.id, { force: true }),
        responseType: "buffer",
        headers: { accept: "image/jpeg" },
        allowNoResponse: true,
        timeout: 10_000,
      });
      if (isValidJpegBuffer(latestResp)) {
        const ringTimeMillis = extractRingTimeMillis(latestResp);
        console.log(
          `[Ring Snapshot] ${cam.name}: OK latest fallback (${latestResp.length}B)`
        );
        return {
          buffer: latestResp,
          capturedAtMs: ringTimeMillis ?? Date.now(),
          ringTimeMillis,
          source: "ring-latest",
        };
      }
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    }

    if (prevEntry && isValidJpegBuffer(prevEntry.buffer)) {
      console.warn(
        `[Ring Snapshot] ${cam.name}: returning cached frame (${prevEntry.buffer.length}B)`
      );
      return {
        buffer: prevEntry.buffer,
        capturedAtMs: prevEntry.capturedAtMs,
        ringTimeMillis: prevEntry.ringTimeMillis,
        source: "cache",
      };
    }

    const message = `Snapshot unavailable for ${cam.name}: ${lastReason}`;
    console.error(`[Ring Snapshot] ${message}`);
    throw new Error(message);
  }

  const attempts: Array<{ force: boolean; delayBeforeMs: number }> = [
    { force: true, delayBeforeMs: 0 },
    { force: false, delayBeforeMs: SNAPSHOT_RETRY_DELAYS_MS[0] },
    { force: false, delayBeforeMs: SNAPSHOT_RETRY_DELAYS_MS[1] },
  ];

  let lastReason = "empty response";
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    if (attempt.delayBeforeMs > 0) {
      await sleep(attempt.delayBeforeMs);
    }
    try {
      const resp: unknown = await api.restClient.request<Buffer>({
        url: buildAppSnapsNextUrl(cam.id, { force: attempt.force }),
        responseType: "buffer",
        headers: { accept: "image/jpeg" },
        allowNoResponse: true,
        timeout: 12_000,
      });
      if (isValidJpegBuffer(resp)) {
        const ringTimeMillis = extractRingTimeMillis(resp);
        console.log(
          `[Ring Snapshot] ${cam.name}: OK (${resp.length}B, attempt ${i + 1})`
        );
        return {
          buffer: resp,
          capturedAtMs: ringTimeMillis ?? Date.now(),
          ringTimeMillis,
          source: "ring-latest",
        };
      }
      const len = Buffer.isBuffer(resp) ? resp.length : -1;
      lastReason = `invalid/empty snapshot (${len}B)`;
      console.warn(
        `[Ring Snapshot] ${cam.name}: attempt ${i + 1} returned ${lastReason}`
      );
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
      console.warn(
        `[Ring Snapshot] ${cam.name}: attempt ${i + 1} failed: ${lastReason}`
      );
    }
  }

  const fallback = await captureSingleFrameFallback(cam);
  if (fallback) {
    return {
      buffer: fallback,
      capturedAtMs: Date.now(),
      ringTimeMillis: prevEntry?.ringTimeMillis ?? null,
      source: "webrtc-live",
    };
  }

  const message = `Snapshot unavailable for ${cam.name}: ${lastReason}`;
  console.error(`[Ring Snapshot] ${message}`);
  throw new Error(message);
}

// ─── Media & Vision Triage ───────────────────────────────────────

async function isFfmpegAvailable(): Promise<boolean> {
  const s = state();
  if (s.ffmpegAvailable !== null) return s.ffmpegAvailable;
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 5_000 });
    s.ffmpegAvailable = true;
  } catch {
    s.ffmpegAvailable = false;
  }
  return s.ffmpegAvailable;
}

async function captureClipIfFfmpegAvailable(
  cam: RingCamera,
  clipFileName: string
): Promise<string | null> {
  if (!(await isFfmpegAvailable())) return null;
  await mkdir(UPLOADS_DIR, { recursive: true });
  const clipFullPath = path.join(UPLOADS_DIR, clipFileName);

  try {
    await Promise.race([
      cam.recordToFile(clipFullPath, CLIP_DURATION_SECONDS),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("Clip capture timed out")), CLIP_TIMEOUT_MS);
      }),
    ]);
    return `/uploads/${clipFileName}`;
  } catch (err) {
    console.warn(`[Ring] Clip capture skipped/failed for ${cam.name}:`, err);
    await unlink(clipFullPath).catch(() => {});
    return null;
  }
}

async function unlinkUpload(publicPath: string | null | undefined): Promise<void> {
  if (!publicPath || !publicPath.startsWith("/uploads/")) return;
  const target = path.resolve(path.join(process.cwd(), "public", publicPath));
  if (!target.startsWith(path.resolve(UPLOADS_DIR))) return;
  await unlink(target).catch(() => {});
}

async function analyzeMotionFrame(input: {
  snapshot: Buffer;
  cameraName: string;
  indoor: boolean;
}): Promise<MotionAnalysis> {
  const prompt = `You are reviewing a security camera snapshot from "${input.cameraName}" (${input.indoor ? "INDOOR" : "OUTDOOR"}) at the Craig family cabin in Ripton, Vermont while the house calendar says NOBODY is staying.

Classify what triggered motion:
- "person": any human visible (even partially). Always flag people inside or outside.
- "vehicle": ONLY an actively arriving/moving vehicle, headlights/taillights on, open doors, snow plow, or delivery truck. Do NOT flag stationary empty parked or snow-covered vehicles with nobody around.
- "wildlife": any wild animal or bird (deer, bear, moose, wild turkey, fox, coyote, raccoon, squirrel, etc.). Set "species" to the animal name.
- "clear": empty room, wind, blowing snow, shadows, lighting shifts, or parked snow-covered cars with no movement or people.

Return a concise 1-sentence summary of what you see, and confidence between 0 and 1.`;

  const response = await withRetry(() =>
    getOpenAIClient().responses.parse({
      model: MODELS.flash,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_image",
              image_url: `data:image/jpeg;base64,${input.snapshot.toString("base64")}`,
              detail: "auto",
            },
            { type: "input_text", text: prompt },
          ],
        },
      ],
      text: { format: zodTextFormat(MotionAnalysisSchema, "camera_motion_analysis") },
    })
  );

  if (!response.output_parsed) {
    throw new Error("OpenAI returned no structured motion classification");
  }
  return response.output_parsed;
}

async function pruneOldCameraEvents(): Promise<void> {
  const s = state();
  if (Date.now() - s.lastPrunedAt < PRUNE_INTERVAL_MS) return;
  s.lastPrunedAt = Date.now();

  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const old = await prisma.cameraEvent
    .findMany({
      where: {
        pinned: false,
        classification: { not: "wildlife" },
        createdAt: { lt: cutoff },
      },
      select: { id: true, snapshotPath: true, clipPath: true },
      take: 100,
    })
    .catch(() => []);

  for (const ev of old) {
    await unlinkUpload(ev.snapshotPath);
    await unlinkUpload(ev.clipPath);
    await prisma.cameraEvent.delete({ where: { id: ev.id } }).catch(() => {});
  }
}

export interface MotionHandleResult {
  cameraName: string;
  classification: string;
  summary: string;
  eventId: string | null;
  clipCaptured: boolean;
  alertSent: boolean;
  channels: string[];
  skippedReason?: string;
}

async function handleCameraMotion(
  cam: RingCamera,
  options: { forceTest?: boolean } = {}
): Promise<MotionHandleResult> {
  const s = state();
  const key = String(cam.id);
  const armedTest = Boolean(
    options.forceTest || (s.testArmedUntil && s.testArmedUntil > Date.now())
  );
  const info = toCameraInfo(cam);

  if (armedTest && !options.forceTest) {
    // One-shot walk-by test: disarm immediately so only this single trigger bypasses stay privacy.
    s.testArmedUntil = null;
    s.motionDebounce.set(key, Date.now());
    console.log(`[Ring] Armed walk-by test triggered on ${info.name} — disarmed`);
  }

  if (!armedTest) {
    const last = s.motionDebounce.get(key) ?? 0;
    if (Date.now() - last < MOTION_DEBOUNCE_MS) {
      return {
        cameraName: info.name,
        classification: "skipped",
        summary: "Debounced duplicate motion event.",
        eventId: null,
        clipCaptured: false,
        alertSent: false,
        channels: [],
        skippedReason: "debounced",
      };
    }
    s.motionDebounce.set(key, Date.now());

    // Privacy invariant: when a stay is active on the calendar, exit before capturing anything.
    const stayActive = await hasActiveStayNow();
    if (stayActive) {
      return {
        cameraName: info.name,
        classification: "skipped",
        summary: "Family stay active — motion skipped for privacy.",
        eventId: null,
        clipCaptured: false,
        alertSent: false,
        channels: [],
        skippedReason: "stay_active",
      };
    }
  }

  const eventId = generateId();
  const snapFileName = `ring-snap-${eventId}.jpg`;
  const clipFileName = `ring-clip-${eventId}.mp4`;
  const snapPath = `/uploads/${snapFileName}`;

  const api = s.api ?? (await getRingApi());
  if (!api) {
    throw new Error(s.lastError || "Ring cameras are not connected");
  }
  const snapshotResult = await fetchFreshCameraJpeg(cam, api, {
    requireFresh: true,
    prevEntry: s.lastGoodSnapshots.get(key),
  });
  const snapshot = snapshotResult.buffer;
  await mkdir(UPLOADS_DIR, { recursive: true });
  await writeFile(path.join(UPLOADS_DIR, snapFileName), snapshot);
  const cacheEntry: SnapshotCacheEntry = {
    buffer: snapshot,
    fetchedAt: Date.now(),
    capturedAtMs: snapshotResult.capturedAtMs,
    ringTimeMillis: snapshotResult.ringTimeMillis,
    source: snapshotResult.source,
  };
  s.snapshotCache.set(key, cacheEntry);
  s.lastGoodSnapshots.set(key, cacheEntry);

  const [analysis, clipPath] = await Promise.all([
    analyzeMotionFrame({
      snapshot,
      cameraName: info.name,
      indoor: info.indoor,
    }).catch((err) => {
      console.error(`[Ring] Vision triage failed for ${info.name}:`, err);
      return {
        classification: "clear" as const,
        species: null,
        summary: "Motion detected, but AI image analysis was unavailable.",
        confidence: 0,
      };
    }),
    captureClipIfFfmpegAvailable(cam, clipFileName),
  ]);

  if (!armedTest && (analysis.classification === "clear" || analysis.confidence < 0.45)) {
    await unlinkUpload(snapPath);
    await unlinkUpload(clipPath);
    return {
      cameraName: info.name,
      classification: analysis.classification,
      summary: analysis.summary,
      eventId: null,
      clipCaptured: false,
      alertSent: false,
      channels: [],
      skippedReason: "clear",
    };
  }

  const isWildlife = analysis.classification === "wildlife";
  const created = await prisma.cameraEvent.create({
    data: {
      cameraId: info.id,
      cameraName: info.name,
      trigger: options.forceTest ? "test" : "motion",
      classification: analysis.classification,
      species: analysis.species || null,
      summary: analysis.summary,
      confidence: analysis.confidence,
      snapshotPath: snapPath,
      clipPath,
      stayActive: armedTest ? await hasActiveStayNow().catch(() => false) : false,
      pinned: isWildlife,
    },
  });

  let alertSent = false;
  let channels: string[] = [];

  if (analysis.classification === "person" || analysis.classification === "vehicle") {
    const conn = await prisma.ringConnection.findUnique({
      where: { id: RING_CONNECTION_ID },
      select: { snoozedUntil: true, lastPersonAlertAt: true },
    });
    const now = new Date();
    const shouldAlert = armedTest
      ? analysis.confidence >= 0.45
      : shouldSendPersonAlert({
          classification: analysis.classification,
          confidence: analysis.confidence,
          stayActive: false,
          snoozedUntil: conn?.snoozedUntil,
          lastPersonAlertAt: conn?.lastPersonAlertAt,
          now,
        });

    if (shouldAlert) {
      if (!armedTest) {
        await prisma.ringConnection
          .update({
            where: { id: RING_CONNECTION_ID },
            data: { lastPersonAlertAt: now },
          })
          .catch(() => {});
      }

      const companionSnapshots = await captureCompanionSnapshots(info.id);
      const alert = await sendSandyCameraAlert({
        event: {
          id: created.id,
          cameraName: created.cameraName,
          classification: created.classification,
          summary: created.summary,
          createdAt: created.createdAt,
          clipPath: created.clipPath,
        },
        snapshotBuffer: snapshot,
        companionSnapshots,
      });

      channels = alert.channels;
      alertSent = channels.length > 0;

      await prisma.cameraEvent.update({
        where: { id: created.id },
        data: {
          alertSent,
          alertChannels: channels.length > 0 ? channels.join(",") : null,
          questionId: alert.questionId,
        },
      });
    }
  }

  void pruneOldCameraEvents();

  return {
    cameraName: info.name,
    classification: analysis.classification,
    summary: analysis.summary,
    eventId: created.id,
    clipCaptured: Boolean(clipPath),
    alertSent,
    channels,
  };
}

export async function simulateCameraMotionTest(cameraId: string): Promise<MotionHandleResult> {
  const s = state();
  const api = await getRingApi();
  if (!api) {
    throw new Error(s.lastError || "Ring cameras are not connected");
  }
  let cam = s.camerasById.get(cameraId);
  if (!cam) {
    await discoverCameras(api);
    cam = s.camerasById.get(cameraId);
  }
  if (!cam) {
    throw new Error(`Camera ${cameraId} not found`);
  }
  return handleCameraMotion(cam, { forceTest: true });
}

// ─── Public API for routes & Bucky ───────────────────────────────

export async function captureCompanionSnapshots(
  excludeCameraId: string
): Promise<CompanionCameraSnapshot[]> {
  const s = state();
  const api = await getRingApi();
  if (!api) return [];

  const companions = s.cameraInfos
    .filter((c) => c.id !== excludeCameraId && !c.isOffline)
    .slice(0, 5);

  const results = await Promise.all(
    companions.map(async (comp): Promise<CompanionCameraSnapshot | null> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const snapshotBuffer = await Promise.race([
          getLiveCameraSnapshot(comp.id, { forceRefresh: true }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Companion fresh capture timed out")),
              COMPANION_FRESH_TIMEOUT_MS
            );
          }),
        ]);
        return {
          cameraId: comp.id,
          cameraName: comp.name,
          indoor: comp.indoor,
          snapshotBuffer,
        };
      } catch {
        try {
          const fallbackBuffer = await getLiveCameraSnapshot(comp.id, {
            forceRefresh: false,
          });
          return {
            cameraId: comp.id,
            cameraName: comp.name,
            indoor: comp.indoor,
            snapshotBuffer: fallbackBuffer,
          };
        } catch (err) {
          console.warn(
            `[Ring Snapshot] Companion ${comp.name} skipped for alert email:`,
            err instanceof Error ? err.message : String(err)
          );
          return null;
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    })
  );

  return results.filter((item): item is CompanionCameraSnapshot => item !== null);
}

export async function listCamerasStatus() {
  const s = state();
  const configured = ringConfigured();
  if (configured && !s.api) {
    await getRingApi();
  } else if (s.api && Date.now() - s.lastDiscoveredAt > STATUS_REDISCOVER_MS) {
    await discoverCameras(s.api).catch((err) => {
      console.warn("[Ring] Rediscovery warning:", err);
    });
  }

  const [stayActive, conn, wildlifeCount, activityCount] = await Promise.all([
    hasActiveStayNow().catch(() => false),
    prisma.ringConnection
      .findUnique({
        where: { id: RING_CONNECTION_ID },
        select: { snoozedUntil: true, lastConnectedAt: true, lastError: true },
      })
      .catch(() => null),
    prisma.cameraEvent.count({ where: { classification: "wildlife" } }).catch(() => 0),
    prisma.cameraEvent
      .count({ where: { classification: { in: ["person", "vehicle"] } } })
      .catch(() => 0),
  ]);

  return {
    configured,
    connected: Boolean(s.api),
    lastError: s.lastError || conn?.lastError || null,
    lastConnectedAt: conn?.lastConnectedAt?.toISOString() ?? null,
    stayActive,
    snoozedUntil:
      conn?.snoozedUntil && conn.snoozedUntil.getTime() > Date.now()
        ? conn.snoozedUntil.toISOString()
        : null,
    testArmedUntil:
      s.testArmedUntil && s.testArmedUntil > Date.now()
        ? new Date(s.testArmedUntil).toISOString()
        : null,
    cameras: s.cameraInfos,
    counts: {
      wildlife: wildlifeCount,
      activity: activityCount,
    },
  };
}

export async function getLiveCameraSnapshotWithMeta(
  cameraId: string,
  options: { forceRefresh?: boolean } = {}
): Promise<LiveSnapshotResult> {
  const s = state();
  const api = await getRingApi();
  if (!api) {
    throw new Error(s.lastError || "Ring cameras are not connected");
  }

  let cam = s.camerasById.get(cameraId);
  if (!cam) {
    await discoverCameras(api);
    cam = s.camerasById.get(cameraId);
  }
  if (!cam) {
    throw new Error(`Camera ${cameraId} not found`);
  }

  const cached = s.snapshotCache.get(cameraId);
  if (
    !options.forceRefresh &&
    cached &&
    Date.now() - cached.fetchedAt < SNAPSHOT_CACHE_MS
  ) {
    return {
      buffer: cached.buffer,
      capturedAtMs: cached.capturedAtMs,
      ringTimeMillis: cached.ringTimeMillis,
      source: "cache",
    };
  }

  const inFlightKey = `${cameraId}:${options.forceRefresh ? "fresh" : "cached"}`;
  const existingPromise = s.inFlightSnapshots.get(inFlightKey);
  if (existingPromise) return existingPromise;

  const prevEntry = s.lastGoodSnapshots.get(cameraId);
  const promise = fetchFreshCameraJpeg(cam, api, {
    requireFresh: Boolean(options.forceRefresh),
    prevEntry,
  })
    .then((result) => {
      const entry: SnapshotCacheEntry = {
        buffer: result.buffer,
        fetchedAt: Date.now(),
        capturedAtMs: result.capturedAtMs,
        ringTimeMillis: result.ringTimeMillis,
        source: result.source,
      };
      s.snapshotCache.set(cameraId, entry);
      s.lastGoodSnapshots.set(cameraId, entry);
      return result;
    })
    .catch((err) => {
      const lastGood = !options.forceRefresh
        ? s.lastGoodSnapshots.get(cameraId)
        : undefined;
      if (lastGood && isValidJpegBuffer(lastGood.buffer)) {
        console.warn(
          `[Ring Snapshot] ${cam.name}: serving last good snapshot (${lastGood.buffer.length}B)`
        );
        return {
          buffer: lastGood.buffer,
          capturedAtMs: lastGood.capturedAtMs,
          ringTimeMillis: lastGood.ringTimeMillis,
          source: "cache" as const,
        };
      }
      throw err;
    })
    .finally(() => {
      s.inFlightSnapshots.delete(inFlightKey);
    });

  s.inFlightSnapshots.set(inFlightKey, promise);
  return promise;
}

export async function getLiveCameraSnapshot(
  cameraId: string,
  options: { forceRefresh?: boolean } = {}
): Promise<Buffer> {
  return (await getLiveCameraSnapshotWithMeta(cameraId, options)).buffer;
}

export async function saveManualSnapshot(cameraId: string) {
  const s = state();
  const snapshot = await getLiveCameraSnapshot(cameraId, { forceRefresh: true });
  const info = s.cameraInfos.find((c) => c.id === cameraId);
  const cameraName = info?.name || `Camera ${cameraId}`;
  const eventId = generateId();
  const fileName = `ring-snap-${eventId}.jpg`;
  const snapshotPath = `/uploads/${fileName}`;

  await mkdir(UPLOADS_DIR, { recursive: true });
  await writeFile(path.join(UPLOADS_DIR, fileName), snapshot);

  return prisma.cameraEvent.create({
    data: {
      cameraId,
      cameraName,
      trigger: "manual",
      classification: "snapshot",
      summary: `Manual snapshot saved from ${cameraName}.`,
      confidence: 1,
      snapshotPath,
      stayActive: await hasActiveStayNow().catch(() => false),
      pinned: true,
    },
  });
}

export async function inspectCamerasForBucky(input: {
  camera?: string;
  focus?: string;
}): Promise<Record<string, unknown>> {
  const s = state();
  const api = await getRingApi();
  if (!api) {
    return {
      success: false,
      error: s.lastError || "Ring cameras are not connected right now.",
    };
  }

  const query = input.camera?.trim().toLowerCase() || "";
  const targets = query
    ? s.cameraInfos.filter(
        (c) =>
          c.name.toLowerCase().includes(query) ||
          c.id === query ||
          (query.includes("indoor") && c.indoor) ||
          (query.includes("outdoor") && !c.indoor) ||
          (query.includes("driveway") && !c.indoor) ||
          (query.includes("front") && !c.indoor) ||
          (query.includes("kitchen") && c.indoor) ||
          (query.includes("living") && c.indoor)
      )
    : s.cameraInfos;

  if (targets.length === 0) {
    return {
      success: false,
      error: `No camera matched "${input.camera}". Available cameras: ${s.cameraInfos.map((c) => c.name).join(", ") || "none"}.`,
    };
  }

  const stayActive = await hasActiveStayNow().catch(() => false);
  const ts = Date.now();
  const content: Array<
    | { type: "input_text"; text: string }
    | { type: "input_image"; image_url: string; detail: "auto" }
  > = [];
  const results: Array<{
    id: string;
    name: string;
    indoor: boolean;
    imageMarkdown: string;
    error?: string;
  }> = [];

  for (const info of targets) {
    try {
      const buffer = await getLiveCameraSnapshot(info.id, { forceRefresh: true });
      content.push({
        type: "input_text",
        text: `Camera: ${info.name} (${info.indoor ? "indoor" : "outdoor"})`,
      });
      content.push({
        type: "input_image",
        image_url: `data:image/jpeg;base64,${buffer.toString("base64")}`,
        detail: "auto",
      });
      results.push({
        id: info.id,
        name: info.name,
        indoor: info.indoor,
        imageMarkdown: `![${info.name}](/api/cameras/${info.id}/snapshot?t=${ts})`,
      });
    } catch (err) {
      results.push({
        id: info.id,
        name: info.name,
        indoor: info.indoor,
        imageMarkdown: "",
        error: err instanceof Error ? err.message : "Snapshot unavailable",
      });
    }
  }

  let visualSummary = "No snapshots could be retrieved right now.";
  if (content.length > 0) {
    content.push({
      type: "input_text",
      text: input.focus?.trim()
        ? `Describe what you see across these Breadloaf Hill cameras, focusing on: ${input.focus.trim()}. Be concrete and concise.`
        : "Briefly describe what you see across these Breadloaf Hill cameras (snow depth, vehicles, people, lights, wildlife, weather visibility).",
    });

    const aiResponse = await withRetry(() =>
      getOpenAIClient().responses.create({
        model: MODELS.flash,
        input: [{ role: "user", content }],
      })
    );
    visualSummary = aiResponse.output_text || "Snapshots captured.";
  }

  return {
    success: true,
    stayActive,
    visualSummary,
    cameras: results,
    instruction:
      "Include the exact imageMarkdown line(s) for each camera in your reply so the user sees the snapshot(s) inline.",
  };
}
