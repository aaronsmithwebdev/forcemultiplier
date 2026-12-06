import {
  authConfirmUrl,
  configuredSsoProviders,
  normalizeAuthEmail,
  normalizeRole,
  validateUserMutation,
  type UserRole,
  type WorkspaceSession,
} from "./auth";
import { db } from "./db";
import { AppError } from "./errors";
import { resendStatus } from "./resend";
import { appUrl } from "./security";
import { hasSupabaseAdmin, supabase, supabaseAdmin } from "./supabase";

const BAN_DURATION = "876000h";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function resolveAuthSender(
  key = process.env.RESEND_API_KEY,
  request: typeof fetch = fetch,
) {
  const configured = process.env.AUTH_FROM_EMAIL?.trim();
  if (configured) return configured;
  if (!key?.trim()) return null;
  try {
    const status = await resendStatus(key, request);
    const domain = status.domains.find(
      (item: { name: string; status: string; sending: boolean }) =>
        item.status === "verified" && item.sending,
    );
    if (!domain) return null;
    return `ForceMultiplier <noreply@${domain.name}>`;
  } catch {
    return null;
  }
}

export async function sendAuthEmail(
  input: {
    to: string;
    subject: string;
    heading: string;
    body: string;
    actionLabel: string;
    actionUrl: string;
    footnote?: string;
  },
  key = process.env.RESEND_API_KEY,
  request: typeof fetch = fetch,
): Promise<{ sent: boolean; note: string }> {
  if (!key?.trim())
    return {
      sent: false,
      note: "RESEND_API_KEY is not configured. Share the one-time link manually.",
    };
  const from = await resolveAuthSender(key, request);
  if (!from)
    return {
      sent: false,
      note: "No verified Resend sending domain or AUTH_FROM_EMAIL was found. Share the one-time link manually.",
    };

  const safeHeading = escapeHtml(input.heading);
  const safeBody = escapeHtml(input.body);
  const safeActionLabel = escapeHtml(input.actionLabel);
  const safeActionUrl = escapeHtml(input.actionUrl);
  const safeFootnote = escapeHtml(
    input.footnote ||
      "If you did not expect this email, you can safely ignore it.",
  );

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:32px 16px;background:#f6f7f4;font-family:Arial,Helvetica,sans-serif;color:#1d3029;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e4e9e2;border-radius:10px;padding:32px;">
      <tr>
        <td>
          <p style="margin:0 0 18px;font-size:13px;font-weight:700;color:#256248;letter-spacing:0.2px;">ForceMultiplier</p>
          <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#1d3029;">${safeHeading}</h1>
          <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#4a5952;">${safeBody}</p>
          <p style="margin:0 0 24px;">
            <a href="${safeActionUrl}" style="display:inline-block;background:#256248;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 20px;border-radius:7px;">${safeActionLabel}</a>
          </p>
          <p style="margin:0 0 10px;font-size:12px;line-height:1.5;color:#77827c;">Or paste this link into your browser:</p>
          <p style="margin:0 0 22px;font-size:12px;line-height:1.5;word-break:break-all;color:#256248;">${safeActionUrl}</p>
          <p style="margin:0;font-size:12px;line-height:1.5;color:#77827c;">${safeFootnote}</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const response = await request("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      html,
    }),
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
    redirect: "error",
  });
  if (response.ok) return { sent: true, note: `Email sent to ${input.to}.` };
  let message = "";
  try {
    const data = await response.json();
    message = typeof data?.message === "string" ? data.message : "";
  } catch {}
  return {
    sent: false,
    note: message
      ? `Email could not be delivered (${message}). Share the one-time link manually.`
      : "Email could not be delivered. Share the one-time link manually.",
  };
}

async function generateOneTimeLink(input: {
  email: string;
  name: string;
  role: UserRole;
  preferredType: "invite" | "recovery";
}) {
  const admin = supabaseAdmin();
  const redirectTo = `${appUrl()}/auth/confirm?next=/reset-password`;

  let linkType: "invite" | "recovery" = input.preferredType;
  let result = await admin.auth.admin.generateLink(
    linkType === "invite"
      ? {
          type: "invite",
          email: input.email,
          options: { data: { full_name: input.name }, redirectTo },
        }
      : {
          type: "recovery",
          email: input.email,
          options: { redirectTo },
        },
  );

  if (result.error && linkType === "invite") {
    const lower = result.error.message.toLowerCase();
    if (lower.includes("already") || lower.includes("registered")) {
      linkType = "recovery";
      result = await admin.auth.admin.generateLink({
        type: "recovery",
        email: input.email,
        options: { redirectTo },
      });
    }
  }

  if (
    result.error ||
    !result.data.user ||
    !result.data.properties.hashed_token
  ) {
    throw new AppError(
      result.error?.message || "Could not generate an authentication link.",
      502,
    );
  }

  const supabaseUserId = result.data.user.id;
  await admin.auth.admin
    .updateUserById(supabaseUserId, {
      app_metadata: { role: input.role },
      ...(input.name ? { user_metadata: { full_name: input.name } } : {}),
      ban_duration: "none",
    })
    .catch(() => {});

  const nextPath =
    linkType === "invite"
      ? "/reset-password?mode=invite"
      : "/reset-password?mode=recovery";
  return {
    supabaseUserId,
    linkType,
    actionUrl: authConfirmUrl(
      result.data.properties.hashed_token,
      linkType,
      nextPath,
    ),
  };
}

