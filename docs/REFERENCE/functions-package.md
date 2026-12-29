# Packages of the Cloud Function

The function that is deployed runs on packages that Google installs from the uploaded `.output/server`. Every one of them comes from `package-lock.json` of the released commit, with its version, address and SHA-512.

## What changed

| | Before | Now |
|---|---|---|
| `firebase-functions` | `latest`, written by Nitro because it was not installed | An exact version in `package.json`. Nitro writes that one |
| Other packages Nitro traced | Exact | Exact, and refused when the lockfile does not have that version |
| Everything below them | The newest that fits, chosen by `npm install` on the day of the deploy | As locked |
| `overrides` for advisories | Not passed on. `ipx` brought a `sharp` older than the override | Passed on |
| Lockfile in the upload | Made by that `npm install`, different from one day to the next | Made from the root lockfile, the same every time |
| Install in CI | `npm install` | `npm ci`, which stops when a hash or a version differs |

## How it runs

```text
package-lock.json ──► npm ci ──► nuxt build ──► .output/server/package.json (traced, exact)
        │                                                 │
        └──────────► scripts/functionsPackage.mjs prepare ◄┘
                                  │
              package.json + package-lock.json + .npmrc in .output/server
                                  │
                     npm ci ──► prepare-firebase-deploy.mjs ──► functionsPackage.mjs check
                                  │
         firebase deploy uploads .output/server without node_modules ──► Google installs from the lockfile
```

`prepare` keeps the list Nitro traced, without `sharp` and `@img/*`, which are for the machine that builds. It then takes each package, and all that it needs, out of the root lockfile. Nothing is looked up. `check` works it out again and compares. It prints one SHA-256 for both files, which the run summary records.

The PR checks do the same on Linux with the released Node version, so a lockfile that cannot serve the function is found before `main`.

| Code | Usual reason |
|---|---|
| `VERSION_NOT_EXACT`, `VERSION_NOT_LOCKED` | The build used other packages than the lockfile. Run `npm ci` and build again |
| `FRAMEWORK_NOT_PINNED` | `firebase-functions` left `package.json`, or has a range |
| `LOCK_STALE`, `LOCK_UNREADABLE` | `package.json` changed without the lockfile |
| `LOCK_INCOMPLETE` | A package has no registry address or no SHA-512 |
| `NODE_VERSION` | `.nvmrc`, the runtime in `firebase.json`, the build and the running Node differ. On a machine with another Node this always stops: functions are only deployed by CI |
| `OUTPUT_CHANGED` | A step after `prepare` changed the files |

## Changing the version

Change `firebase-functions` in `package.json`, make the lockfile with the npm of CI ([tech-stack.md](../ARCHITECTURE/tech-stack.md#package-lockjson)), and read the release notes. `7.4.1` was chosen because it was `latest` when this was written (published 2026-12-15), it accepts the `firebase-admin` in use and Node 22, and the built server answers with it. It is newer than the last production deploy, so its first use there is the next release.

## What this does not say

- **It is not a bit-for-bit build.** The build id and some generated names differ each time. The packages are the same, the bundle is equivalent.
- Google adds the functions framework, its own npm and a patch version of Node 22. None of them is in this lockfile.
- That Google's build uses the lockfile is read in its documentation and the source of its buildpack. It was not tried on a real project.
- The build tools of the runner image are not pinned.
- `sharp` has a new version in the function, the one the root override asks for. No route uses it.

## Tests

[functionsPackage.test.ts](../../tests/scripts/functionsPackage.test.ts) and the steps in [workflows.test.ts](../../tests/config/workflows.test.ts), both in `npm test`.
