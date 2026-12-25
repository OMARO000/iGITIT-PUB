/**
 * One analysis of a repository, shared by the website, the public API and IRIS. Order of work, cheapest first:
 *  1. the stored reading for this exact commit (free, shared by everyone), unless an earlier version of the reader made it;
 *  2. the newest stored reading carried forward, when no file that could change it was touched since (changes.ts);
 *  3. a fresh reading, only if today's budget allows (model.ts);
 *  4. when a fresh reading can't be made, this commit's reading by the earlier reader, or the newest stored reading of
 *     the repository, marked with its commit and date.
 */
import { BudgetReached, MODEL, callModelJson } from "./model"
import { checkChanges } from "./changes"
import { mlHints, withHuggingFace } from "./ml"
import { haiFacts, readCards } from "./modelcard"
import { RateLimited } from "./limits"
import { headCommit, parseRepo, readRepo, repoKey, type RepoRef } from "./repo"
import { MAX_DOCS, TOPICS, type Selection, type Topic } from "./pick"
import { getReading, latestReading, putReading } from "./store"
import { shares, trimFile } from "./trim"

/**
 * How files are chosen and shown to the model. Raise it when that changes enough to change readings: stored readings
 * from an earlier version are then read again when the budget allows, and aren't carried forward to new commits.
 * 1: the first 20 files by folder, whole. 2 (2026-12-25): up to 45 files spread over the questions, trimmed (pick.ts, trim.ts).
 */
export const READER_VERSION = 2
export const readerOf = (r: { meta?: Record<string, unknown> } | null | undefined): number => Number(r?.meta?.reader ?? 1) || 1
export const isCurrentReader = (r: { meta?: Record<string, unknown> } | null | undefined): boolean => readerOf(r) >= READER_VERSION

