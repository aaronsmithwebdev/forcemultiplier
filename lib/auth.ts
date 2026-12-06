import type { User } from "@supabase/supabase-js";
import { db } from "./db";
import { AppError } from "./errors";
import { appUrl } from "./security";
import { supabase } from "./supabase";

export type UserRole = "admin" | "member";
export type UserStatus = "invited" | "active" | "disabled";
export type OAuthProvider = "google" | "azure";

export type WorkspaceSession = {
  id: string;
  workspaceUserId: string;
  email: string;
  name: string;
  role: UserRole;
  providers: string[];
};

const VALID_SSO_PROVIDERS: readonly OAuthProvider[] = ["google", "azure"];

export function normalizeAuthEmail(email: string) {
  return email.trim().toLowerCase();
}

export function normalizeRole(value: string | null | undefined): UserRole {
  return value === "admin" ? "admin" : "member";
}

export function safeAuthNext(
  next: string | null | undefined,
  fallback = "/audiences",
) {
  if (!next) return fallback;
  const trimmed = next.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\r\n]/.test(trimmed)
  )
    return fallback;
  return trimmed;
}

export function configuredSsoProviders(
  raw = process.env.AUTH_SSO_PROVIDERS,
): OAuthProvider[] {
  if (raw === undefined) return ["google", "azure"];
  const list = raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item): item is OAuthProvider =>
      (VALID_SSO_PROVIDERS as readonly string[]).includes(item),
    );
  return Array.from(new Set(list));
}

export function authConfirmUrl(
  tokenHash: string,
  type: "invite" | "recovery",
  next = "/reset-password",
) {
  const url = new URL("/auth/confirm", appUrl());
  url.searchParams.set("token_hash", tokenHash);
  url.searchParams.set("type", type);
  url.searchParams.set("next", safeAuthNext(next, "/reset-password"));
  return url.toString();
}

export function validatePassword(password: string) {
  if (password.length < 10)
    throw new AppError("Password must be at least 10 characters.", 400);
  if (password.length > 128)
    throw new AppError("Password must be 128 characters or fewer.", 400);
}

export function validateUserMutation(input: {
  actorWorkspaceUserId: string;
  target: { id: string; role: string; status: string };
  activeAdminCount: number;
  nextRole?: UserRole;
  nextStatus?: "active" | "disabled";
  deleting?: boolean;
}) {
  const { actorWorkspaceUserId, target, activeAdminCount } = input;
  const isSelf = actorWorkspaceUserId === target.id;
  const isCurrentlyActiveAdmin =
    target.role === "admin" && target.status === "active";

  if (input.deleting) {
    if (isSelf) throw new AppError("You cannot delete your own account.", 400);
    if (isCurrentlyActiveAdmin && activeAdminCount <= 1)
      throw new AppError(
        "The workspace must keep at least one active admin.",
        400,
      );
    return;
  }

  if (input.nextStatus === "disabled") {
    if (isSelf) throw new AppError("You cannot disable your own account.", 400);
    if (isCurrentlyActiveAdmin && activeAdminCount <= 1)
      throw new AppError(
        "The workspace must keep at least one active admin.",
        400,
      );
  }

  if (
    input.nextRole &&
    input.nextRole !== "admin" &&
    isCurrentlyActiveAdmin &&
    activeAdminCount <= 1
  ) {
    throw new AppError(
      "The workspace must keep at least one active admin.",
      400,
    );
  }
}

export function authProvidersOf(user: User): string[] {
  const set = new Set<string>();
  const appMeta = user.app_metadata as Record<string, unknown> | undefined;
  if (typeof appMeta?.provider === "string") set.add(appMeta.provider);
  if (Array.isArray(appMeta?.providers)) {
    for (const item of appMeta.providers) {
      if (typeof item === "string") set.add(item);
    }
  }
  if (Array.isArray(user.identities)) {
    for (const identity of user.identities) {
      if (typeof identity.provider === "string") set.add(identity.provider);
    }
  }
  return Array.from(set);
}

function inferredName(user: User) {
  const meta = user.user_metadata as Record<string, unknown> | undefined;
  const raw =
    (typeof meta?.full_name === "string" && meta.full_name) ||
    (typeof meta?.name === "string" && meta.name) ||
    "";
  return raw.trim().slice(0, 120);
}

export type ResolveResult =
  | { ok: true; session: WorkspaceSession }
  | { ok: false; reason: "not_invited" | "disabled" };

