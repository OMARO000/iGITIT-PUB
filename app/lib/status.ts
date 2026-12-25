/**
 * The server's own check, read by the nightly GitHub Actions run (and anyone else: it reveals no secrets).
 * It answers three things: the database connects, the model account takes calls, and how much of today's cap is spent.
 *
 * The model check sends one tiny request (one word in, one token out, the cheapest model) and keeps a good answer
 * for six hours. A failed one is asked again after ten minutes, so an account that was topped up shows as working soon
 * after. Refused calls are free. Real readings report here too (account.ts): one that works says "ok" at once, and a
 * refusal of the account says "paused" at once.
 */
import { anthropic, DAILY_BUDGET_USD, accountProblem } from "./model"
import { forget, known, note, type Known, type ModelState } from "./account"
import { ready_, spentToday } from "./store"

export const PROBE_MODEL = "claude-haiku-5-5"
export const PROBE_TTL_MS = 6 * 60 * 60 * 1000
export const FAILED_TTL_MS = 10 * 60 * 1000

export type { ModelState }
export type DatabaseState = "ok" | "off" | "error"

export interface Status {
  ok: boolean
  checkedAt: string
  database: DatabaseState
  model: ModelState
  modelCheckedAt: string | null
  spentTodayUsd: number
  dailyCapUsd: number
}

/** One tiny model call, kept for six hours when it works and ten minutes when it doesn't. `now` and `call` are injectable for tests. */
export async function modelState(now = Date.now(), call: () => Promise<unknown> = defaultCall): Promise<Known> {
  const last = known()
  if (last && now - last.at < (last.state === "ok" ? PROBE_TTL_MS : FAILED_TTL_MS)) return last
  if (!process.env.MODEL_API_KEY) return note("no_key", now)
  try {
    await call()
    return note("ok", now)
  } catch (e) {
    return note(accountProblem(e) ? "paused" : "error", now)
  }
}

const defaultCall = () => anthropic().messages.create({ model: PROBE_MODEL, max_tokens: 1, messages: [{ role: "user", content: "ok" }] })

export const resetProbe = forget

async function databaseState(): Promise<DatabaseState> {
  if (!process.env.IGITIT_DATABASE_URL) return "off"
  try {
    const s = await ready_()
    if (!s) return "error"
    await s`select 1`
    return "ok"
  } catch {
    return "error"
  }
}

export async function status(): Promise<Status> {
  const [database, model] = await Promise.all([databaseState(), modelState()])
  let spent = 0
  try { spent = await spentToday() } catch { /* the database line already says it's down */ }
  return {
    ok: database === "ok" && model.state === "ok",
    checkedAt: new Date().toISOString(),
    database,
    model: model.state,
    modelCheckedAt: new Date(model.at).toISOString(),
    spentTodayUsd: Math.round(spent * 100) / 100,
    dailyCapUsd: DAILY_BUDGET_USD,
  }
}
