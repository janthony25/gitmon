// Shared between server (Node) and client (browser). Keep it dependency-free.

export const MAX_LEVEL = 100;

// XP awarded per developer action.
export const XP_REWARDS = {
  commit: 10,
  pr_merged: 50,
};

// Evolution thresholds: stage 0 at Lv1, stage 1 at Lv16, stage 2 at Lv36.
export const EVOLVE_LEVELS = [1, 16, 36];

// Total XP required to *reach* a level. Quadratic curve:
//   Lv2 = 5xp, Lv16 = 1,125xp (~112 commits), Lv36 = 6,125xp, Lv100 = 49,005xp.
export function xpForLevel(level) {
  const l = Math.max(1, Math.min(MAX_LEVEL, level));
  return 5 * (l - 1) * (l - 1);
}

export function levelFromXp(xp) {
  const l = Math.floor(Math.sqrt(Math.max(0, xp) / 5)) + 1;
  return Math.min(MAX_LEVEL, l);
}

export function stageForLevel(level) {
  if (level >= EVOLVE_LEVELS[2]) return 2;
  if (level >= EVOLVE_LEVELS[1]) return 1;
  return 0;
}

export function levelProgress(xp) {
  const level = levelFromXp(xp);
  if (level >= MAX_LEVEL) return { level, into: 0, needed: 0, pct: 1 };
  const base = xpForLevel(level);
  const next = xpForLevel(level + 1);
  return { level, into: xp - base, needed: next - base, pct: (xp - base) / (next - base) };
}

export const SPECIES = [
  {
    id: 'bytling',
    type: 'Fire',
    forms: ['Bytling', 'Bytorch', 'Kilobyrn'],
    blurb: 'A floating block of molten bytes. Its core burns hotter with every push to main.',
    color: '#f08030',
  },
  {
    id: 'gitpup',
    type: 'Normal',
    forms: ['Gitpup', 'Branchound', 'Mergewolf'],
    blurb: 'A loyal pup with a forked tail. Sniffs out merge conflicts before they happen.',
    color: '#8c7ae6',
  },
  {
    id: 'nullfin',
    type: 'Water',
    forms: ['Nullfin', 'Pointeel', 'Segfaultidon'],
    blurb: 'Swims through memory addresses. Nobody knows what it points to.',
    color: '#3d8bfd',
  },
  {
    id: 'forklet',
    type: 'Grass',
    forms: ['Forklet', 'Forkvine', 'Repotree'],
    blurb: 'A seedling that sprouts a new leaf for every fork. Grows into a whole repo.',
    color: '#4caf50',
  },
  {
    id: 'bugbit',
    type: 'Bug',
    forms: ['Bugbit', 'Debuggle', 'Stackmoth'],
    blurb: 'Feeds on stack traces. Strangely, the codebase has fewer bugs around it.',
    color: '#e6c229',
  },
];

export const SPECIES_BY_ID = Object.fromEntries(SPECIES.map((s) => [s.id, s]));

export function gitmonFormName(speciesId, xp) {
  const sp = SPECIES_BY_ID[speciesId];
  return sp.forms[stageForLevel(levelFromXp(xp))];
}

// Character appearance options.
export const SKIN_TONES = ['#ffdbb4', '#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#5c3a1e'];
export const HAIR_COLORS = ['#2b1d14', '#5a3825', '#a0522d', '#d9a441', '#e8e1d0', '#c0392b', '#3a6ea5', '#8e44ad'];
export const SHIRT_COLORS = ['#3d8bfd', '#e74c3c', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#34495e', '#ecf0f1'];
