import { redirect } from "next/navigation";
import { configuredSsoProviders, session } from "@/lib/auth";
import { LoginForm } from "@/components/login-form";

export const dynamic = "force-dynamic";

function mapAuthError(code: string | undefined) {
  switch (code) {
    case "not_invited":
      return "Your account has not been invited to this workspace. Ask an admin to send you an invitation.";
    case "disabled":
      return "Your account has been disabled. Contact a workspace admin.";
    case "expired_link":
      return "That sign-in or reset link has expired or already been used. Request a new one below.";
    case "invalid_link":
      return "That authentication link is invalid. Request a new invitation or password reset.";
    case "oauth_failed":
      return "Single sign-on could not be completed. Try again or sign in with your password.";
    default:
      return code ? code.slice(0, 200) : "";
  }
}

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  let configError = "";
  try {
    if (await session()) redirect("/audiences");
  } catch (e) {
    if (e instanceof Error && e.message === "NEXT_REDIRECT") throw e;
    configError =
      e instanceof Error ? e.message : "Supabase Auth is unavailable.";
  }
  const params = await searchParams;
  const queryError = mapAuthError(params.error);
  return (
    <LoginForm
      initialError={configError || queryError}
      configDisabled={!!configError}
      ssoProviders={configuredSsoProviders()}
    />
  );
}
