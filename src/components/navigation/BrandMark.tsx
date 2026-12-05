/**
 * MEMORIA 图形标记：四芒星 + 一道倾斜轨道。
 * 纯内联 SVG，跟随 currentColor，可直接用于顶栏与 favicon 同源视觉。
 */
export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <svg
      className="memoria-brand-mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      role="presentation"
      focusable="false"
    >
      <circle cx="16" cy="16" r="14.1" stroke="currentColor" strokeOpacity="0.28" strokeWidth="0.9" />
      <ellipse
        cx="16"
        cy="16"
        rx="14.1"
        ry="5.6"
        transform="rotate(-24 16 16)"
        stroke="currentColor"
        strokeOpacity="0.46"
        strokeWidth="0.9"
      />
      <path
        d="M16 6.6 17.82 14.18 25.4 16 17.82 17.82 16 25.4 14.18 17.82 6.6 16 14.18 14.18Z"
        fill="currentColor"
      />
    </svg>
  );
}
