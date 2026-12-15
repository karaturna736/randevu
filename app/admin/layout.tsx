import { redirect } from "next/navigation";
import { getAppUser } from "@/lib/identity";
import { isAdmin } from "@/lib/server";
import { adminAccessConfigured, hasAdminAccess } from "@/lib/admin-access";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getAppUser();
  if (!user) redirect("/yonetici-giris");
  if (!(await isAdmin(user))) redirect("/yonetici-giris");
  if (adminAccessConfigured() && !(await hasAdminAccess(user.userId))) {
    redirect("/yonetici-giris");
  }
  return children;
}
