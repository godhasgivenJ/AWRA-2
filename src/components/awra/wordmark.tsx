import Link from "next/link";

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/awra"
      aria-label="AWRA — Return to New Research homepage"
      className={`inline-flex items-center gap-2.5 rounded-lg px-2 py-1 font-semibold leading-none tracking-[-0.04em] text-aw-fg transition-colors hover:bg-aw-surface/80 ${
        compact ? "text-[22px] sm:text-[25px]" : "text-[26px] sm:text-[32px]"
      }`}
    >
      <span
        className={`rounded-full bg-aw-accent ${compact ? "h-2 w-2" : "h-2.5 w-2.5"}`}
        aria-hidden="true"
      />
      <span>AWRA</span>
    </Link>
  );
}
