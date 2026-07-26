/**
 * The building manifest for THE STREET: one entry per real page on the site.
 * Single source of truth for components/TheStreet.tsx's building generation.
 * Order matters for getBuildingId() stability - append, don't reorder/remove.
 */

// Shared between components/TheStreet.tsx (client) and app/api/city-images/
// route.ts (server) - both must generate the identical deterministic filler-
// building layout, or a filler building's ID computed client-side won't
// match what the server re-derives to validate an upload placement against.
export const TRACK_HALF_LENGTH = 2333; // ~2.9 miles point-to-point - also keep in sync with party/presence.ts
export const DOWNTOWN_HALF_LENGTH = 680;

export interface StreetContentEntry {
  title: string;
  path: string;
  kind: "internal" | "external";
  color: number;
  // Slot is reserved but not rendered - see the RAW entry comment below for why.
  disabled?: boolean;
}

// Same palette THE STREET has always used - cyan/pink weighted, matching the
// original neon city aesthetic.
const NEON_COLORS = [0x00fff2, 0xff2e88, 0x8b5cf6, 0x00fff2, 0xff2e88, 0x39ff14, 0xffe15a];

function colorFor(i: number): number {
  return NEON_COLORS[i % NEON_COLORS.length];
}

const RAW: Array<[string, string, "internal" | "external", boolean?]> = [
  ["Coltrain", "/coltrain", "internal"],
  ["Cynthe", "/cynthe", "internal"],
  ["Floor Planner", "/floor-planner", "internal"],
  ["FPI-Minecraft: Findings", "/fpi-minecraft", "internal"],
  ["Garmin Training Analyzer", "/garmin", "internal"],
  ["Geneseo, IL", "/geneseo", "internal"],
  ["GitHub", "https://github.com/CrimsonCosmos", "external"],
  ["Ithkuil Project", "/ithkuil-project", "internal"],
  ["KLayout Point Align", "/klayout", "internal"],
  ["LLM CTF", "/llmctf", "internal"],
  ["LLM-OS", "/llm-os", "internal"],
  // Page was removed from the site (see "Remove Mars Walk from the homepage").
  // Kept as a disabled slot rather than deleted - every entry's world position
  // and building ID is derived from its array index (see getBuildingId), so
  // removing this entry would shift every entry after it to a new position
  // and silently reassign any already-placed visitor images to the wrong
  // building. disabled entries are skipped entirely at render time instead.
  ["Mars Walk", "/mars-walk", "internal", true],
  ["Never Ending Story", "/story/map", "internal"],
  ["Night Sky", "/night-sky", "internal"],
  ["Pace Calculator", "/pace", "internal"],
  ["Personal Websites", "/portfolios", "internal"],
  ["Pobanz Lessons", "https://pobanz-lessons.vercel.app", "external"],
  ["S&P 500 Calculator", "/sp500", "internal"],
  ["San Francisco", "/san-francisco", "internal"],
  ["Shoe Deals", "/shoes", "internal"],
  ["Suiko", "/suiko", "internal"],
  ["Track Runner", "/trackrunner", "internal"],
  ["UIS Track & Field", "/uis", "internal"],
  ["Virtual Fab", "/fab", "internal"],
  ["Website Stats", "/stats", "internal"],
  ["Things Written", "/writings", "internal"],
  ["Vehicle Dynamics Sim", "/vehicle-sim", "internal"],
];

export const STREET_CONTENT: StreetContentEntry[] = RAW.map(([title, path, kind, disabled], i) => ({
  title,
  path,
  kind,
  color: colorFor(i),
  disabled,
}));
