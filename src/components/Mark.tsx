/** 顶栏的标记，和 favicon（src/app/icon.svg）画的是同一个图形 */
export default function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg
      className="brandmark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="7" fill="#2456d6" />
      <circle cx="14.2" cy="14.2" r="6.3" fill="none" stroke="#ffffff" strokeWidth="2.6" />
      <path d="M19 19l5.6 5.6" stroke="#ffffff" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M14.2 11.2v3.6" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="14.2" cy="17.5" r="1.15" fill="#ffffff" />
    </svg>
  );
}
