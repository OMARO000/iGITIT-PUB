# iGITIT-PUB: the server behind "Read the code" in IRIS

Plain-language readings of public code repositories (GitHub, GitLab, Codeberg, Radicle) for journalists, regulators, researchers and the public: what the software does, the data it collects, stores and sends, any machine learning and its model card, what the code shows on each of the HAI Standard's nine pillars, dark patterns, license and the organization behind it. Compare two repositories, read a plain-language changelog, share a reading, and seal one with a verifiable SHA-256 record pinned to IPFS.

Governed by OMARO Public Benefit Corporation. IRIS by OMARO, the Firefox add-on, calls this server when a person asks it to read a repository. The server holds the public API, the verification records, shareable reading pages and the API documentation, all under `/iris/code`. "iGITit" is the internal name of this part of IRIS.

## How a reading works

1. The server lists the repository's files at one commit (`app/lib/repo.ts`) and picks up to 45 of them (`app/lib/pick.ts`), spread over seven questions: the project's own statement, where it starts, what comes in, what is kept, what leaves, what people can do (delete, export, consent, settings), and secrets. Tests, copies of other projects, generated files and translations are left out.
2. If that commit was read before, the stored reading is returned at no cost; readings are shared by everyone (`app/lib/store.ts`).
3. Otherwise a model reads it, if today's budget allows (`app/lib/model.ts`). Every model call reserves its worst-case cost first and records its real cost after. The files share 80,000 characters (`app/lib/trim.ts`): each keeps its opening and the places that touch people's data, and the message says which files are trimmed. The model also gets the paths of up to 150 related files it wasn't given, and is told never to call something missing when a path suggests it exists.
4. When the day's budget is used up, the newest stored reading of the repository is shown, marked with its date and commit. New readings resume after midnight UTC.

Each reading records the version of the reader that made it (`READER_VERSION` in `app/lib/analyze.ts`). When the way files are chosen changes, raise it: a commit read by an earlier version is read again when the budget allows, still answers when it doesn't, and is never carried forward to a new commit.

A GitHub reading takes up to 48 requests, ten at a time. With `GITHUB_TOKEN` they count against its 5,000 an hour; without one, the files come from GitHub's raw file host, because the API allows only 60 requests an hour.

`/iris/code/api/v1/status` reports the database, the model account and today's spending. A working account is checked every six hours, a failing one every ten minutes, and every real reading updates it at once.

Compare and Changelog follow the same rules. Changelog reads at most 25 commits and runs only when asked.

Each address gets 10 fresh readings an hour; stored readings are free and unlimited.

## Settings

| Name | What it is |
|---|---|
| `MODEL_API_KEY` | The model provider's API key. |
| `IGITIT_MODEL` | The model to use (default `claude-sonnet-5-5`). |
| `IGITIT_DAILY_BUDGET_USD` | The most the model may cost per day, in US dollars (default 5). |
| `IGITIT_DATABASE_URL` | Postgres for stored readings and spending (schema `igitit`). Without it, nothing is stored and spending is counted in memory. |
| `GITHUB_TOKEN`, `GITLAB_TOKEN` | Higher rate limits for reading repositories. |
| `PINATA_JWT` | Pinning verification records to IPFS. |

## Development

```bash
npm install
npm run dev      # http://localhost:3002/iris/code/docs
npm test         # unit tests; database tests run when IGITIT_TEST_DB points at an empty Postgres database
```

Hosted on Render (`render.yaml`, branch `render`) under `/iris/code`. Set `NEXT_PUBLIC_ORIGIN` when the public address changes.
