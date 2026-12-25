/** Which files are read, how they're trimmed, and what the model is told about the rest (2026-12-25). */
import { afterEach, describe, expect, it, vi } from "vitest"
import { fileSection, MAX_TOTAL_CHARS } from "../app/lib/analyze"
import { leftOut, MAX_DOCS, MAX_FILES, MAX_UNREAD, pickFiles, singular, words, type RepoFile } from "../app/lib/pick"
import { gitlabTree, inTurn, radicleTree, readRepo } from "../app/lib/repo"
import { shares, trimFile } from "../app/lib/trim"

const f = (path: string, size = 4000): RepoFile => ({ path, size })
const paths = (files: RepoFile[], max?: number) => pickFiles(files, max).picked.map((p) => p.path)
const filler = (n: number, dir = "src/ui") => Array.from({ length: n }, (_, i) => f(`${dir}/widget${i}.ts`, 9000))

describe("words in a path", () => {
  it("splits camelCase, snake_case and kebab-case, folds plurals and joins neighbours", () => {
    expect([...words("clear_cache")]).toEqual(expect.arrayContaining(["clear", "cache", "clearcache"]))
    expect([...words("userAgentParser")]).toEqual(expect.arrayContaining(["user", "agent", "useragent"]))
    expect([...words("HTTPClient")]).toEqual(expect.arrayContaining(["http", "client", "httpclient"]))
    expect([...words("remote-ips")]).toContain("remoteip")
    expect(["cookies", "entities", "caches", "address", "status", "analytics"].map(singular)).toEqual(["cookie", "entity", "cache", "address", "status", "analytic"])
  })
  it("matches whole words only: a tablet isn't a table, an undeletable name isn't a deletion", () => {
    const r = pickFiles([f("src/undeletable.ts"), f("src/exportable.ts"), ...filler(60)])
    expect(r.unread).toEqual([])
  })
})

describe("what is left out", () => {
  it("skips tests, stories, mocks, copies, generated and minified files, locks, translations, types and images", () => {
    for (const p of ["test/delete.ts", "src/__tests__/export.ts", "src/export.spec.ts", "pkg/export_test.go", "src/ExportTest.java", "tests/test_export.py", "src/Export.stories.tsx", "e2e/delete.ts",
      "src/mocks/storage.ts", "spec/fixtures/user.json", "vendor/github.com/x/storage.go", "node_modules/a/index.js", "third_party/tracker.js", "dist/index.js", "priv/static/js/tracker.js", "build/out.js", "public/tracker.min.js",
      "src/generated/schema.ts", "api/user.pb.go", "api/user_pb2.py", "package-lock.json", "yarn.lock", "go.sum", "src/locales/fr/export.json", "app/_locales/de/messages.json", "priv/gettext/fr.po", "res/values-fr/strings.xml",
      "types/cookie.d.ts", "assets/export.svg", "assets/app.css", "model.safetensors"]) expect(leftOut(p), p).toBe(true)
  })
  it("keeps files whose names only look like those", () => {
    for (const p of ["src/latest.ts", "src/contest/entry.ts", "scripts/build/targets.mjs", "src/inspector.ts", "lib/attestation.rb", "app/build.gradle", "src/language.ts"]) expect(leftOut(p), p).toBe(false)
  })
  it("still reads a repository that holds nothing but tests, or nothing but documents", () => {
    expect(paths([f("tests/a.py"), f("tests/b.py")])).toEqual(["tests/a.py", "tests/b.py"])
    expect(paths([f("README.md"), f("guide.md")])).toEqual(["README.md", "guide.md"])
    expect(paths([])).toEqual([])
  })
})

