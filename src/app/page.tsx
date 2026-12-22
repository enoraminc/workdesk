import { redirect } from "next/navigation";
import { listOrganizations } from "@/server/organizations";
import { requireUser } from "@/server/request";
import { database } from "@/server/runtime";

export default async function Home() {
  const user = await requireUser();
  const [first, ...others] = await listOrganizations(await database(), user.id);
  redirect(first && others.length === 0 ? `/o/${first.id}/orders` : "/organizations");
}