export async function resolveWorkspaceUser(
  authUser: User,
  options: { touchSignIn?: boolean } = {},
): Promise<ResolveResult> {
  const email = authUser.email ? normalizeAuthEmail(authUser.email) : "";
  if (!email) return { ok: false, reason: "not_invited" };

  let member = await db.workspaceUser.findFirst({
    where: { OR: [{ supabaseUserId: authUser.id }, { email }] },
  });

  if (!member) {
    const existingCount = await db.workspaceUser.count();
    if (existingCount > 0) return { ok: false, reason: "not_invited" };
    try {
      member = await db.workspaceUser.create({
        data: {
          supabaseUserId: authUser.id,
          email,
          name: inferredName(authUser),
          role: "admin",
          status: "active",
          lastSignInAt: new Date(),
        },
      });
    } catch {
      member = await db.workspaceUser.findFirst({
        where: { OR: [{ supabaseUserId: authUser.id }, { email }] },
      });
      if (!member) return { ok: false, reason: "not_invited" };
    }
  }

  if (member.status === "disabled") return { ok: false, reason: "disabled" };

  const updates: Record<string, unknown> = {};
  if (member.supabaseUserId !== authUser.id)
    updates.supabaseUserId = authUser.id;
  if (member.email !== email) updates.email = email;
  if (member.status === "invited") {
    updates.status = "active";
    updates.lastSignInAt = new Date();
  } else if (options.touchSignIn) {
    updates.lastSignInAt = new Date();
  }
  if (!member.name) {
    const candidate = inferredName(authUser);
    if (candidate) updates.name = candidate;
  }

  if (Object.keys(updates).length > 0) {
    member = await db.workspaceUser.update({
      where: { id: member.id },
      data: updates,
    });
  }

  return {
    ok: true,
    session: {
      id: authUser.id,
      workspaceUserId: member.id,
      email: member.email,
      name: member.name,
      role: normalizeRole(member.role),
      providers: authProvidersOf(authUser),
    },
  };
}

export async function session(): Promise<WorkspaceSession | null> {
  const { data, error } = await (await supabase()).auth.getUser();
  if (error || !data.user) return null;
  const resolved = await resolveWorkspaceUser(data.user);
  return resolved.ok ? resolved.session : null;
}

export async function requireSession(): Promise<WorkspaceSession> {
  const value = await session();
  if (!value) throw new AppError("Sign in.", 401);
  return value;
}

export async function requireAdmin(): Promise<WorkspaceSession> {
  const value = await requireSession();
  if (value.role !== "admin")
    throw new AppError("Admin access is required.", 403);
  return value;
}

export async function login(email: string, password: string) {
  const client = await supabase();
  const { data, error } = await client.auth.signInWithPassword({
    email: normalizeAuthEmail(email),
    password,
  });
  if (error || !data.user)
    throw new AppError("Email or password is incorrect.", 401);

  const resolved = await resolveWorkspaceUser(data.user, { touchSignIn: true });
  if (!resolved.ok) {
    await client.auth.signOut();
    throw new AppError(
      resolved.reason === "disabled"
        ? "Your account has been disabled. Contact a workspace admin."
        : "Your account has not been invited to this workspace.",
      403,
    );
  }
  return resolved.session;
}

export async function startSsoLogin(provider: OAuthProvider) {
  const enabled = configuredSsoProviders();
  if (!enabled.includes(provider))
    throw new AppError("This sign-in provider is not enabled.", 400);
  const client = await supabase();
  const { data, error } = await client.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${appUrl()}/auth/callback`,
      scopes: provider === "azure" ? "email openid profile" : undefined,
    },
  });
  if (error || !data.url) {
    const label = provider === "google" ? "Google" : "Microsoft";
    throw new AppError(
      error?.message?.toLowerCase().includes("unsupported")
        ? `${label} sign-in is not enabled in Supabase Auth yet.`
        : error?.message || `Could not start ${label} sign-in.`,
      400,
    );
  }
  return data.url;
}

export async function logout() {
  await (await supabase()).auth.signOut();
}

export async function updateOwnProfile(name: string) {
  const user = await requireSession();
  const trimmed = name.trim().slice(0, 120);
  const updated = await db.workspaceUser.update({
    where: { id: user.workspaceUserId },
    data: { name: trimmed },
  });
  await (
    await supabase()
  ).auth
    .updateUser({ data: { full_name: trimmed } })
    .catch(() => {});
  return {
    ...user,
    name: updated.name,
  };
}

export async function completePasswordReset(
  newPassword: string,
  name?: string,
) {
  validatePassword(newPassword);
  const user = await requireSession();
  const client = await supabase();
  const trimmedName = typeof name === "string" ? name.trim().slice(0, 120) : "";
  const { error } = await client.auth.updateUser({
    password: newPassword,
    ...(trimmedName ? { data: { full_name: trimmedName } } : {}),
  });
  if (error)
    throw new AppError(
      error.message || "Could not update your password. Request a new link.",
      400,
    );
  if (trimmedName) {
    await db.workspaceUser.update({
      where: { id: user.workspaceUserId },
      data: { name: trimmedName },
    });
  }
  return {
    ok: true,
    redirectTo: user.role === "admin" ? "/connections" : "/audiences",
  };
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string,
) {
  validatePassword(newPassword);
  const user = await requireSession();
  const client = await supabase();
  const verify = await client.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (verify.error) throw new AppError("Current password is incorrect.", 401);
  const { error } = await client.auth.updateUser({ password: newPassword });
  if (error)
    throw new AppError(error.message || "Could not change your password.", 400);
  return { ok: true };
}
