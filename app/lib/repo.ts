/**
 * Reading a repository: GitHub, GitLab, Codeberg or Radicle. Every reading is pinned to one commit, so it can be stored
 * and shared by repository and commit (cost control, 2026-11-07). Used by the routes; holds no route handlers.
 */

import { COPIED_DIRS, MAX_FILE_BYTES, pickFiles, type RepoFile, type Selection } from "./pick"

const GITHUB_TOKEN = process.env.GITHUB_TOKEN

/** Files fetched at once. GitHub allows 100 requests in flight per account; ten leaves room for other readings. */
const AT_ONCE = 10
const FILE_TIMEOUT_MS = 10_000
/** All of a repository's files together. A file that isn't in by then is named to the model as unread. */
const FILES_DEADLINE_MS = 30_000
/** Listing the folders of a host that lists them in pages. */
const LIST_DEADLINE_MS = 20_000

/** Runs `job` over `items`, a few at a time, in order of importance. Stops starting new ones after the deadline. */
export async function inTurn<T>(items: T[], atOnce: number, deadlineMs: number, job: (item: T) => Promise<void>): Promise<void> {
  const end = Date.now() + deadlineMs
  let i = 0
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (i < items.length && Date.now() < end) await job(items[i++]!)
  }))
}

/** What was read, and what the model should know was left unread. */
export interface ReadFiles {
  files: Record<string, string>
  filePaths: string[]
  selection: Selection
  /** The host didn't give the full list of files. */
  partialList: boolean
}