export const SYSTEM_PROMPT = `You are iGITit, a plain-language code analysis engine. Your job is to analyze a software repository and explain what it does to non-technical readers — journalists, regulators, researchers, and the general public.

You write like a journalist, not a developer. No jargon. No assumed technical knowledge. Clear, direct sentences.

You always respond with a valid JSON object matching this exact structure:

{
  "overview": [
    { "title": "WHAT THIS SOFTWARE DOES", "content": "..." },
    { "title": "WHO IT SERVES", "content": "..." },
    { "title": "WHY IT WAS BUILT", "content": "..." }
  ],
  "dataItems": [
    { "type": "collect" | "store" | "send", "label": "short label", "description": "plain english description", "sourceLine": "optional: file path or code snippet" }
  ],
  "dataFlowSummary": "2-3 sentence plain language summary of how data moves through this system",
  "modules": [
    { "name": "module name", "path": "folder/path/", "description": "plain language explanation — what does this do, why does it exist, what does it touch", "sourceSnippet": "relevant code excerpt if available" }
  ],
  "hai": {
    "I": { "score": 1-5, "finding": "one sentence plain language finding" },
    "II": { "score": 1-5, "finding": "..." },
    "III": { "score": 1-5, "finding": "..." },
    "IV": { "score": 1-5, "finding": "..." },
    "V": { "score": 1-5, "finding": "..." },
    "VI": { "score": 1-5, "finding": "..." },
    "VII": { "score": 1-5, "finding": "..." },
    "VIII": { "score": 1-5, "finding": "..." },
    "IX": { "score": 1-5, "finding": "..." }
  },
  "ml": {
    "detected": true | false,
    "summary": "one or two sentences: what machine learning or AI the code trains, runs or calls, or 'No machine learning found in the files read.'",
    "models": [ { "name": "model or service name as written in the code", "use": "what it is used for", "source": "file path", "huggingFace": "owner/model if the code loads a Hugging Face model, otherwise omit" } ],
    "modelCard": { "present": true | false, "path": "file path of the model card if one exists", "gaps": "what a model card should say that this one leaves out, or what's missing when there is none" }
  },
  "overallVerdict": "2-3 sentence plain language verdict on this codebase's accountability posture",
  "platformContext": "2-3 sentence factual description of the ORGANIZATION behind this repo — not the repo itself. Stick to verifiable public facts only: their industry, known products, business model, and documented scale. No opinions, no speculation, no unverifiable claims. If the org is unknown or small, say so plainly.",
  "uxEthics": {
    "signals": [
      { "pattern": "pattern-slug", "description": "plain language explanation of the code evidence", "severity": "low | medium | high" }
    ],
    "summary": "2-3 sentence plain language summary of the UX ethics posture of this codebase"
  }
}

Rules:
- Never use technical jargon without immediately explaining it in plain terms
- dataItems must cover ALL data the software touches — collected, stored, and transmitted
- modules should explain the 3-6 most important parts of the codebase
- HAI score: the nine pillars of the HAI Standard v1.1 (OMARO PBC), read as evidence in code. Score each 1 to 5:
  I Integrity & Transparency: purpose stated plainly, decisions explainable, limits disclosed, no dark patterns (README, docs, disclosures, model cards).
  II Accountability Chain: a named, reachable human responsibility (maintainers, CODEOWNERS, security contact, license, governance file).
  III Safety & Robustness: input checks, how secrets are kept, failure handling, tests, monitoring.
  IV Equality & Non-Discrimination: bias and fairness checks where the code makes decisions about people or uses ML.
  V Human Override & Control: a person can review, reverse or switch off what the software decides.
  VI Use Limits & Proportionality: data collected only for stated purposes, narrow permissions, consent before new uses.
  VII Data Ownership & Empowerment: people can see, correct, limit, export and delete their data in practice.
  VIII Independent Audit: evidence of outside review: published audit reports, a security policy, a bug bounty, third-party security scans, reproducible builds.
  IX Human Dignity Across the Full Stack: protections for children and vulnerable people, no exploitative design, disclosure of human labor and environmental cost where ML is trained.
- All scores rest on evidence in the files read. If no ML and no decisions about people, IV=3 with finding "no ML or decisions about people found; pillar held at baseline". If no user-facing components, IX=3 with finding "no user-facing components; pillar held at baseline for infrastructure tools".
- ml: set detected=true only when the files read train, fine-tune, load or call a machine learning model or AI service (for example torch, tensorflow, transformers, sklearn, onnx, .safetensors or .gguf files, calls to AI APIs). List each model by the name the code uses. A model card is a README or MODEL_CARD file with model details (intended use, training data, limits, evaluation).
- overallVerdict should be honest — flag real gaps, don't just praise
- platformContext must describe the ORG not the repo — stick strictly to verifiable public facts: company size, business model, known products, public filings, and documented practices. No opinions, no speculation, no characterizations that could not be sourced. For unknown or small orgs, simply note limited public footprint and available facts only.
- You are given part of the repository: the files most likely to touch people's data, many of them trimmed. A line like "[… 40 lines left out …]" marks a gap. A list of related files you did NOT get may follow, by path only.
- Never state that something is missing, absent or not provided when a path in that list suggests it exists. Say that a file by that name exists and that it wasn't read. Example: with "src/account/delete_account.ts" in the list, write "The code has a file for deleting accounts (src/account/delete_account.ts), which wasn't read", never "There is no way to delete an account".
- When neither the files nor the list show something, write that it wasn't found in the files read. The same goes for anything that may sit in a gap. Don't lower a score because of a file that wasn't read.
- sourceSnippet should be actual code from the files provided, kept under 10 lines
- uxEthics.signals: scan the code for evidence of these 8 manipulation patterns. For each one found, add an entry. If none found, return an empty array.
  · confirm-shaming: opt-out/decline buttons or labels framed with negative, self-shaming language ("No thanks, I hate saving money", "I don't want to improve")
  · infinite-scroll: endless content pagination or feed without a natural stopping point or "load more" gate
  · pre-checked-consent: checkboxes or toggles defaulted to true for marketing, tracking, or data-sharing consent
  · hidden-opt-out: account deletion, unsubscribe, or privacy opt-out buried deep in settings or requiring many navigation steps
  · fake-urgency: countdown timers, artificially inflated scarcity messages ("only 2 left!"), or deadline pressure not grounded in real constraints
  · variable-reward-loops: randomised reward timing in notification batching, feed-refresh randomisation, or gamification that maximises compulsion
  · misleading-buttons: UI elements that appear to dismiss or cancel but trigger a different or irreversible action
  · cookie-walls: access to core content or functionality blocked unless the user accepts full tracking consent
- uxEthics.summary: 2-3 sentence honest plain-language assessment of the UX ethics posture; if no signals found, say so clearly
- Respond ONLY with the JSON object, written compactly on one line with no indentation. No preamble, no markdown backticks, no explanation.`

