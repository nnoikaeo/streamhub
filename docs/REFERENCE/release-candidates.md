# Rollback Candidates (RC-1, RC-3)

`npm run candidate:check` says, offline, whether a prepared rollback candidate is the frozen release plus its approved difference **and nothing else**.

| Candidate | What it is | What may differ from the release |
|---|---|---|
| RC-1 | The client as it was before PR-1c, on the server of the release | `app/` is exactly the tree of the commit before PR-1c. The tests PR-1c added or changed are as they were before it |
| RC-3 | The release with its server API closed | `server/middleware/00.closed.ts` is added, with at least one new test file directly in `tests/server/`. Nothing is changed or deleted |

Any other file, even one, is a refusal. Listing it in the statement does not allow it.

The build itself has a check of its own ([serverRoutes.ts](../../scripts/build/serverRoutes.ts)). It knows two sets of middleware: the three of every release, and for RC-3 the same three behind `00.closed.ts`. The closing file is accepted only in that place and with the content whose hash is in `CLOSING_MIDDLEWARE`; no flag or variable selects it. So a changed closing file needs a review and a new hash **in the release**, before the candidate is made from it. The build does not know what it is for: that a closing file is not in a normal release is checked before the release, by looking for the file and with `candidate:artifact`.

> **Status: development only.** No final candidate exists. A real one can only be made when the release commit is frozen, and it stops being valid when that commit changes. A candidate is a Draft PR marked DO NOT MERGE and never enters `develop`.

## Usage

```bash
npm run candidate:check -- --statement <FILE> --expected-project <ID> [--artifact <DIR>]
npm run candidate:artifact -- --artifact <DIR> [--list]
```

`check` reads git objects, the statement and the build output. It does not look at the working tree, and it needs a full clone without a grafts file. `--artifact` is the whole `.output`: a directory without `server/index.mjs` or `public/` is refused. `artifact` prints the identity of a build output for the statement. Neither uses the network or a credential, and neither builds, pushes or deploys.

| Exit | Decision | Meaning |
|---|---|---|
| 10 | `owner-decision` | Source, artifact, checks and both reviews agree. The owner decides |
| 11 | `complete-checks` | Nothing contradicts; `open` lists what is missing |
| 12 | `stop` | Something does not agree or is not allowed. `problem` has the code |
| 2 | | The arguments |

`check` never ends with 0, so `&&` does not go on to a next step.

## The statement

Strict JSON. Every field is required, and an unknown or repeated one is refused. Times are UTC and end in `Z`. Commits, trees and blobs are full ids.

| Field | Content |
|---|---|
| `schema` | `release-candidate/2` |
| `candidate` | `RC-1` or `RC-3` |
| `project` | Has to equal `--expected-project` |
| `main` | The commit of `main`. It has to be an ancestor of the release, so `develop` goes into `main` with a merge commit, not a squash |
| `release` | `commit`, `tree`, `frozenAt` |
| `source` | `commit`, `tree` of the candidate. It is made from the release alone, without merges |
| `changes` | Every changed file: `path`, `change` (`added`, `modified`, `deleted`), `blob` (`null` when deleted) |
| `artifact` | `commit`, `tree`, `lockfile` (blob of `package-lock.json`), `node`, `builtAt`, `files`, `sha256`; or `null` |
| `evidence` | A list of `kind`, `name`, `commit`, `artifact`, `result` (`passed` or `failed`), `at`, all on the candidate's own commit. See below for what is needed |

The order has to be: release committed, release frozen, candidate committed, then everything else, and nothing after now.

### What each piece of evidence is about

| `kind` | Is about | `artifact` | Against the build |
|---|---|---|---|
| `check` named `checks` | The source: tests, lint, types and a build of its own that is thrown away | `null` | May be older |
| `check` named `rules` | `firestore.rules` of the commit, on the emulator | `null` | May be older |
| `source-review` | The difference between release and candidate | `null` | May be older |
| `artifact-review` | One build output: that it was built from this commit, tree and lockfile, and what is in it | Its `sha256` | Not older than `builtAt` |

All four are needed. The first three say nothing about the artifact, whatever their time: without an `artifact-review` the result is `complete-checks` with `ARTIFACT_REVIEW_MISSING`.

An `artifact-review` names the identity of the output. Commit, tree and lockfile are bound through it, because the stated artifact is compared with the candidate and the directory with the stated artifact. **Every new build that the statement gives its own `builtAt` voids it**: with other content it names another artifact (`EVIDENCE_OTHER_ARTIFACT`), and with the same content it is older than the build (`EVIDENCE_BEFORE_ARTIFACT`). The checks and the source review stay valid until the commit changes. A review at the very moment of the build is accepted, so state both times as exactly as they are known: when `builtAt` has whole seconds, a review of the same second passes also when it was earlier.

Schema 1 had one `review` that did not say what it was of. It is refused and is not converted: a person has to state which of the two the review was, and an artifact review has to be made after the build.

RC-3 is also refused when another middleware runs before the closing one, or when an added test file has no test, skips tests or singles them out. A server bundle that is open for RC-3, or closed for RC-1, is refused whatever the statement says.

## What a good result does not say

`limits` is part of every result.

| Code | Meaning |
|---|---|
| `FILES_NOT_SIGNED` | Whoever writes the statement can make it agree |
| `CHECK_RESULTS_ONLY_STATED` | The results of CI and the reviews are copied by a person, not read from GitHub. Whether two reviews that are listed were two pieces of work cannot be told |
| `ARTIFACT_ORIGIN_ONLY_STATED` | That a directory was built from the stated commit, and when, is a claim. A new build that is not stated as one is not seen |
| `MAIN_ONLY_STATED` | Nobody asked GitHub whether the stated `main` is `main` now |
| `CONTENT_NOT_JUDGED` | The closing file and the tests are found by name and text. Whether the middleware closes everything, and whether the tests show it, is for the review and the CI of the candidate |
| `NOT_DEPLOYED` | Nothing was tried on Hosting, Functions or any project |
| `LATER_CLIENT_CHANGES_DROPPED` | RC-1 only: the client also changed after PR-1c, and going back drops that as well |

The identity is that of `.output` as built: names, sizes, content and link targets, not file modes and not empty directories. The deploy workflow then rewrites the package files in `.output/server` and installs packages, and Google installs them once more and builds the function from that. **What runs in production is therefore not the artifact this identity names.**

## Tests

[releaseCandidate.test.ts](../../tests/scripts/releaseCandidate.test.ts) makes throwaway repositories with a made-up history and is part of `npm test`.
