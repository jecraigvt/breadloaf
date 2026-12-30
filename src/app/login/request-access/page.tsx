"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2 } from "lucide-react";
import "../sign-in.css";

export default function RequestFamilyAccess() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const confirmationRef = useRef<HTMLHeadingElement>(null);

  async function request(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/access-request", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), email: email.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "We couldn’t save your request. Please try again.");
      setMessage(data.message || "Your request has been saved for the family caretaker.");
      requestAnimationFrame(() => confirmationRef.current?.focus());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "We couldn’t save your request. Please try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="family-sign-in" aria-labelledby="access-title">
    <Link className="family-sign-in-brand" href="/">Breadloaf <em>Hill.</em></Link>
    <p className="eyebrow">Family sign-in help</p>
    <h1 id="access-title">Let’s get you <em>in.</em></h1>
    {message ? <div className="family-sign-in-sent">
      <h2 ref={confirmationRef} tabIndex={-1}>Your request is saved</h2>
      <p role="status">{message}</p>
      <p>The family caretaker can check your name and email address. Approval may take a little time.</p>
      <p>After the caretaker confirms your access, return to sign in and request an email link using <strong className="family-sign-in-inline-address">{email.trim()}</strong>.</p>
      <Link href="/login" className="btn-ember">Back to sign in <ArrowLeft size={18} aria-hidden="true" /></Link>
    </div> : <>
      <p className="family-sign-in-lede">No sign-in email, a changed address, or trouble with an old PIN? Ask the family caretaker to check your access.</p>
      <p>Enter your name and the email you want to use. The caretaker will review your request before you can sign in with it.</p>
      <form onSubmit={request} aria-busy={busy}>
        <label htmlFor="access-name">Your full name</label>
        <input id="access-name" name="name" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required disabled={busy} />
        <label htmlFor="access-email">Email you want to use</label>
        <input id="access-email" name="email" type="email" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required disabled={busy} aria-describedby="access-email-help" />
        <p id="access-email-help" className="family-sign-in-small">Use your own email address, rather than another family member’s sign-in link.</p>
        <button type="submit" className="btn-ember" disabled={busy || !name.trim() || !email.trim()}>
          {busy && <Loader2 size={18} className="animate-spin" aria-hidden="true" />}
          {busy ? "Saving your request…" : "Ask for sign-in help"}
        </button>
      </form>
      <p className="family-sign-in-note">If you don’t use email, ask a family member to help you contact the family caretaker.</p>
      <Link href="/login" className="family-sign-in-help">Already have access? Send yourself a sign-in link.</Link>
    </>}
    {error && <p className="family-sign-in-error" role="alert">{error}</p>}
    <div className="family-sign-in-public"><Link href="/emergency">Emergency contacts</Link><Link href="/guide">Local guide</Link><Link href="/weather">Weather</Link></div>
  </section>;
}
