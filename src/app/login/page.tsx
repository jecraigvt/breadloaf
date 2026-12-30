"use client";

import { useEffect, useRef, useState, Suspense, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2, Mail, ArrowRight } from "lucide-react";
import "./sign-in.css";
import { safeSignInDestination } from "@/lib/sign-in-destination";

type AccessStatus = {
  authenticated: boolean;
  emailEnabled: boolean;
  emailConfigured: boolean;
  pinAvailable: boolean;
};

export default function LoginPage() {
  return <Suspense fallback={<p className="family-sign-in" role="status">Loading sign-in…</p>}><SignIn /></Suspense>;
}

function SignIn() {
  const search = useSearchParams();
  const destination = safeSignInDestination(search.get("from"));
  const [status, setStatus] = useState<AccessStatus | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [statusError, setStatusError] = useState("");
  const [email, setEmail] = useState("");
  const [sentEmail, setSentEmail] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [cooldownEmail, setCooldownEmail] = useState("");
  const [error, setError] = useState("");
  const emailRef = useRef<HTMLInputElement>(null);
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  const normalizedEmail = email.trim().toLowerCase();
  const activeResendSeconds = normalizedEmail === cooldownEmail ? resendSeconds : 0;

  useEffect(() => {
    const controller = new AbortController();
    setStatusError("");
    fetch("/api/auth", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        // A signed-out device receives 401 together with the sign-in options.
        if (!response.ok && response.status !== 401) throw new Error("Sign-in options unavailable");
        const data: AccessStatus = await response.json();
        if (typeof data.authenticated !== "boolean" || typeof data.emailEnabled !== "boolean" ||
            typeof data.emailConfigured !== "boolean" || typeof data.pinAvailable !== "boolean") {
          throw new Error("Sign-in options unavailable");
        }
        if (controller.signal.aborted) return;
        if (data.authenticated) window.location.assign(destination);
        else setStatus(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatusError("We couldn’t load sign-in. Check your connection, then try again.");
      });
    return () => controller.abort();
  }, [destination, statusAttempt]);

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = setTimeout(() => setResendSeconds((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendSeconds]);

  useEffect(() => {
    if (sent) sentHeadingRef.current?.focus();
  }, [sent]);

  async function sendLink(event?: FormEvent) {
    event?.preventDefault();
    if (busy || activeResendSeconds > 0) return;
    const requestedEmail = email.trim();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/link", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: requestedEmail, from: destination }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 429) {
          const retryAfter = Number(response.headers.get("Retry-After"));
          setCooldownEmail(requestedEmail.toLowerCase());
          setResendSeconds(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : 60);
        }
        throw new Error(data.error || "We couldn’t request your sign-in email. Please try again.");
      }
      setResent(sent);
      setSentEmail(requestedEmail);
      setSent(true);
      setCooldownEmail(requestedEmail.toLowerCase());
      setResendSeconds(30);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "We couldn’t request your sign-in email. Please try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  function updateEmail(value: string) {
    if (value.trim().toLowerCase() !== normalizedEmail) setError("");
    setEmail(value);
  }

  function changeEmail() {
    setSent(false);
    setResent(false);
    setError("");
    requestAnimationFrame(() => emailRef.current?.focus());
  }

  async function usePin(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Sign-in failed. Please try again.");
      // Browser storage settings must not block a successful sign-in.
      try { localStorage.setItem("breadloaf-username", data.family); } catch { /* Attribution is optional. */ }
      window.location.assign(destination);
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : "Sign-in failed. Please try again shortly.");
      setBusy(false);
    }
  }

  return <section className="family-sign-in" aria-labelledby="sign-in-title">
    <Link href="/" className="family-sign-in-brand">Breadloaf <em>Hill.</em></Link>
    <p className="eyebrow">The family field guide</p>
    <h1 id="sign-in-title">Sign <em>in.</em></h1>

    {sent ? <div className="family-sign-in-sent">
      <Mail aria-hidden="true" size={28} />
      <h2 ref={sentHeadingRef} tabIndex={-1}>Now check your email</h2>
      <p role="status">{resent ? "Another link was requested. " : ""}If your email is on the approved family list, a sign-in link is on its way to:</p>
      <p className="family-sign-in-address">{sentEmail}</p>
      <ol className="family-sign-in-steps" start={2}>
        <li><strong>Open the newest email from Breadloaf Hill.</strong><span>The subject is “Your Breadloaf Hill sign-in link.” Open it on the phone or computer you want to use.</span></li>
        <li><strong>Open the link, then tap “Sign in on this device.”</strong><span>That last button finishes signing you in.</span></li>
      </ol>
      <p className="family-sign-in-note">Each link works once and lasts 20 minutes. Use your own sign-in email; please don’t forward it.</p>
      <div className="family-sign-in-troubleshoot">
        <h3>No email yet?</h3>
        <p>Give it a minute, then check Spam, Junk, and Promotions. Check the email address above for a typo.</p>
        <div className="family-sign-in-actions">
          <button type="button" className="btn-quiet" onClick={() => void sendLink()} disabled={busy || activeResendSeconds > 0}>
            {busy ? "Requesting…" : activeResendSeconds > 0 ? `Send another link in ${activeResendSeconds}s` : "Send another sign-in link"}
          </button>
          <button type="button" className="family-sign-in-text-button" onClick={changeEmail} disabled={busy}>Change email address</button>
        </div>
        <p>If you used the family PIN and never added your email, the caretaker needs to add it before sign-in emails can arrive.</p>
        <Link href="/login/request-access" className="btn-ember">Request family access</Link>
      </div>
    </div> : <>
      <p className="family-sign-in-lede">{status?.emailEnabled === false && status.pinAvailable
        ? "Enter the family PIN below to open the site."
        : "Use your own email address to open the family site. No password needed."}</p>

      {status?.emailEnabled && <>
        <div className="family-sign-in-returning">
          <strong>Used the old family PIN?</strong>
          <p>Email links are now the usual way in. If your email hasn’t been added to the family sign-in list, ask to have it added—even if you’ve used the site before.</p>
          <Link href="/login/request-access" className="btn-quiet">Request family access</Link>
        </div>
        <ol className="family-sign-in-steps" aria-label="How to sign in">
          <li><strong>Enter your own email address.</strong>
            <form onSubmit={sendLink} aria-busy={busy}>
              <label htmlFor="family-email">Your email address</label>
              <input ref={emailRef} id="family-email" name="email" type="email" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(event) => updateEmail(event.target.value)} required maxLength={254} disabled={busy} aria-describedby="family-email-help" />
              <button type="submit" className="btn-ember" disabled={busy || !email.trim() || !status.emailConfigured || activeResendSeconds > 0}>
                {busy ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Mail size={18} aria-hidden="true" />}
                {busy ? "Requesting your email…" : activeResendSeconds > 0 ? `Try again in ${activeResendSeconds}s` : "Send sign-in link"}
              </button>
              <p id="family-email-help" className="family-sign-in-small">{status.emailConfigured
                ? "Use the email you have in the family directory."
                : "Email sign-in is temporarily unavailable. Use Request family access below so the family caretaker can help."}</p>
            </form>
          </li>
          <li><strong>Open your newest sign-in email.</strong><span>Use the phone or computer you want to sign in on.</span></li>
          <li><strong>Tap “Sign in on this device.”</strong><span>We’ll remember this device for your next visit.</span></li>
        </ol>
      </>}

      {status?.pinAvailable && <details open={!status.emailEnabled}>
        <summary>{status.emailEnabled ? "Have a family PIN?" : "Use the family PIN"}</summary>
        <form onSubmit={usePin} aria-busy={busy}>
          <label htmlFor="family-pin">Family PIN</label>
          <input id="family-pin" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(event) => setPin(event.target.value)} required maxLength={32} disabled={busy} />
          <button className="btn-ember" disabled={busy || !pin}>Open Breadloaf Hill <ArrowRight size={17} aria-hidden="true" /></button>
        </form>
      </details>}

      {!status && !statusError && <p role="status">Loading sign-in options…</p>}
      {statusError && <div className="family-sign-in-error" role="alert"><p>{statusError}</p><button type="button" className="btn-quiet" onClick={() => setStatusAttempt((attempt) => attempt + 1)}>Try loading sign-in again</button></div>}
      {status && !status.emailEnabled && !status.pinAvailable && <p className="family-sign-in-error" role="alert">Sign-in is temporarily unavailable. Please use Request family access below to contact the family caretaker.</p>}
    </>}

    {error && <p className="family-sign-in-error" role="alert">{error}</p>}
    {!sent && <div className="family-sign-in-help-block">
      <h2>Need your email added?</h2>
      <p>Longtime family members who used a shared PIN may still need their own email added. A changed email address or a missing sign-in email can be checked here too.</p>
      <Link className="btn-quiet" href="/login/request-access">Request family access</Link>
      <p className="family-sign-in-note">Don’t use email? Ask a family member to help you contact the family caretaker.</p>
    </div>}
    <div className="family-sign-in-public"><Link href="/emergency">Emergency contacts</Link><Link href="/guide">Local guide</Link><Link href="/weather">Weather</Link></div>
  </section>;
}
