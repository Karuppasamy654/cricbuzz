/**
 * Deterministic team colour pairs and original geometric crest variants.
 * No real league or franchise logos are used.
 */

const TEAM_PALETTES = [
  {
    primary: '#1df28f', // electric green
    secondary: '#22d3ee', // cyan
    inkDark: '#041a10',
    primaryLight: '#0a7a4f',
    secondaryLight: '#0e7490',
    crestVariant: 'chevron'
  },
  {
    primary: '#ff3d9a', // hot magenta
    secondary: '#f7c948', // gold
    inkDark: '#1c0512',
    primaryLight: '#be185d',
    secondaryLight: '#b45309',
    crestVariant: 'diamond'
  },
  {
    primary: '#22d3ee', // cyan
    secondary: '#f7c948', // gold
    inkDark: '#03171c',
    primaryLight: '#0e7490',
    secondaryLight: '#a16207',
    crestVariant: 'shield'
  },
  {
    primary: '#f7c948', // gold
    secondary: '#1df28f', // electric green
    inkDark: '#1a1302',
    primaryLight: '#a16207',
    secondaryLight: '#0b7a4b',
    crestVariant: 'hex'
  }
];

function hashTeamName(name) {
  const s = String(name || 'team').toLowerCase().trim();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

export function getTeamInitials(name, fallback = 'TM') {
  if (!name) return fallback;
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return String(name).slice(0, 2).toUpperCase();
}

export function getTeamPair(teamAName, teamBName) {
  const idxA = hashTeamName(teamAName) % TEAM_PALETTES.length;
  let idxB = hashTeamName(teamBName) % TEAM_PALETTES.length;
  // Always ensure opposing teams have visually distinct accent pairs.
  if (idxB === idxA) {
    idxB = (idxA + 1) % TEAM_PALETTES.length;
  }
  return {
    teamA: TEAM_PALETTES[idxA],
    teamB: TEAM_PALETTES[idxB]
  };
}
