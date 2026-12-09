import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { isAdminIdentity } from "@/lib/authorization";

export async function getAdmin() {
  const { userId } = await auth();
  if (!userId) return null;

  const user = await currentUser();
  return user?.id === userId && isAdminIdentity(user, process.env.ADMIN_EMAILS)
    ? { userId }
    : null;
}

export async function requireAdmin() {
  const administrator = await getAdmin();
  if (!administrator) redirect("/");
  return administrator;
}