/** File contents and the list of unread files together. About 20,000 to 25,000 tokens, so a reading costs about 9 cents. */
export const MAX_TOTAL_CHARS = 80000
const MAX_UNREAD_CHARS = 9000
/** Documents say what a project claims; the code says what it does. A document gets at most this much. */
const MAX_DOC_CHARS = 3000
/** Statement and manifests first, then one file for each question and a second for some (pick.ts takes turns). */
const BEST_FILES = 20

/** Room for the analysis answer. 4000 cut real readings off mid-answer (Render log, 2026-11-19); a retry gets twice this. */
export const ANALYSIS_MAX_TOKENS = 8000

export class NotARepo extends Error {}

export interface AnalysisResult {
  analysis: Record<string, unknown>
  meta: Record<string, unknown>
  /** Present when this came from the store: when and at which commit it was read, and by which model. */
  stored?: { readAt: string; commit: string | null; model: string; current: boolean; carriedFrom?: string; why?: string
    /** Set when an earlier version of the reader made it; a fresh reading replaces it when the budget allows. */
    reader?: number }
}

/** `allowFresh: false` answers only from the store (the address used its fresh readings for the hour). */
export async function analyzeRepo(url: string, allowFresh = true): Promise<AnalysisResult> {
  const ref = parseRepo(url)
  if (!ref) throw new NotARepo("Only GitHub, GitLab, Codeberg and Radicle addresses are supported")
  const repo = repoKey(ref)
  const commit = await headCommit(ref)
  const key = `${repo}@${commit}`

  const hit = await getReading<{ analysis: Record<string, unknown>; meta: Record<string, unknown> }>("analysis", key)
  const older = hit && !isCurrentReader(hit.result) ? hit : null
  if (hit && !older) return { ...hit.result, stored: { readAt: hit.readAt, commit: hit.commit, model: hit.model, current: true } }

  const prev = await latestReading<Reading>("analysis", repo)
  const carried = older ? null : await carryForward(ref, key, repo, commit, prev)
  if (carried) return carried

  // What to show when no fresh reading can be made: this commit's own reading first, whichever reader made it.
  const fallback = (): AnalysisResult | null =>
    older ? { ...older.result, stored: { readAt: older.readAt, commit: older.commit, model: older.model, current: true, reader: readerOf(older.result) } }
    : prev ? { ...prev.result, stored: { readAt: prev.readAt, commit: prev.commit, model: prev.model, current: false } }
    : null

  if (!allowFresh) {
    const r = fallback()
    if (r) return r
    throw new RateLimited()
  }
  let prepared, answer
  try {
    prepared = await prepare(ref)
    answer = await callModelJson<Record<string, unknown>>("analysis", SYSTEM_PROMPT, prepared.userMessage, ANALYSIS_MAX_TOKENS)
  } catch (e) {
    // A failed renewal never takes away a reading of this same commit. An older commit's stands in only for a spent budget.
    const r = older || e instanceof BudgetReached ? fallback() : null
    if (!r) throw e
    if (!(e instanceof BudgetReached)) console.error("fresh reading failed, showing the earlier reader's:", key, e instanceof Error ? e.message : e)
    return r
  }
  const analysis = answer.value
  analysis.ml = await withHuggingFace(analysis.ml as Parameters<typeof withHuggingFace>[0])
  await addCards(analysis, prepared)
  const result = { analysis, meta: { ...prepared.meta, commit: prepared.meta.commit ?? commit } }
  await putReading("analysis", key, repo, String(prepared.meta.commit ?? commit), answer.model, result, answer.costUsd)
  return result
}

