/**
 * Which files of a repository to read. Pure and deterministic: the full list of paths (with sizes, where the host
 * gives them) goes in; a balanced set comes out, spread over the questions a reading answers. Used by every host.
 *
 *  1. Files that say little about what the code does are left out: tests, copies of other projects, generated and
 *     minified files, lock files, translations, type declarations, images, styles.
 *  2. Each remaining path is split into whole words (camelCase, snake_case, kebab-case, plurals folded) and scored
 *     for each question. A word in the file's name counts more than one in a folder's; a word that a large share of
 *     the repository uses counts less.
 *  3. Questions take turns choosing their best file, up to their share. Each choice lowers the score of its
 *     neighbours in the same folder and package, so one busy folder can't fill the set.
 *  4. Room left over goes to the next best matches, then to the largest source files of the main product.
 */

export interface RepoFile { path: string; size?: number }

/**
 * 45 files share the message's 80,000 characters at about 1,600 each: enough for a file's opening and the few places
 * that touch people's data. It also keeps a GitHub reading under 50 requests, about 100 readings an hour on one token.
 */
export const MAX_FILES = 45
/** A repository with few matches is read to this many files, the matches getting more room each. */
export const MIN_FILES = 30
/** Matching files named to the model although they weren't read. */
export const MAX_UNREAD = 150
export const MAX_DOCS = 5
/** Bigger files are data or generated code far more often than something written by hand. */
export const MAX_FILE_BYTES = 400_000

export const TOPICS = {
  statement: "The project's own statement",
  start: "Where it starts and what it is built on",
  in: "What comes in",
  kept: "What is kept",
  leaves: "What leaves",
  control: "What people can do",
  secrets: "Secrets and encryption",
} as const
export type Topic = keyof typeof TOPICS

export interface Picked { path: string; topic: Topic | "other" }
export interface Selection {
  picked: Picked[]
  /** Paths that match a topic and weren't picked, best first, at most MAX_UNREAD. */
  unread: { path: string; topic: Topic }[]
  /** How many more matched beyond `unread`. */
  unreadMore: number
  /** Machine learning weight files: never opened, named so their safety can be judged. */
  weights: string[]
  tests: number
}

// --- What is left out ----------------------------------------------------------------------------------------

const TEST_DIRS = /(?:^|\/)(?:tests?|__tests?__|specs?|e2e|testing|testdata|spec[-_]data|test[-_](?:utils?|helpers?|support|data)|fixtures?|__fixtures__|mocks?|__mocks__|stubs|snapshots|__snapshots__|stor(?:y|ies)|storybook|\.storybook|cypress|playwright|androidTest|bench(?:mark)?s?)\//i
const TEST_FILES = /(?:[._-](?:tests?|specs?|e2e|stories|story|mocks?|fixtures?|bench)\.[^/]+|(?:^|\/)(?:test|mock|fake)[_-][^/]*|[a-z0-9](?:Tests?|Spec|TestCase)\.(?:java|kt|kts|swift|cs|scala|php|m|dart|groovy))$/
export const COPIED_DIRS = /(?:^|\/)(?:node_modules|bower_components|vendor|vendored|third[-_]?party|Pods|Carthage|\.git|\.next|\.nuxt|\.yarn|\.cache|dist|coverage|site-packages|__pycache__|priv\/static|generated|__generated__|\.idea|\.vscode)\//i
/** A folder called "build" at the top of a package holds output; inside src or scripts it holds code. */
const BUILD_OUTPUT = /^(?:(?!src\/|scripts?\/|tools?\/)[^/]+\/){0,2}build\//
const GENERATED = /(?:\.min\.|[.-]bundle\.js$|\.(?:generated|gen|g|freezed|designer)\.[a-z]+$|\.pb(?:\.gw)?\.go$|_pb2(?:_grpc)?\.pyi?$|_pb\.(?:js|ts)$|\.d\.[cm]?ts$|\.map$|\.snap$)/i
const LOCKS = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|mix\.lock|Podfile\.lock|pubspec\.lock|flake\.lock|[^/]+\.lock)$/i
const TRANSLATIONS = /(?:^|\/)(?:locales?|_locales|i18n|l10n|translations?|lang|languages|gettext)\/.*\.(?:json|ya?ml|properties|po|pot|xlf|xliff|strings|arb|php|ts|js|rb)$|\.(?:po|pot|xlf|xliff|arb|strings)$|\/values-[a-z]{2}[^/]*\/[^/]+\.xml$/i
const WEIGHTS = /\.(?:safetensors|gguf|ggml|onnx|pt|pth|ckpt|h5|keras|tflite|mlmodel|pb|pkl|pickle|joblib)$|(?:^|\/)(?:pytorch_model|adapter_model)[^/]*\.bin$/i

