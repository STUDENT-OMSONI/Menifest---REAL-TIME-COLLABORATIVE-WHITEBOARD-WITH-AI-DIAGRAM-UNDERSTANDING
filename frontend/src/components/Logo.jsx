/** Manifest brand mark & wordmark. */
export default function Logo({ className = '' }) {
  return (
    <span className={`logo ${className}`.trim()}>
      <svg className="logo-mark" viewBox="0 0 80 45" fill="currentColor" aria-hidden="true">
        <path d="M 8 37.5 L 25 7.5 Q 27 3.8 29.5 7.1 L 39 18.8 Q 40 20 41 18.8 L 50.5 7.1 Q 53 3.8 55 7.5 L 72 37.5 Q 74.5 41.8 70.3 39.5 L 41.4 27.6 Q 40 27 38.6 27.6 L 9.7 39.5 Q 5.5 41.8 8 37.5 Z" />
      </svg>
      <span className="logo-word" aria-hidden="true">
        M
        <svg className="logo-a" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M 2 12.5 L 7 1.5 L 12 12.5" />
        </svg>
        NIFEST
      </span>
      <span className="sr">Manifest</span>
    </span>
  )
}
