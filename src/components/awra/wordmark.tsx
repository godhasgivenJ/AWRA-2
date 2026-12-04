import Link from "next/link";

export function Wordmark() {
  return (
    <Link
      href="/awra"
      className="inline-flex h-9 items-center gap-2 rounded-md border bg-aw-surface/85 px-3 font-medium tracking-[0.16em] text-[15px] text-aw-fg backdrop-blur-sm transition-colors hover:border-aw-muted hover:bg-aw-elevated"
    >
      <span className="h-2 w-2 rounded-full bg-aw-accent" aria-hidden="true" />
      <span>AWRA</span>
    </Link>
  );
}
