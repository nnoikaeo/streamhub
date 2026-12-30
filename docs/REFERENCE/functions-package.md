# Packages of the Cloud Function

What is uploaded names every package from `package-lock.json` of the released commit, with its version, address and SHA-512, and CI installs exactly those. Google installs packages again, in a build of its own.

| | What is known |
|---|---|
| Checked in CI | The two package files follow the root lockfile, and `npm ci` installs from them |
| In the upload | `package.json`, `package-lock.json` and `.npmrc`, without `node_modules`. Their SHA-256 is of the machine that builds, before the upload |
| Expected of Google's build | That it finds the uploaded lockfile and installs the same versions. This is read in its documentation and the source of its buildpack |
| Not shown | What Google received, what its build installed, and which versions the running function loads. None of it was read on a real project |

## What changed

| | Before | Now |
|---|---|---|
| `firebase-functions` | `latest`, written by Nitro because it was not installed | An exact version in `package.json`. Nitro writes that one |
| Other packages Nitro traced | Exact | Exact, and refused when the lockfile does not have that version |
| Everything below them | The newest that fits, chosen by `npm install` on the day of the deploy | As locked |
| `overrides` for advisories | Not passed on. `ipx` brought a `sharp` older than the override | Passed on |
| Lockfile in the upload | Made by that `npm install`, different from one day to the next | Made from the root lockfile, the same every time for the same build list |
| Install in CI | `npm install` | `npm ci`, which stops when a hash or a version differs |

## How it runs

```text
package-lock.json ──► npm ci ──► nuxt build ──► .output/server/package.json (traced, exact)
        │                                                 │
        └──────────► scripts/functionsPackage.mjs prepare ◄┘
                                  │
              package.json + package-lock.json + .npmrc in .output/server
                                  │
                     npm ci ──► prepare-firebase-deploy.mjs ──► functionsPackage.mjs check <SHA-256>
                                                                         │
                                                       deployOutput.mjs prepared, upload (below)
                                  │
         firebase deploy uploads .output/server without node_modules ──► Google installs (expected from the lockfile, not verified)
```

`prepare` keeps the list Nitro traced, without `sharp`, `@img/*` and other names of one platform, which are for the machine that builds. It then takes each package, and all that it needs, out of the root lockfile. Nothing is looked up. Both print one SHA-256 for `package.json` and `package-lock.json`. `check` works the files out again and compares them with the ones there and with the SHA-256 of `prepare`. The run summary records it.

The PR checks do the same on Linux with the released Node version, so a lockfile that cannot serve the function is found before `main`.

| Code | Usual reason |
|---|---|
| `VERSION_NOT_EXACT`, `VERSION_NOT_LOCKED` | The build used other packages than the lockfile. Run `npm ci` and build again |
| `FRAMEWORK_NOT_PINNED` | `firebase-functions` left `package.json`, or has a range |
| `LOCK_STALE`, `LOCK_UNREADABLE` | `package.json` changed without the lockfile |
| `LOCK_INCOMPLETE` | A package has no registry address or no SHA-512 |
| `NODE_VERSION` | `.nvmrc`, the runtime in `firebase.json`, the build and the running Node differ. On a machine with another Node this always stops: functions are only deployed by CI |
| `OUTPUT_CHANGED` | A step after `prepare` changed `package.json`, `package-lock.json` or `.npmrc` |
| `OUTPUT_UNEXPECTED` | `package.json` has a field that Nitro does not write, such as `scripts`, or there is an `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock` or `bun.lockb`. Either could install something else. Only these names are known here |

## The files that are uploaded

`check` reads the package files only: a change of `index.mjs` after `prepare` passed it. `scripts/deployOutput.mjs` compares everything that goes up, `.output/public` and `.output/server` without its `node_modules`, at three moments:

| Step of the deploy | Command | Passes when |
|---|---|---|
| Record the built files, right after `index.html` is made | `built` | There are no links, no special files and none of the files below except `package.json` |
| Check the files to upload, after the packages are prepared | `prepared <SHA-256>` | Every built file is the same, none is gone and none was added |
| Check the upload again, the last step without a credential | `upload <SHA-256>` | Nothing at all changed since the step before |

Between the first two, only these files in `.output/server` may appear or change: `package.json`, `package-lock.json`, `.npmrc`, `.gcloudignore`, `functions.yaml`, `.env`. The first three are checked by `functionsPackage.mjs`. The others are written from `firebase.json` right before the second moment. A script that writes one more file has to add its name.

| Code | Usual reason |
|---|---|
| `BUILD_CHANGED` | A step between the build and the check wrote, removed or replaced a built file |
| `UPLOAD_CHANGED` | Something wrote into `.output` after the check |
| `OUTPUT_UNEXPECTED` | A link, a special file, or the build brought a file that only the preparation writes |
| `OUTPUT_UNREADABLE` | `server/index.mjs` or `public/index.html` is missing |

No code names the file that changed, only the SHA-256 is handed on. `npm run candidate:artifact -- --artifact .output --list` prints the same line for each file, so two outputs can be compared by hand. Its own SHA-256 is another one: it covers `node_modules` and the output before the preparation ([release-candidates.md](release-candidates.md)).

## Changing the version

Change `firebase-functions` in `package.json`, make the lockfile with the npm of CI ([tech-stack.md](../ARCHITECTURE/tech-stack.md#package-lockjson)), and read the release notes. `7.4.1` was chosen because it was `latest` when this was written (published 2026-12-15), it accepts the `firebase-admin` in use and Node 22, and the built server answers with it. It is newer than the last production deploy, so its first use there is the next release.

## What this does not say

- **The SHA-256 of the upload is about this machine, before the upload.** It does not show what Google received, what its builder made of it, or what runs. Nothing here reads that back.
- It does not say that the build is right, or that it was built from the commit: only that nothing changed after the build. A dependency that acts during the build comes before the first look.
- Between the last look and the upload is the time the CLI needs to start. A program left running on the runner could still write then.
- File modes and empty directories are not compared.
- The SHA-256 is for comparing builds on Linux. Nitro lists other packages on another system: 407 in all on a Mac, 410 in CI (2026-12-29). `prepare` prints the list.
- Whether the lockfile follows the `overrides` in `package.json` is seen by the `npm ci` at the start of the run, not here.
- **It is not a bit-for-bit build.** The build id and some generated names differ each time. The packages are the same, the bundle is equivalent.
- Google adds the functions framework, its own npm and a patch version of Node 22. None of them is in this lockfile.
- That Google's build uses the lockfile is read in its documentation and the source of its buildpack. It was not tried on a real project.
- The build tools of the runner image are not pinned.
- `sharp` has a new version in the function, the one the root override asks for. No route uses it.

## Tests

[functionsPackage.test.ts](../../tests/scripts/functionsPackage.test.ts), [deployOutput.test.ts](../../tests/scripts/deployOutput.test.ts) and the steps in [workflows.test.ts](../../tests/config/workflows.test.ts), all in `npm test`.