/** Files a person writes to make the software work, by ending. */
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|pyx|rb|erb|php|go|rs|java|kt|kts|scala|groovy|swift|mm?|c|cc|cpp|cxx|h|hh|hpp|cs|fs|vb|dart|ex|exs|heex|eex|erl|hrl|clj|cljs|hs|ml|mli|elm|lua|pl|pm|r|jl|nim|zig|sol|sh|bash|ps1|sql|prisma|graphql|gql|proto|html?|cshtml|razor|blade|twig|hbs|ejs|jsp|ipynb|nix|tf)$/i
const MARKUP = /\.(?:html?|heex|eex|erb|cshtml|razor|blade|twig|hbs|ejs|jsp|vue\.html|graphql|gql)$/i
const DOC = /\.(?:md|mdx|markdown|rst|txt|adoc)$/i
const CONFIG = /\.(?:json|ya?ml|toml|ini|cfg|conf|xml|plist|properties|gradle|env|example|sample)$/i
const BINARY = /\.(?:png|jpe?g|gif|svg|ico|icns|webp|avif|bmp|tiff?|woff2?|ttf|otf|eot|mp[34]|m4a|wav|ogg|webm|mov|avi|pdf|zip|gz|tgz|xz|bz2|7z|tar|rar|jar|aar|war|exe|dll|so|dylib|a|o|class|wasm|bin|dat|db|sqlite3?|mmdb|psd|ai|sketch|fig|keystore|jks|p12|pem|crt|cer|der|npy|npz|parquet|csv|tsv|css|scss|sass|less|styl)$/i

const MANIFEST = /(?:^|\/)(?:package\.json|pyproject\.toml|requirements\.txt|setup\.py|go\.mod|Cargo\.toml|mix\.exs|Gemfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|pubspec\.yaml|Package\.swift|Podfile|[^/]+\.csproj|[^/]+\.cabal|deno\.jsonc?)$/
/** What a phone app, add-on or program asks the system for. */
const PERMISSIONS = /(?:^|\/)(?:AndroidManifest\.xml|Info\.plist|[^/]+\.entitlements|manifest(?:\.v[23])?\.json|PrivacyInfo\.xcprivacy)$/
/** Top folders that hold tooling, samples or writing about the product. */
const TOOLING = /^(?:\.[^/]+|scripts?|tools?|docs?|documentation|examples?|samples?|demos?|templates?|ci|docker|deploy(?:ment)?|infra|website|contrib|playground|dev|hack|misc|packages\/[^/]*(?:eslint|docs?|config|example)[^/]*)\/|\/(?:scripts|docs|examples?|samples?|demos?|\.github|mix\/tasks|data_migrations?|backfills?)\//i

const isTest = (p: string) => TEST_DIRS.test(p) || TEST_FILES.test(p)
/** Whether a path is left out before anything else is considered. */
export function leftOut(p: string): boolean {
  return COPIED_DIRS.test(p) || BUILD_OUTPUT.test(p) || isTest(p) || GENERATED.test(p) || LOCKS.test(p) || TRANSLATIONS.test(p) || BINARY.test(p) || WEIGHTS.test(p)
}

