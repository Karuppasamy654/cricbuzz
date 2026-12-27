import { useEffect, useRef, useState } from 'react';

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

/**
 * Large tabular score display with vertical rolling digit reels.
 * Keeps a single `.sr-only` text node so screen readers and tests read e.g. "10/0".
 * Never animates on initial render or match switch (`animate` must be true).
 */
export default function RollingScore({ value, animate = false, matchId, className = '' }) {
  const prevValueRef = useRef(value);
  const prevMatchRef = useRef(matchId);
  const [shouldAnimate, setShouldAnimate] = useState(false);

  useEffect(() => {
    if (prevMatchRef.current !== matchId) {
      prevMatchRef.current = matchId;
      prevValueRef.current = value;
      setShouldAnimate(false);
      return;
    }

    if (prevValueRef.current !== value) {
      prevValueRef.current = value;
      setShouldAnimate(Boolean(animate));
    }
  }, [value, matchId, animate]);

  const chars = String(value || '0/0').split('');

  return (
    <span className={`rolling-score ${className}`}>
      <span className="sr-only">{value}</span>
      <span className="rolling-score-visual" aria-hidden="true">
        {chars.map((ch, idx) => {
          const isDigit = ch >= '0' && ch <= '9';
          // Anchor key from the right so incrementing 9 -> 10 smoothly updates ones & tens.
          const slotKey = `${chars.length - idx}`;

          if (!isDigit) {
            return (
              <span key={`sep-${slotKey}`} className="rolling-sep">
                {ch}
              </span>
            );
          }

          const digitIndex = Number(ch);
          return (
            <span key={slotKey} className="rolling-slot">
              <span
                className={`rolling-reel ${shouldAnimate ? 'is-animated' : ''}`}
                style={{ transform: `translateY(-${digitIndex * 10}%)` }}
              >
                {DIGITS.map((d) => (
                  <span key={d} className="rolling-digit">
                    {d}
                  </span>
                ))}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}
