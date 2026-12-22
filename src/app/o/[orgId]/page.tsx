import { redirect } from "next/navigation";

export default async function OrganizationPage({ params }: PageProps<"/o/[orgId]">) {
  redirect(`/o/${encodeURIComponent((await params).orgId)}/orders`);
}
