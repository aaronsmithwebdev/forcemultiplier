"use client";
import { useEffect, useState } from "react";
import { KeyRound, ShieldCheck, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { api, Button, Heading, Loading, Notice } from "./common";

type Account = {
  id: string;
  workspaceUserId: string;
  email: string;
  name: string;
  role: "admin" | "member";
  providers: string[];
};

function providerLabel(provider: string) {
  if (provider === "google") return "Google";
  if (provider === "azure") return "Microsoft";
  if (provider === "email") return "Email & password";
  return provider;
}

export function AccountSettings() {
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>(null);
  const [name, setName] = useState("");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileMessage, setProfileMessage] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [resetEmailBusy, setResetEmailBusy] = useState(false);

  useEffect(() => {
    api("account")
      .then((value: Account) => {
        setAccount(value);
        setName(value.name);
      })
      .catch((cause) => setProfileError(cause.message));
  }, []);

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProfileBusy(true);
    setProfileError("");
    setProfileMessage("");
    try {
      const updated: Account = await api("account", "PATCH", { name });
      setAccount(updated);
      setName(updated.name);
      setProfileMessage("Profile updated.");
      router.refresh();
    } catch (cause) {
      setProfileError((cause as Error).message);
    } finally {
      setProfileBusy(false);
    }
  }

  async function savePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError("");
    setPasswordMessage("");
    if (newPassword.length < 10) {
      setPasswordError("New password must be at least 10 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New passwords do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      await api("account/password", "POST", { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordMessage("Password updated.");
    } catch (cause) {
      setPasswordError((cause as Error).message);
    } finally {
      setPasswordBusy(false);
    }
  }

  async function sendPasswordSetupEmail() {
    if (!account) return;
    setResetEmailBusy(true);
    setPasswordError("");
    setPasswordMessage("");
    try {
      await api("auth/forgot-password", "POST", { email: account.email });
      setPasswordMessage(
        `Sent a password setup/reset link to ${account.email}.`,
      );
    } catch (cause) {
      setPasswordError((cause as Error).message);
    } finally {
      setResetEmailBusy(false);
    }
  }

  return (
    <>
      <Heading title="Account" />
      <Notice message={profileError} />
      <Notice message={profileMessage} success />
      {!account ? (
        <Loading />
      ) : (
        <>
          <section className="card settings-card">
            <div className="section-toolbar">
              <div>
                <h2>Profile</h2>
                <p>Your identity and workspace permissions.</p>
              </div>
              <span className="row-icon">
                <UserRound size={18} />
              </span>
            </div>
            <form onSubmit={saveProfile}>
              <div className="settings-fields">
                <label>
                  Full name
                  <input
                    maxLength={120}
                    placeholder="Your name"
                    disabled={profileBusy}
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setProfileMessage("");
                    }}
                  />
                </label>
                <div className="connected-details">
                  <p>
                    <strong>Email:</strong> {account.email}
                  </p>
                  <p>
                    <strong>Role:</strong>{" "}
                    <span
                      className={`badge ${account.role === "admin" ? "green" : ""}`}
                    >
                      {account.role}
                    </span>
                  </p>
                  <p>
                    <strong>Sign-in methods:</strong>{" "}
                    {account.providers.length
                      ? account.providers.map(providerLabel).join(", ")
                      : "Email & password"}
                  </p>
                </div>
              </div>
              <div className="settings-actions">
                <small>
                  Contact a workspace admin to change your role or email
                  address.
                </small>
                <Button type="submit" busy={profileBusy}>
                  Save profile
                </Button>
              </div>
            </form>
          </section>

          <section className="card settings-card user-section-gap">
            <div className="section-toolbar">
              <div>
                <h2>Password</h2>
                <p>
                  Update your password or email yourself a password setup link
                  if you signed in with SSO.
                </p>
              </div>
              <span className="row-icon">
                <KeyRound size={18} />
              </span>
            </div>
            <Notice message={passwordError} />
            <Notice message={passwordMessage} success />
            <form onSubmit={savePassword}>
              <div className="settings-fields">
                <label>
                  Current password
                  <input
                    type="password"
                    required
                    maxLength={128}
                    disabled={passwordBusy}
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    autoComplete="current-password"
                  />
                </label>
                <label>
                  New password
                  <input
                    type="password"
                    required
                    minLength={10}
                    maxLength={128}
                    disabled={passwordBusy}
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    autoComplete="new-password"
                  />
                  <small>Use at least 10 characters.</small>
                </label>
                <label>
                  Confirm new password
                  <input
                    type="password"
                    required
                    minLength={10}
                    maxLength={128}
                    disabled={passwordBusy}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    autoComplete="new-password"
                  />
                </label>
              </div>
              <div className="settings-actions">
                <Button
                  type="button"
                  variant="ghost"
                  busy={resetEmailBusy}
                  onClick={() => void sendPasswordSetupEmail()}
                >
                  Email password setup link
                </Button>
                <Button type="submit" busy={passwordBusy}>
                  Change password
                </Button>
              </div>
            </form>
          </section>

          <div className="settings-note">
            <ShieldCheck size={18} />
            <p>
              <strong>Role permissions:</strong>{" "}
              {account.role === "admin"
                ? "Admins manage users, provider connections, and workspace settings in addition to audiences, templates, campaigns, and contacts."
                : "Members manage audiences, templates, footers, campaigns, preferences, and suppressions. Connections, Settings, and Users are admin-only."}
            </p>
          </div>
        </>
      )}
    </>
  );
}
