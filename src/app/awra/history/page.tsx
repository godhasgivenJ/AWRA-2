import { Suspense } from "react";
import { HistoryView } from "@/components/awra/history-view";

export default function HistoryPage() {
  return (
    <Suspense fallback={null}>
      <HistoryView heading="Research History" />
    </Suspense>
  );
}
