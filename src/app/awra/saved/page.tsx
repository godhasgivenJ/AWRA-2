import { Suspense } from "react";
import { HistoryView } from "@/components/awra/history-view";

export default function SavedReportsPage() {
  return (
    <Suspense fallback={null}>
      <HistoryView heading="Saved Reports" />
    </Suspense>
  );
}
