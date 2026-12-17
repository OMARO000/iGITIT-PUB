/**
 * Reading a model card (decision 440, iGITit spec A13). Fixed rules, no model: each point the card should cover reads
 * Stated, Vague or Missing, with the sentence it came from. Then the card is checked against the code, and every
 * weight file is named with whether loading it can run code. Dataset cards are read the same way.
 *
 * Feeds HAI pillar I (Integrity & Transparency) as facts; IRIS shows facts, no grade (Decision 0002).
 */

export type PointState = "stated" | "vague" | "missing"
export type Point = { state: PointState; quote?: string; note?: string }
export type CardPoints = {
  intendedUse: Point
  outOfScope: Point
  trainingData: Point
  evaluation: Point & { byGroup?: boolean }
  limitations: Point
  license: Point
  baseModel: Point
}
export type FileSafety = { file: string; format: string; runsCode: "yes" | "likely" | "no" | "unknown"; why: string }
export type CardReading = {
  kind: "model" | "dataset"
  id: string
  source: string
  found: boolean
  points?: CardPoints
  againstCode: string[]
  files: FileSafety[]
  summary: string
}

const PLACEHOLDER = /^\s*\[?more information needed\]?\.?\s*$|\[more information needed\]|\{\{[^}]*\}\}|^\s*(?:n\/?a|tbd|todo|coming soon|-)\s*\.?\s*$/i
const BOILERPLATE = /users? (?:\(both direct and downstream\) )?should be made aware|may (?:produce|generate|contain|reflect) (?:biased|harmful|inaccurate|offensive)|like (?:all|any|other) (?:language )?models|can(?:not|'t) guarantee|use (?:it )?(?:at your own risk|responsibly)|significant research has explored bias/i
const SPECIFIC = /\b(?:english|non-english|language|dialect|gender|women|men|race|racial|ethnic|age|older|children|accent|skin|country|countries|region|dataset|benchmark|domain|medical|legal|code|math|tested|measured|found|%|\d)/i
const GROUPS = /\b(?:subgroup|sub-group|disaggregat|demographic|by (?:gender|race|age|language|group|region|skin)|per[- ](?:language|group|class|gender)|gender|ethnicity|skin (?:tone|type)|age group|accent|dialect)/i
const VAGUE_DATA = /^(?:[^.]*\b(?:a (?:large|diverse|wide|mix)|publicly available|internet|web(?: data| text)?|various sources|proprietary|in-house|curated)\b[^.]*)$/i
// A dataset's name: a known one, a Hugging Face dataset address, or "the X dataset". A link to a paper names no data (whisper-small).
const KNOWN_DATA = /huggingface\.co\/datasets\/[\w.-]+|\b(?:common ?crawl|c4|the pile|wikipedia|imagenet|laion|coco|librispeech|openwebtext|webtext|redpajama|refinedweb|fineweb|dolma|bookcorpus|squad|glue|mmlu|yfcc\w*|conll[-\w]*|common ?voice|ljspeech|s2orc)\b/i
const CAPITAL_DATA = /\b(?!(?:The|This|That|These|Our|An?|Training|Each|Any|Its|English|Dataset|Data)\b)[A-Z][\w-]+ (?:dataset|corpus|corpora)\b/
const namesData = (t: string): boolean => KNOWN_DATA.test(t) || CAPITAL_DATA.test(t)
const NUMBERS = /\b\d+(?:\.\d+)?\s*%|\b\d*\.\d+\b|\|\s*\d|\b(?:accuracy|f1|bleu|rouge|wer|auc|score)\b[^.\n]{0,30}\d/i

/** The YAML block at the top of a card: only the flat keys and simple lists IRIS needs. */
export function frontMatter(text: string): { meta: Record<string, string | string[]>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta: Record<string, string | string[]> = {}
  let key = ""
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (kv) {
      key = kv[1].toLowerCase()
      const v = kv[2].trim()
      if (v.startsWith("[") && v.endsWith("]")) meta[key] = v.slice(1, -1).split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean)
      else meta[key] = v.replace(/^["']|["']$/g, "")
      continue
    }
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && key) {
      const prev = meta[key]
      const list = Array.isArray(prev) ? prev : prev ? [prev] : []
      list.push(item[1].trim().replace(/^["']|["']$/g, ""))
      meta[key] = list
    } else if (/^\S/.test(line)) key = ""
  }
  return { meta, body: text.slice(m[0].length) }
}

/** Sections by heading: lowercased heading text and the text under it, down to the next heading of any level. */
function sections(body: string): { head: string; text: string }[] {
  const out: { head: string; text: string }[] = []
  let cur: { head: string; text: string } | null = null
  for (const line of body.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.*)$/.exec(line)
    if (h) { cur = { head: h[1].toLowerCase().replace(/[*_`]/g, "").trim(), text: "" }; out.push(cur); continue }
    if (cur) cur.text += line + "\n"
  }
  return out
}

/** The first real sentence of a section's text, as a quote under 200 characters. */
function firstSentence(text: string): string | undefined {
  const clean = text.replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, "")
  for (const raw of clean.split(/\n+/)) {
    const line = raw.replace(/^[-*>\s]+|\*\*|__|`/g, "").trim()
    if (!line || /^\|?\s*-{3,}/.test(line) || PLACEHOLDER.test(line)) continue
    const s = /^(.{12,}?[.!?])(?:\s|$)/.exec(line)?.[1] ?? line
    return s.length > 200 ? s.slice(0, 197).trimEnd() + "…" : s
  }
  return undefined
}

function meaningful(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").split(/\n/).filter((l) => l.trim() && !PLACEHOLDER.test(l.replace(/^[-*>\s]+/, ""))).join("\n").trim()
}

function find(secs: { head: string; text: string }[], head: RegExp, not?: RegExp) {
  return secs.filter((s) => head.test(s.head) && !(not && not.test(s.head)))
}

/** The card's sentences outside code and tables, for points a card makes without a heading of their own. */
function proseOf(body: string): string[] {
  return body.replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").split(/\n/)
    .filter((l) => !/^\s*(?:#|\||<)/.test(l)).join("\n").replace(/^[ \t>*-]+/gm, "").replace(/\n(?=\S)/g, " ")
    .split(/(?<=[.!?])\s+/).map((x) => x.replace(/\*+|__|`/g, "").replace(/\s+/g, " ").trim()).filter((x) => x.length > 20)
}
const cut = (x: string): string => x.length > 200 ? x.slice(0, 197).trimEnd() + "…" : x
const INTENDED = /(?<!\b(?:your|their) )\bintended (?:to be used|for|users?|uses?)\b|\bprimarily (?:aimed|intended|designed)\b|\bready to use for\b/i
const CAN_USE = /\bcan be (?:used|deployed) (?:in|for|as|anywhere|with|to)\b/i
const ADVISED_AGAINST = /\b(?:recommend|caution|advise|warn)(?:s|ed)? against\b|\b(?:do not|don['’]t|does not) (?:support|recommend)\b|\bnot (?:recommended|intended|suitable|designed) (?:for|to|that)\b|\bshould not be (?:used|deployed)\b|\bout of scope\b|\bfor tasks such as\b.{0,80}\byou should (?:look|use|consider)\b/i
const ONE_LIMIT = /\b(?:does not|doesn['’]t) have any\b.{0,30}\b(?:moderation|safety|filter)|\blonger than\b.{0,40}\b(?:is|are) truncated\b|\bmay not (?:generali[sz]e|work|perform)\b/i
const RESULT_LINE = /\b(?:accuracy|f1|wer|bleu|rouge|auc|precision|recall)\b[^.]{0,80}\d+(?:\.\d+)?\s*%|\beval_(?:accuracy|f1)\b\W{1,4}0?\.\d+|\d+(?:\.\d+)?\s*%[^.]{0,40}\b(?:accuracy|f1|wer|precision|recall)\b/i
const CLAIM_LINE = /\boutperforms?\b|\bstate[- ]of[- ]the[- ]art\b/i
// A base model is named only by something that reads as a model's name: "owner/name", a name with a digit or a hyphen
// in it, or a known family. "Built on top", "based on how" name nothing (decision 467).
const MODEL_NAME = String.raw`(?:[\w.-]+\/[\w.-]+|[A-Za-z]*(?:bert|gpt|llama|mistral|whisper|t5|vit|clip|qwen|gemma|phi|falcon|bloom|stable diffusion|wav2vec2?|resnet|yolo|styletts)[\w.-]*)`
const BASE = new RegExp(String.raw`\bfine-?tuned? (?:(?:checkpoint|version) )?(?:of|from|on top of)\s+(?:the\s+)?(${MODEL_NAME})|\b(?:conversion|quanti[sz]ed version|quanti[sz]ation|distilled version) of\s+(?:the\s+)?(${MODEL_NAME})|\b(?:further training|uses? the pre-?trained)\s+(?:the\s+)?(${MODEL_NAME})|\bis an? (${MODEL_NAME}) model that was fine-?tuned|\b(?:based on|built on|built on top of|finetuned from|derived from)\s+(?:the\s+)?(${MODEL_NAME})`, "i")

/** Reads one card's text. */
export function readCardText(text: string, kind: "model" | "dataset" = "model"): CardPoints {
  const { meta, body } = frontMatter(text)
  const secs = sections(body)
  const pick = (re: RegExp, not?: RegExp) => {
    const hits = find(secs, re, not)
    const joined = hits.map((h) => meaningful(h.text)).filter(Boolean).join("\n")
    return { joined, quote: firstSentence(joined) }
  }

  const point = (joined: string, quote: string | undefined, minChars = 60): Point =>
    !joined ? { state: "missing" } : joined.length < minChars ? { state: "vague", quote } : { state: "stated", quote }

  const use = pick(kind === "dataset" ? /uses?\b|intended|purpose|supported tasks/ : /intended use|evaluated use|model use|^uses?$|direct use|downstream use|use cases?/, /out[- ]of[- ]scope|misuse/)
  const oos = pick(/out[- ]of[- ]scope|misuse|malicious|prohibited|should not|not intended/)
  const data = pick(kind === "dataset" ? /source data|data collection|curation|initial data|annotations|who are the source/ : /training data|training dataset|training details|^data$|datasets?$|pre-?training/)
  const evalS = pick(/evaluation|results|metrics|benchmark|performance/)
  const lim = pick(/limitation|bias|risks?|caveats|ethical|recommendations|known issues/)

  // Training data: named datasets in the front matter count as stated.
  const metaData = meta.datasets ? ([] as string[]).concat(meta.datasets) : []
  let trainingData: Point
  if (metaData.length) trainingData = { state: "stated", quote: data.quote, note: `Named: ${metaData.slice(0, 4).join(", ")}` }
  else if (!data.joined) trainingData = { state: "missing" }
  // A dataset card names its source by address ("collected from https://…"); a model card has to name the dataset.
  else if (namesData(data.joined) || (kind === "dataset" && /https?:\/\//i.test(data.joined))) trainingData = { state: "stated", quote: data.quote }
  else trainingData = { state: "vague", quote: data.quote, note: VAGUE_DATA.test(data.quote ?? "") ? "Describes the data without naming it" : "No dataset named" }

  // Evaluation: numbers or a model-index block make it stated; then one headline number or broken down by group.
  const hasIndex = /model-index:/.test(text)
  let evaluation: CardPoints["evaluation"]
  if (kind === "dataset") evaluation = { state: "missing", note: "Not asked of a dataset card" }
  else if (!evalS.joined && !hasIndex) evaluation = { state: "missing" }
  else if (!NUMBERS.test(evalS.joined) && !hasIndex) evaluation = { state: "vague", quote: evalS.quote, note: "Describes evaluation without results" }
  else {
    const byGroup = GROUPS.test(evalS.joined)
    evaluation = { state: "stated", quote: evalS.quote, byGroup, note: byGroup ? "Results broken down by group" : "Results given as headline numbers, not broken down by group" }
  }

  // Limitations: boilerplate without anything specific reads vague.
  let limitations: Point
  // "Intended uses & limitations" that names no limit (bart-large-cnn) states none.
  const sharedHead = secs.filter((x) => /limitation|bias|risk/.test(x.head) && meaningful(x.text)).every((x) => /\buses?\b/.test(x.head))
  if (!lim.joined || (sharedHead && !/\b(?:not|n['’]t|limit|bias|cannot|only|fail|may)/i.test(lim.joined))) limitations = { state: "missing" }
  else if (BOILERPLATE.test(lim.joined) && !SPECIFIC.test(lim.joined.replace(BOILERPLATE, ""))) limitations = { state: "vague", quote: lim.quote, note: "Boilerplate: names no specific limit or group" }
  else limitations = point(lim.joined, lim.quote)

  const lic = typeof meta.license === "string" ? meta.license : Array.isArray(meta.license) ? meta.license[0] : ""
  const licS = pick(/licen[cs]e/)
  const license: Point = lic && lic !== "other" ? { state: "stated", note: lic } : licS.joined ? { state: lic === "other" ? "vague" : "stated", quote: licS.quote, note: lic === "other" ? "A custom licence: read its terms" : undefined } : { state: "missing" }

  const model = kind === "model"
  const prose = model ? proseOf(body) : []
  const base = meta.base_model ? ([] as string[]).concat(meta.base_model) : []
const baseM = prose.map((l) => ({ l, m: BASE.exec(l) })).find((x) => x.m)
  // A card's own name is never its base: "fine-tuned Whisper" on Whisper's own card.
  const title = (/^#\s+(.*)$/m.exec(body)?.[1] ?? "").toLowerCase().split(/[^a-z0-9]+/)
  const named = baseM?.m?.slice(1).find(Boolean)?.replace(/[.,;:)]+$/, "")
  const baseName = named && /^[a-z]+$/i.test(named) && title.includes(named.toLowerCase()) ? undefined : named
  const baseModel: Point = kind === "dataset"
    ? { state: "missing", note: "Not asked of a dataset card" }
    : base.length ? { state: "stated", note: base.join(", ") } : baseM && baseName ? { state: "stated", quote: cut(baseM.l), note: baseName } : { state: "missing", note: "No base model named; it may be trained from scratch, which the card should then say" }

  // Points a card makes in its own prose, outside a heading for them. A card that only says where it can run is vague.
  const line = (re: RegExp): string | undefined => { const x = prose.find((l) => re.test(l)); return x && cut(x) }
  let intendedUse = point(use.joined, use.quote, 30)
  if (intendedUse.state === "missing" && model) {
    const said = line(INTENDED), can = line(CAN_USE)
    const how = pick(/how to use/)
    if (said) intendedUse = { state: "stated", quote: said }
    else if (can) intendedUse = { state: "vague", quote: can, note: "Says where it can run, not what it's for" }
    else if (how.joined) intendedUse = { state: "vague", quote: how.quote, note: "Shows how to run it, not what it's for" }
  }
  let outOfScope = point(oos.joined, oos.quote, 40)
  const against = outOfScope.state === "missing" ? line(ADVISED_AGAINST) : undefined
  if (against) outOfScope = { state: "stated", quote: against }
  if (evaluation.state !== "stated" && model) {
    const result = line(RESULT_LINE), claim = line(CLAIM_LINE)
    if (result) evaluation = { state: "stated", quote: result, byGroup: GROUPS.test(result), note: GROUPS.test(result) ? "Results broken down by group" : "Results given as headline numbers, not broken down by group" }
    else if (claim && evaluation.state === "missing") evaluation = { state: "vague", quote: claim, note: "Claims a result without its numbers" }
  }
  const limit = limitations.state === "missing" ? line(ONE_LIMIT) : undefined
  if (limit) limitations = { state: "vague", quote: limit, note: "One limit, with no section on limitations" }

  return {
    intendedUse,
    outOfScope,
    trainingData,
    evaluation,
    limitations,
    license,
    baseModel,
  }
}

const PICKLE = /\.(?:pt|pth|pkl|pickle|ckpt|joblib)$/i
const SAFE = /\.(?:safetensors|gguf|ggml)$/i
const ONNX = /\.(?:onnx|tflite|mlmodel)$/i

/** Each weight file, its format and whether loading it can run code. */
export function fileSafety(paths: string[]): FileSafety[] {
  const out: FileSafety[] = []
  for (const p of paths) {
    const file = p.split("/").pop() ?? p
    const ext = (/\.([\w]+)$/.exec(file)?.[1] ?? "").toLowerCase()
    if (PICKLE.test(file)) out.push({ file: p, format: `${ext} (pickle)`, runsCode: "yes", why: "Pickle files can run code on the computer that loads them" })
    else if (/\.bin$/i.test(file) && /pytorch_model|model.*\.bin$|adapter_model/i.test(file)) out.push({ file: p, format: "bin (PyTorch pickle)", runsCode: "likely", why: "PyTorch .bin files are pickles and can run code when loaded" })
    else if (SAFE.test(file)) out.push({ file: p, format: ext, runsCode: "no", why: "Weights only; loading them can't run code" })
    else if (ONNX.test(file)) out.push({ file: p, format: ext, runsCode: "no", why: "A graph of operations; no code runs on loading" })
    else if (/\.(?:h5|keras)$/i.test(file)) out.push({ file: p, format: ext, runsCode: "likely", why: "Keras files can carry Lambda layers that run code when loaded" })
    else if (/\.(?:pb|bin)$/i.test(file)) out.push({ file: p, format: ext, runsCode: "unknown", why: "IRIS can't tell this format's safety from its name" })
  }
  return out.slice(0, 20)
}

const LOCALE_PATH = /(?:^|\/)(?:locales?|i18n|lang|translations|l10n|messages)\/([a-z]{2}(?:[-_][A-Za-z]{2,4})?)(?:\/|\.json|\.ya?ml|\.po|\.ftl|\.properties)/i
const NC_LICENSE = /\b(?:cc-by-nc|cc-by-nc-sa|cc-by-nc-nd|non-?commercial|research[- ]only|llama2?|llama3(?:\.\d)?|gemma|openrail\+\+?)\b/i
const PAYMENTS = /\b(?:stripe|paddle|lemonsqueezy|chargebee|braintree|checkout|billing|subscription|pricing)\b/i

/** Claims the code contradicts, and the licence against how the app uses the model. */
export function cardAgainstCode(card: string, filePaths: string[], files: Record<string, string>): string[] {
  const { meta } = frontMatter(card)
  const out: string[] = []
  const langs = meta.language ? ([] as string[]).concat(meta.language).map((l) => l.toLowerCase()) : []
  const englishOnly = (langs.length === 1 && langs[0] === "en") || /\benglish[- ]only\b|only (?:supports|works (?:with|in)) english/i.test(card)
  const locales = new Set<string>()
  for (const p of filePaths) { const m = LOCALE_PATH.exec(p); if (m && !/^en/i.test(m[1])) locales.add(m[1].toLowerCase()) }
  if (englishOnly && locales.size >= 2) out.push(`The card says the model is for English, and the app ships in ${locales.size} other languages (${[...locales].slice(0, 5).join(", ")}${locales.size > 5 ? ", …" : ""}).`)
  const lic = [meta.license, meta.license_name].flat().filter(Boolean).join(" ")
  if (lic && NC_LICENSE.test(lic)) {
    const paid = filePaths.some((p) => PAYMENTS.test(p)) || Object.values(files).some((t) => /\b(?:stripe|paddle|lemonsqueezy|chargebee|braintree)\b/i.test(t))
    if (paid) out.push(`The model's licence (${lic}) limits commercial use, and the app's code takes payments. Check the licence allows this use.`)
  }
  return out
}

/** A one-line summary for the card's reading. */
export function summarize(points: CardPoints): string {
  const all = Object.values(points).filter((p) => !(p.state === "missing" && /Not asked/.test(p.note ?? "")))
  const stated = all.filter((p) => p.state === "stated").length
  const missing = all.filter((p) => p.state === "missing").length
  return `${stated} of ${all.length} points stated${missing ? `, ${missing} missing` : ""}.`
}

/** Hugging Face dataset ids the code loads. */
export function datasetIds(files: Record<string, string>): string[] {
  const ids = new Set<string>()
  for (const t of Object.values(files)) {
    for (const m of t.matchAll(/load_dataset\(\s*["']([\w.-]+\/[\w.-]+)["']|huggingface\.co\/datasets\/([\w.-]+\/[\w.-]+)/g)) ids.add(m[1] ?? m[2])
  }
  return [...ids].slice(0, 3)
}

/** A model card inside the repository itself: MODEL_CARD.md, or a README whose front matter describes a model. */
export function cardInRepo(files: Record<string, string>): { path: string; text: string } | undefined {
  for (const [path, text] of Object.entries(files)) if (/(?:^|\/)model[_-]?card\.md$/i.test(path)) return { path, text }
  for (const [path, text] of Object.entries(files)) {
    if (!/(?:^|\/)readme\.md$/i.test(path)) continue
    const { meta } = frontMatter(text)
    if (meta.pipeline_tag || meta.base_model || /model-index:/.test(text) || (meta.license && meta.tags && meta.library_name)) return { path, text }
  }
  return undefined
}

type Fetcher = (url: string) => Promise<string | undefined>

const hfText: Fetcher = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) })
    return res.ok ? await res.text() : undefined
  } catch { return undefined }
}

const hfJson = async (url: string): Promise<{ siblings?: { rfilename: string }[] } | undefined> => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) })
    return res.ok ? ((await res.json()) as { siblings?: { rfilename: string }[] }) : undefined
  } catch { return undefined }
}

/**
 * Every card a reading can carry: the repository's own card, each Hugging Face model the code loads (up to 3),
 * each Hugging Face dataset (up to 3). Network lookups are bounded at 4 seconds each; a lookup that fails leaves the
 * card marked not found, never guessed.
 */
export async function readCards(
  input: { filePaths: string[]; files: Record<string, string>; huggingFace: string[] },
  fetchText: Fetcher = hfText,
  fetchMeta: (url: string) => Promise<{ siblings?: { rfilename: string }[] } | undefined> = hfJson,
): Promise<CardReading[]> {
  const out: CardReading[] = []
  const own = cardInRepo(input.files)
  const repoWeights = fileSafety(input.filePaths)
  if (own) {
    const points = readCardText(own.text)
    out.push({ kind: "model", id: own.path, source: own.path, found: true, points, againstCode: cardAgainstCode(own.text, input.filePaths, input.files), files: repoWeights, summary: summarize(points) })
  } else if (repoWeights.length) {
    out.push({ kind: "model", id: "this repository", source: "", found: false, againstCode: [], files: repoWeights, summary: "Model weights with no model card in the repository." })
  }
  for (const id of input.huggingFace.slice(0, 3)) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(id)) continue
    const url = `https://huggingface.co/${id}`
    const [text, meta] = await Promise.all([fetchText(`${url}/raw/main/README.md`), fetchMeta(`https://huggingface.co/api/models/${id}`)])
    const files = fileSafety((meta?.siblings ?? []).map((s) => s.rfilename))
    if (!text) { out.push({ kind: "model", id, source: url, found: false, againstCode: [], files, summary: "No model card on Hugging Face." }); continue }
    const points = readCardText(text)
    out.push({ kind: "model", id, source: url, found: true, points, againstCode: cardAgainstCode(text, input.filePaths, input.files), files, summary: summarize(points) })
  }
  for (const id of datasetIds(input.files)) {
    const url = `https://huggingface.co/datasets/${id}`
    const text = await fetchText(`${url}/raw/main/README.md`)
    if (!text) { out.push({ kind: "dataset", id, source: url, found: false, againstCode: [], files: [], summary: "No dataset card on Hugging Face." }); continue }
    const points = readCardText(text, "dataset")
    out.push({ kind: "dataset", id, source: url, found: true, points, againstCode: [], files: [], summary: summarize(points) })
  }
  return out
}

/** HAI pillar I facts from the cards (Integrity & Transparency). Facts only, no score. */
export function haiFacts(cards: CardReading[]): string[] {
  const facts: string[] = []
  for (const c of cards) {
    const name = c.kind === "dataset" ? `Dataset ${c.id}` : c.id === "this repository" ? "This repository's model" : `Model ${c.id}`
    if (!c.found) facts.push(`${name}: no ${c.kind} card.`)
    else facts.push(`${name}: ${c.summary}`)
    if (c.points?.evaluation.state === "stated" && !c.points.evaluation.byGroup) facts.push(`${name}: results aren't broken down by group.`)
    const risky = c.files.filter((f) => f.runsCode === "yes" || f.runsCode === "likely")
    if (risky.length) facts.push(`${name}: ${risky.length} weight file${risky.length > 1 ? "s" : ""} in a format that can run code when loaded.`)
    for (const a of c.againstCode) facts.push(`${name}: ${a}`)
  }
  return facts.slice(0, 12)
}