describe("a balanced set", () => {
  const topical = ["src/track/ingest.ts", "src/http/user_agent.ts", "src/signup/form.tsx", "db/schema.sql", "src/storage/cookies.ts", "src/webhooks/send.ts", "src/integrations/sentry.ts",
    "src/account/delete_account.ts", "src/account/export-data.ts", "src/privacy/consent.ts", "src/settings/preferences.ts", "src/security/encryption.ts", "src/index.ts"]

  it("covers every question in a big repository of unrelated files", () => {
    const r = pickFiles([f("README.md"), f("PRIVACY.md"), f("SECURITY.md"), f("package.json"), ...topical.map((p) => f(p)), ...filler(2000)])
    expect(r.picked.map((p) => p.path)).toEqual(expect.arrayContaining(["README.md", "PRIVACY.md", "SECURITY.md", "package.json", ...topical]))
    expect(new Set(r.picked.map((p) => p.topic))).toEqual(new Set(["statement", "start", "in", "kept", "leaves", "control", "secrets", "other"]))
  })
  it("reads at most MAX_FILES, with at most MAX_DOCS documents, one of each kind", () => {
    const many = Array.from({ length: 200 }, (_, i) => f(`packages/p${i}/README.md`))
    const r = paths([f("README.md"), f("docs/README.md"), ...many, ...topical.flatMap((p) => Array.from({ length: 20 }, (_, i) => f(`apps/a${i}/${p}`)))])
    expect(r.length).toBe(MAX_FILES)
    const docs = r.filter((p) => p.endsWith(".md"))
    expect(docs).toEqual(["README.md"])
    expect(docs.length).toBeLessThanOrEqual(MAX_DOCS)
  })
  it("reads a small repository whole", () => {
    const small = Array.from({ length: 30 }, (_, i) => f(`src/part${i}.go`))
    expect(paths([...small, f("go.mod", 90)]).length).toBe(31)
  })
  it("spreads over folders and packages when one folder is full of matches", () => {
    const r = paths([...Array.from({ length: 100 }, (_, i) => f(`packages/a/src/export/export-${i}.ts`)), f("packages/b/src/export-notes.ts"), f("packages/c/src/delete-user.ts"), ...filler(100)])
    expect(r).toEqual(expect.arrayContaining(["packages/b/src/export-notes.ts", "packages/c/src/delete-user.ts"]))
    expect(r.filter((p) => p.startsWith("packages/a/")).length).toBeLessThan(10)
  })
  it("prefers the product over its tooling, and the file that does the work over its interface", () => {
    const one = (a: string, b: string) => { const r = paths([f(a), f(b), ...filler(60)]); return r.indexOf(a) < r.indexOf(b) }
    expect(one("src/account/delete.ts", "scripts/release/delete.ts")).toBe(true)
    expect(one("src/account/delete.service.ts", "src/account2/abstractions/delete.service.abstraction.ts")).toBe(true)
  })
  it("takes the newest migrations by number, one folder each before a second", () => {
    const r = paths([...[1, 2, 9, 10, 24].map((n) => f(`db/migrations/${n}_change.sql`)), ...[3, 4].map((n) => f(`stats/migrations/${n}_change.sql`)), ...filler(100)])
    expect(r).toEqual(expect.arrayContaining(["db/migrations/24_change.sql", "stats/migrations/4_change.sql"]))
    expect(r).not.toContain("db/migrations/1_change.sql")
  })
  it("reads what an app or add-on asks permission for, and the sample settings", () => {
    const r = paths([f("apps/browser/src/manifest.json", 3000), f("android/app/src/main/AndroidManifest.xml", 3000), f(".env.example", 900), ...filler(300)])
    expect(r).toEqual(expect.arrayContaining(["apps/browser/src/manifest.json", "android/app/src/main/AndroidManifest.xml", ".env.example"]))
  })
  it("gives the same answer whatever order the host lists files in", () => {
    const files = [...topical.map((p) => f(p)), ...filler(80), f("README.md")]
    expect(pickFiles([...files].reverse())).toEqual(pickFiles(files))
  })
  it("names what matched and wasn't read, within bounds, and counts the rest", () => {
    const r = pickFiles([f("LICENSE"), f("README.md"), ...Array.from({ length: 400 }, (_, i) => f(`src/m${i}/delete-thing.ts`)), f("tests/a.ts"), f("models/net.safetensors")])
    expect(r.unread.length).toBe(MAX_UNREAD)
    expect(r.unread[0]).toEqual({ path: "LICENSE", topic: "statement" })
    const read = new Set(r.picked.map((p) => p.path))
    expect(r.unread.some((u) => read.has(u.path))).toBe(false)
    expect(r.unread.length + r.unreadMore + r.picked.filter((p) => p.path.includes("delete")).length).toBe(401)
    expect(r).toMatchObject({ tests: 1, weights: ["models/net.safetensors"] })
  })
  it("leaves out files too big to be written by hand, and names them", () => {
    const r = pickFiles([f("src/export/data.ts", 900_000), ...filler(60)])
    expect(r.picked.map((p) => p.path)).not.toContain("src/export/data.ts")
  })
})

