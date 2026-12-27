import { getTeamInitials } from '../utils/teamTheme.js';

/**
 * Original geometric SVG crest using deterministic team colour pairs.
 * Decorative emblem paired with visible team short codes / names.
 */
export default function TeamCrest({ name, shortCode, palette, size = 34, side = 'left' }) {
  const label = (shortCode || getTeamInitials(name, 'TM')).slice(0, 3).toUpperCase();
  const primary = palette?.primary || '#1df28f';
  const secondary = palette?.secondary || '#22d3ee';
  const variant = palette?.crestVariant || (side === 'left' ? 'shield' : 'diamond');
  const gradId = `crest-${side}-${label.replace(/[^A-Z0-9]/g, '')}`;

  return (
    <span
      className="team-crest-badge"
      style={{
        width: size,
        height: size,
        '--crest-primary': primary,
        '--crest-secondary': secondary
      }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 40 40" width={size} height={size} focusable="false">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={primary} />
            <stop offset="100%" stopColor={secondary} />
          </linearGradient>
        </defs>

        {variant === 'diamond' ? (
          <path
            d="M20 2.5 L37.5 20 L20 37.5 L2.5 20 Z"
            fill="#0b1526"
            stroke={`url(#${gradId})`}
            strokeWidth="2.6"
          />
        ) : variant === 'hex' ? (
          <path
            d="M20 2.5 L35 11 L35 29 L20 37.5 L5 29 L5 11 Z"
            fill="#0b1526"
            stroke={`url(#${gradId})`}
            strokeWidth="2.6"
          />
        ) : variant === 'chevron' ? (
          <path
            d="M5 7 L20 3 L35 7 L35 24 L20 37.5 L5 24 Z"
            fill="#0b1526"
            stroke={`url(#${gradId})`}
            strokeWidth="2.6"
          />
        ) : (
          <path
            d="M20 3 L34.5 8 L33 24 C32 30.5 26 35 20 37.5 C14 35 8 30.5 7 24 L5.5 8 Z"
            fill="#0b1526"
            stroke={`url(#${gradId})`}
            strokeWidth="2.6"
          />
        )}

        <path
          d="M9 28 L31 12"
          stroke={primary}
          strokeOpacity="0.22"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <text
          x="20"
          y="23.5"
          textAnchor="middle"
          fill="#f8fbff"
          fontFamily="'Barlow Condensed', 'Inter', sans-serif"
          fontWeight="800"
          fontSize={label.length >= 3 ? '11.5' : '13.5'}
          letterSpacing="0.04em"
        >
          {label}
        </text>
      </svg>
    </span>
  );
}
