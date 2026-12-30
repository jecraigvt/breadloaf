"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, BellOff, Camera, CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";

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
  stayActive: boolean;
  snoozedUntil: string | null;
  cameras: CameraInfo[];
  counts: { wildlife: number; activity: number };
}

export function HomeCamerasSection() {
  const [status, setStatus] = useState<CamerasStatus | null>(null);
  const [nonce, setNonce] = useState<number>(0);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const pendingRef = useRef<Set<string>>(new Set());
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const finishCameraRefresh = (cameraId: string) => {
    if (pendingRef.current.size === 0) return;
    pendingRef.current.delete(cameraId);
    if (pendingRef.current.size === 0) {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      setRefreshing(false);
    }
  };

  const handleRefreshViews = () => {
    if (!status || refreshing) return;
    pendingRef.current = new Set(status.cameras.map((c) => c.id));
    setRefreshing(true);
    setNonce(Date.now());
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      pendingRef.current.clear();
      setRefreshing(false);
      timeoutRef.current = null;
    }, 12_000);
  };

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/cameras", { cache: "no-store" });
      if (!res.ok) return;
      setStatus((await res.json()) as CamerasStatus);
    } catch {
      // Leave homepage calm if camera status is unreachable
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  if (!loaded || !status || !status.configured) return null;

  return (
    <section aria-labelledby="home-cameras-title">
      <div className="section-head fg-section-head">
        <h2 id="home-cameras-title" className="lt">
          On the <em>cameras</em>
        </h2>
        <Link href="/cameras" className="rt">
          All cameras &amp; archive <ArrowRight size={15} aria-hidden="true" />
        </Link>
      </div>

      <div
        style={{
          border: "1px solid var(--rule)",
          borderLeft: "3px solid var(--pine)",
          background: "var(--paper-2)",
          borderRadius: 3,
          padding: "14px 16px",
          marginBottom: 16,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px 16px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          {status.stayActive ? (
            <CheckCircle2 size={17} style={{ color: "var(--pine)", flexShrink: 0 }} aria-hidden="true" />
          ) : status.snoozedUntil ? (
            <BellOff size={17} style={{ color: "var(--ember)", flexShrink: 0 }} aria-hidden="true" />
          ) : (
            <ShieldCheck size={17} style={{ color: "var(--pine)", flexShrink: 0 }} aria-hidden="true" />
          )}
          <span style={{ fontSize: 13, lineHeight: 1.45, color: "var(--ink)" }}>
            {status.stayActive
              ? "Family stay on calendar — automatic motion recording & Sandy alerts paused"
              : status.snoozedUntil
                ? "Vacant-house alerts snoozed"
                : "Vacant-house watch active — alerting Sandy on unexpected entry · archiving wildlife"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <Link
            href="/cameras"
            style={{
              fontFamily: "var(--mono)",
              fontSize: 10,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--pine)",
              textDecoration: "underline",
              textUnderlineOffset: 3,
            }}
          >
            Wildlife ({status.counts.wildlife}) · Activity ({status.counts.activity}) →
          </Link>
          {status.cameras.length > 0 && (
            <button
              type="button"
              onClick={handleRefreshViews}
              disabled={refreshing}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 10px",
                borderRadius: 4,
                border: "1px solid var(--rule-strong)",
                background: "var(--card)",
                color: "var(--ink)",
                fontSize: 12,
                fontWeight: 500,
                opacity: refreshing ? 0.65 : 1,
              }}
            >
              <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
              {refreshing ? "Refreshing…" : "Refresh views"}
            </button>
          )}
        </div>
      </div>

      {status.cameras.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {status.cameras.map((cam) => {
            const imgSrc = nonce
              ? `/api/cameras/${cam.id}/snapshot?refresh=1&t=${nonce}`
              : `/api/cameras/${cam.id}/snapshot`;
            return (
              <Link
                key={cam.id}
                href="/cameras"
                className="block overflow-hidden"
                style={{
                  background: "var(--card)",
                  border: "1px solid var(--rule)",
                  borderRadius: 3,
                }}
              >
                <div className="aspect-video bg-stone-900 relative overflow-hidden">
                  <img
                    src={imgSrc}
                    alt={`Live snapshot from ${cam.name}`}
                    className="w-full h-full object-cover"
                    loading="lazy"
                    onLoad={() => finishCameraRefresh(cam.id)}
                    onError={() => finishCameraRefresh(cam.id)}
                  />
                </div>
                <div
                  style={{
                    padding: "11px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontFamily: "var(--serif)",
                        fontSize: 22,
                        lineHeight: 1.15,
                        color: "var(--ink)",
                      }}
                    >
                      {cam.name}
                    </div>
                  </div>
                  <div
                    style={{
                      fontFamily: "var(--mono)",
                      fontSize: 9,
                      letterSpacing: "0.08em",
                      textTransform: "uppercase",
                      color: cam.isOffline ? "#8a2f25" : "var(--muted)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {cam.indoor ? "Indoor" : "Outdoor"} · {cam.powerMode} ·{" "}
                    <span style={{ color: cam.isOffline ? "#8a2f25" : "var(--pine)" }}>
                      {cam.isOffline ? "Offline" : "Online"}
                    </span>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <div
          style={{
            padding: "16px",
            border: "1px solid var(--rule)",
            background: "var(--card)",
            borderRadius: 3,
            display: "flex",
            alignItems: "center",
            gap: 10,
            fontSize: 13,
            color: "var(--muted)",
          }}
        >
          <Camera size={16} aria-hidden="true" />
          <span>{status.lastError || "Connecting to Ring cameras…"}</span>
        </div>
      )}
    </section>
  );
}