describe("trimming", () => {
  it("returns a file that fits as it is", () => {
    expect(trimFile("a\r\nb", 10)).toEqual({ text: "a\r\nb", trimmed: false })
  })
  it("keeps the opening and the lines about people's data, marks the gaps, and stays within the limit", () => {
    const lines = Array.from({ length: 800 }, (_, i) => `  const value${i} = compute(${i})`)
    lines[0] = "// Accounts"
    lines[500] = "async function deleteUserData(userId) {"
    lines[700] = "  hash(salt, remote_ip, user_agent)"
    const t = trimFile(lines.join("\n"), 1500)
    expect(t.trimmed).toBe(true)
    expect(t.text.length).toBeLessThanOrEqual(1500)
    expect(t.text.startsWith("// Accounts")).toBe(true)
    expect(t.text).toContain("deleteUserData")
    expect(t.text).toContain("remote_ip")
    expect(t.text).toMatch(/\[… \d+ lines left out …\]/)
  })
  it("clips very long lines and never exceeds a tiny limit", () => {
    expect(trimFile("x".repeat(50_000), 1000).text.length).toBeLessThanOrEqual(1000)
    for (const n of [0, 5, 40, 90]) expect(trimFile("email\n".repeat(500), n).text.length).toBeLessThanOrEqual(n)
  })
  it("shares the room: small files whole, the rest split by weight", () => {
    expect(shares([{ length: 100, weight: 1 }, { length: 5000, weight: 1 }, { length: 5000, weight: 1 }], 2100)).toEqual([100, 1000, 1000])
    expect(shares([{ length: 10, weight: 1 }], 100)).toEqual([10])
  })
})

describe("the message", () => {
  const select = (files: Record<string, string>, unread: string[] = []) => ({
    picked: Object.keys(files).map((path) => ({ path, topic: "in" as const })), unread: unread.map((path) => ({ path, topic: "control" as const })), unreadMore: 3, tests: 12,
  })
  it("includes every file within the cap, where the old reader stopped at the first that didn't fit", () => {
    const files = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`src/f${i}.ts`, "const a = track(event)\n".repeat(i === 1 ? 9000 : 300)]))
    const out = fileSection(files, select(files, ["src/account/delete_account.ts"]))
    expect(out.length).toBeLessThanOrEqual(MAX_TOTAL_CHARS)
    expect(out.match(/=== FILE: /g)).toHaveLength(45)
    expect(out).toContain("=== FILE: src/f1.ts (trimmed: parts of 207,000 characters) ===")
  })
  it("names the related files that weren't read, by topic, and says when the list itself is partial", () => {
    const files = { "a.ts": "x" }
    const out = fileSection(files, select(files, ["src/account/delete_account.ts"]), true)
    expect(out).toContain("What people can do: src/account/delete_account.ts")
    expect(out).toContain("And 3 more files")
    expect(out).toContain("12 test files")
    expect(out).toContain("too large for its host to list in full")
    expect(fileSection(files, select(files, Array.from({ length: 150 }, (_, i) => `${"deep/".repeat(40)}${i}.ts`))).length).toBeLessThan(10_500)
  })
})

