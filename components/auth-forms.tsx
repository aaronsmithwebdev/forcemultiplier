"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, ArrowRight, Layers3 } from "lucide-react";
import { api, Button, Notice } from "./common";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("auth/forgot-password", "POST", { email });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <section className="login-form">
        <div className="form-width">
          <div className="brand">
            <span className="brand-symbol">
              <Layers3 size={23} />
            </span>
            ForceMultiplier
          </div>
          <h1>Reset password</h1>
          <p className="auth-subtitle">
            Enter your workspace email address and we will send you a password
            reset link.
          </p>
          <Notice message={error} />
          <Notice
            message={
              sent
                ? "If an active workspace account exists for that email, a password reset link has been sent."
                : ""
            }
            success
          />
          <form onSubmit={submit}>
            <label>
              Email address
              <input
                name="email"
                type="email"
                placeholder="you@yourcompany.com"
                required
                disabled={busy}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setSent(false);
                }}
                autoComplete="username"
              />
            </label>
            <Button type="submit" busy={busy}>
              Send reset link
              <ArrowRight size={17} />
            </Button>
          </form>
          <p className="auth-footnote">
            <Link href="/login" className="auth-inline-link">
              <ArrowLeft size={13} /> Back to sign in
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}

export function ResetPasswordForm({
  email,
  initialName,
  mode,
  hasSession,
}: {
  email: string;
  initialName: string;
  mode: "invite" | "recovery";
  hasSession: boolean;
}) {
  const [name, setName] = useState(initialName);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isInvite = mode === "invite";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password.length < 10) {
      setError("Password must be at least 10 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const result = await api("auth/reset-password", "POST", {
        password,
        ...(isInvite || name.trim() ? { name: name.trim() } : {}),
      });
      window.location.assign(result.redirectTo || "/audiences");
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <section className="login-form">
        <div className="form-width">
          <div className="brand">
            <span className="brand-symbol">
              <Layers3 size={23} />
            </span>
            ForceMultiplier
          </div>
          <h1>{isInvite ? "Set up your account" : "Choose a new password"}</h1>
          {!hasSession ? (
            <>
              <Notice message="This invitation or reset link has expired or is invalid. Request a new password reset or ask a workspace admin for a fresh invite." />
              <p className="auth-footnote">
                <Link href="/forgot-password" className="auth-inline-link">
                  Request a new reset link
                </Link>{" "}
                ·{" "}
                <Link href="/login" className="auth-inline-link">
                  Back to sign in
                </Link>
              </p>
            </>
          ) : (
            <>
              <p className="auth-subtitle">
                Signing in as <strong>{email}</strong>.
              </p>
              <Notice message={error} />
              <form onSubmit={submit}>
                {isInvite && (
                  <label>
                    Full name
                    <input
                      name="name"
                      type="text"
                      maxLength={120}
                      placeholder="Your name"
                      disabled={busy}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      autoComplete="name"
                    />
                  </label>
                )}
                <label>
                  New password
                  <input
                    name="password"
                    type="password"
                    required
                    minLength={10}
                    maxLength={128}
                    disabled={busy}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="new-password"
                  />
                  <small>Use at least 10 characters.</small>
                </label>
                <label>
                  Confirm password
                  <input
                    name="confirm"
                    type="password"
                    required
                    minLength={10}
                    maxLength={128}
                    disabled={busy}
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    autoComplete="new-password"
                  />
                </label>
                <Button type="submit" busy={busy}>
                  {isInvite ? "Save password and continue" : "Update password"}
                  <ArrowRight size={17} />
                </Button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