// --- Words in a path ------------------------------------------------------------------------------------------

/** One spelling for a word and its plural: "cookies" and "cookie", "entities" and "entity". */
export function singular(w: string): string {
  if (w.length > 4 && w.endsWith("ies") && w !== "cookies") return w.slice(0, -3) + "y"
  if (w.length > 4 && /(?:sses|xes)$/.test(w)) return w.slice(0, -2)
  if (/^(?:ip|id|db)s$/.test(w)) return w.slice(0, 2)
  if (w.length > 3 && w.endsWith("s") && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1)
  return w
}

/** Whole words of one path segment, plus neighbours joined ("user_agent" gives user, agent, useragent). */
export function words(segment: string): Set<string> {
  const parts = segment
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => singular(w.toLowerCase()))
  const out = new Set(parts)
  for (let i = 0; i + 1 < parts.length; i++) out.add(parts[i]! + parts[i + 1]!)
  return out
}

// --- The questions --------------------------------------------------------------------------------------------

/** `strong` words nearly always mean the topic; `weak` ones often do. `share` is how many files it may choose first. */
interface Facet { topic: Topic; share: number; strong: Set<string>; weak: Set<string>; also?: (p: string) => number; migrations?: true }
const set = (s: string) => new Set(s.split(/\s+/).filter(Boolean))

const MIGRATION = /(?:^|\/)(?:migrations?|migrate)\/(?:.*\/)?[^/]*\d[^/]*\.(?:sql|exs?|py|rb|php|[jt]s|go|cs|java|kt)$/i
const ENTRY = /(?:^|\/)(?:(?:main|index|app|server|application|program|cli|background|service[-_]?worker|lib|mod|manage|wsgi|router|routes?|urls|endpoint|middleware)\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|cs|ex|php|dart|c|cpp)|MainActivity\.(?:java|kt)|AppDelegate\.(?:swift|m))$/i

const FACETS: Facet[] = [
  // The order is whose turn comes first.
  { topic: "control", share: 3, strong: set("delete deletion deleting remove removal erase erasure purge wipe clear clearcache deactivate unsubscribe forget prune"), weak: set("cleanup reset destroy revoke expire logout") },
  { topic: "in", share: 5, strong: set("tracking tracker telemetry analytic ingest ingestion pageview beacon fingerprinting usagestat collector"), weak: set("event track request collect metric stat capture recorder sensor heartbeat fingerprint") },
  { topic: "kept", share: 2, strong: set("schema orm prisma sessionstore"), weak: set("model entity salt user account profile session state") },
  { topic: "leaves", share: 5, strong: set("httpclient apiclient apiservice webhook upload uploader sentry bugsnag crashlytic crashreport crashreporter posthog mixpanel amplitude datadog firebase"), weak: set("client http api fetch fetcher request remote integration sync relay publish sender send mailer email notification push report crash stripe billing oauth provider connector download hub logger share") },
  { topic: "secrets", share: 4, strong: set("encrypt encryption decrypt crypto cryptography cipher salt keychain keystore secret vault credential password hashing kdf"), weak: set("hash key token auth authentication security signing jwt session login certificate") },
  { topic: "control", share: 2, strong: set("export exporter takeout backup portability datadownload"), weak: set("download archive dump") },
  { topic: "in", share: 2, strong: set("useragent remoteip clientip ipaddress geoip geo geolocation geocode userid deviceid"), weak: set("ip device visitor location identity identify") },
  { topic: "kept", share: 3, strong: set("storage cache database persistence persistor indexeddb localstorage sqlite cookie datastore filecache keyvalue"), weak: set("store db repo repository redis s3 bucket file persist disk memory") },
  { topic: "control", share: 2, strong: set("consent optout optin gdpr ccpa retention privacy anonymize anonymise redact donottrack dnt"), weak: set("preference exclusion shield") },
  { topic: "start", share: 3, strong: new Set(), weak: new Set(), also: (p) => (ENTRY.test(p) ? 8 : 0) },
  { topic: "in", share: 2, strong: set("signup registration"), weak: set("permission onboarding register form login survey feedback contact camera microphone upload checkout"), also: (p) => (PERMISSIONS.test(p) ? 20 : 0) },
  { topic: "kept", share: 2, strong: new Set(), weak: new Set(), migrations: true },
  { topic: "control", share: 2, strong: set("setting preference env"), weak: set("config option account profile") },
]

