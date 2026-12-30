"use client";

import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { ArrowRight, Loader2 } from "lucide-react";
import "../sign-in.css";
import { safeSignInDestination } from "@/lib/sign-in-destination";

export default function ConfirmSignIn() {
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const readLink = useRef(false);

  useEffect(() => {
    if (readLink.current) return;
    readLink.current = true;
    const secret = new URLSearchParams(window.location.hash.slice(1)).get("token") || new URLSearchParams(window.location.search).get("token") || "";
    setToken(secret);
    window.history.replaceState(null, "", "/login/confirm");
    if (!secret) setError("This page needs the link from your sign-in email. Open your newest Breadloaf Hill email, or request a new link below.");
    setReady(true);
  }, []);

  async function signIn() {
    if (busy || !token) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/link/redeem", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 400) setToken("");
        throw new Error(data.error || "We couldn’t finish signing you in. Please try again.");
      }
      // Successful one-use redemption must still navigate when browser storage is blocked.
      try { localStorage.setItem("breadloaf-username", data.displayName); } catch { /* Attribution is optional. */ }
      window.location.assign(safeSignInDestination(data.destination));
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : "We couldn’t finish signing you in. Please request a new link.");
      setBusy(false);
    }
  }

  return <section className="family-sign-in" aria-labelledby="confirm-title">
    <Link className="family-sign-in-brand" href="/">Breadloaf <em>Hill.</em></Link>
    <p className="eyebrow">Step 3 · Finish signing in</p>
    <h1 id="confirm-title">One last <em>step.</em></h1>
    <p className="family-sign-in-lede">Tap the button below to open the family site on this phone or computer.</p>
    {!ready && <p role="status">Checking your sign-in link…</p>}
    {ready && token && <>
      <button type="button" className="btn-ember" onClick={() => void signIn()} disabled={busy} aria-busy={busy}>
        {busy ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <ArrowRight size={18} aria-hidden="true" />}
        {busy ? "Opening Breadloaf Hill…" : "Sign in on this device"}
      </button>
      <p className="family-sign-in-note">We’ll remember this device for your next visit. On another phone or computer, request a new sign-in link there.</p>
    </>}
    {error && <p role="alert" className="family-sign-in-error">{error}</p>}
    {ready && !token && <Link href="/login" className="btn-ember">Send a new sign-in email <ArrowRight size={18} aria-hidden="true" /></Link>}
    <div className="family-sign-in-troubleshoot">
      <h2>Link not working?</h2>
      <p>Use the newest email from Breadloaf Hill. Each link works once and expires after 20 minutes.</p>
      {token && <Link href="/login" className="family-sign-in-help">Send a new sign-in email</Link>}
      <Link href="/login/request-access" className="family-sign-in-help">Still having trouble? Ask for sign-in help.</Link>
    </div>
  </section>;
}
