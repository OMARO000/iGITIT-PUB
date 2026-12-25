import { afterEach, describe, expect, it, vi } from "vitest"
import { note } from "../app/lib/account"
import { FAILED_TTL_MS, modelState, PROBE_TTL_MS, resetProbe } from "../app/lib/status"

describe("server status: model account check", () => {
  afterEach(() => { resetProbe(); delete process.env.MODEL_API_KEY })

  it("says no_key when the key is missing, without calling", async () => {
    let calls = 0
    expect((await modelState(0, async () => { calls++ })).state).toBe("no_key")
    expect(calls).toBe(0)
  })

  it("reports an empty credit balance as paused", async () => {
    process.env.MODEL_API_KEY = "test"
    const r = await modelState(0, async () => { throw Object.assign(new Error("Your credit balance is too low to access the Anthropic API."), { status: 400 }) })
    expect(r.state).toBe("paused")
  })

  it("calls at most once every six hours", async () => {
    process.env.MODEL_API_KEY = "test"
    let calls = 0
    const call = async () => { calls++ }
    await modelState(0, call)
    await modelState(PROBE_TTL_MS - 1, call)
    expect(calls).toBe(1)
    await modelState(PROBE_TTL_MS, call)
    expect(calls).toBe(2)
  })

  it("separates one failed call from an account problem", async () => {
    process.env.MODEL_API_KEY = "test"
    expect((await modelState(0, async () => { throw Object.assign(new Error("529 overloaded"), { status: 529 }) })).state).toBe("error")
  })

  it("asks again ten minutes after a failure, so a topped-up account shows as working", async () => {
    process.env.MODEL_API_KEY = "test"
    let calls = 0
    const refused = async () => { calls++; throw Object.assign(new Error("Your credit balance is too low"), { status: 400 }) }
    await modelState(0, refused)
    expect((await modelState(FAILED_TTL_MS - 1, refused)).state).toBe("paused")
    expect(calls).toBe(1)
    expect((await modelState(FAILED_TTL_MS, async () => { calls++ })).state).toBe("ok")
    expect(calls).toBe(2)
  })

  it("believes real readings at once, in both directions", async () => {
    process.env.MODEL_API_KEY = "test"
    const never = async () => { throw new Error("no check should be sent") }
    note("paused", 0)
    note("ok", 1000)
    expect((await modelState(2000, never)).state).toBe("ok")
    note("paused", 3000)
    expect((await modelState(4000, never)).state).toBe("paused")
  })
})

describe("model calls report the account's state", () => {
  afterEach(() => { resetProbe(); vi.doUnmock("@anthropic-ai/sdk"); vi.resetModules(); delete process.env.MODEL_API_KEY })

  it("a reading that works says ok; a refused account says paused; one failed call changes nothing", async () => {
    process.env.MODEL_API_KEY = "test"
    let fail: Error | null = null
    vi.doMock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: async () => { if (fail) throw fail; return { content: [], usage: { input_tokens: 1, output_tokens: 1 } } } } } }))
    vi.resetModules()
    const { callModel, ModelUnavailable } = await import("../app/lib/model")
    const { known } = await import("../app/lib/account")
    await callModel("analysis", "s", "u", 10)
    expect(known()?.state).toBe("ok")
    fail = Object.assign(new Error("529 overloaded"), { status: 529 })
    await expect(callModel("analysis", "s", "u", 10)).rejects.toThrow("overloaded")
    expect(known()?.state).toBe("ok")
    fail = Object.assign(new Error("Your credit balance is too low"), { status: 400 })
    await expect(callModel("analysis", "s", "u", 10)).rejects.toBeInstanceOf(ModelUnavailable)
    expect(known()?.state).toBe("paused")
  })
})
