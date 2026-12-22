import Link from "next/link";
import { PlainPage } from "@/components/page-frame";

export const metadata = { title: "Not found" };

export default function NotFound() {
  return (
    <PlainPage title="Not found">
      <p>There is nothing here, or you do not have access to it.</p>
      <p>
        <Link href="/">Go to your work orders</Link>
      </p>
    </PlainPage>
  );
}
