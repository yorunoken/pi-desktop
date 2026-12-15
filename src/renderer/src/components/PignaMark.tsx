export function PignaMark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <span aria-hidden className="text-[1.4em] leading-none font-semibold">π</span>
      Pi Desktop
    </span>
  );
}
