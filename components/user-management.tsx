"use client";
import { useCallback, useEffect, useState } from "react";
import {
  Mail,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  UsersRound,
} from "lucide-react";
import { useDate } from "./time-zone";
import { api, Button, Copy, Heading, Loading, Notice } from "./common";

type WorkspaceUserRow = {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member";
  status: "invited" | "active" | "disabled";
  invitedBy: string | null;
  invitedAt: string | null;
  lastSignInAt: string | null;
  disabledAt: string | null;
  createdAt: string;
};

type UsersState = {
  currentUserId: string;
  adminConfigured: boolean;
  ssoProviders: string[];
  authCallbackUrl: string;
  users: WorkspaceUserRow[];
};

export function UserManagement() {
  const date = useDate();
  const [state, setState] = useState<UsersState | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [actionLink, setActionLink] = useState<{
    email: string;
    url: string;
    label: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const data: UsersState = await api("users");
      setState(data);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInviteBusy(true);
    setError("");
    setMessage("");
    setActionLink(null);
    try {
      const result = await api("users/invite", "POST", { email, name, role });
      setEmail("");
      setName("");
      setRole("member");
      setMessage(result.deliveryNote || `Invited ${result.user.email}.`);
      setActionLink({
        email: result.user.email,
        url: result.inviteUrl,
        label: "One-time invitation link",
      });
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setInviteBusy(false);
    }
  }

  async function updateRole(
    user: WorkspaceUserRow,
    nextRole: "admin" | "member",
  ) {
    setRowBusy(user.id);
    setError("");
    setMessage("");
    try {
      await api(`users/${user.id}`, "PATCH", { role: nextRole });
      setMessage(`Updated ${user.email} to ${nextRole}.`);
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setRowBusy(null);
    }
  }

  async function toggleStatus(user: WorkspaceUserRow) {
    const disabling = user.status !== "disabled";
    if (
      disabling &&
      !window.confirm(
        `Disable ${user.email}? They will immediately lose access to ForceMultiplier.`,
      )
    ) {
      return;
    }
    setRowBusy(user.id);
    setError("");
    setMessage("");
    try {
      await api(`users/${user.id}`, "PATCH", {
        status: disabling ? "disabled" : "active",
      });
      setMessage(
        disabling ? `Disabled ${user.email}.` : `Reactivated ${user.email}.`,
      );
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setRowBusy(null);
    }
  }

  async function resendLink(user: WorkspaceUserRow) {
    setRowBusy(user.id);
    setError("");
    setMessage("");
    setActionLink(null);
    try {
      const result = await api(`users/${user.id}/resend-invite`, "POST");
      setMessage(
        result.deliveryNote || `Generated a new link for ${user.email}.`,
      );
      setActionLink({
        email: user.email,
        url: result.actionUrl,
        label:
          user.status === "invited"
            ? "One-time invitation link"
            : "One-time password reset link",
      });
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setRowBusy(null);
    }
  }

  async function removeUser(user: WorkspaceUserRow) {
    if (
      !window.confirm(
        `Remove ${user.email} from ForceMultiplier and Supabase Auth? This cannot be undone.`,
      )
    ) {
      return;
    }
    setRowBusy(user.id);
    setError("");
    setMessage("");
    setActionLink(null);
    try {
      await api(`users/${user.id}`, "DELETE");
      setMessage(`Removed ${user.email}.`);
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setRowBusy(null);
    }
  }

  const activeAdminCount =
    state?.users.filter((u) => u.role === "admin" && u.status === "active")
      .length ?? 0;

  return (
    <>
      <Heading title="Users" />
      <Notice message={error} />
      <Notice message={message} success />
      {actionLink && (
        <div className="card user-link-banner">
          <div>
            <strong>
              {actionLink.label} for {actionLink.email}
            </strong>
            <p className="user-link-url">
              <code>{actionLink.url}</code>
            </p>
          </div>
          <Copy value={actionLink.url} />
        </div>
      )}
      {!state ? (
        <Loading />
      ) : (
        <>
          {!state.adminConfigured && (
            <Notice message="SUPABASE_SECRET_KEY is not set on this server. Add it in .env and Vercel Environment Variables to invite, disable, or delete users." />
          )}

          <section className="card settings-card">
            <div className="section-toolbar">
              <div>
                <h2>Invite user</h2>
                <p>
                  Invite staff by email. They can set a password from the invite
                  link or sign in with configured Google/Microsoft SSO using the
                  same email address.
                </p>
              </div>
              <span className="row-icon">
                <UserPlus size={18} />
              </span>
            </div>
            <form onSubmit={invite}>
              <div className="user-invite-grid">
                <label>
                  Email address
                  <input
                    type="email"
                    required
                    maxLength={254}
                    placeholder="colleague@mito.org.au"
                    disabled={inviteBusy || !state.adminConfigured}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
                <label>
                  Full name
                  <input
                    type="text"
                    maxLength={120}
                    placeholder="Optional"
                    disabled={inviteBusy || !state.adminConfigured}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label>
                  Role
                  <select
                    disabled={inviteBusy || !state.adminConfigured}
                    value={role}
                    onChange={(event) =>
                      setRole(event.target.value as "member" | "admin")
                    }
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                </label>
              </div>
              <div className="settings-actions">
                <small>
                  Admins manage users, Connections, and Settings. Members work
                  with audiences, templates, campaigns, and contacts.
                </small>
                <Button
                  type="submit"
                  busy={inviteBusy}
                  disabled={!state.adminConfigured}
                >
                  <UserPlus size={16} />
                  Send invite
                </Button>
              </div>
            </form>
          </section>

          <section className="card user-section-gap">
            <div className="section-toolbar user-table-header">
              <div>
                <h2>Workspace users ({state.users.length})</h2>
                <p>
                  Only invited active users can sign in with password or SSO.
                </p>
              </div>
              <span className="row-icon">
                <UsersRound size={18} />
              </span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Last sign-in</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {state.users.map((user) => {
                    const isSelf = user.id === state.currentUserId;
                    const busy = rowBusy === user.id;
                    const isLastAdmin =
                      user.role === "admin" &&
                      user.status === "active" &&
                      activeAdminCount <= 1;
                    return (
                      <tr key={user.id}>
                        <td>
                          <div className="user-identity">
                            <strong>
                              {user.name || user.email}
                              {isSelf && (
                                <span className="badge user-self-badge">
                                  You
                                </span>
                              )}
                            </strong>
                            {user.name && <small>{user.email}</small>}
                          </div>
                        </td>
                        <td>
                          <select
                            className="user-role-select"
                            aria-label={`Role for ${user.email}`}
                            value={user.role}
                            disabled={busy || isLastAdmin}
                            onChange={(event) =>
                              void updateRole(
                                user,
                                event.target.value as "admin" | "member",
                              )
                            }
                          >
                            <option value="member">Member</option>
                            <option value="admin">Admin</option>
                          </select>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              user.status === "active"
                                ? "green"
                                : user.status === "invited"
                                  ? "amber"
                                  : ""
                            }`}
                          >
                            {user.status}
                          </span>
                        </td>
                        <td>
                          {user.lastSignInAt
                            ? date(user.lastSignInAt)
                            : user.invitedAt
                              ? `Invited ${date(user.invitedAt)}`
                              : "Never"}
                        </td>
                        <td>
                          <div className="user-row-actions">
                            {user.status !== "disabled" && (
                              <Button
                                type="button"
                                variant="ghost"
                                busy={busy}
                                disabled={!state.adminConfigured}
                                onClick={() => void resendLink(user)}
                                title={
                                  user.status === "invited"
                                    ? "Send fresh invite link"
                                    : "Send password reset link"
                                }
                              >
                                <Mail size={14} />
                                {user.status === "invited"
                                  ? "Resend invite"
                                  : "Reset link"}
                              </Button>
                            )}
                            {!isSelf && (
                              <Button
                                type="button"
                                variant="ghost"
                                busy={busy}
                                disabled={
                                  !state.adminConfigured ||
                                  (user.status !== "disabled" && isLastAdmin)
                                }
                                onClick={() => void toggleStatus(user)}
                              >
                                {user.status === "disabled" ? (
                                  <>
                                    <UserCheck size={14} />
                                    Reactivate
                                  </>
                                ) : (
                                  <>
                                    <UserX size={14} />
                                    Disable
                                  </>
                                )}
                              </Button>
                            )}
                            {!isSelf && (
                              <Button
                                type="button"
                                variant="ghost"
                                busy={busy}
                                disabled={!state.adminConfigured || isLastAdmin}
                                aria-label={`Remove ${user.email}`}
                                title="Remove user"
                                onClick={() => void removeUser(user)}
                              >
                                <Trash2 size={14} />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <div className="settings-note">
            <ShieldCheck size={18} />
            <div>
              <p>
                <strong>Supabase Auth &amp; SSO setup:</strong> Keep{" "}
                <strong>Allow new users to sign up</strong> turned off in
                Supabase Auth. To enable Google or Microsoft SSO, turn on the
                provider in{" "}
                <strong>Supabase → Authentication → Sign In / Providers</strong>{" "}
                and add this Redirect URL under{" "}
                <strong>Authentication → URL Configuration</strong>:
              </p>
              <div className="user-callback-row">
                <code>{state.authCallbackUrl}</code>
                <Copy value={state.authCallbackUrl} />
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
