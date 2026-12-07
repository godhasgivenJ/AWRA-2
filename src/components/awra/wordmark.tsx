import Link from "next/link";

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/awra"
      aria-label="AWRA — Home"
      className={`inline-flex items-center font-semibold leading-none tracking-[-0.04em] text-aw-fg transition-opacity hover:opacity-80 ${
        compact ? "text-[21px] sm:text-[23px]" : "text-[clamp(26px,2.6vw,35px)]"
      }`}
    >
      AWRA
    </Link>
  );
}