describe("reading from the hosts", () => {
  afterEach(() => vi.unstubAllGlobals())
  const json = (v: unknown) => new Response(JSON.stringify(v))

  it("runs a few at a time, and starts nothing after the deadline", async () => {
    let now = 0, most = 0, done = 0
    const job = async () => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 2)); now--; done++ }
    await inTurn(Array.from({ length: 30 }, (_, i) => i), 5, 5000, job)
    expect([most, done]).toEqual([5, 30])
    done = 0
    await inTurn([1, 2, 3], 1, 0, job)
    expect(done).toBe(0)
  })

  it("GitHub: fetches the picked files at the commit, and names one that failed as unread", async () => {
    const sha = "a".repeat(40), asked: string[] = []
    vi.stubGlobal("fetch", async (u: string) => {
      const url = String(u); asked.push(url)
      if (url.endsWith("/commits/HEAD")) return new Response(sha)
      if (url.includes("/git/trees/")) return json({ tree: [...["README.md", "src/[id]/delete#1.ts", "src/export.ts"].map((path) => ({ type: "blob", path, size: 900 })), { type: "tree", path: "src" }] })
      if (url.endsWith("/repos/acme/app")) return json({ description: "d" })
      if (url.includes("export.ts")) return new Response("", { status: 500 })
      return new Response("text")
    })
    const r = await readRepo({ platform: "GitHub", owner: "acme", repo: "app" })
    expect(r.filePaths.sort()).toEqual(["README.md", "src/[id]/delete#1.ts"])
    expect(r.selection.unread[0]).toEqual({ path: "src/export.ts", topic: "control" })
    expect(r.meta.fileCount).toBe(3)
    expect(asked.some((a) => a.includes("src/%5Bid%5D/delete%231.ts"))).toBe(true)
  })

  it("GitHub: refuses to make a reading out of a handful of the files", async () => {
    vi.stubGlobal("fetch", async (u: string) => {
      const url = String(u)
      if (url.endsWith("/commits/HEAD")) return new Response("a".repeat(40))
      if (url.includes("/git/trees/")) return json({ tree: Array.from({ length: 10 }, (_, i) => ({ type: "blob", path: `f${i}.ts`, size: 900 })) })
      if (url.endsWith("/repos/acme/app")) return json({})
      return url.includes("f1.ts") ? new Response("text") : new Response("", { status: 429 })
    })
    await expect(readRepo({ platform: "GitHub", owner: "acme", repo: "app" })).rejects.toThrow("only 1 of 10 files")
  })

  it("GitLab: follows the pages to the end, and says so when it couldn't", async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({ type: "blob", path: `lib/f${i}.rb` }))
    const page = (u: string) => { const n = Number(new URL(u).searchParams.get("page")); return all.slice((n - 1) * 100, n * 100) }
    vi.stubGlobal("fetch", async (u: string) => json(page(u)))
    const whole = await gitlabTree("https://gitlab.com/t?ref=x", {})
    expect([whole.files.length, whole.partial]).toEqual([250, false])
    vi.stubGlobal("fetch", async (u: string) => (u.includes("page=3") ? new Response("", { status: 429 }) : json(page(u))))
    expect((await gitlabTree("https://gitlab.com/t?ref=x", {})).partial).toBe(true)
  })

  it("Radicle: opens folders below the top, and skips copies of other projects", async () => {
    const tree: Record<string, unknown[]> = { "": [{ kind: "tree", path: "src" }, { kind: "tree", path: "node_modules" }, { kind: "blob", path: "README.md" }], src: [{ kind: "tree", path: "src/db" }], "src/db": [{ kind: "blob", path: "src/db/store.rs" }] }
    vi.stubGlobal("fetch", async (u: string) => json({ entries: tree[String(u).replace("https://seed/tree/", "")] }))
    expect(await radicleTree("https://seed/tree/", {})).toEqual({ files: [{ path: "README.md" }, { path: "src/db/store.rs" }], partial: false })
  })
})