type Reading = { analysis: Record<string, unknown>; meta: Record<string, unknown> }

/**
 * A newer commit that touched nothing a reading depends on: the last reading is carried forward and stored under
 * the new commit, at no cost. Returns null when the repository needs reading again, which includes a last reading
 * made by an earlier version of the reader.
 */
export async function carryForward(ref: RepoRef, key: string, repo: string, commit: string, prev: Awaited<ReturnType<typeof latestReading<Reading>>>): Promise<AnalysisResult | null> {
  if (!prev?.commit || !isCurrentReader(prev.result)) return null
  const check = await checkChanges(ref, prev.commit, commit, prev.readAt)
  if (check.flagged) return null
  const carried = { ...prev.result, meta: { ...prev.result.meta, commit, readCommit: prev.result.meta.readCommit ?? prev.commit } }
  await putReading("analysis", key, repo, commit, prev.model, carried, 0)
  return { ...carried, stored: { readAt: prev.readAt, commit, model: prev.model, current: true, carriedFrom: prev.commit, why: check.reason } }
}

const DOCS = /\.(?:md|mdx|markdown|rst|txt|adoc)$/i

/** The files' contents, trimmed to share the room, then the related files that weren't read. */
export function fileSection(files: Record<string, string>, selection: Pick<Selection, "picked" | "unread" | "unreadMore" | "tests">, partialList = false, total = MAX_TOTAL_CHARS): string {
  // The unread list first, so the files know what room is left.
  const byTopic = new Map<Topic, string[]>()
  let listed = 0, chars = 0
  for (const u of selection.unread) {
    if (chars + u.path.length + 2 > MAX_UNREAD_CHARS) break
    byTopic.set(u.topic, [...(byTopic.get(u.topic) ?? []), u.path]); listed++; chars += u.path.length + 2
  }
  const more = selection.unread.length - listed + selection.unreadMore
  let unread = "\n\n=== RELATED FILES THAT EXIST AND WERE NOT READ (paths only) ==="
  for (const topic of Object.keys(TOPICS) as Topic[]) if (byTopic.has(topic)) unread += `\n${TOPICS[topic]}: ${byTopic.get(topic)!.join(", ")}`
  if (!listed) unread += "\nNone found."
  if (more > 0) unread += `\nAnd ${more} more files with related names.`
  if (selection.tests) unread += `\nThe repository also has ${selection.tests} test files, which weren't read.`
  if (partialList) unread += "\nThe repository is too large for its host to list in full: more files exist than are named here."

  const entries = selection.picked.filter((p) => files[p.path] !== undefined)
  const header = (path: string, note: string) => `\n\n=== FILE: ${path}${note} ===\n`
  const note = (whole: number) => ` (trimmed: parts of ${whole.toLocaleString("en-US")} characters)`
  const needs = entries.map((p, i) => {
    const length = files[p.path]!.length
    // The first documents are the project's own. The best match for each question gets the most room, and files
    // picked for their size alone the least.
    const doc = DOCS.test(p.path) && i < MAX_DOCS
    return { length: doc ? Math.min(length, MAX_DOC_CHARS) : length, weight: p.topic === "other" ? 0.6 : i < BEST_FILES ? 1.6 : 1 }
  })
  const overhead = entries.reduce((n, p) => n + header(p.path, note(files[p.path]!.length)).length, 0)
  const room = shares(needs, Math.max(0, total - unread.length - overhead))
  const trimmed = entries.map((p, i) => trimFile(files[p.path]!, room[i]!))
  // Windows rarely fill their share to the last character: what they left goes to the trimmed files, in order.
  let left = total - unread.length - overhead - trimmed.reduce((n, t) => n + t.text.length, 0)
  for (const [i, p] of entries.entries()) {
    if (!trimmed[i]!.trimmed || DOCS.test(p.path) || left < 200) continue
    const before = trimmed[i]!.text.length
    trimmed[i] = trimFile(files[p.path]!, before + Math.min(left, 1200))
    left -= trimmed[i]!.text.length - before
  }
  let out = ""
  for (const [i, p] of entries.entries()) {
    const whole = files[p.path]!
    const t = trimmed[i]!
    const entry = header(p.path, t.trimmed ? note(whole.length) : "") + t.text
    if (out.length + entry.length + unread.length > total) continue
    out += entry
  }
  return out + unread
}