/** Documents of the project's own, at the top or in the main package: one of each kind, in this order. */
const STATEMENTS: RegExp[] = [
  /^readme(?:\.[a-z]+)?$/i, /^privacy(?:[-_ ]?policy)?(?:\.[a-z]+)?$/i, /^security(?:\.[a-z]+)?$/i,
  /^(?:model|dataset|data)[-_ ]?card(?:\.[a-z]+)?$/i, /^(?:audits?|telemetry|data[-_]?(?:policy|collection|retention)|gdpr)(?:\.[a-z]+)?$/i,
]
/** Named to the model when they exist, since scores lean on them; opened only through STATEMENTS. */
const GOVERNANCE = /^(?:codeowners|governance|maintainers|code[-_]of[-_]conduct|contributing|license|licence|copying|audit|audits|changelog)(?:\.[a-z]+)?$/i

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1)
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")
const depth = (p: string) => p.split("/").length - 1
/** The same order on every machine, whatever its language settings. */
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The package a file belongs to: the deepest folder with a manifest above it, else its first two folders. */
function packageFinder(paths: string[]): (p: string) => string {
  const roots = new Set(paths.filter((p) => MANIFEST.test(p)).map(dirOf))
  return (p) => {
    let d = dirOf(p)
    while (d) { if (roots.has(d)) return d; d = dirOf(d) }
    return p.split("/").slice(0, -1).slice(0, 2).join("/")
  }
}

