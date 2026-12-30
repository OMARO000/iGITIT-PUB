import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { findingText, haiOf } from "../app/lib/hai"
import { mlHints } from "../app/lib/ml"
import { parseRepo, repoKey } from "../app/lib/repo"

describe("parseRepo", () => {
  it("reads GitLab groups up to /-/", () => {
    expect(parseRepo("https://gitlab.com/group/sub/project/-/tree/main")).toEqual({ platform: "GitLab", owner: "group/sub", repo: "project" })
  })
  it("reads Codeberg", () => {
    const r = parseRepo("https://codeberg.org/forgejo/forgejo/src/branch/forgejo")
    expect(r).toEqual({ platform: "Codeberg", owner: "forgejo", repo: "forgejo" })
    expect(repoKey(r!)).toBe("codeberg:forgejo/forgejo")
  })
})

describe("haiOf", () => {
  it("maps readings made with the earlier keys onto the HAI Standard's numbering, leaving VIII out", () => {
    const h = haiOf({ rescue: { I: { score: 4, finding: "a" }, A: { score: 3, finding: "b" }, R: { score: 2, finding: "c" }, E2: { score: 5, finding: "d" }, D: { score: 3, finding: "e" } } })
    expect(Object.keys(h).sort()).toEqual(["I", "II", "IX", "VII"])
    expect(h.VIII).toBeUndefined()
  })
  it("says what the code shows in words, and drops the number an older reading was held at", () => {
    expect(findingText({ score: 3, finding: "no user-facing components; pillar held at baseline for infrastructure tools" })).toBe("no user-facing components")
    expect(findingText({ finding: "Tests cover sign-in." })).toBe("Tests cover sign-in.")
  })
  it("asks the model for no score", () => {
    const src = readFileSync("app/lib/analyze.ts", "utf8")
    expect(src).not.toMatch(/"score"|1-5|1 to 5|out of 45/)
    expect(src).toContain("Give no score")
  })
})

describe("mlHints", () => {
  it("finds weight files, libraries and Hugging Face models", () => {
    const h = mlHints(["model.safetensors", "app.py", "requirements.txt"], {
      "requirements.txt": "torch==2.4\ntransformers\nflask",
      "app.py": "tok = AutoTokenizer.from_pretrained('distilbert/distilbert-base-uncased')",
    })
    expect(h.weights).toEqual(["model.safetensors"])
    expect(h.libraries).toEqual(expect.arrayContaining(["torch", "transformers"]))
    expect(h.huggingFace).toEqual(["distilbert/distilbert-base-uncased"])
  })
  it("finds nothing in ordinary web code", () => {
    expect(mlHints(["index.ts"], { "index.ts": "export const x = 1" })).toEqual({ weights: [], libraries: [], huggingFace: [] })
  })
})