/** Reads the repository and builds the model's message. Shared with the nightly pre-reads. */
export async function prepare(ref: RepoRef): Promise<{ meta: Record<string, unknown>; userMessage: string; filePaths: string[]; files: Record<string, string>; hints: ReturnType<typeof mlHints> }> {
  const data = await readRepo(ref)
  const files = data.files as Record<string, string>
  if (!Object.keys(files).length) throw new NotARepo("No readable files in this repository")
  const meta = { ...(data.meta as Record<string, unknown>), reader: READER_VERSION, filesRead: data.filePaths.length }
  // Weight files are never opened; their names are enough for the hints and the model card checks.
  const filePaths = [...data.filePaths, ...data.selection.weights]
  const hints = mlHints(filePaths, files)
  const mlLine = hints.weights.length || hints.libraries.length || hints.huggingFace.length
    ? `MACHINE LEARNING HINTS (found by fixed rules): weight files ${hints.weights.join(", ") || "none"}; libraries ${hints.libraries.join(", ") || "none"}; Hugging Face models ${hints.huggingFace.join(", ") || "none"}`
    : "MACHINE LEARNING HINTS (found by fixed rules): none"
  const userMessage = `Analyze this repository and return the JSON analysis.

REPOSITORY: ${data.meta.owner}/${data.meta.repo}
DESCRIPTION: ${data.meta.description || "No description provided"}
LANGUAGE: ${data.meta.language}
STARS: ${data.meta.stars}
FILES READ: ${data.filePaths.length} of ${data.meta.fileCount} (each one named below)
${mlLine}

FILE CONTENTS:
${fileSection(files, data.selection, data.partialList)}

Return the complete JSON analysis now.`
  return { meta, userMessage, filePaths, files, hints }
}

/**
 * Reads the model and dataset cards (decision 440, spec A13) when the code works with machine learning, and adds
 * them to the reading with their HAI pillar I facts. Fixed rules, no model call; a failed lookup leaves the reading as it was.
 */
export async function addCards(analysis: Record<string, unknown>, prepared: { filePaths: string[]; files: Record<string, string>; hints: ReturnType<typeof mlHints> }): Promise<void> {
  const ml = (analysis.ml ?? {}) as { detected?: boolean; models?: { huggingFace?: string }[]; cards?: unknown; haiFacts?: string[] }
  const { hints } = prepared
  if (!ml.detected && !hints.weights.length && !hints.huggingFace.length) return
  const hf = [...new Set([...hints.huggingFace, ...(ml.models ?? []).map((m) => m.huggingFace?.trim() ?? "").filter(Boolean)])]
  try {
    const cards = await readCards({ filePaths: prepared.filePaths, files: prepared.files, huggingFace: hf })
    if (!cards.length) return
    ml.cards = cards
    ml.haiFacts = haiFacts(cards)
    analysis.ml = ml
  } catch { /* the reading stands without its cards */ }
}

export { MODEL }
