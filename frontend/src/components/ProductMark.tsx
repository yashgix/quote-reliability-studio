/** A page with one highlighted line and a check: every number traced to its line and checked. */
export function ProductMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect
        x="3"
        y="2"
        width="14"
        height="20"
        rx="2.5"
        fill="#FFFFFF"
        stroke="#17181C"
        strokeWidth="1.5"
      />
      <rect x="5.5" y="5.5" width="9" height="1.6" rx="0.8" fill="#9A9CA3" />
      <rect x="5.5" y="9" width="6" height="1.6" rx="0.8" fill="#9A9CA3" />
      <rect x="4.5" y="12" width="11" height="3.4" rx="1" fill="#2F45C8" />
      <rect x="5.5" y="17.5" width="7.5" height="1.6" rx="0.8" fill="#9A9CA3" />
      <circle cx="18" cy="17.5" r="5" fill="#1D7A4E" stroke="#FBFAF7" strokeWidth="1.5" />
      <path
        d="m15.9 17.6 1.5 1.5 2.8-3"
        stroke="#fff"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
