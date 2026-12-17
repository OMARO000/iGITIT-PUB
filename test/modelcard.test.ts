import { describe, expect, it } from "vitest"
import { cardAgainstCode, cardInRepo, datasetIds, fileSafety, haiFacts, readCardText, readCards } from "../app/lib/modelcard"

// Shaped like Hugging Face's own template, left unfilled: every point should read missing.
const TEMPLATE = `---
library_name: transformers
tags: []
---

# Model Card for Model ID

## Uses

### Direct Use

[More Information Needed]

### Out-of-Scope Use

[More Information Needed]

## Bias, Risks, and Limitations

[More Information Needed]

## Training Details

### Training Data

[More Information Needed]

## Evaluation

[More Information Needed]
`

// Shaped like a well-kept card: named data, results broken down by group, specific limits.
const GOOD = `---
license: apache-2.0
language:
- en
- fr
datasets:
- allenai/c4
base_model: distilbert/distilbert-base-uncased
model-index:
- name: example
---

# Example classifier

## Intended uses

Classifies short English and French customer messages into five support categories for routing to a human agent.

## Out-of-scope use

Not for decisions about credit, employment or housing, and not for messages from children.

## Training data

Fine-tuned on 40,000 support messages from the allenai/c4 corpus filtered to customer service text.

## Evaluation results

Accuracy 91.2% overall; by language, English 93.0% and French 86.1%; by gender of the writer where known, women 90.8% and men 91.5%.

## Limitations and bias

Accuracy drops to 78% on messages under ten words, and French accuracy is lower than English because the French data is a quarter of the size.
`

// Boilerplate limits, a headline number, data described but never named.
const THIN = `---
license: cc-by-nc-4.0
language: en
---

# Thin model

## Intended use

General purpose text generation for research and experimentation by developers.

## Training data

Trained on a large, diverse mix of publicly available web data.

## Evaluation

Achieves 72.4 on our internal benchmark.

## Limitations

Like all language models, it may produce biased or inaccurate outputs. Users should be made aware of the risks.
`

describe("readCardText", () => {
  it("reads Hugging Face's unfilled template as missing on every point", () => {
    const p = readCardText(TEMPLATE)
    expect(p.intendedUse.state).toBe("missing")
    expect(p.outOfScope.state).toBe("missing")
    expect(p.trainingData.state).toBe("missing")
    expect(p.evaluation.state).toBe("missing")
    expect(p.limitations.state).toBe("missing")
    expect(p.license.state).toBe("missing")
    expect(p.baseModel.state).toBe("missing")
  })
  it("reads a well-kept card as stated, with quotes and results broken down by group", () => {
    const p = readCardText(GOOD)
    expect(p.intendedUse).toMatchObject({ state: "stated" })
    expect(p.intendedUse.quote).toMatch(/^Classifies short English and French/)
    expect(p.outOfScope.state).toBe("stated")
    expect(p.trainingData).toMatchObject({ state: "stated", note: "Named: allenai/c4" })
    expect(p.evaluation).toMatchObject({ state: "stated", byGroup: true })
    expect(p.limitations.state).toBe("stated")
    expect(p.license).toMatchObject({ state: "stated", note: "apache-2.0" })
    expect(p.baseModel).toMatchObject({ state: "stated", note: "distilbert/distilbert-base-uncased" })
  })
  it("calls boilerplate limits, unnamed data and a headline number what they are", () => {
    const p = readCardText(THIN)
    expect(p.limitations).toMatchObject({ state: "vague", note: "Boilerplate: names no specific limit or group" })
    expect(p.trainingData.state).toBe("vague")
    expect(p.evaluation).toMatchObject({ state: "stated", byGroup: false })
    expect(p.outOfScope.state).toBe("missing")
    expect(p.license.note).toBe("cc-by-nc-4.0")
  })
  it("reads a dataset card without asking it for evaluation or a base model", () => {
    const p = readCardText(`---\nlicense: cc-by-4.0\n---\n# Data\n## Uses\nFor training sentiment classifiers on product reviews in English and Spanish.\n## Source data\nCollected from public product reviews on example.com between 2019 and 2021, as listed at https://example.com/reviews.\n`, "dataset")
    expect(p.evaluation.note).toMatch(/Not asked/)
    expect(p.baseModel.note).toMatch(/Not asked/)
    expect(p.trainingData.state).toBe("stated")
  })
})

describe("fileSafety", () => {
  it("names pickle formats as able to run code, safetensors and gguf as weights only", () => {
    const f = fileSafety(["model.safetensors", "pytorch_model.bin", "weights/model.pt", "q4.gguf", "clf.pkl", "notes.txt"])
    const by = Object.fromEntries(f.map((x) => [x.file, x.runsCode]))
    expect(by).toEqual({ "model.safetensors": "no", "pytorch_model.bin": "likely", "weights/model.pt": "yes", "q4.gguf": "no", "clf.pkl": "yes" })
  })
})

describe("cardAgainstCode", () => {
  it("flags an English-only card in an app shipped in other languages", () => {
    const paths = ["src/locales/de.json", "src/locales/es.json", "src/locales/ja.json", "src/locales/en.json"]
    const out = cardAgainstCode("---\nlanguage: en\n---\n# m", paths, {})
    expect(out[0]).toMatch(/English, and the app ships in 3 other languages/)
  })
  it("flags a non-commercial licence when the code takes payments", () => {
    const out = cardAgainstCode("---\nlicense: cc-by-nc-4.0\n---\n", ["app/billing/page.tsx"], { "app/pay.ts": "import Stripe from 'stripe'" })
    expect(out[0]).toMatch(/limits commercial use/)
  })
  it("stays quiet when nothing contradicts", () => {
    expect(cardAgainstCode(GOOD, ["src/locales/fr.json"], {})).toEqual([])
  })
})

