"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Header } from "@/components/layout/header";
import {
  BellOff,
  Camera,
  CheckCircle2,
  Film,
  Loader2,
  Pin,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Trees,
  AlertTriangle,
  BookmarkPlus,
  Send,
  Zap,
} from "lucide-react";

interface CameraInfo {
  id: string;
  name: string;
  kind: string;
  model: string;
  indoor: boolean;
  isOffline: boolean;
  powerMode: "wired" | "battery" | "unknown";
}

interface CamerasStatus {
  configured: boolean;
  connected: boolean;
  lastError: string | null;
  lastConnectedAt: string | null;
  stayActive: boolean;
  snoozedUntil: string | null;
  testArmedUntil: string | null;
  cameras: CameraInfo[];
  counts: { wildlife: number; activity: number };
}

interface CameraEvent {
  id: string;
  cameraId: string;
  cameraName: string;
  trigger: string;
  classification: string;
  species: string | null;
  summary: string;
  confidence: number;
  snapshotPath: string;
  clipPath: string | null;
  stayActive: boolean;
  alertSent: boolean;
  alertChannels: string | null;
  questionId: string | null;
  pinned: boolean;
  createdAt: string;
}

type ArchiveFilter = "wildlife" | "activity" | "all";

function formatEventTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatSnoozeUntil(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatFrameTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function CamerasPage() {
  const [status, setStatus] = useState<CamerasStatus | null>(null);
  const [events, setEvents] = useState<CameraEvent[]>([]);
  const [filter, setFilter] = useState<ArchiveFilter>("wildlife");
  const [loading, setLoading] = useState(true);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [refreshingCams, setRefreshingCams] = useState<Record<string, boolean>>({});
  const [blobUrls, setBlobUrls] = useState<Record<string, string>>({});
  const [frameMeta, setFrameMeta] = useState<Record<string, { capturedAt: string; source: string }>>({});
  const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});
  const blobUrlsRef = useRef<Record<string, string>>({});
  const [openClipId, setOpenClipId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/cameras", { cache: "no-store" });
      if (!res.ok) throw new Error("Could not load camera status");
      setStatus((await res.json()) as CamerasStatus);
    } catch {
      setNotice("Could not load camera status right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadEvents = useCallback(async (selectedFilter: ArchiveFilter) => {
    setEventsLoading(true);
    try {
      const res = await fetch(`/api/cameras/events?filter=${selectedFilter}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Could not load archive");
      setEvents((await res.json()) as CameraEvent[]);
    } catch {
      setEvents([]);
    } finally {
      setEventsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    void loadEvents(filter);
  }, [filter, loadEvents]);

  useEffect(() => {
    const urls = blobUrlsRef.current;
    return () => {
      for (const url of Object.values(urls)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  const refreshCamera = async (cam: CameraInfo) => {
    if (refreshingCams[cam.id]) return;
    setRefreshingCams((prev) => ({ ...prev, [cam.id]: true }));
    setImgErrors((prev) => ({ ...prev, [cam.id]: false }));
    try {
      const res = await fetch(
        `/api/cameras/${cam.id}/snapshot?refresh=1&t=${Date.now()}`,
        { cache: "no-store" }
      );
      if (!res.ok) {
        setNotice(`Could not refresh ${cam.name} right now.`);
        return;
      }
      const capturedAt =
        res.headers.get("X-Snapshot-Captured-At") || new Date().toISOString();
      const source = res.headers.get("X-Snapshot-Source") || "ring-latest";
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      const prevUrl = blobUrlsRef.current[cam.id];
      if (prevUrl) {
        URL.revokeObjectURL(prevUrl);
      }
      blobUrlsRef.current[cam.id] = nextUrl;
      setBlobUrls((prev) => ({ ...prev, [cam.id]: nextUrl }));
      setFrameMeta((prev) => ({
        ...prev,
        [cam.id]: { capturedAt, source },
      }));
    } catch {
      setNotice(`Could not refresh ${cam.name} right now.`);
    } finally {
      setRefreshingCams((prev) => ({ ...prev, [cam.id]: false }));
    }
  };

  const handleSaveSnapshot = async (cam: CameraInfo) => {
    if (busyId) return;
    setBusyId(`save-${cam.id}`);
    setNotice(null);
    try {
      const res = await fetch("/api/cameras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_snapshot", cameraId: cam.id }),
      });
      if (!res.ok) throw new Error("Failed to save snapshot");
      setNotice(`Saved snapshot from ${cam.name} to the archive.`);
      setFilter("all");
      await Promise.all([loadEvents("all"), loadStatus()]);
    } catch {
      setNotice(`Could not save a snapshot from ${cam.name}.`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSnoozeToggle = async (snooze: boolean) => {
    if (busyId) return;
    setBusyId("snooze");
    setNotice(null);
    try {
      const res = await fetch("/api/cameras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: snooze ? "snooze" : "unsnooze", hours: 14 }),
      });
      if (!res.ok) throw new Error("Failed to update snooze");
      await loadStatus();
      setNotice(
        snooze
          ? "Vacant-house alerts snoozed for the next 14 hours."
          : "Vacant-house alerts resumed."
      );
    } catch {
      setNotice("Could not update alert snooze setting.");
    } finally {
      setBusyId(null);
    }
  };

  const handleSendTestAlert = async () => {
    if (busyId) return;
    setBusyId("test-alert");
    setNotice(null);
    try {
      const res = await fetch("/api/cameras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_alert" }),
      });
      const data = (await res.json()) as {
        error?: string;
        emailSent?: boolean;
        emailRecipientCount?: number;
        smsSent?: boolean;
        smsConfigured?: boolean;
        smsError?: string;
      };
      if (!res.ok) throw new Error(data.error || "Test alert failed");
      const parts: string[] = [];
      if (data.emailSent) {
        parts.push(`Test email with snapshot sent to ${data.emailRecipientCount ?? 1} recipient(s)`);
      } else {
        parts.push("Test email could not be sent (check mail configuration or Sandy's email)");
      }
      if (data.smsConfigured) {
        parts.push(data.smsSent ? "Test SMS sent" : `Test SMS failed (${data.smsError || "error"})`);
      } else {
        parts.push("SMS skipped (no TEXTBELT_API_KEY configured — Textbelt disabled free US texts)");
      }
      setNotice(`${parts.join(". ")}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not send test alert.");
    } finally {
      setBusyId(null);
    }
  };

  const handleArmMotionTest = async (arm: boolean) => {
    if (busyId) return;
    setBusyId("arm-test");
    setNotice(null);
    try {
      const res = await fetch("/api/cameras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: arm ? "arm_motion_test" : "disarm_motion_test" }),
      });
      if (!res.ok) throw new Error("Failed to update walk-by test");
      await loadStatus();
      setNotice(
        arm
          ? "Walk-by test armed for 10 minutes! Walk or wave in front of Great Room or Anex Flood once to run the full AI + 12s clip + SMS + Email pipeline (auto-disarms after 1 trigger)."
          : "Walk-by test cancelled."
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not update walk-by test.");
    } finally {
      setBusyId(null);
    }
  };

  const handleSimulateMotion = async (cam: CameraInfo) => {
    if (busyId) return;
    setBusyId(`sim-${cam.id}`);
    setNotice(`Running full motion test on ${cam.name} (snapshot + 12s clip + AI vision)…`);
    try {
      const res = await fetch("/api/cameras", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "simulate_motion", cameraId: cam.id }),
      });
      const data = (await res.json()) as {
        error?: string;
        classification?: string;
        summary?: string;
        clipCaptured?: boolean;
        alertSent?: boolean;
        channels?: string[];
      };
      if (!res.ok) throw new Error(data.error || "Simulated motion test failed");
      const clipText = data.clipCaptured ? "12s clip saved" : "snapshot saved (clip unavailable)";
      const alertText = data.alertSent
        ? `Alert sent to Sandy (${(data.channels || []).join(" + ")})`
        : data.classification === "person" || data.classification === "vehicle"
          ? "No alert channel sent"
          : "No alert sent (not classified as person/vehicle)";
      setNotice(
        `${cam.name} test → ${data.classification}: ${data.summary} (${clipText}; ${alertText}).`
      );
      setFilter("all");
      await Promise.all([loadEvents("all"), loadStatus()]);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `Could not run motion test on ${cam.name}.`);
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (event: CameraEvent) => {
    if (busyId) return;
    setBusyId(`pin-${event.id}`);
    try {
      const res = await fetch(`/api/cameras/events/${event.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !event.pinned }),
      });
      if (!res.ok) throw new Error("Failed to update pin");
      await loadEvents(filter);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (event: CameraEvent) => {
    if (busyId || event.pinned) return;
    if (!window.confirm("Delete this saved camera event and its files?")) return;
    setBusyId(`del-${event.id}`);
    try {
      const res = await fetch(`/api/cameras/events/${event.id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to delete event");
      await Promise.all([loadEvents(filter), loadStatus()]);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fade-in">
      <Header
        title="Property Cameras"
        subtitle="Live views, wildlife archive, and vacant-house watch"
      />

      <div className="px-4 py-4 space-y-5">
        {notice && (
          <p className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs text-stone-700">
            {notice}
          </p>
        )}

        {/* Watch status banner */}
        {loading && !status ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 size={24} className="animate-spin text-green-700" />
          </div>
        ) : status ? (
          <section className="rounded-xl border border-stone-200 bg-white p-4 space-y-3">
            {!status.configured ? (
              <div className="flex items-start gap-3">
                <AlertTriangle size={18} className="text-amber-600 mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium text-stone-800">Ring is not configured yet</p>
                  <p className="text-xs text-stone-500 mt-0.5">
                    Add <code>RING_REFRESH_TOKEN</code> to Railway to connect the cabin cameras.
                  </p>
                </div>
              </div>
            ) : status.stayActive ? (
              <div className="flex items-start gap-3">
                <CheckCircle2 size={18} className="text-green-700 mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium text-stone-800">
                    Family stay in progress — motion recording &amp; alerts paused
                  </p>
                  <p className="text-xs text-stone-500 mt-0.5">
                    While a visit is on the calendar, the cameras won&apos;t archive clips or alert Sandy.
                  </p>
                </div>
              </div>
            ) : status.snoozedUntil ? (
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <BellOff size={18} className="text-amber-600 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-stone-800">Alerts snoozed</p>
                    <p className="text-xs text-stone-500 mt-0.5">
                      Paused until {formatSnoozeUntil(status.snoozedUntil)} ET.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSnoozeToggle(false)}
                  disabled={busyId === "snooze"}
                  className="rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100 disabled:opacity-50 flex-shrink-0"
                >
                  Resume Alerts
                </button>
              </div>
            ) : (
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <ShieldCheck size={18} className="text-green-800 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-stone-800">Vacant-house watch active</p>
                    <p className="text-xs text-stone-500 mt-0.5">
                      Unexpected people or arriving vehicles alert Sandy (SMS + email with snapshot). Wildlife is saved below.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSnoozeToggle(true)}
                  disabled={busyId === "snooze"}
                  className="rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50 flex-shrink-0"
                >
                  Snooze Today
                </button>
              </div>
            )}

            {status.lastError && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                Connection note: {status.lastError}
              </p>
            )}

            {status.testArmedUntil && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <strong>Walk-by test armed until {formatSnoozeUntil(status.testArmedUntil)} ET</strong> — walk in front of any camera once to trigger the full AI + 12s clip + SMS + Email alert, even during an active stay. Auto-disarms after 1 trigger.
              </div>
            )}

            {status.configured && status.cameras.length > 0 && (
              <div className="pt-2 border-t border-stone-100 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-stone-500">
                  Test alerts or arm a 1-shot physical walk-by test (even during a stay).
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleArmMotionTest(!status.testArmedUntil)}
                    disabled={busyId === "arm-test"}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 flex-shrink-0 ${
                      status.testArmedUntil
                        ? "border-amber-400 bg-amber-100 text-amber-900 hover:bg-amber-200"
                        : "border-green-300 bg-green-50 text-green-900 hover:bg-green-100"
                    }`}
                  >
                    {busyId === "arm-test" ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Zap size={12} />
                    )}
                    {status.testArmedUntil ? "Cancel Walk-By Test" : "Arm Physical Walk-By Test (10m)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendTestAlert()}
                    disabled={busyId === "test-alert"}
                    className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50 flex-shrink-0"
                  >
                    {busyId === "test-alert" ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Send size={12} />
                    )}
                    Send Test Alert
                  </button>
                </div>
              </div>
            )}
          </section>
        ) : null}

        {/* Live camera cards */}
        {status && status.cameras.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-base font-semibold text-stone-800 flex items-center gap-2">
                <Camera size={16} className="text-stone-500" />
                Live Cameras
              </h2>
              <span className="text-[11px] uppercase tracking-wider text-stone-400">
                {status.cameras.length} connected
              </span>
            </div>

            <div className="space-y-3">
              {status.cameras.map((cam) => {
                const isRefreshing = Boolean(refreshingCams[cam.id]);
                const blobUrl = blobUrls[cam.id];
                const imgSrc = blobUrl || `/api/cameras/${cam.id}/snapshot`;
                const meta = frameMeta[cam.id];
                const hasError = Boolean(imgErrors[cam.id]) && !blobUrl;
                return (
                  <article
                    key={cam.id}
                    className="overflow-hidden rounded-xl border border-stone-200 bg-white"
                  >
                    <div className="flex items-center justify-between px-3 py-2.5 border-b border-stone-100">
                      <div>
                        <h3 className="text-sm font-semibold text-stone-800">{cam.name}</h3>
                        <div className="flex flex-wrap gap-1.5 mt-0.5 text-[10px] uppercase tracking-wider text-stone-500">
                          <span>{cam.indoor ? "Indoor" : "Outdoor"}</span>
                          <span>·</span>
                          <span className="capitalize">{cam.powerMode}</span>
                          <span>·</span>
                          <span className={cam.isOffline ? "text-red-600" : "text-green-700"}>
                            {cam.isOffline ? "Offline" : "Online"}
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void refreshCamera(cam)}
                          disabled={isRefreshing}
                          className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-60"
                        >
                          <RefreshCw size={12} className={isRefreshing ? "animate-spin" : ""} />
                          {isRefreshing ? "Refreshing…" : "Refresh"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSimulateMotion(cam)}
                          disabled={busyId === `sim-${cam.id}`}
                          className="inline-flex items-center gap-1 rounded-md border border-green-200 bg-green-50 px-2.5 py-1.5 text-xs font-medium text-green-900 hover:bg-green-100 disabled:opacity-50"
                        >
                          {busyId === `sim-${cam.id}` ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Zap size={12} />
                          )}
                          Test Motion
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSaveSnapshot(cam)}
                          disabled={busyId === `save-${cam.id}`}
                          className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                        >
                          {busyId === `save-${cam.id}` ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <BookmarkPlus size={12} />
                          )}
                          Save
                        </button>
                      </div>
                    </div>
                    <div className="bg-stone-900 aspect-video relative">
                      {hasError ? (
                        <div className="w-full h-full flex items-center justify-center text-xs text-stone-300 px-4 text-center">
                          Snapshot unavailable — tap Refresh
                        </div>
                      ) : (
                        <img
                          src={imgSrc}
                          alt={`Live snapshot from ${cam.name}`}
                          className="w-full h-full object-cover"
                          loading="lazy"
                          onLoad={() => {
                            setImgErrors((prev) =>
                              prev[cam.id] ? { ...prev, [cam.id]: false } : prev
                            );
                            setFrameMeta((prev) =>
                              prev[cam.id]
                                ? prev
                                : {
                                    ...prev,
                                    [cam.id]: {
                                      capturedAt: new Date().toISOString(),
                                      source: "ring-latest",
                                    },
                                  }
                            );
                          }}
                          onError={() => {
                            setImgErrors((prev) => ({ ...prev, [cam.id]: true }));
                          }}
                        />
                      )}
                      {isRefreshing && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/25 pointer-events-none">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white">
                            <Loader2 size={12} className="animate-spin" />
                            Capturing live frame…
                          </span>
                        </div>
                      )}
                      {meta && (
                        <span className="absolute bottom-2 right-2 rounded bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white/95 pointer-events-none">
                          {meta.source === "webrtc-live" ? "Live stream" : "Captured"} ·{" "}
                          {formatFrameTime(meta.capturedAt)} ET
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Archive tabs */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-stone-800 flex items-center gap-2">
              <Trees size={16} className="text-green-700" />
              Archive
            </h2>
            <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-xs">
              {(
                [
                  { id: "wildlife", label: `Wildlife (${status?.counts.wildlife ?? 0})` },
                  { id: "activity", label: `Activity (${status?.counts.activity ?? 0})` },
                  { id: "all", label: "All" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1.5 font-medium transition-colors ${
                    filter === tab.id
                      ? "bg-stone-800 text-white"
                      : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {eventsLoading ? (
            <div className="flex justify-center py-10">
              <Loader2 size={22} className="animate-spin text-green-700" />
            </div>
          ) : events.length === 0 ? (
            <div className="rounded-xl border border-dashed border-stone-300 bg-white p-8 text-center text-xs text-stone-500">
              {filter === "wildlife"
                ? "No wildlife sightings recorded yet. When animals cross the outdoor cameras while the house is vacant, they will appear here."
                : filter === "activity"
                  ? "No unscheduled person or vehicle events recorded."
                  : "No saved camera captures yet."}
            </div>
          ) : (
            <div className="space-y-3">
              {events.map((ev) => {
                const clipOpen = openClipId === ev.id;
                const badgeClass =
                  ev.classification === "wildlife"
                    ? "bg-green-100 text-green-800 border-green-200"
                    : ev.classification === "person" || ev.classification === "vehicle"
                      ? "bg-amber-100 text-amber-900 border-amber-200"
                      : "bg-stone-100 text-stone-700 border-stone-200";
                return (
                  <article
                    key={ev.id}
                    className="overflow-hidden rounded-xl border border-stone-200 bg-white"
                  >
                    <div className="bg-stone-900 aspect-video">
                      {clipOpen && ev.clipPath ? (
                        <video
                          controls
                          playsInline
                          preload="metadata"
                          src={`/api/cameras/events/${ev.id}/media?kind=clip`}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <img
                          src={`/api/cameras/events/${ev.id}/media?kind=snapshot`}
                          alt={ev.summary}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      )}
                    </div>
                    <div className="p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badgeClass}`}
                          >
                            {ev.species || ev.classification}
                          </span>
                          <span className="text-xs font-medium text-stone-700">
                            {ev.cameraName}
                          </span>
                          {ev.alertSent && (
                            <span className="rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-[10px] font-medium text-red-700">
                              Sandy alerted{ev.alertChannels ? ` (${ev.alertChannels})` : ""}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-stone-400">
                          {formatEventTime(ev.createdAt)}
                        </span>
                      </div>

                      <p className="text-xs leading-5 text-stone-600">{ev.summary}</p>

                      <div className="flex items-center gap-2 pt-1">
                        {ev.clipPath && (
                          <button
                            type="button"
                            onClick={() => setOpenClipId(clipOpen ? null : ev.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
                          >
                            <Film size={12} />
                            {clipOpen ? "Show Photo" : "Watch 12s Clip"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleTogglePin(ev)}
                          disabled={busyId === `pin-${ev.id}`}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                            ev.pinned
                              ? "border-amber-300 bg-amber-50 text-amber-800"
                              : "border-stone-200 text-stone-600 hover:bg-stone-50"
                          }`}
                        >
                          <Pin size={12} />
                          {ev.pinned ? "Pinned" : "Pin"}
                        </button>
                        {!ev.pinned && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(ev)}
                            disabled={busyId === `del-${ev.id}`}
                            className="ml-auto inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs text-stone-500 hover:text-red-700 hover:border-red-200"
                          >
                            <Trash2 size={12} />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
