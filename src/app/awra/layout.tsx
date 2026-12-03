import type { Metadata } from "next";
import { AwraRoot } from "@/components/awra/awra-root";

export const metadata: Metadata = {
  title: "AWRA — AI Website Research Assistant",
  description: "Research anything. Understand everything.",
};

export default function AwraLayout({ children }: { children: React.ReactNode }) {
  return <AwraRoot>{children}</AwraRoot>;
}