export function serializeWorkspaceUser(user: {
  id: string;
  supabaseUserId: string | null;
  email: string;
  name: string;
  role: string;
  status: string;
  invitedBy: string | null;
  invitedAt: Date | null;
  lastSignInAt: Date | null;
  disabledAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: normalizeRole(user.role),
    status: user.status as "invited" | "active" | "disabled",
    invitedBy: user.invitedBy,
    invitedAt: user.invitedAt?.toISOString() ?? null,
    lastSignInAt: user.lastSignInAt?.toISOString() ?? null,
    disabledAt: user.disabledAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function listUsers(actor: WorkspaceSession) {
  const rows = await db.workspaceUser.findMany({
    orderBy: [{ role: "asc" }, { status: "asc" }, { email: "asc" }],
  });
  return {
    currentUserId: actor.workspaceUserId,
    adminConfigured: hasSupabaseAdmin(),
    ssoProviders: configuredSsoProviders(),
    authCallbackUrl: `${appUrl()}/auth/callback`,
    users: rows.map(serializeWorkspaceUser),
  };
}

export async function inviteUser(input: {
  email: string;
  name: string;
  role: UserRole;
  actor: WorkspaceSession;
}) {
  const email = normalizeAuthEmail(input.email);
  const name = input.name.trim().slice(0, 120);
  const existing = await db.workspaceUser.findUnique({ where: { email } });
  if (existing && existing.status !== "invited") {
    throw new AppError(
      existing.status === "disabled"
        ? "This email belongs to a disabled user. Reactivate them instead."
        : "A user with this email already exists in the workspace.",
      409,
    );
  }

  const generated = await generateOneTimeLink({
    email,
    name,
    role: input.role,
    preferredType: "invite",
  });

  const user = await db.workspaceUser.upsert({
    where: { email },
    create: {
      supabaseUserId: generated.supabaseUserId,
      email,
      name,
      role: input.role,
      status: "invited",
      invitedBy: input.actor.email,
      invitedAt: new Date(),
    },
    update: {
      supabaseUserId: generated.supabaseUserId,
      name: name || existing?.name || "",
      role: input.role,
      status: "invited",
      invitedBy: input.actor.email,
      invitedAt: new Date(),
      disabledAt: null,
    },
  });

  const delivery = await sendAuthEmail({
    to: email,
    subject: "You have been invited to ForceMultiplier",
    heading: name
      ? `Welcome, ${name}`
      : "You have been invited to ForceMultiplier",
    body: `${input.actor.name || input.actor.email} invited you to ForceMultiplier as ${input.role === "admin" ? "an Admin" : "a Member"}. Use the button below to set your password and sign in. If SSO is enabled for your organization, you can also sign in with Google or Microsoft using this email address.`,
    actionLabel: "Accept invitation",
    actionUrl: generated.actionUrl,
  });

  return {
    user: serializeWorkspaceUser(user),
    inviteUrl: generated.actionUrl,
    emailSent: delivery.sent,
    deliveryNote: delivery.note,
  };
}

export async function resendUserInvite(id: string, actor: WorkspaceSession) {
  const existing = await db.workspaceUser.findUnique({ where: { id } });
  if (!existing) throw new AppError("User not found.", 404);
  if (existing.status === "disabled")
    throw new AppError("Reactivate this user before sending an invite.", 400);

  const generated = await generateOneTimeLink({
    email: existing.email,
    name: existing.name,
    role: normalizeRole(existing.role),
    preferredType: existing.status === "invited" ? "invite" : "recovery",
  });

  const updated = await db.workspaceUser.update({
    where: { id: existing.id },
    data: {
      supabaseUserId: generated.supabaseUserId,
      invitedBy: actor.email,
      invitedAt: new Date(),
    },
  });

  const isInvite = existing.status === "invited";
  const delivery = await sendAuthEmail({
    to: existing.email,
    subject: isInvite
      ? "Your ForceMultiplier invitation"
      : "Reset your ForceMultiplier password",
    heading: isInvite
      ? "Accept your ForceMultiplier invitation"
      : "Reset your password",
    body: isInvite
      ? `${actor.name || actor.email} sent you a fresh invitation to ForceMultiplier. Use the link below to set your password and sign in.`
      : `${actor.name || actor.email} sent you a password reset link for ForceMultiplier. Use the button below to choose a new password.`,
    actionLabel: isInvite ? "Accept invitation" : "Reset password",
    actionUrl: generated.actionUrl,
  });

  return {
    user: serializeWorkspaceUser(updated),
    actionUrl: generated.actionUrl,
    emailSent: delivery.sent,
    deliveryNote: delivery.note,
  };
}

export async function updateUser(
  id: string,
  patch: {
    name?: string;
    role?: UserRole;
    status?: "active" | "disabled";
  },
  actor: WorkspaceSession,
) {
  const target = await db.workspaceUser.findUnique({ where: { id } });
  if (!target) throw new AppError("User not found.", 404);

  const activeAdminCount = await db.workspaceUser.count({
    where: { role: "admin", status: "active" },
  });

  validateUserMutation({
    actorWorkspaceUserId: actor.workspaceUserId,
    target,
    activeAdminCount,
    nextRole: patch.role,
    nextStatus: patch.status,
  });

  const nextRole = patch.role ?? normalizeRole(target.role);
  const nextName =
    patch.name !== undefined ? patch.name.trim().slice(0, 120) : target.name;
  let nextStatus = target.status;
  let nextDisabledAt = target.disabledAt;

  if (patch.status === "disabled") {
    nextStatus = "disabled";
    nextDisabledAt = new Date();
  } else if (patch.status === "active" && target.status === "disabled") {
    nextStatus = target.lastSignInAt ? "active" : "invited";
    nextDisabledAt = null;
  }

  if (target.supabaseUserId && hasSupabaseAdmin()) {
    const admin = supabaseAdmin();
    const { error } = await admin.auth.admin.updateUserById(
      target.supabaseUserId,
      {
        app_metadata: { role: nextRole },
        user_metadata: { full_name: nextName },
        ...(patch.status === "disabled"
          ? { ban_duration: BAN_DURATION }
          : patch.status === "active"
            ? { ban_duration: "none" }
            : {}),
      },
    );
    if (error && !error.message.toLowerCase().includes("not found")) {
      throw new AppError(
        error.message || "Could not update user in Supabase Auth.",
        502,
      );
    }
  }

  const updated = await db.workspaceUser.update({
    where: { id: target.id },
    data: {
      name: nextName,
      role: nextRole,
      status: nextStatus,
      disabledAt: nextDisabledAt,
    },
  });

  return serializeWorkspaceUser(updated);
}

export async function deleteUser(id: string, actor: WorkspaceSession) {
  const target = await db.workspaceUser.findUnique({ where: { id } });
  if (!target) throw new AppError("User not found.", 404);

  const activeAdminCount = await db.workspaceUser.count({
    where: { role: "admin", status: "active" },
  });

  validateUserMutation({
    actorWorkspaceUserId: actor.workspaceUserId,
    target,
    activeAdminCount,
    deleting: true,
  });

  if (target.supabaseUserId) {
    const admin = supabaseAdmin();
    const { error } = await admin.auth.admin.deleteUser(target.supabaseUserId);
    if (error && !error.message.toLowerCase().includes("not found")) {
      throw new AppError(
        error.message || "Could not remove user from Supabase Auth.",
        502,
      );
    }
  }

  await db.workspaceUser.delete({ where: { id: target.id } });
  return { ok: true };
}

export async function requestPasswordReset(emailInput: string) {
  const email = normalizeAuthEmail(emailInput);
  const member = await db.workspaceUser.findUnique({ where: { email } });
  if (!member || member.status === "disabled") return { ok: true };

  if (hasSupabaseAdmin()) {
    try {
      const generated = await generateOneTimeLink({
        email,
        name: member.name,
        role: normalizeRole(member.role),
        preferredType: "recovery",
      });
      const delivery = await sendAuthEmail({
        to: email,
        subject: "Reset your ForceMultiplier password",
        heading: "Reset your password",
        body: "Use the button below to choose a new password for your ForceMultiplier account.",
        actionLabel: "Reset password",
        actionUrl: generated.actionUrl,
        footnote:
          "If you did not request a password reset, you can safely ignore this email.",
      });
      if (delivery.sent) return { ok: true };
    } catch {
      // Fall back to Supabase's built-in mailer below.
    }
  }

  await (
    await supabase()
  ).auth
    .resetPasswordForEmail(email, {
      redirectTo: `${appUrl()}/auth/confirm?next=/reset-password?mode=recovery`,
    })
    .catch(() => {});

  return { ok: true };
}
