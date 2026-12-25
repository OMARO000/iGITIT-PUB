/**
 * What is known about the model account right now, shared by every model call and the status check: a call that works
 * says "ok", a refusal of the account says "paused", at once. Kept on globalThis because the server may load a module
 * once per route.
 */
export type ModelState = "ok" | "paused" | "no_key" | "error"
export interface Known { state: ModelState; at: number }

const store = globalThis as typeof globalThis & { __modelAccount?: Known | null }

export const known = (): Known | null => store.__modelAccount ?? null
export function note(state: ModelState, at = Date.now()): Known { return (store.__modelAccount = { state, at }) }
export function forget(): void { store.__modelAccount = null }
