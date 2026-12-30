/**
 * The HAI Standard v1.1 (OMARO PBC): nine pillars, each with what a code reading found, in words.
 * No numbers (IRIS decision 558): readings made before 2026-12-30 still hold a score, which nothing shows.
 * Readings made before 2026-11-08 used letter keys and a "Resilience" pillar in place of VIII Independent Audit;
 * haiOf maps them onto the standard's numbering and leaves VIII out.
 */
export const HAI_PILLARS = [
  { id: "I", name: "Integrity & Transparency" },
  { id: "II", name: "Accountability Chain" },
  { id: "III", name: "Safety & Robustness" },
  { id: "IV", name: "Equality & Non-Discrimination" },
  { id: "V", name: "Human Override & Control" },
  { id: "VI", name: "Use Limits & Proportionality" },
  { id: "VII", name: "Data Ownership & Empowerment" },
  { id: "VIII", name: "Independent Audit" },
  { id: "IX", name: "Human Dignity Across the Full Stack" },
] as const

export type PillarFinding = { score?: number; finding: string }
const LEGACY: Record<string, string> = { I: "I", A: "II", S: "III", E: "IV", C: "V", U: "VI", E2: "VII", D: "IX" }

/** The reading's pillars keyed I to IX, from either form. */
export function haiOf(analysis: Record<string, unknown>): Record<string, PillarFinding> {
  const hai = analysis.hai as Record<string, PillarFinding> | undefined
  if (hai && typeof hai === "object") return hai
  const old = analysis.rescue as Record<string, PillarFinding> | undefined
  const out: Record<string, PillarFinding> = {}
  if (old && typeof old === "object") for (const [k, v] of Object.entries(old)) if (LEGACY[k] && v) out[LEGACY[k]] = v
  return out
}

/** What the reading found for a pillar, in words. Older readings said a pillar was "held at" a number; that part goes. */
export const findingText = (v: PillarFinding | undefined): string => (v?.finding ?? "").replace(/\s*;\s*pillar held at[^.]*/gi, "").trim()
