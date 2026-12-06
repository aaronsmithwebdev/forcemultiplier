"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Layers3 } from "lucide-react";
import type { OAuthProvider } from "@/lib/auth";
import { api, Button, Notice } from "./common";

const PROVIDER_LABELS: Record<OAuthProvider, string> = {
  google: "Continue with Google",
  azure: "Continue with Microsoft",
};

function ProviderLogo({ provider }: { provider: OAuthProvider }) {
  if (provider === "google") {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 18 18"
        aria-hidden="true"
        className="sso-logo"
      >
        <path
          fill="#4285F4"
          d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z"
        />
        <path
          fill="#34A853"
          d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z"
        />
        <path
          fill="#FBBC05"
          d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z"
        />
        <path
          fill="#EA4335"
          d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"
        />
      </svg>
    );
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 21 21"
      aria-hidden="true"
      className="sso-logo"
    >
      <rect x="1" y="1" width="9" height="9" fill="#F25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
      <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}

export function LoginForm({
  initialError,
  configDisabled = false,
  ssoProviders = [],
}: {
  initialError: string;
  configDisabled?: boolean;
  ssoProviders?: OAuthProvider[];
}) {
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const [ssoBusy, setSsoBusy] = useState<OAuthProvider | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = await api("auth/login", "POST", data);
      window.location.assign(result.redirectTo || "/audiences");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function startSso(provider: OAuthProvider) {
    setSsoBusy(provider);
    setError("");
    try {
      const result = await api("auth/oauth", "POST", { provider });
      window.location.assign(result.url);
    } catch (e) {
      setError((e as Error).message);
      setSsoBusy(null);
    }
  }

  const anyBusy = busy || ssoBusy !== null;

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
          <h1>Sign in</h1>
          <Notice message={error} />
          <form onSubmit={submit}>
            <label>
              Email address
              <input
                name="email"
                type="email"
                placeholder="you@yourcompany.com"
                required
                disabled={anyBusy || configDisabled}
                autoComplete="username"
              />
            </label>
            <label>
              <span className="label-row">
                <span>Password</span>
                <Link href="/forgot-password" className="auth-inline-link">
                  Forgot password?
                </Link>
              </span>
              <input
                name="password"
                type="password"
                required
                maxLength={128}
                disabled={anyBusy || configDisabled}
                autoComplete="current-password"
              />
            </label>
            <Button
              type="submit"
              busy={busy}
              disabled={anyBusy || configDisabled}
            >
              Sign in
              <ArrowRight size={17} />
            </Button>
          </form>
          {ssoProviders.length > 0 && (
            <>
              <div className="auth-divider" role="separator">
                <span>or</span>
              </div>
              <div className="sso-buttons">
                {ssoProviders.map((provider) => (
                  <Button
                    key={provider}
                    type="button"
                    variant="ghost"
                    className="sso-button"
                    busy={ssoBusy === provider}
                    disabled={anyBusy || configDisabled}
                    onClick={() => void startSso(provider)}
                  >
                    <ProviderLogo provider={provider} />
                    <span>{PROVIDER_LABELS[provider]}</span>
                  </Button>
                ))}
              </div>
            </>
          )}
          <p className="auth-footnote">
            Invite-only workspace. Ask an admin if you need an account.
          </p>
        </div>
      </section>
    </main>
  );
}
