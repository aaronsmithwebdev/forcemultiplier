import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { ForgotPasswordForm } from "@/components/auth-forms";

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage() {
  try {
    if (await session()) redirect("/audiences");
  } catch (e) {
    if (e instanceof Error && e.message === "NEXT_REDIRECT") throw e;
  }
  return <ForgotPasswordForm />;
}