/** How much a file is worth beyond its words: source over markup, product over tooling, the file that does the work over the one that shows it. */
function weightOf(f: RepoFile): number {
  let w = MARKUP.test(f.path) ? 0.5 : CODE.test(f.path) ? 1 : 0.6
  if (TOOLING.test(f.path)) w *= 0.3
  if (/^(?:ee|enterprise|extra|premium|commercial|[a-z]+_license)\//i.test(f.path)) w *= 0.8
  if (/(?:^|\/)index\.[cm]?[jt]s$|(?:^|\/)__init__\.py$/.test(f.path)) w *= 0.6
  // Interfaces and stand-ins name the thing; the file that does it says more. The same goes for tool settings.
  if (/(?:abstractions?|interface|noop|\.types?|[-_.]constants?|enums?)\.[a-z]+$|(?:^|\/)types?\.[a-z]+$|(?:^|\/)abstractions\//i.test(f.path)) w *= 0.4
  if (/\.config\.[cm]?[jt]s$|rc\.[cm]?js$/.test(f.path)) w *= 0.3
  if (/(?:^|\/)(?:icons?|svgs?)\//i.test(f.path)) w *= 0.2
  if (/\.(?:component|directive|pipe|view|module)\.ts$|(?:^|\/)components?\/|(?:dialog|modal|popup|button|menu|tooltip)[^/]*$|(?:table|row|cell)s?\.[a-z]+$/i.test(f.path)) w *= 0.6
  // Size tells a working file from a stub: full worth at 8 KB, a little more above it.
  if (f.size !== undefined) w *= Math.min(1.25, Math.max(0.2, 0.35 + 0.65 * Math.log(Math.max(f.size, 1) / 200) / Math.log(40)))
  return w
}

/** The number a migration starts with (a date or a count), so 24 comes after 9. */
const migrationNumber = (p: string) => Number(/\d+/.exec(base(p))?.[0] ?? 0)
/** The newest migration of each folder that holds them, the busiest folder first; then the next newest. */
function newestMigrations(files: RepoFile[]): string[] {
  const folders = new Map<string, RepoFile[]>()
  for (const f of files) if (MIGRATION.test(f.path) && (f.size ?? 300) >= 200) folders.set(dirOf(f.path), [...(folders.get(dirOf(f.path)) ?? []), f])
  const lists = [...folders.values()].sort((a, b) => b.length - a.length || byPath(a[0]!.path, b[0]!.path))
    .map((l) => l.sort((a, b) => migrationNumber(b.path) - migrationNumber(a.path) || byPath(b.path, a.path)).map((f) => f.path))
  return Array.from({ length: 3 }, (_, i) => lists.flatMap((l) => (l[i] ? [l[i]!] : []))).flat()
}

export function pickFiles(all: RepoFile[], max = MAX_FILES): Selection {
  const files = [...new Map(all.map((f) => [f.path, f])).values()].sort((a, b) => byPath(a.path, b.path))
  const weights = files.filter((f) => WEIGHTS.test(f.path) && !isTest(f.path) && !COPIED_DIRS.test(f.path)).map((f) => f.path).slice(0, 50)
  const tests = files.filter((f) => isTest(f.path) && CODE.test(f.path) && !COPIED_DIRS.test(f.path)).length
  let usable = files.filter((f) => !leftOut(f.path) && f.size !== 0)
  // A repository made only of tests, samples or copies still gets read.
  if (!usable.some((f) => CODE.test(f.path) || DOC.test(f.path) || CONFIG.test(f.path))) usable = files.filter((f) => !BINARY.test(f.path) && !WEIGHTS.test(f.path) && f.size !== 0)
  const small = (f: RepoFile) => (f.size ?? 0) <= MAX_FILE_BYTES
  const packageOf = packageFinder(usable.map((f) => f.path))

  const picked: Picked[] = []
  const taken = new Set<string>()
  const inPackage = new Map<string, number>(), inDir = new Map<string, number>()
  const take = (path: string, topic: Picked["topic"]) => {
    picked.push({ path, topic }); taken.add(path)
    const p = packageOf(path), d = dirOf(path)
    inPackage.set(p, (inPackage.get(p) ?? 0) + 1); inDir.set(d, (inDir.get(d) ?? 0) + 1)
  }

  // The project's own statement. The one nearest the top wins; folders of samples and tooling don't speak for the project.
  const docs = usable.filter((f) => !CODE.test(f.path) && small(f))
  for (const kind of STATEMENTS) {
    if (picked.length >= Math.min(MAX_DOCS, max)) break
    const best = docs.filter((f) => kind.test(base(f.path)) && depth(f.path) <= 3 && (depth(f.path) === 0 || /^(?:docs?|\.github)\/[^/]+$/i.test(f.path) || !TOOLING.test(f.path)))
      .sort((a, b) => depth(a.path) - depth(b.path) || byPath(a.path, b.path))[0]
    // A README deeper down describes one package, not the project.
    if (best && (kind !== STATEMENTS[0] || depth(best.path) === 0 || !docs.some((f) => depth(f.path) === 0))) take(best.path, "statement")
  }

  const source = usable.filter((f) => CODE.test(f.path) || (CONFIG.test(f.path) && PERMISSIONS.test(f.path)))

  // What it is built on: the top manifest, then the manifest of the packages holding the most code.
  const bytes = new Map<string, number>()
  for (const f of source) if (!TOOLING.test(f.path)) { const p = packageOf(f.path); bytes.set(p, (bytes.get(p) ?? 0) + (f.size ?? 3000)) }
  const manifests = usable.filter((f) => MANIFEST.test(f.path) && small(f) && (depth(f.path) === 0 || !TOOLING.test(f.path)))
    .sort((a, b) => Number(depth(b.path) === 0) - Number(depth(a.path) === 0) || (bytes.get(dirOf(b.path)) ?? 0) - (bytes.get(dirOf(a.path)) ?? 0) || byPath(a.path, b.path))
  for (const f of manifests.slice(0, 2)) if (picked.length < max) take(f.path, "start")
  // The sample settings file names every outside service the software can be connected to.
  const sample = usable.filter((f) => /^\.?env[._-](?:example|sample|template|dist)$|^\.env\.[a-z]*example$/i.test(base(f.path)) && small(f)).sort((a, b) => depth(a.path) - depth(b.path) || byPath(a.path, b.path))[0]
  if (sample && picked.length < max) take(sample.path, "start")

  // Words: how many files carry each, so a word used everywhere counts for less.
  const nameWords = new Map<string, Set<string>>(), dirWords = new Map<string, Set<string>[]>()
  const dirCache = new Map<string, Set<string>[]>()
  const df = new Map<string, number>()
  for (const f of source) {
    const n = words(base(f.path).replace(/\.[^.]+$/, ""))
    const d = dirOf(f.path)
    let dw = dirCache.get(d)
    if (!dw) { dw = d.split("/").reverse().map(words); dirCache.set(d, dw) }
    nameWords.set(f.path, n); dirWords.set(f.path, dw)
    for (const w of new Set([...n, ...dw.flatMap((s) => [...s])])) df.set(w, (df.get(w) ?? 0) + 1)
  }
  const rarity = (w: string) => { const share = (df.get(w) ?? 0) / Math.max(source.length, 200); return share > 0.02 ? Math.max(0.4, 1 - Math.log10(share / 0.02) * 0.6) : 1 }
  /** The best word of a set for a question: its worth, and which word it was. */
  const match = (ws: Set<string>, facet: Facet, strong: number, weak: number) => {
    let v = 0, word = ""
    for (const w of ws) {
      const worth = facet.strong.has(w) ? strong : facet.weak.has(w) ? weak : 0
      if (!worth) continue
      const x = worth * rarity(w)
      if (x > v) { v = x; word = w }
    }
    return { v, word }
  }
  /** "cache" is about a cache; "permissions-policy-header-cache" is about four things. */
  const focus = (ws: Set<string>) => 0.4 + 0.6 / Math.sqrt(Math.max(1, (ws.size + 1) / 2))

  const candidates = source.filter((f) => small(f) && !MIGRATION.test(f.path)).map((f) => ({ path: f.path, n: nameWords.get(f.path)!, d: dirWords.get(f.path)!, weight: weightOf(f) }))
  const scored = FACETS.map((facet) => {
    if (facet.migrations) return { facet, list: newestMigrations(source).map((path) => ({ path, score: 10, word: "" })) }
    const list: { path: string; score: number; word: string }[] = []
    const folders = new Map<Set<string>[], { v: number; word: string }>()
    // A migration's name lists what changed once; the newest ones have a turn of their own.
    for (const f of candidates) {
      const { n, d } = f
      const byName = match(n, facet, 10, 4.5)
      // The folder a file sits in says more than the ones further up.
      let byDir = folders.get(d)
      if (!byDir) {
        byDir = { v: 0, word: "" }
        for (const [up, folder] of d.entries()) { const m = match(folder, facet, 9, 1.5); m.v *= focus(folder) * Math.max(0.5, 1 - 0.15 * up); if (m.v > byDir.v) byDir = m }
        folders.set(d, byDir)
      }
      const name = byName.v * focus(n), dir = byDir.v
      let score = (Math.max(name, dir) + Math.min(name, dir) * 0.6 + (facet.also?.(f.path) ?? 0)) * f.weight
      if (facet.topic === "start") score /= 1 + depth(f.path) * 0.25
      if (score > 0) list.push({ path: f.path, score, word: byName.word || byDir.word })
    }
    return { facet, list: list.sort((a, b) => b.score - a.score || byPath(a.path, b.path)) }
  })

  // Turns. A choice makes the rest of its folder and package less attractive.
  // So does a word already chosen for the same question: three upload services say little more than one.
  const spread = (path: string) => 1 / ((1 + 0.3 * (inDir.get(dirOf(path)) ?? 0)) * (1 + 0.04 * (inPackage.get(packageOf(path)) ?? 0)))
  const seen = scored.map(() => new Map<string, number>())
  const next = (i: number, least: number): { path: string; word: string } | null => {
    const s = scored[i]!
    let top: { path: string; word: string; v: number } | null = null
    for (const c of s.list) {
      if (taken.has(c.path)) continue
      if (s.facet.migrations) return c
      if (top && c.score <= top.v) break
      const v = c.score * spread(c.path) / (1 + 0.35 * (seen[i]!.get(c.word) ?? 0))
      if (v >= least && (!top || v > top.v)) top = { path: c.path, word: c.word, v }
    }
    return top
  }
  const used = scored.map(() => 0)
  const turns = (limit: (i: number) => number, least: number) => {
    for (let moved = true; moved && picked.length < max;) {
      moved = false
      for (let i = 0; i < scored.length && picked.length < max; i++) {
        if (used[i]! >= limit(i)) continue
        const p = next(i, least)
        if (!p) continue
        take(p.path, scored[i]!.facet.topic); seen[i]!.set(p.word, (seen[i]!.get(p.word) ?? 0) + 1); used[i]!++; moved = true
      }
    }
  }
  turns((i) => scored[i]!.facet.share, 1.2)
  turns((i) => scored[i]!.facet.share * 3, 1.5)

  // Room left: the largest source files of the product, then whatever else can be read. A repository small enough is
  // read whole; in a bigger one a few are enough to show its purpose, and the rest of the room deepens the matches.
  if (source.length > max) max = Math.min(max, Math.max(MIN_FILES, picked.length + 6))
  const rest = (list: RepoFile[]) => {
    const order = list.filter((f) => !taken.has(f.path) && small(f)).map((f) => ({ path: f.path, worth: weightOf(f) * Math.min(f.size ?? 3000, 40_000) }))
      .sort((a, b) => b.worth - a.worth || byPath(a.path, b.path))
    for (const f of order) { if (picked.length >= max) return; take(f.path, "other") }
  }
  rest(source.filter((f) => !MIGRATION.test(f.path)))
  rest(usable.filter((f) => CONFIG.test(f.path) && !CODE.test(f.path)))
  if (picked.length < 10) rest(usable.filter((f) => !CODE.test(f.path)).slice(0, 10))

  // Everything that matched and wasn't read, each question naming its best in turn.
  const unread: Selection["unread"] = []
  const named = new Set(taken)
  for (const f of docs) if (!named.has(f.path) && depth(f.path) <= 1 && (GOVERNANCE.test(base(f.path)) || STATEMENTS.slice(1).some((k) => k.test(base(f.path))))) { named.add(f.path); unread.push({ path: f.path, topic: "statement" }) }
  const queues = scored.map((s) => ({ topic: s.facet.topic, list: s.facet.migrations || s.facet.topic === "start" ? [] : s.list.filter((c) => c.score >= 2.5).map((c) => c.path) }))
  const total = new Set(queues.flatMap((q) => q.list).filter((p) => !named.has(p))).size + unread.length
  for (let i = 0, live = true; live; i++) {
    live = false
    for (const q of queues) {
      const p = q.list[i]
      if (p === undefined) continue
      live = true
      if (named.has(p) || unread.length >= MAX_UNREAD) continue
      named.add(p); unread.push({ path: p, topic: q.topic })
    }
  }
  return { picked, unread: unread.slice(0, MAX_UNREAD), unreadMore: Math.max(0, total - Math.min(unread.length, MAX_UNREAD)), weights, tests }
}
