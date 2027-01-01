# Streamhub — Claude Instructions

Nuxt 4 SPA (`ssr: false`) deployed on Firebase Hosting + Cloud Functions (Nitro, nodejs22). Firestore as the database.

---

## Critical Rules (read before acting)

At the start of every StreamHub Phase 12 task, including PR-0b, read [Technical Design v2](docs/OPERATIONS/technical-design-v2.md) and the Phase 12 decisions and amendments in [roadmap.md](docs/OPERATIONS/roadmap.md). Use the same design file for implementation and independent review. Apply approved decisions over superseded proposals in the original text. Keep future design updates in this shared file.

### Git & Branching

- **Always branch from `develop`**, not `main`
- Flow: `develop` → `feat/xxx` or `fix/xxx` → PR to `develop` → merge to `main`
- Never push directly to `main` — only via back-merge from `develop`
- Commit messages: Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, etc.)
- Claude is Dev, Codex is Reviewer, and the human owner owns acceptance, merge, and release. Hand off the Draft PR with its head SHA and test evidence. Stop at Draft until the owner decides to mark it ready. Merge to `develop` and release to production require separate owner decisions.
- See full workflow: [docs/CONTRIBUTING/workflow.md](docs/CONTRIBUTING/workflow.md)

### Deploy

- **Push to `main` deploys BOTH hosting and functions** via GitHub Actions (`--only hosting,functions --force`)
- **Hosting from local**: `bash scripts/deploy-hosting.sh` — never run build + deploy manually without env vars. Running it after a back-merge is normal practice, not a sign CI failed: CI's last "Verify deployment" step sleeps only 10s before comparing the live entry chunk, so it often goes red on edge propagation while the deploy itself succeeded
- **PR CI never deploys** — `pr-checks.yml` reads no secrets and calls no Firebase. Its predecessor `preview.yml` deployed **production Functions** on every PR push (functions have no preview channel), so the last PR pushed was live — five swaps on 2026-12-10. Pinned by [workflows.test.ts](tests/config/workflows.test.ts). `deploy.yml` deploys only from `main` (a `workflow_dispatch` from any other ref is skipped), through the `production` environment
- **Functions from local**: never — only CI builds them on Linux with the released Node version and runs the package and output checks ([functions-package.md](docs/REFERENCE/functions-package.md))
- **Firestore rules**: must deploy manually — `firebase deploy --only firestore:rules --project streamhub-1c27a` — CI service account lacks permission. **Check whether that actually happened with `npm run rules:verify`** — a rules file that was merged but never deployed looks exactly like one that is live
- Never run `node scripts/generate-spa-index.mjs` directly without env vars (produces blank Firebase config → login broken)
- A workflow that goes red with **step count 0** and `The job was not acquired by Runner of type hosted` is **GitHub, not us** — no runner picked the job up. Check [githubstatus.com](https://www.githubstatus.com/), wait for recovery, then `gh workflow run "Build & Deploy to Firebase" --ref main`. Do not deploy by hand as a workaround when the change touches `server/`. Full runbook: [deployment.md](docs/OPERATIONS/deployment.md)
- See: [docs/OPERATIONS/deployment.md](docs/OPERATIONS/deployment.md)

### Error Handling & `any`

- Caught values are `unknown`. Use the helpers in `shared/utils/errors.ts` (`getErrorStatus`, `getErrorMessage`, `getErrorDataMessage`, `getErrorCode`, `toError`) — auto-imported into **both** `app/` and `server/`. Never `catch (e: any)`
- Stored dates are not `Date`. `restrictions.expiry` is a Firestore `Timestamp` in prod and an ISO string in the JSON store, while the type says `Date`. Read it with `toDate` / `isExpired` from `shared/utils/dates.ts` — `new Date(timestamp)` gives `Invalid Date`, compares `false`, and grants access that should have expired (PR #364)
- Writing an expiry goes through `toExpiryTimestamps` (`app/utils/expiryWrite.ts`) so the stored shape is always a `Timestamp`, whatever the page held — the permissions page deep-clones its state through JSON, which turns a `Date` into a string before any save runs (PR #379)
- A date picked as a date-only string is read with `endOfDayLocal` (`shared/utils/dates.ts`). `new Date('2026-08-18')` is midnight **UTC** — 07:00 in Bangkok — so an expiry set "for the 18th" used to cut access that morning, 17 hours early
- Anything new in `shared/utils/` must also be registered as a global in `tests/setup.ts` — plain Vitest does not run Nuxt auto-import
- Generic constraints: `T extends object`, **not** `Record<string, unknown>` (interfaces have no index signature, so it rejects `User`, `Dashboard`, …)
- Always pass the type argument to `readJSON<T>` / `findById<T>` / `updateItem<T>`. Leaving it bare falls back to the constraint and invites an `as any[]` cast — that is how the `?company=` filter bug survived (PR #359)
- `access.company` is a **list of company codes**, read with `.includes()`. Both `access.company[code]` and `code in access.company` type-check and are always wrong — `in` tests array indices, so `'STTH' in ['STTH']` is `false`. It has been got wrong twice (server PR #359, client PR #474); the tested predicate is [companyFilter.ts](app/utils/companyFilter.ts), and there is **no "every company" value**. The editor used to offer "ทุกบริษัท", stored as `ALL`, which no access check ever matched — it granted nobody while the page counted everyone (BUG-043). The option was removed 2026-10-07 and every reader treats a stored `ALL` as no company; 🌐 public is the one way to share with everyone. Do not add `ALL` handling back to only one side
- **Users have no `name` field.** It is `firstName` / `lastName`, both optional, read through `fullName` (`''` when neither) or `userLabel` (falls back to the email) in [userName.ts](shared/utils/userName.ts) — never joined by hand. One Data's PIC keys people by ชื่อ and นามสกุล, and the old single name came from the Google account ("ช่าง STSB"), which matched nobody (2026-11)
- **Invitations go to `@gmail.com` only** — the forms show the suffix as fixed text ([GmailInput.vue](app/components/ui/GmailInput.vue)) and every server path that creates, edits or reactivates checks with `isGmailAddress` ([gmail.ts](shared/utils/gmail.ts)). A new invite path checks too. To test a real send without a new account, invite a `+tag` alias of a Gmail you own (`name+tc3915@gmail.com`): it is accepted, is not a duplicate of `name@gmail.com`, and the mail lands in that inbox — cancel it at the end (2026-12-01)
- **Invitation routes trust only the verified token** (BUG-046). Create, bulk, edit and reactivate start with `requireActiveAdmin` ([invitationAuth.ts](server/utils/invitationAuth.ts)) before any read, write or mail; `check` / `accept` need a token with a verified email and use its uid and email — never a uid, email, `invitedBy` or `performedBy` from the body. `verify` is the one public route under a protected prefix ([authRoutes.ts](server/utils/authRoutes.ts), matched exactly); in production only `/api/livez` and `/api/embed/{token}` (sealed token + cookie) also answer without an ID token — [routeInventory.test.ts](tests/server/routeInventory.test.ts) fails when a new route joins them. Cancel and resend run in one transaction with their checks, and mail/audit only after it commits. Reactivate runs the actor re-check, the target read, the user and `groups.members[]` writes and its `REACTIVATE_USER` audit doc (`activityDocument`) in one transaction (#538) — never a batch plus `logActivity` afterwards. No client writes `invitations` at all — `firestore.rules` says `write: if false`, pinned by [invitationRules.test.ts](tests/config/invitationRules.test.ts). A new invite path does the same. Audit entries from before this fix took the actor from the body
- **Opening a report is decided in one place, twice** (PR-1a): `resolveEmbedAccess` ([embedAccess.ts](server/utils/embedAccess.ts)) runs when a token is minted **and** when it is redeemed — active account (`isActive === true`, never truthiness) → `canOpenEmbed` (the view decision, then the archive: active admins only) → the current URL. The token carries `dashboardId`, never the URL. Keep the archive check after access, or someone without access learns that a dashboard is archived; keep it out of `checkDashboardAccess`, because the effective-access audit counts that decision. A failed read refuses (503), never redirects. Admin-only routes use `requireActiveAdmin`, never `role === 'admin'` alone
- **`isActive` on an existing profile changes only through `PUT /api/users/:uid/active`** (`setUserActive` in [useAdminUsers.ts](app/composables/useAdminUsers.ts)) — the status switch used to be a client `updateDoc` with no audit. The route checks `requireActiveAdmin`, then **re-reads the actor inside the transaction** (an admin disabled mid-request gets 403), takes the wanted status (not "toggle"), and commits the user write with its `ACTIVATE_USER` / `DEACTIVATE_USER` entry in one transaction (`activityDocument` in [auditLog.ts](server/utils/auditLog.ts)); the same status again writes and logs nothing. A profile with **no `isActive` field** is neither on nor off — login lets it in (`=== false` is the only refusal), dashboard/admin checks refuse it — so either status is written explicitly and audited with `before: null` ([userStatus.ts](server/utils/userStatus.ts)). `REACTIVATE_USER` carries the same `before`/`after`
- **Turning an account off also ends its sessions** (PR-1b): the route revokes once **after** the commit, never inside the transaction callback, which the SDK can run again. A failed revoke does not undo the account change: the answer is still 200, with a warning that `/admin/users` shows in a dialog. `POST /api/users/:uid/revoke-sessions` tries again, only while `isActive === false`; anything else is 409. **Admins must end the sessions successfully before turning the account back on**, or the old session may work again. That is a recovery procedure (OD-9), not something the server enforces
- **Protected production routes check revocation by default** (PR-1b): the middleware verifies the token against the live Auth account. An exemption names method **and** path (`REVOCATION_EXEMPT` in [authRoutes.ts](server/utils/authRoutes.ts)), and a new route must be classified in [routeInventory.test.ts](tests/server/routeInventory.test.ts) **and** in `BUILT_ROUTES` ([serverRoutes.ts](scripts/build/serverRoutes.ts)): every production build reads the routes of the server it built, those a module or Nuxt adds included, and stops on an unknown one (`/api/mock/**`, for local development, counts as one group). It also stops when `ssr`, server islands, the runtime compiler, the icon provider or a route rule is no longer what the security review relied on; do not widen the check to make a build pass. 401 = the token or identity is no good; 503 = it could not be checked with the Auth backend; 403 = the identity is fine but has no right. Never let a request through because the check failed. `?uid=` stands in for a sign-in only in local JSON mode, with no Authorization header, on the paths `allowsDevUidFallback` names. Route list: [Technical Design v2 § PR-1b](docs/OPERATIONS/technical-design-v2.md#pr-1b-as-built)
- **The client's session rules live in [authSession.ts](app/utils/authSession.ts)** (PR-1c), used through `useAuth()`. Never call `signOut`, `onAuthStateChanged` or `authStore.setUser` from a page. An API call whose answer matters to the session goes through `session().request`, which drops an answer for another account. Only `TOKEN_REVOKED`, `AUTH_USER_DISABLED` and `AUTH_USER_NOT_FOUND` sign out, and only as a 401; a 403, a 503 or a lost connection never does. Accepting an invitation is sent **once** (`retry: 0`, ofetch repeats a failed GET by itself) and a lost answer is looked up in the profile. A sign-out counts only when its promise resolves — `currentUser === null` proves nothing. An automatic sign-out goes through `endFor`, which confirms the session first; never call `end` with an answer directly. A new sign-in, even of the same account, starts with no user and no rights, and an open page of the app is hidden and loaded again (D5/D6 amendment). One token read with another `auth_time` is proof: act on it at once, never after reading again. An answer about an invitation carries `wanted`, asked again right before the sign-out; comparing the code text is not enough (A → B → A). A changed refresh token is a hint, never proof of a new sign-in, and no token goes into storage, Pinia, a URL or a log
- **Do not go back to `getAuth()` + `setPersistence()`** in [firebase.ts](app/plugins/firebase.ts): the SDK listens for other tabs on the first store only, and moving the session leaves that listener behind, so no tab heard of a sign-out in another until PR-1c. Pinned by [authPersistence.test.ts](tests/config/authPersistence.test.ts). `?returnTo=` is checked by route, key and value ([returnTo.ts](app/utils/returnTo.ts)): a page that keeps new state in its URL has to be added there, or login drops it. [Technical Design v2 § PR-1c](docs/OPERATIONS/technical-design-v2.md#pr-1c-as-built)
- **`firestore.rules` `users`:** no client create (profiles come from `/api/invitations/accept`, Admin SDK); update only by `isActiveAdmin()` and only if `isActive` is not changed, added or removed; no client delete. `isAdmin()`, `isModerator()` and every read of the other collections start from `isActive()`: the boolean `true` in the caller's own profile (KR-1, KR-2). The exceptions are `users/{self}` and one's own invitation. Production enforces that only once these rules are deployed; check with `npm run rules:verify`. Rules are tested twice: text checks ([userRules.test.ts](tests/config/userRules.test.ts)) and the real emulator (`npm run test:rules`, [firestore-rules-tests.md](docs/REFERENCE/firestore-rules-tests.md)) — the emulator matrix is an **R0 baseline**, with every over-wide cell tagged KR-n, not an endorsement. **Release order: server + frontend first, rules last** — rules first breaks the page still in production, and a tab left open across the deploy needs a reload ([deployment.md § Firestore Security Rules](docs/OPERATIONS/deployment.md)). Moving user delete server-side with an audit is a separate task (2026-12-10)
- **Hard delete of `users`, `dashboards` and `folders` is closed for every role, empty folders included** (PR-A2, temporary): `allow delete: if false` in the rules, no button in the app, and the generic delete in `useAdminResource` refuses the names in [hardDelete.ts](app/utils/hardDelete.ts). Do not add a delete path back — [hardDeleteClosed.test.ts](tests/config/hardDeleteClosed.test.ts) fails. Deactivate a user, archive a dashboard, leave a folder. A folder's `isActive` is **not** access control and not a substitute for delete, so `/admin/folders` shows it read-only, through [folderStatus.ts](app/utils/folderStatus.ts): only `false` is inactive, a missing field is active, any other type is bad data — never read it by truthiness. Groups, tags, companies and regions still delete. Console and Admin SDK are outside the rules. Never roll the rules back to a version that allows these deletes
- Never "fix" an `any` with `as any` or `@ts-ignore`. If the real type is unclear, skip the site and say why. Sometimes the right fix is deleting the code: two of the last three sites guarded logic that could never run (PR #366)
- The backlog is closed — `npx eslint .` is **0**. Any `any` you add is a regression the lint run catches
- See: [docs/CONTRIBUTING/coding-standards.md](docs/CONTRIBUTING/coding-standards.md) § Error Handling, § Avoiding `any`

### Global Button Style

- [assets/css/main.css](assets/css/main.css) forces `background-color`, `color`, `border`, `radius`, `padding` and `font-weight` onto **every `<button>`** whose class is not named in that rule's `:not()` list, and it outranks any scoped component style. A component cannot opt out by styling its own button — it has to be registered there
- The test is not "does it look broken" but **"does the component set any property that rule sets"**. A segmented picker marking its selection with background and colour showed no selection at all until `.type-button` / `.mode-button` were added (BUG-033; both pickers are now [SegmentedControl.vue](app/components/ui/SegmentedControl.vue), registered as `segmented-control__*` — reuse it for any pick-one control), the same way `.zoom-button` swallowed the `+` control (BUG-030) and `.menu-toggle` painted the mobile drawer button blue (BUG-025)
- Nothing catches this: lint, typecheck and the test suite all pass. Look at any new button in the browser
- A pick-one control (type, mode, view) is [SegmentedControl.vue](app/components/ui/SegmentedControl.vue) — already registered, keyboard-accessible, used by the dashboard form and Discover's type filter. Do not hand-roll another row of toggle buttons — tag-style toggles for two values were tried in #507 and dropped: "none selected" and "both selected" looked different and showed the same list
- Registering a button can **uncover** a second bug the global rule was hiding: "ล้างตัวกรอง" had no border once registered (#508), because its CSS read `var(--color-border)` — **not a token**; the real ones are `--color-border-light/-default/-dark`. An undefined `var()` drops the whole declaration silently. Nine more uses remain in `DashboardViewHeader.vue` and `dashboard/view/[id].vue`, left alone on purpose: fixing them adds borders that page has never shown

### Build & Browser Cache

- Hosting serves scripts, stylesheets and fonts as `no-cache`: the browser keeps them but asks before each use. **Never put `immutable` back** ([assetCache.test.ts](tests/config/assetCache.test.ts)). Hosting answers a missing file with `index.html` and picks headers by address, so `immutable` kept that page under the script's name for a year: after a rollback the app was a white page, or one route showed "500", until a hard reload (COD-GL07B-02). A 404 would carry the same header
- Vite writes file names into a chunk's `__vite__mapDeps` list *after* hashing the chunk, so the chunk keeps its name while the list changes
- That let a cached chunk re-inject an **old `entry.*.css`** after the current one — the old global button rule won and every segmented option rendered filled, only after visiting a dashboard and coming back (BUG-038). The plugin `streamhub:drop-entry-css-from-deps` in [nuxt.config.ts](nuxt.config.ts) replaces the entry stylesheet and the entry script in every list, and nothing outside it ([entryCssDeps.ts](scripts/build/entryCssDeps.ts)); The build stops when Vite writes the list in another shape, or when the finished files still preload an entry (COD-GL08B-03) — fix the reader, never skip the check
- **`ASSET_NAMES` in [nuxt.config.ts](nuxt.config.ts) renames every script and every stylesheet at once**: `streamhub:chunk-hash-salt` for scripts, `streamhub:css-name-tag` for stylesheets, which are named after their content and ignore the salt (COD-GL08B-02). Change it only to flush every browser, always for the first release after a rollback to a version that still had `immutable`, and always to a value never used before. Images keep their names
- **A UI screenshot that contradicts the code: open DevTools → Styles and read which `entry.*.css` the winning rule comes from** before reading any code. If it differs from `curl -s https://streamhub-1c27a.web.app/ | grep -o 'entry[.][^"]*css'`, the browser is running stale files, not the current build
- A hard reload hides the problem instead of proving a fix — test a cache fix with a normal reload (Cmd+R) on a browser that showed the bug
- A tab left open across a deploy keeps running the old build. [version-check.client.ts](app/plugins/version-check.client.ts) compares the entry script of `/` with its own (after navigation / on tab focus, at most every 5 min) and [NewVersionBanner.vue](app/components/features/NewVersionBanner.vue) offers a reload — never forced, so a half-filled form survives a deploy. `experimental.appManifest` stays off (routeRules.test.ts)

### Discover & Home Cards

- Discover's filters live in the URL so a link, a refresh and a copied URL land on the same list: `?filter=my|shared`, `?type=looker|sheet`, `?company=`, `?tag=`, `?folder=`. The page is `keepalive` — read them through computeds over `route.query`, not refs copied once on mount. Picking a folder keeps `filter` and `company`
- Every home-card count comes from the **access-checked** list (`getDashboards`, archived left out), never `useAdminDashboards` — that is the raw collection, which any active account can read in full. "แดชบอร์ดบริษัท" counted it and showed 34 (every dashboard in the system) until #507
- **A role `user` sees no folders** in Discover — no folder dropdown, column or group-by — and one home card, "แดชบอร์ดที่เข้าถึงได้" (a user cannot own a dashboard, so mine/shared was 0/everything). Gate on the **known** role: before auth loads, "not admin/moderator" is true for admins too

### Permissions Page

- `/admin/permissions` and `/manage/permissions` are opened **only** from 🔑 in Explorer, always with `?dashboard=<id>` or `?folder=<id>`. No sidebar entry (removed 2026-03-16), no in-page picker (removed 2026-09-28, #494). Without a target the page `replace`s to Explorer; with a target not in the list it shows "ไม่พบแดชบอร์ดนี้"
- 📥 on the page (admin and moderator, dashboard mode) downloads who can open that dashboard as CSV, from **saved** grants only — disabled while edits are unsaved. It lists folder moderators (the effective-access bar does not) and leaves out admins, disabled and restricted users; [accessExport.test.ts](tests/utils/accessExport.test.ts) pins it to the server's `checkDashboardAccess`. Made so One Data can compare with their PIC sheet without the two systems being connected (#518)
- Testing a moderator's scope (TC 4.2.5) needs a **real** dashboard id outside their folders — `node scripts/qa-moderator-scope.mjs` prints one with its URL. A made-up id only proves "not found"

### Firestore / Nitro Plugins

- Never `throw` inside Nitro plugins (`server/plugins/`) — Firebase CLI runs them during deploy analysis without env vars
- Guard Firestore access with `if (!db) return` pattern before any query

### Looker Embeds

- A Looker report in an iframe needs **Google's cookies**, which are third-party there. Safari blocks those by default, so a report that is shared with named accounts renders Looker's own "cannot access report" page on every Safari — desktop, iPhone, iPad, and Chrome/Firefox on iOS (all WebKit). Chrome on desktop is unaffected, which is why this hid for so long (BUG-032)
- The failure is a **cross-origin document**: no load error, no event, nothing to feature-detect. Do not try to detect it — [browser.ts](app/utils/browser.ts) sniffs WebKit and the dashboard page shows a dismissible hint up front
- **The only fix that works** is sharing the report as "anyone with the link" **and** turning on File > Embed report > Enable embedding in Looker. Those are two separate switches: link-shared without embedding enabled is a blank frame in *every* browser, which looks exactly like the cookie failure and is not
- `allow-storage-access-by-user-activation` is on every Looker iframe, but measured on prod it changes nothing — Looker never calls `requestStorageAccess()`. Keep it, don't count on it
- Sharing by link means anyone holding the Looker URL can open the report without passing StreamHub's permission checks. The URL stays sealed inside the embed token — weigh that against how sensitive the report is
- **New dashboards: require link sharing + Enable embedding before the report goes in.** Agreed 2026-08-25
- The Looker iframe has `allow-downloads` (2026-10-06) so technicians can Export data as CSV through StreamHub — without it Chrome drops the file and only logs `Download is disallowed`. A sheet frame got it too, as a separate decision (M6) — there File > Download hands out the whole file, every tab. Every keyword per type lives in [embedSandbox.ts](app/utils/embedSandbox.ts), pinned by tests
- **A community visualization the user must click or type in is unusable once embedded.** Looker covers it with a "community visualization" warning whose Continue button spills outside the box and cannot be clicked (Hotline's Search, 2026-10-06) — Google's own `/embed/` URL does the same, and the non-embed `/reporting/` URL sends `X-Frame-Options: DENY`, so nothing on our side helps. New reports use native Looker controls: [looker-sharing-policy.md](docs/OPERATIONS/looker-sharing-policy.md)
- **The 30 reports already in use cannot be changed — we do not own them.** Safari users cannot open those at all; the hint bar is the permanent answer for them, not a stopgap, so do not remove it. Closing the gap for real means asking the report owners, which is a cross-team conversation and not a code change

### Google Sheets Embeds

- **A sheet must be shared "anyone with the link (viewer)" to be embeddable at all.** A sheet that needs a Google session shows a cookie prompt in the frame whose own "allow cookies" button dead-ends — measured from `http://localhost` too, so it is not a harness artifact. Unlike Looker there is no separate embedding switch: Google sets no `X-Frame-Options` on Sheets
- The price is bigger than Looker's: a link-shared sheet answers `export?format=csv|xlsx|pdf` and `gviz` to anyone holding the URL with no login, so a **leaked link is the whole file**, not a rendered report. A sheet holding `Master List`-grade data does not belong here at all — that is the data owner's call, not one to make while adding a dashboard
- `POST /api/sheet/check-sharing` probes that from the server with **no credentials attached** (200 = shared, 401 = not) and [SheetUrlInput.vue](app/components/features/SheetUrlInput.vue) calls it from the form. It exists because the failure is invisible to whoever builds the dashboard: an unshared sheet still renders for the sheet's own owner in Chrome and dead-ends on every Safari and iOS browser. The endpoint is admin/moderator-only and rebuilds the probe URL from the parsed sheet id — never from the request body — so it cannot be used as a URL prober on our IP
- **Every field holding an embed URL is listed once, in [embedUrl.ts](shared/utils/embedUrl.ts).** The strip used to be written out at three sites with the field name spelled in each; one missed `sheetEmbedUrl` leaks the URL out of the API listing and voids the embed token entirely. Add a new embed type to `EMBED_URL_FIELDS` first
- **CSP lives in two files** — [securityHeaders.ts](server/middleware/securityHeaders.ts) and the static copy in [firebase.json](firebase.json) for assets Hosting serves itself. Change one without the other and some pages get a blank frame with no error
- **`frame-src` must keep `blob:`** — Safari delivers a Looker Export data file by navigating the report frame to a `blob:` URL, which our frame-src checks; without it Safari gives no file and logs `Refused to load blob:…` (TC 2.3.15). Chrome never takes that path, so only Safari shows it
- **`frame-src` must keep `https://accounts.google.com`.** Where the frame has no Google session yet — every Safari — Google first navigates the frame through `accounts.google.com/ServiceLogin?passive=…`, and frame-src is checked on every hop. Without it every sheet on production Safari and iPhone was a **blank frame** from the day Sheets shipped until PR #477, with only a console error to show for it. Google's sign-in page still sends `X-Frame-Options: DENY`, so this does not frame a login form
- Store the **whole URL**, never an id: a published sheet is served under `/d/e/2PACX-…`, a different id from the file id and not derivable from it
- Zoom is **not** the Looker formula. A Looker report rescales itself to its iframe width, so zoom grows height only and scales down; a Sheet's grid is fixed pixels and needs both axes ([embedZoom.ts](app/utils/embedZoom.ts))
- **Default mode is `full`** — `/edit` with no `rm`, Google's menu bar included (asked for on every sheet, 2026-09-26). Editing through it works on **desktop Chrome and desktop Safari** alike, with the account's own rights on the sheet (after #477 — before it, Safari looked read-only because the passive sign-in was blocked). **On a phone nothing edits**: Google serves its mobile page, no menu bar, whatever the mode. Print in the menu does nothing — the `sandbox` has no `allow-modals`. Download works on **Chrome** since `allow-downloads` was added (#511, TC 3.13.14) and **not on Safari** — Google's own `frame-ancestors` on the export response refuses a frame with StreamHub above it, which nothing on our side can change; before that it gave no file, which only ever closed the in-app path — the export URL answers anyone holding the link either way. Measured: [google-sheets-menubar-spike.md](docs/REFERENCE/google-sheets-embeds.md)
- A sheet iframe has **no `allow-top-navigation-by-user-activation`**, and must not get it back: with it, Google's in-frame "Sign in" on Safari took the whole tab out of StreamHub to the raw sheet — no watermark, real URL in the address bar — and the sign-in never reached the frame anyway. Without it the button opens the sheet in a **new tab** via `allow-popups` — the StreamHub tab survives; dropping `allow-popups` too would also kill hyperlinks in cells, so that was accepted. Looker keeps the flag
- The WebKit hint bar shows for **every Looker** dashboard. Sheets have their **own bar, on phones only** (`isPhone` in [browser.ts](app/utils/browser.ts)) — the one place a sheet cannot be edited. It used to show on all of WebKit claiming Safari was read-only; that was the CSP bug talking, and the claim was wrong
- The type→glyph mapping lives once in [DashboardTypeIcon.vue](app/components/features/DashboardTypeIcon.vue), used by four lists. Before it existed the workaround for telling a sheet from a report was writing the type into the dashboard's name
- **What works where, and why — every measured fact in one place: [google-sheets-embeds.md](docs/REFERENCE/google-sheets-embeds.md).** Read it before touching sheet embeds, the CSP or the iframe `sandbox`. Policy for new sheets: [looker-sharing-policy.md](docs/OPERATIONS/looker-sharing-policy.md) § Google Sheets · raw spikes and the build plan are archived: [spike](docs/OPERATIONS/archive/google-sheets-spike-plan.md) · [build plan](docs/OPERATIONS/archive/google-sheets-embed-plan.md) · [menu bar](docs/OPERATIONS/archive/google-sheets-menubar-spike.md)
- **Test sheet embeds on production Safari, never only localhost.** localhost never triggered Google's passive sign-in, so a spike there concluded "Safari is read-only" (wrong) and missed that every sheet on prod Safari was blank (real). PR preview URLs cannot sign in at all — their CSP `'self'` does not cover the auth domain

---

## Document Index

[docs/README.md](docs/README.md) lists **every** document and is CI-checked against the tree — a doc nothing links to fails the build.
The tables below are the subset needed most often; a doc missing here is not missing from the project.
Finished implementation plans live in [docs/OPERATIONS/archive/](docs/OPERATIONS/archive/) — read them for *why*, never copy code out of them.
Retired code and one-off scripts live in [archive/](archive/README.md) — not built, imported or linted.

### Architecture

| Doc | Contents |
|-----|----------|
| [docs/ARCHITECTURE/overview.md](docs/ARCHITECTURE/overview.md) | System overview, component map |
| [docs/ARCHITECTURE/tech-stack.md](docs/ARCHITECTURE/tech-stack.md) | Nuxt 4, Vue 3, Firebase, Pinia, Tailwind 4 versions — and what is installed but unused |
| [docs/ARCHITECTURE/folder-structure.md](docs/ARCHITECTURE/folder-structure.md) | Directory layout and conventions |
| [docs/ARCHITECTURE/data-flow.md](docs/ARCHITECTURE/data-flow.md) | Client ↔ Firestore ↔ Functions data flow |

### Guides

| Doc | Contents |
|-----|----------|
| [docs/GUIDES/roles-and-permissions.md](docs/GUIDES/roles-and-permissions.md) | admin / moderator / user role matrix |
| [docs/GUIDES/authentication.md](docs/GUIDES/authentication.md) | Firebase Auth, redirect flow, authDomain caveat |
| [docs/GUIDES/database-schema.md](docs/GUIDES/database-schema.md) | Firestore collection schemas |
| [docs/GUIDES/company-management.md](docs/GUIDES/company-management.md) | Multi-company isolation pattern |
| [docs/GUIDES/PERMISSIONS_STORE.md](docs/GUIDES/PERMISSIONS_STORE.md) | Pinia permissions store API |

### Contributing

| Doc | Contents |
|-----|----------|
| [docs/CONTRIBUTING/workflow.md](docs/CONTRIBUTING/workflow.md) | Full Git Flow branching steps |
| [docs/CONTRIBUTING/coding-standards.md](docs/CONTRIBUTING/coding-standards.md) | Vue/TS style rules, naming conventions |
| [docs/CONTRIBUTING/code-review.md](docs/CONTRIBUTING/code-review.md) | PR review checklist |
| [docs/CONTRIBUTING/prompt-playbook.md](docs/CONTRIBUTING/prompt-playbook.md) | How to prompt Claude effectively for this repo |

### Operations

| Doc | Contents |
|-----|----------|
| [docs/OPERATIONS/deployment.md](docs/OPERATIONS/deployment.md) | Deploy procedures, CI/CD, rollback |
| [docs/OPERATIONS/roadmap.md](docs/OPERATIONS/roadmap.md) | Feature roadmap and priorities |
| [docs/OPERATIONS/versioning.md](docs/OPERATIONS/versioning.md) | Version numbering policy |
| [docs/OPERATIONS/manual-test-plan.md](docs/OPERATIONS/manual-test-plan.md) | Manual QA test cases by role |
| [docs/OPERATIONS/looker-sharing-policy.md](docs/OPERATIONS/looker-sharing-policy.md) | Sharing policy for embedded reports — Looker and Google Sheets — and why the 30 existing Looker reports cannot be fixed (BUG-032) |

### Reference

| Doc | Contents |
|-----|----------|
| [docs/REFERENCE/environment-variables.md](docs/REFERENCE/environment-variables.md) | All env vars and where they're set |
| [docs/REFERENCE/firestore-rules-tests.md](docs/REFERENCE/firestore-rules-tests.md) | Rules on the emulator: principals, R0 baseline matrix, known-risk codes KR-1…7 |
| [docs/REFERENCE/emergency-rules.md](docs/REFERENCE/emergency-rules.md) | ER-1 / ER-2, the emergency rules files: requirements, what rules cannot do. Not in use; never point `firebase.json`, a script or a workflow at them |
| [docs/REFERENCE/google-sheets-embeds.md](docs/REFERENCE/google-sheets-embeds.md) | Sheets embeds as measured: modes, what edits on which browser, the CSP/sandbox values that must stay, console noise, how to test |
| [firestore.rules](firestore.rules) | Security rules (admin / moderator / user) |
| [.github/workflows/deploy.yml](.github/workflows/deploy.yml) | Production CI/CD pipeline |
| [.github/workflows/pr-checks.yml](.github/workflows/pr-checks.yml) | PR checks: tests, lint, typechecks, build. No secrets, no deploy |
| [.github/workflows/rules-emulator.yml](.github/workflows/rules-emulator.yml) | PR check: `npm run test:rules` on the Firestore emulator (demo project, pinned CLI). No secrets, no deploy |

### Troubleshooting

| Doc | Contents |
|-----|----------|
| [docs/TROUBLESHOOTING/common-issues.md](docs/TROUBLESHOOTING/common-issues.md) | Known issues and fixes |
| [docs/TROUBLESHOOTING/faq.md](docs/TROUBLESHOOTING/faq.md) | Frequently asked questions |

### Design

| Doc | Contents |
|-----|----------|
| [docs/DESIGN/DESIGN_SYSTEM.md](docs/DESIGN/DESIGN_SYSTEM.md) | Color tokens, typography, component patterns |
| [docs/DESIGN/COMPONENT_ARCHITECTURE.md](docs/DESIGN/COMPONENT_ARCHITECTURE.md) | Component hierarchy and responsibilities |
| [docs/DESIGN/user-flows.md](docs/DESIGN/user-flows.md) | User journey maps by role |
| [docs/DESIGN/wireframes/](docs/DESIGN/wireframes/) | Page-level wireframes |

### Getting Started

| Doc | Contents |
|-----|----------|
| [docs/GETTING-STARTED/installation.md](docs/GETTING-STARTED/installation.md) | Local dev setup |
| [docs/GETTING-STARTED/setup-firebase.md](docs/GETTING-STARTED/setup-firebase.md) | Firebase project configuration |
| [docs/GETTING-STARTED/first-deployment.md](docs/GETTING-STARTED/first-deployment.md) | First deploy walkthrough |

---

## Key Scripts

| Script | Purpose |
|--------|---------|
| `bash scripts/deploy-hosting.sh` | Build + deploy Hosting only (safe, loads .env.local) |
| `firebase deploy --only firestore:rules --project streamhub-1c27a` | Deploy Firestore security rules |
| `npm run docs:links` | Read-only Markdown check across every tracked `.md` (skips `.claude/skills/`, which is vendored). Four things: the linked file resolves; for `.md` targets the `#anchor` still matches a heading under GitHub's slug rules (trim, lowercase, *then* strip punctuation — which is why an emoji heading anchors as `#-tag-permissions`); no doc under `docs/` is an **orphan** (a file nothing links to is how an index drifts without breaking anything); and no doc carries a hand-maintained `Last Updated:` / `Version:` **stamp** — all 33 the repo had were wrong, six by more than two years, so `git log -1 --format=%as -- <file>` is the date. A `#L120` on a `.ts`/`.vue` target is a line ref, not an anchor, so only the file is checked. Enforced by [.github/workflows/docs.yml](.github/workflows/docs.yml) on any PR touching a `.md`. **Baseline is 0** |
| `npm run docs:lint` | markdownlint over every `.md` (config: [.markdownlint-cli2.jsonc](.markdownlint-cli2.jsonc), which says **why** each disabled rule is off). Runs through a **pinned `npx`, not a devDependency** — `npm install` rewrites `package-lock.json` on its own in this repo, so adding one drags 1700 lines of unrelated lock churn into the diff. `npm run docs:lint -- --fix` clears the whitespace rules; MD040 (fence needs a language) does not auto-fix — untagged ASCII diagrams take `text`. Same CI job as `docs:links`. **Baseline is 0** |
| `npm run rules:verify` | Read-only check that the Firestore rules **Google is enforcing** are the ones in this repo — fetches the live `cloud.firestore` ruleset and compares it to [firestore.rules](firestore.rules), exit 1 on a difference with the first differing line. Closes the one gap the manual deploy leaves: nothing else can tell a deployed rules file from a merged-but-forgotten one. Add `-- --print` to dump the live source. Needs `.env.local` credentials, so it cannot run in CI |
| `node scripts/qa-moderator-scope.mjs` | Read-only: which dashboards each moderator can and cannot manage, with a ready `/manage/permissions?dashboard=…` URL for one outside their scope — the input TC 4.2.5 needs |
| `npm run audit:access:emulator` | Read-only effective-access + folder-integrity report ([effective-access-audit.md](docs/OPERATIONS/effective-access-audit.md)) from the shared view decision per dashboard × user — never the admin listing. Reads through `select()` (no embed URL, email or name) and prints counts and D01/F01 labels only. **Production is closed in code** until PR-0c.2 pins the audit service account: every `--target production` run, preflight included, is refused with `AUDIT_IDENTITY_NOT_PINNED` before it reads stdin, creates a file or touches the network. When open, production never uses `.env.local` or a key — only a 900-second token for `streamhub-audit-ro` piped in by [run-production-audit.sh](scripts/run-production-audit.sh), which itself refuses before any gcloud call while the identity is not pinned — and each run needs its own owner approval (D7-A); a failed run is never rerun without a new one |
| `npm run audit:orphans` | Read-only Firestore data-hygiene check (dangling folderId / group / region / company / member / **moderator** refs — the last one exposed five folders still naming a user deleted months ago) · also **one-sided group membership**: both records exist but only one of `users.groups[]` / `groups.members[]` names the other (found the `admin` group missing three invited admins, 2026-09-30) |
| `node scripts/sync-group-members.mjs [--apply]` | Rebuild `groups.members[]` from `users.groups[]` — the side the server enforces. Adds users who name a group it does not list, removes existing users it lists who do not name it; dead uids are left to `clean-orphan-refs.mjs`. Dry run without `--apply`, one batch |
| `node scripts/clean-orphan-refs.mjs [--apply]` | ตัวคู่กับ audit ที่ **ล้างจริง** — ตัด id ที่ตายแล้วออกจาก `users.groups[]`, `groups.members[]`, `folders.assignedModerators[]` (3 กรณีที่ "ลบทิ้ง" คือคำตอบทั้งหมด) · ไม่แตะ `dashboards.folderId` / `folders.parentId` / `users.company` เพราะเป็น pointer เดี่ยว ต้องตัดสินใจว่าจะย้ายไปไหน ไม่ใช่ล้าง · dry run ถ้าไม่ใส่ `--apply`, เขียนเป็น batch เดียว |
| `node scripts/qa-broken-refs.mjs status\|break\|restore [--apply]` | QA fixture สำหรับ TC 6.2.1/6.2.2 — เขียน `folderId` และ `access.users` ที่ชี้ไปยัง id ที่ไม่มีจริง แล้วคืนค่าเดิมได้ (เก็บค่าเดิมไว้ก่อนแตะ ปฏิเสธทำงานกับแดชบอร์ดที่มีคนเข้าถึงได้ ไม่เขียนถ้าไม่ใส่ `--apply`) — สภาพนี้ UI สร้างเองไม่ได้แล้วเพราะ guard BUG-008/009 · **ต้องใส่ `--dashboard <id>` เสมอ** ไม่มีค่าเริ่มต้นแล้ว — แดชบอร์ดที่จองไว้ถูกลบ และตอนนี้ทุกตัวใน Firestore เป็นของจริงหมด (2026-08-25) |
| `node scripts/qa-cascade-user.mjs status\|seed\|restore [--apply]` | ⏸ **พักไว้ตั้งแต่ PR-A2** — หน้าเว็บลบผู้ใช้ไม่ได้แล้ว ไม่มีอะไรให้ทดสอบด้วย `seed` · QA fixture สำหรับ TC 3.2.11 — สร้าง user ปลอม (`uid_qa_cascade`) ที่ถูกอ้างอิงจาก **ทั้งสองฝั่ง** ของ cascade (`groups.members[]` + `folders.assignedModerators[]`) เพื่อให้มีบัญชีที่ลบทิ้งได้ · ระบบสร้างบัญชีได้ทางคำเชิญทางเดียว และ 6 บัญชีบน prod ใช้งานอยู่หมด · ปฏิเสธ uid ที่ไม่ขึ้นต้น `uid_qa_` (restore ลบ user doc จริง) และปฏิเสธ group/folder ที่มีสมาชิก/ผู้ดูแลจริง · `restore` เป็นทางล้างทั้งกรณีที่ลบสำเร็จและกรณีเลิกกลางคัน และคืน `assignedModerators` เป็น "ไม่มีฟิลด์" ด้วย `FieldValue.delete()` เพราะ cascade เขียน `[]` ค้างไว้ · **ต้องใส่ `--folder <id>` เสมอ** ไม่มีค่าเริ่มต้นแล้ว — TEST-E ที่เคยจองไว้ถูกลบพร้อมของทดสอบอื่นทั้งหมด (2026-08-25) และการ seed เขียนลง `folders.assignedModerators[]` การมีค่าเริ่มต้นจึงแปลว่าเผลอแตะโฟลเดอร์จริงได้ |
| `node scripts/audit-company-all.mjs` | Read-only: which dashboards and folders grant "ทุกบริษัท" (`company` contains `ALL`), what else grants them access, and which dashboards an inheriting folder reaches — the input for BUG-043 (fixed by removing the option). Reads `dashboards` and `folders` only, no user records. **0 / 0 on prod 2026-10-07** — rerun if a stray `ALL` is ever suspected |
| `node scripts/inspect-expiry.mjs [dashboardId] [--all]` | Read-only ตรวจ **ร่างจริง** ของ `dashboards.restrictions.expiry` — Firebase console แสดง Timestamp กับ ISO string เกือบเหมือนกัน สคริปต์นี้แยกให้ (`object<Timestamp>` vs `string`) พร้อมบอกว่า `new Date(value)` แบบก่อน PR #364 อ่านออกไหม; ใส่ dashboard id เพื่อดู `access`/`restrictions` + folder chain |
| `npm run cloudbuild:status` | Read-only Cloud Build history for the functions deploy — tells queue expiry (`EXPIRED`, queued ~600s, ran 0s → Google-side, just rerun) apart from a real build failure. Pass a build id for details |
| `node scripts/migrate-company-code.mjs OLD NEW [--apply]` | Rename a company `code` (= its Firestore doc id, which the UI locks). Dry run without `--apply`. Copies the doc, repoints `users.company`, deletes the old one — one atomic batch |
| `npm run dev` | Local dev server |
| `npm run emulators` · `npm run seed:emulator` · `npm run dev:emulator` | Local Firebase Emulator Suite (project `demo-streamhub`, needs JDK 21) for manual tests that write. `dev:emulator` loads `.env.emulator`, never `.env.local`, and client, Admin SDK and seed refuse to start unless the project is `demo-*` and both hosts are loopback ([installation.md](docs/GETTING-STARTED/installation.md#testing-against-the-firebase-emulator)) |
| `npm run seed:firestore` · `:dry` · `:clean` | Mock data from `.data/` into the Firestore **emulator only**, every mode included ([seed-firestore.ts](scripts/seed-firestore.ts)). It used to write to production through `.env.local`. It refuses a non-`demo-*` project, `localhost`, any exported Google credential, proxy or other project id, a probe that takes over 3 s, and an SDK that resolved to another host. A file that is not valid UTF-8, or a bad or repeated document id in any file, stops it before the first delete or write. `:clean` deletes top-level documents only, and a run that fails part-way keeps the batches already committed. Do not add a bypass |
| `npm run build` | Production build |
| `npm test` | Vitest suite. **Baseline as of PR-1c: 2929 passing, 2 skipped locally** (94 files); CI skips two more. A snapshot, not a fixed number: new tests raise it. Two skips are the client's known cycle hang, to run for real in PR-3b ([firestoreServiceAccess.test.ts](tests/composables/firestoreServiceAccess.test.ts)); the other two are CI only, in [productionReadiness.test.ts](tests/config/productionReadiness.test.ts), where there is no `.env` |
| `npm run test:rules` | `firestore.rules` on the **real** Firestore emulator through `@firebase/rules-unit-testing` ([tests/rules/](tests/rules/)) — every collection × get/list/create/update/delete × ten principals (anonymous, no profile, deleted, disabled user/mod/admin, user, moderator in/out of scope, admin). Starts and stops the emulator itself (`emulators:exec --project demo-streamhub`); needs JDK 21 on `PATH`. CI: [rules-emulator.yml](.github/workflows/rules-emulator.yml), the only PR workflow allowed to install the Firebase CLI (pinned, emulator only — [workflows.test.ts](tests/config/workflows.test.ts)). The expectations are the **R0 baseline** plus the closed deletes of PR-A2: cells tagged KR-n are known risks R1 will flip ([firestore-rules-tests.md](docs/REFERENCE/firestore-rules-tests.md)). Left out of `npm test` |
| `npm run test:emulator` | Server routes on the **real** Firestore emulator ([tests/emulator/](tests/emulator/)) — contention, retries, a commit the server rejects — and the client Auth SDK on the real Auth emulator. Needs `npm run emulators` running; reads `.env.emulator` only; left out of `npm test` |
| `npx eslint .` | Lint check (no `lint` npm script exists). **Baseline is 0 — any problem is yours** |
| `npx vue-tsc --noEmit -p .nuxt/tsconfig.app.json` | Typecheck — **never** `-p tsconfig.json` (root is `"files": []`, checks nothing, false pass). **Baseline is 0 — any error is yours** · run `npx nuxi prepare` first — a stale `.nuxt` hid four real errors for weeks (#484 → #505) |
| `npx vue-tsc --noEmit -p tests/tsconfig.json` | Typecheck `tests/` — the generated `.nuxt/tsconfig.*` projects do **not** cover it (Nuxt only looks at `tests/nuxt/**`), so test fixtures go unchecked without this. **Baseline is 0** |
| `npx vue-tsc --noEmit -p scripts/tsconfig.json` | Typecheck `scripts/` — same gap, same fix (PR #370). Covers `.ts` only; the `.mjs` scripts stay unchecked on purpose. **Baseline is 0** |