describe("finding cards", () => {
  it("finds a card in the repository and datasets the code loads", () => {
    expect(cardInRepo({ "README.md": "# app", "docs/MODEL_CARD.md": "# card" })?.path).toBe("docs/MODEL_CARD.md")
    expect(cardInRepo({ "README.md": "---\npipeline_tag: text-classification\n---\n# m" })?.path).toBe("README.md")
    expect(cardInRepo({ "README.md": "# just an app" })).toBeUndefined()
    expect(datasetIds({ "train.py": "ds = load_dataset('imdb/reviews')" })).toEqual(["imdb/reviews"])
  })
  it("reads Hugging Face cards through the fetchers and never guesses when a lookup fails", async () => {
    const cards = await readCards(
      { filePaths: ["app.py"], files: { "app.py": "x" }, huggingFace: ["acme/good", "acme/gone"] },
      async (url) => (url.includes("acme/good") ? GOOD : undefined),
      async (url) => (url.includes("acme/good") ? { siblings: [{ rfilename: "model.safetensors" }, { rfilename: "pytorch_model.bin" }] } : undefined),
    )
    expect(cards).toHaveLength(2)
    expect(cards[0]).toMatchObject({ id: "acme/good", found: true })
    expect(cards[0].files.map((f) => f.runsCode)).toEqual(["no", "likely"])
    expect(cards[1]).toMatchObject({ id: "acme/gone", found: false, summary: "No model card on Hugging Face." })
    const facts = haiFacts(cards)
    expect(facts.some((f) => /can run code when loaded/.test(f))).toBe(true)
    expect(facts).toContain("Model acme/gone: no model card.")
  })
})

// Ten Hugging Face cards labelled by hand before the reader ran on them (decision 467); the labels are in OMARO's records.
describe("the ten-card check (467)", () => {
  it("names a base model only when the words name one", () => {
    const base = (t: string) => readCardText(`# M\n\n${t}`).baseModel
    expect(base("The decoder is built on top of learned positions.").state).toBe("missing")
    expect(base("We chose the labels based on how the classes were constructed.").state).toBe("missing")
    expect(base("This can be used in projects based on CTranslate2.").state).toBe("missing")
    expect(base("This repository contains the conversion of [openai/whisper-small](https://huggingface.co/openai/whisper-small) to the CTranslate2 model format.").note).toBe("openai/whisper-small")
    expect(base("This model is a fine-tune checkpoint of [DistilBERT-base-uncased](https://x.example), fine-tuned on SST-2.").note).toBe("DistilBERT-base-uncased")
    expect(base("Specifically, this model is a *bert-base-cased* model that was fine-tuned on English news.").note ?? "").toMatch(/bert-base-cased/)
  })
  it("reads a link to a paper as no named data", () => {
    expect(readCardText("## Training Data\nThe models are trained on 680,000 hours of audio collected from the internet. See [the paper](https://cdn.example.com/papers/x.pdf).").trainingData.state).toBe("vague")
    expect(readCardText("## Training data\nFine-tuned on the standard CoNLL-2003 Named Entity Recognition dataset.").trainingData.state).toBe("stated")
  })
  it("finds what the model isn't for, in the card's own prose", () => {
    const p = readCardText("## Evaluated Use\nThe primary intended users of these models are AI researchers studying robustness. We recommend against use in high-risk domains like decision-making contexts.")
    expect(p.intendedUse.state).toBe("stated")
    expect(p.outOfScope.quote).toMatch(/recommend against/)
    expect(readCardText("> do not distinguish fact from fiction, so we don’t support use-cases\n> that require the generated text to be true.").outOfScope.state).toBe("stated")
  })
  it("calls a claim without numbers vague, and a number in prose stated", () => {
    expect(readCardText("# M\n\nIt outperforms Llama 2 13B on all benchmarks we tested.").evaluation.state).toBe("vague")
    expect(readCardText("# M\n\n## Performance\nWe evaluated many datasets such as OCR.\n\n### Fairness\nWe found accuracy above 96% across all races for gender classification.").evaluation).toMatchObject({ state: "stated", byGroup: true })
  })
  it("calls where it can run vague, and a single limit vague", () => {
    const p = readCardText("# M\n\nThis model can be used in CTranslate2 or projects like it. By default, input text longer than 256 word pieces is truncated.")
    expect(p.intendedUse.state).toBe("vague")
    expect(p.limitations.state).toBe("vague")
  })
  it("holds on five more cards", () => {
    expect(readCardText("# Whisper\n\nSee the blog on fine-tuning. A fine-tuned version of Whisper can reach better accuracy.").baseModel.state).toBe("missing")
    expect(readCardText("# FinBERT\n\nIt is built by further training the BERT language model in the finance domain.").baseModel.note).toBe("BERT")
    const bart = readCardText("## Intended uses & limitations\nYou can use this model for text summarization.")
    expect([bart.intendedUse.state, bart.limitations.state]).toEqual(["stated", "missing"])
    expect(readCardText("## Out-of-Scope Use\nMore information needed.").outOfScope.state).toBe("missing")
    expect(readCardText("# M\n\nYou must obtain any rights needed for your intended use.").intendedUse.state).toBe("missing")
    expect(readCardText("## Training Stats\n- 'eval_accuracy': 0.980375,").evaluation.state).toBe("stated")
  })
})
