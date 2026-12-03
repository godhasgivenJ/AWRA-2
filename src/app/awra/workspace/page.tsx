import { Suspense } from "react";
import { Workspace } from "@/components/awra/workspace";
export default function Page() {
  return <Suspense fallback={null}><Workspace /></Suspense>;
}
