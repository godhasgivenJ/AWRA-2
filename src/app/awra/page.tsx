import { Suspense } from "react";
import { Home } from "@/components/awra/home";

export default function Page() {
  return (
    <Suspense>
      <Home />
    </Suspense>
  );
}
