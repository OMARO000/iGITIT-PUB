/**
 * Fitting many files into one message: each file keeps its opening and the places that touch people's data, and the
 * room is shared so that small files stay whole and big ones give up the most. Pure and deterministic.
 */

/** What a reading looks for in a line. Each group counts once per line; a group already shown counts for less. */
const SIGNS: RegExp[] = [
  /(?:remote_?ip|client_?ip|\bip_?addr(?:ess)?|x-forwarded-for|geo_?ip|geolocation|latitude)/i,
  /(?:user[-_ ]?agent|fingerprint|device_?id|navigator\.|advertising_?id)/i,
  /(?:user_?id|visitor|session_?id|identify\()/i,
  /(?:e-?mail|phone|birth|full_?name|first_?name|passport|contacts?\b)/i,
  /(?:track|telemetry|analytics|pageview|ingest|metrics?\b|log_?event)/i,
  /(?:delete|erase|purge|remove_?(?:all|user|account|data)|clear_?(?:cache|all|data|storage)|destroy)/i,
  /(?:export|download|backup|to_?csv|takeout)/i,
  /(?:consent|opt[-_ ]?(?:out|in)\b|do[-_ ]?not[-_ ]?track|privacy|gdpr|ccpa|anonymi[sz]|redact|unsubscribe)/i,
  /(?:retention|expir|\bttl\b|max_?age|days_?ago|older_?than|rotate)/i,
  /(?:encrypt|decrypt|\bsalt|sha-?\d|hmac|siphash|bcrypt|argon|pbkdf|\bcipher|secure_?random|private_?key)/i,
  /(?:localstorage|sessionstorage|indexeddb|sqlite|cookie|cache|redis|insert_?(?:all|into)?\b|create table|add_?column|\bschema\b|\.save\(|writefile|put_?object)/i,
  /(?:https?:\/\/|fetch\(|axios|http_?client|\.post\(|\.put\(|webhook|upload|send_?beacon|websocket|xmlhttprequest)/i,
  /(?:sentry|stripe|paddle|segment|mixpanel|amplitude|posthog|firebase|bugsnag|datadog|google-?analytics|openai|anthropic)/i,
  /(?:permission|authori[sz]|authenticate|camera|microphone|clipboard)/i,
]
/** Where something is made or named: a better place to open a window than a use of it. */
const DEFINES = /^\s*(?:export\s+|public\s+|private\s+|protected\s+|static\s+|async\s+|pub\s+|@\w+\s+)*(?:function|class|def|defp|defmodule|fn|func|interface|struct|enum|const|schema|field|type)\b|^#{1,4}\s/
const IMPORTS = /^\s*(?:import|from|use|using|require|alias|#include|package)\b/
const LINE_MAX = 260
const BEFORE = 2, AFTER = 6

const clip = (l: string) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)} […]` : l)
const gap = (n: number) => `[… ${n} line${n === 1 ? "" : "s"} left out …]`

/** Keeps the opening and the windows that say most, within `limit` characters. A file that fits is returned whole. */
export function trimFile(text: string, limit: number): { text: string; trimmed: boolean } {
  if (text.length <= limit) return { text, trimmed: false }
  const lines = text.split(/\r?\n/).map(clip)
  const keep = new Uint8Array(lines.length)
  let room = limit - 30 // the last gap marker
  const add = (from: number, to: number): void => {
    let cost = 0
    for (let i = from; i <= to; i++) if (!keep[i]) cost += lines[i]!.length + 1
    // Each separate window brings a marker of its own.
    if (!keep[from - 1]) cost += 32
    if (cost > room) return
    room -= cost
    for (let i = from; i <= to; i++) keep[i] = 1
  }
  // The opening: up to a quarter of the room.
  let used = 0, head = 0
  while (head < lines.length && used + lines[head]!.length + 1 <= limit * 0.25) used += lines[head++]!.length + 1
  if (head) add(0, head - 1)

  const found: { i: number; groups: number[]; near: number[]; base: number }[] = []
  for (let i = head; i < lines.length; i++) {
    const l = lines[i]!
    const groups = SIGNS.flatMap((s, g) => (s.test(l) ? [g] : []))
    if (groups.length) found.push({ i, groups, near: [], base: DEFINES.test(l) ? 1.4 : IMPORTS.test(l) ? 0.5 : 1 })
  }
  // A window is worth what its lines say together: a function that joins an address, a browser and a salt beats three mentions of one.
  for (const [k, f] of found.entries()) {
    const near = new Set<number>()
    for (let j = k - 1; j >= 0 && found[j]!.i >= f.i - BEFORE; j--) for (const g of found[j]!.groups) near.add(g)
    for (let j = k + 1; j < found.length && found[j]!.i <= f.i + AFTER; j++) for (const g of found[j]!.groups) near.add(g)
    f.near = [...near].filter((g) => !f.groups.includes(g))
  }
  const shown = SIGNS.map(() => 0)
  while (room > 80 && found.length) {
    let top = -1, value = 0
    for (let k = 0; k < found.length; k++) {
      const f = found[k]!
      const worth = (groups: number[]) => groups.reduce((n, g) => n + 1 / (1 + shown[g]!), 0)
      const v = f.base * (worth(f.groups) + worth(f.near) * 0.7)
      if (v > value) { value = v; top = k }
    }
    const [f] = found.splice(top, 1)
    if (keep[f!.i]) continue
    const before = room
    add(Math.max(0, f!.i - BEFORE), Math.min(lines.length - 1, f!.i + AFTER))
    if (room === before) add(f!.i, f!.i) // the line alone, when its surroundings don't fit
    if (room !== before) for (const g of [...f!.groups, ...f!.near]) shown[g]!++
  }
  // Nothing recognised: carry on from the opening.
  for (let i = head; i < lines.length && room > 80; i++) {
    if (keep[i]) continue
    const before = room
    add(i, i)
    if (room === before) break
  }
  const out: string[] = []
  let skipped = 0
  for (let i = 0; i < lines.length; i++) {
    if (!keep[i]) { skipped++; continue }
    if (skipped) { out.push(gap(skipped)); skipped = 0 }
    out.push(lines[i]!)
  }
  if (skipped) out.push(gap(skipped))
  let result = out.join("\n")
  if (result.length > limit) result = result.slice(0, limit)
  return { text: result, trimmed: true }
}

/** Shares `room` between files: one that needs less than its share leaves the rest to the others. */
export function shares(needs: { length: number; weight: number }[], room: number): number[] {
  const out = needs.map(() => 0)
  let open = needs.map((_, i) => i)
  while (open.length) {
    const weight = open.reduce((n, i) => n + needs[i]!.weight, 0)
    const level = room / weight
    const whole = open.filter((i) => needs[i]!.length <= level * needs[i]!.weight)
    if (!whole.length) { for (const i of open) out[i] = Math.floor(level * needs[i]!.weight); break }
    for (const i of whole) { out[i] = needs[i]!.length; room -= needs[i]!.length }
    open = open.filter((i) => !whole.includes(i))
  }
  return out
}