/** Picks from the full list and fetches, in the order picked. Failed files join the unread ones. */
async function readPicked(all: RepoFile[], partialList: boolean, fetchText: (path: string, signal: AbortSignal) => Promise<string | null>): Promise<ReadFiles> {
  const selection = pickFiles(all)
  const got = new Map<string, string>()
  const end = AbortSignal.timeout(FILES_DEADLINE_MS)
  await inTurn(selection.picked, AT_ONCE, FILES_DEADLINE_MS, async ({ path }) => {
    try {
      const text = await fetchText(path, AbortSignal.any([end, AbortSignal.timeout(FILE_TIMEOUT_MS)]))
      if (text && text.length <= MAX_FILE_BYTES && !text.includes("\u0000")) got.set(path, text)
    } catch { /* named as unread below */ }
  })
  // A reading made from a handful of files would be stored for everyone. Better to say so and be asked again.
  if (got.size * 2 < selection.picked.length) throw new Error(`only ${got.size} of ${selection.picked.length} files could be fetched`)
  const missed = selection.picked.filter((p) => !got.has(p.path))
  selection.picked = selection.picked.filter((p) => got.has(p.path))
  selection.unread = [...missed.map((p) => ({ path: p.path, topic: p.topic === "other" ? "start" as const : p.topic })), ...selection.unread]
  const filePaths = selection.picked.map((p) => p.path)
  return { files: Object.fromEntries(filePaths.map((p) => [p, got.get(p)!])), filePaths, selection, partialList }
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/")
const textOf = async (res: Response) => (res.ok ? res.text() : null)

export function parseGitHubUrl(url: string): { owner: string; repo: string } | null {
  const match = url.match(/github\.com\/([^/]+)\/([^/?\s#]+)/)
  if (!match) return null
  return { owner: match[1], repo: match[2].replace(/\.git$/, "") }
}

/** GitLab groups nest: the project path is everything up to GitLab's "/-/". */
export function parseGitLabUrl(url: string): { owner: string; repo: string } | null {
  const match = url.match(/gitlab\.com\/([^?#\s]+)/)
  if (!match) return null
  const parts = match[1].split("/-/")[0].split("/").filter(Boolean)
  if (parts.length < 2) return null
  return { owner: parts.slice(0, -1).join("/"), repo: parts[parts.length - 1].replace(/\.git$/, "") }
}

export function parseCodebergUrl(url: string): { owner: string; repo: string } | null {
  const match = url.match(/codeberg\.org\/([\w.-]+)\/([\w.-]+)/)
  if (!match) return null
  return { owner: match[1], repo: match[2].replace(/\.git$/, "") }
}

export function parseRadicleUrl(url: string): { node: string; rid: string } | null {
  // Format: https://app.radicle.xyz/nodes/seed.radicle.garden/rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5
  const match = url.match(/app\.radicle\.xyz\/nodes\/([^/]+)\/(rad:[a-zA-Z0-9]+)/)
  if (!match) return null
  return { node: match[1], rid: match[2] }
}

async function fetchGitHubRepo(owner: string, repo: string) {
  const headers: Record<string, string> = {
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  }
  if (GITHUB_TOKEN) headers["Authorization"] = `Bearer ${GITHUB_TOKEN}`

  // Get repo metadata
  const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers })
  if (!metaRes.ok) throw new Error(`GitHub API error: ${metaRes.status}`)
  const meta = await metaRes.json()

  // The exact commit read, so every file comes from one moment and the reading can be stored by it
  const commit = await githubHead(owner, repo, headers)

  // Get file tree
  const treeRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${commit}?recursive=1`,
    { headers }
  )
  if (!treeRes.ok) throw new Error(`GitHub tree error: ${treeRes.status}`)
  const treeData = await treeRes.json()

  const blobs: RepoFile[] = (treeData.tree ?? []).filter((f: { type: string }) => f.type === "blob")

  // With a token, files come through the API (5,000 requests an hour, one per file). Without one the API allows
  // only 60 an hour, so they come from GitHub's raw file host, which is also the way out when the API says "enough".
  const raw = (path: string, signal: AbortSignal) => fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${encodePath(path)}`, { signal })
  const read = await readPicked(blobs, treeData.truncated === true, async (path, signal) => {
    if (!GITHUB_TOKEN) return textOf(await raw(path, signal))
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${commit}`, { headers: { ...headers, Accept: "application/vnd.github.raw+json" }, signal })
    return textOf(res.status === 403 || res.status === 429 ? await raw(path, signal) : res)
  })

  return {
    meta: {
      owner,
      repo,
      description: meta.description ?? "",
      language: meta.language ?? "Unknown",
      stars: meta.stargazers_count ?? 0,
      platform: "GitHub",
      commit,
      fileCount: blobs.length,
      topics: meta.topics ?? [],
      license: meta.license?.name ?? null,
      updatedAt: meta.updated_at ?? null,
    },
    ...read,
  }
}

/**
 * GitLab lists a repository a hundred entries at a time. Pages are asked for eight at once until one comes back short.
 * A very large repository isn't listed to the end: the folders where products usually keep their code are listed too.
 */
export async function gitlabTree(base: string, headers: Hdrs): Promise<{ files: RepoFile[]; partial: boolean }> {
  const end = AbortSignal.timeout(LIST_DEADLINE_MS)
  const found = new Set<string>()
  const list = async (path: string, pages: number): Promise<boolean> => {
    for (let first = 1; first <= pages; first += 8) {
      const wave = await Promise.all(Array.from({ length: Math.min(8, pages - first + 1) }, async (_, i) => {
        try {
          const res = await fetch(`${base}&recursive=true&per_page=100&page=${first + i}${path ? `&path=${path}` : ""}`, { headers, signal: end })
          const j: unknown = res.ok ? await res.json() : null
          return Array.isArray(j) ? (j as { type: string; path: string }[]) : null
        } catch { return null }
      }))
      for (const page of wave) for (const f of page ?? []) if (f.type === "blob") found.add(f.path)
      if (wave.some((page) => page === null)) return false
      if (wave.some((page) => page!.length < 100)) return true
    }
    return false
  }
  const whole = await list("", 80)
  if (!whole) for (const dir of ["src", "app", "lib", "server", "packages", "api"]) if (!end.aborted) await list(dir, 8)
  return { files: [...found].map((path) => ({ path })), partial: !whole }
}

async function fetchGitLabRepo(owner: string, repo: string) {
  const projectId = encodeURIComponent(`${owner}/${repo}`)
  const GITLAB_TOKEN = process.env.GITLAB_TOKEN
  const headers: Record<string, string> = { "Accept": "application/json" }
  if (GITLAB_TOKEN) headers["Authorization"] = `Bearer ${GITLAB_TOKEN}`

  const metaRes = await fetch(`https://gitlab.com/api/v4/projects/${projectId}`, { headers })
  if (!metaRes.ok) throw new Error(`GitLab API error: ${metaRes.status}`)
  const meta = await metaRes.json()

  const branch = meta.default_branch ?? "main"
  const commit = await gitlabHead(projectId, branch, headers)
  const { files: blobs, partial } = await gitlabTree(`https://gitlab.com/api/v4/projects/${projectId}/repository/tree?ref=${commit}`, headers)
  const read = await readPicked(blobs, partial, async (path, signal) =>
    textOf(await fetch(`https://gitlab.com/api/v4/projects/${projectId}/repository/files/${encodeURIComponent(path)}/raw?ref=${commit}`, { headers, signal })))

  return {
    meta: {
      owner,
      repo,
      description: meta.description ?? "",
      language: meta.predominant_language ?? "Unknown",
      stars: meta.star_count ?? 0,
      platform: "GitLab",
      commit,
      fileCount: blobs.length,
      topics: meta.topics ?? [],
      license: meta.license?.name ?? null,
      updatedAt: meta.last_activity_at ?? null,
    },
    ...read,
  }
}

export const CODEBERG_API = "https://codeberg.org/api/v1"

async function codebergHead(owner: string, repo: string, branch: string): Promise<string> {
  const res = await fetch(`${CODEBERG_API}/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`, { headers: { Accept: "application/json" } })
  if (!res.ok) throw new Error(`Codeberg API error: ${res.status}`)
  const j = await res.json()
  const sha = j?.commit?.id
  if (typeof sha !== "string") throw new Error("Codeberg gave no commit")
  return sha
}

async function fetchCodebergRepo(owner: string, repo: string) {
  const headers = { Accept: "application/json" }
  const metaRes = await fetch(`${CODEBERG_API}/repos/${owner}/${repo}`, { headers })
  if (!metaRes.ok) throw new Error(`Codeberg API error: ${metaRes.status}`)
  const meta = await metaRes.json()
  if (meta.private) throw new Error("This Codeberg repository is private")
  const commit = await codebergHead(owner, repo, meta.default_branch ?? "main")
  // Codeberg gives at most 1,000 entries a page, whatever is asked for.
  const entries: { type: string; path: string; size?: number }[] = []
  let partial = true
  for (let page = 1; page <= 20; page++) {
    const treeRes = await fetch(`${CODEBERG_API}/repos/${owner}/${repo}/git/trees/${commit}?recursive=true&per_page=1000&page=${page}`, { headers, signal: AbortSignal.timeout(LIST_DEADLINE_MS) })
    if (!treeRes.ok) { if (page === 1) throw new Error(`Codeberg tree error: ${treeRes.status}`); break }
    const treeData = await treeRes.json()
    entries.push(...(treeData.tree ?? []))
    if (!treeData.truncated || !treeData.tree?.length) { partial = false; break }
  }
  const blobs = entries.filter((f) => f.type === "blob")
  const read = await readPicked(blobs, partial, async (path, signal) =>
    textOf(await fetch(`${CODEBERG_API}/repos/${owner}/${repo}/raw/${encodePath(path)}?ref=${commit}`, { signal })))
  return {
    meta: {
      owner, repo,
      description: meta.description ?? "",
      language: meta.language || "Unknown",
      stars: meta.stars_count ?? 0,
      platform: "Codeberg",
      commit,
      fileCount: blobs.length,
      topics: meta.topics ?? [],
      license: Array.isArray(meta.licenses) && meta.licenses.length ? meta.licenses.join(", ") : null,
      updatedAt: meta.updated_at ?? null,
    },
    ...read,
  }
}

/** Radicle lists one folder per request: folders are opened level by level, at most 200 of them. */
export async function radicleTree(base: string, headers: Hdrs): Promise<{ files: RepoFile[]; partial: boolean }> {
  type Entry = { kind: string; path: string }
  const end = AbortSignal.timeout(LIST_DEADLINE_MS)
  const open = async (dir: string): Promise<Entry[]> => {
    const res = await fetch(`${base}${encodePath(dir)}`, { headers, signal: end })
    if (!res.ok) throw new Error(`Radicle tree error: ${res.status}`)
    return ((await res.json()).entries ?? []) as Entry[]
  }
  const files: RepoFile[] = []
  let level: string[] = [], opened = 0, partial = false
  const sort = (entries: Entry[]) => {
    for (const e of entries) if (e.kind === "blob") files.push({ path: e.path }); else if (e.kind === "tree" && !COPIED_DIRS.test(`${e.path}/`)) level.push(e.path)
  }
  sort(await open("")) // the first one must work; a folder that fails later only makes the list partial
  while (level.length) {
    const now = level.sort().slice(0, 200 - opened)
    if (now.length < level.length) partial = true
    if (!now.length) break
    level = []; opened += now.length
    await inTurn(now, AT_ONCE, LIST_DEADLINE_MS, async (dir) => { try { sort(await open(dir)) } catch { partial = true } })
  }
  return { files, partial: partial || end.aborted }
}

async function fetchRadicleRepo(node: string, rid: string) {
  if (!isPublicHost(node)) throw new Error("That Radicle node address isn't a public host name")
  const base = `https://${node}/api/v1`
  const headers = { "Accept": "application/json" }

  // Get repo metadata
  const metaRes = await fetch(`${base}/repos/${rid}`, { headers })
  if (!metaRes.ok) throw new Error(`Radicle API error: ${metaRes.status}`)
  const meta = await metaRes.json()

  const head = meta?.payloads?.["xyz.radicle.project"]?.meta?.head
  const projectData = meta?.payloads?.["xyz.radicle.project"]?.data
  const description = projectData?.description ?? ""
  const name = projectData?.name ?? rid
  if (!head) throw new Error("Could not determine Radicle repo HEAD")

  const { files: blobs, partial } = await radicleTree(`${base}/repos/${rid}/tree/${head}/`, headers)
  const read = await readPicked(blobs, partial, async (path, signal) => {
    const res = await fetch(`${base}/repos/${rid}/blob/${head}/${encodePath(path)}`, { headers, signal })
    if (!res.ok) return null
    const data = await res.json()
    return !data.binary && typeof data.content === "string" ? data.content : null
  })

  return {
    meta: {
      owner: node,
      repo: name,
      description,
      language: "Unknown",
      stars: 0,
      fileCount: blobs.length,
      topics: [],
      license: null,
      updatedAt: null,
      platform: "Radicle",
      commit: String(head),
    },
    ...read,
  }
}


type Hdrs = Record<string, string>

async function githubHead(owner: string, repo: string, headers: Hdrs): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/commits/HEAD`, { headers: { ...headers, Accept: "application/vnd.github.sha" } })
  if (!res.ok) throw new Error(`GitHub API error: ${res.status}`)
  const sha = (await res.text()).trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub gave no commit")
  return sha
}

async function gitlabHead(projectId: string, branch: string, headers: Hdrs): Promise<string> {
  const res = await fetch(`https://gitlab.com/api/v4/projects/${projectId}/repository/commits/${encodeURIComponent(branch)}`, { headers })
  if (!res.ok) throw new Error(`GitLab API error: ${res.status}`)
  const j = await res.json()
  if (typeof j.id !== "string") throw new Error("GitLab gave no commit")
  return j.id
}

/** A plain public host name: no addresses, no localhost, no internal names. */
export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase()
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return false
  if (/^\d+(\.\d+){3}$/.test(h)) return false
  return !/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(h)
}

export type RepoRef =
  | { platform: "GitHub"; owner: string; repo: string }
  | { platform: "GitLab"; owner: string; repo: string }
  | { platform: "Codeberg"; owner: string; repo: string }
  | { platform: "Radicle"; node: string; rid: string }

export function parseRepo(url: string): RepoRef | null {
  if (url.includes("github.com")) { const p = parseGitHubUrl(url); return p ? { platform: "GitHub", ...p } : null }
  if (url.includes("gitlab.com")) { const p = parseGitLabUrl(url); return p ? { platform: "GitLab", ...p } : null }
  if (url.includes("codeberg.org")) { const p = parseCodebergUrl(url); return p ? { platform: "Codeberg", ...p } : null }
  if (url.includes("app.radicle.xyz")) { const p = parseRadicleUrl(url); return p ? { platform: "Radicle", ...p } : null }
  return null
}

/** The commit a fresh reading would read now: one cheap request, made before any model call. */
export async function headCommit(ref: RepoRef): Promise<string> {
  const headers: Hdrs = { "Accept": "application/vnd.github+json" }
  if (ref.platform === "GitHub") {
    if (GITHUB_TOKEN) headers["Authorization"] = `Bearer ${GITHUB_TOKEN}`
    return githubHead(ref.owner, ref.repo, headers)
  }
  if (ref.platform === "GitLab") {
    const projectId = encodeURIComponent(`${ref.owner}/${ref.repo}`)
    const h: Hdrs = { Accept: "application/json" }
    if (process.env.GITLAB_TOKEN) h["Authorization"] = `Bearer ${process.env.GITLAB_TOKEN}`
    const meta = await (await fetch(`https://gitlab.com/api/v4/projects/${projectId}`, { headers: h })).json()
    return gitlabHead(projectId, meta.default_branch ?? "main", h)
  }
  if (ref.platform === "Codeberg") {
    const meta = await (await fetch(`${CODEBERG_API}/repos/${ref.owner}/${ref.repo}`, { headers: { Accept: "application/json" } })).json()
    return codebergHead(ref.owner, ref.repo, meta.default_branch ?? "main")
  }
  if (!isPublicHost(ref.node)) throw new Error("That Radicle node address isn't a public host name")
  const meta = await (await fetch(`https://${ref.node}/api/v1/repos/${ref.rid}`, { headers: { Accept: "application/json" } })).json()
  const head = meta?.payloads?.["xyz.radicle.project"]?.meta?.head
  if (!head) throw new Error("Could not determine Radicle repo HEAD")
  return String(head)
}

export const repoKey = (ref: RepoRef) => ref.platform === "Radicle" ? `radicle:${ref.rid}` : `${ref.platform.toLowerCase()}:${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}`

export async function readRepo(ref: RepoRef) {
  if (ref.platform === "GitHub") return fetchGitHubRepo(ref.owner, ref.repo)
  if (ref.platform === "GitLab") return fetchGitLabRepo(ref.owner, ref.repo)
  if (ref.platform === "Codeberg") return fetchCodebergRepo(ref.owner, ref.repo)
  return fetchRadicleRepo(ref.node, ref.rid)
}
