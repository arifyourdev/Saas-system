/** Three columns of a board, one of them done. The same drawing as icon.svg. */
export function Logo({ className = 'size-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className}>
      <rect width="32" height="32" rx="7" className="fill-brand" />
      <g fill="#fff">
        <rect x="7" y="8" width="4.6" height="16" rx="1.6" opacity="0.55" />
        <rect x="13.7" y="8" width="4.6" height="11" rx="1.6" opacity="0.8" />
        <rect x="20.4" y="8" width="4.6" height="6.5" rx="1.6" />
      </g>
    </svg>
  );
}
