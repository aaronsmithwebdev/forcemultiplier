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
                    busy={ssoBusy === provider}
                    disabled={anyBusy || configDisabled}
                    onClick={() => void startSso(provider)}
                  >
                    <span>{PROVIDER_LABELS[provider]}</span>
                    <ArrowRight size={16} />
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
