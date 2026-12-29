# StreamHub Development Roadmap

**Project:** Dashboard Management System for Streamwash (150+ employees)
**Strategy:** Iterative — Features → QA → Deploy

---

## Project Overview

### Organization Structure

- **Group Companies:** 20+ subsidiary companies (STTH, STTN, STCS, STCM, STNR, STPT, STPK, etc.)
- **Users:** 150+ employees across all companies
- **Roles:** User, Moderator, Admin
- **Regions:** 7 regional groups (NORTH, NORTHEAST, EAST, SOUTH, MBR, INNOTECH, ORANGES)

---

## Development Phases

### Phase 1: Core Infrastructure ✅ COMPLETED

**Goal:** Foundational multi-company architecture

- [x] Google OAuth Authentication
- [x] App Layout + Auth Layout
- [x] UnifiedSidebar with role-based accordions
- [x] Base styling & theme (CSS variables + Design System)
- [x] Companies collection + Admin management page
- [x] Regions collection + Admin management page (with sortOrder reordering ⬆️⬇️)
- [x] Groups collection + Admin management page (with sortOrder reordering ⬆️⬇️)
- [x] Firestore mock API (`server/api/mock/`)

---

### Phase 2: Users & Folder Management ✅ COMPLETED

**Goal:** Full CRUD for users + company-scoped folders

- [x] Users list page (`/admin/users`) with DataTable
- [x] User CRUD — UserForm.vue + useAdminUsers composable
- [x] User Invitations — full system with:
  - Admin invite modal + bulk invite
  - API: create, verify, accept, bulk, reactivate
  - Invite accept page (`/invite/accept`)
  - `useAdminInvitations` composable
- [x] Folder Management — `admin/folders` + FolderForm + useAdminFolders
- [x] Moderator folder assignment — ModeratorAssignmentModal
- [x] Permissions store (`canManageTags`, `canAssignTags`, role-based checks)
- [x] Reusable admin patterns — `useAdminResource`, `useAdminCrudPage`
- [x] Centralized toast notification system — `useAppToast` + `AppToast.vue` (auto-toast on save/delete/toggle)

---

### Phase 3: Dashboard Management ✅ COMPLETED

**Goal:** Create, edit, manage dashboards + permissions

- [x] Dashboard Discovery Page (`/dashboard/discover`)
  - FolderSidebar + FolderTree for hierarchy
  - DashboardGrid + DashboardCard for display
  - Breadcrumb navigation, Quick Share dialog — *Quick Share ถูกลบทั้งชุด 2026-08-18 (ไม่มีทางเปิด dialog ในทุก UI) การให้สิทธิ์ผ่านหน้าจัดการสิทธิ์อย่างเดียว*
  - Full mock data support (folders, dashboards)
- [x] Single Dashboard View Page (`/dashboard/view`)
  - Metadata display, Looker embed placeholder (iframe)
  - Quick share, related dashboards sidebar
- [x] Access Control Settings (`/admin/permissions`)
  - PermissionEditor integration (3-layer model)
  - Dashboard selector, save/reset/cancel actions
- [x] Dashboard CRUD — `admin/dashboards` + DashboardForm + useAdminDashboards
- [x] Moderator Permission Management (`/manage/permissions`)

---

### Phase 4: Tag System & Sidebar ✅ COMPLETED

**Goal:** Tag-based categorization, role-based sidebar, Moderator dual-view

- [x] Tag Data Model — `types/tag.ts` + `tags: string[]` on Dashboard
- [x] Tag Store — `stores/tags.ts` (CRUD + caching)
- [x] Tag Composable — `useAdminTags` (admin CRUD via useAdminResource)
- [x] Tag UI Components — TagBadge, TagFilter, TagSelector
- [x] Tag Admin Page — `/admin/tags` + TagForm (with sortOrder reordering ⬆️⬇️)
- [x] Tag API — full CRUD (`server/api/mock/tags/`)
- [x] Sidebar Restructure — `useRoleNavigation`, UnifiedSidebar with role-based accordions
- [x] Moderator Dual-View:
  - `useModeratorFolders` + `useModeratorDashboards` composables
  - Manage Folders accordion in sidebar (FolderAccordion)
  - Moderator Explorer page (`/manage/explorer/[[folderId]]`)
  - DashboardForm with `showTagSelector` / `canCreateTag` / `availableTags`

---

### Phase 5: Looker Integration ✅ COMPLETED

**Goal:** Connect Looker Studio + advanced features

- [x] **Looker Studio Manual URL** — URL input + validation + live preview (`feat/looker-manual-url` → PR #97)
- [x] **Looker Studio API** — Google Sheets API service, 4 API routes, `useLookerApi` composable (`feat/looker-api-service` → PR #98) · **moved to [archive/](../../archive/README.md) 2026-10-06** — it never worked on prod: every client call went out without an auth token, so `/api/looker/status` answered 401 and the "Browse Reports" button stayed hidden; the only visible trace was that 401 in the console
- [x] **Dashboard Preview Widget** — thumbnail generation, `DashboardPreview.vue`, `DashboardCard.vue` (`feat/dashboard-preview-widget` → PR #99)

**Plan:** [archive/looker-studio-api-plan.md](archive/looker-studio-api-plan.md) *(archived — completed)*

---

### Phase 5.5: Dashboard View UX ✅ COMPLETED

**Goal:** Improve dashboard view page UX and navigation

- [x] **Dashboard View Page restructure** — moved `view.vue` → `view/[id].vue` (dynamic route), fixed 404
- [x] **Hydration mismatch fixes** — wrapped auth-dependent UI in `<ClientOnly>` (UserMenu, sidebar, QuickActions)
- [x] **Dashboard Info sidebar** — toggle show/hide (admin only), hidden by default
- [x] **Fullscreen mode** — expand embed to fullscreen, Esc to exit, default on open — *superseded by the native Fullscreen API in PR #351, see below*
- [x] **Breadcrumb Thai** — "Dashboard" → "แดชบอร์ด"
- [x] **Share button** — navigate to `/admin/permissions` (admin/moderator only) — *เอาปุ่มออก 2026-08-18: หน้าปลายทางเป็น admin-only แต่ปุ่มโชว์ให้ moderator ด้วย (BUG-019) ตอนนี้เข้าจาก Explorer 🔑 ซึ่งเลือก path ตาม role*
- [x] **⋮ Dropdown menu** — Thai labels (แก้ไขข้อมูล / ดาวน์โหลด / เก็บถาวร), z-index fix, hover fix
- [x] **Go Back** — `router.back()` to the page of origin (Explorer folder/scroll preserved), falls back to `/dashboard/discover` on cold entry
- [x] **Dropdown styling** — fixed global button CSS override (added `.menu-item` to exclusion list in `main.css`)

#### Dashboard View actions ✅ COMPLETED

- [x] **แก้ไขข้อมูล** — edit dialog (name/description/tags) via `handleEditInfo()` + `handleEditSave()` in `app/pages/dashboard/view/[id].vue`
- [x] **ดาวน์โหลด** — `handleDownload()` uses browser `window.print()` (print-mode CSS)
- [x] **เก็บถาวร** — archive confirm dialog + soft-delete (`isArchived` / `archivedAt` on Dashboard)

#### Dashboard View — fullscreen & zoom ✅ COMPLETED (PR #351)

- [x] **Native fullscreen** — the `เต็มจอ` button now calls the Fullscreen API (with `webkit*` fallbacks) on `document.documentElement` instead of only toggling a CSS overlay. Targets the root, not the pane, so dialogs and toasts stay visible. `fullscreenchange` keeps the label in sync; `Esc` and the `ย่อ` button both exit
- [x] **Embed zoom control** — `− / % / +` in the header, 40–100% in 10% steps, persisted in `localStorage` (`streamhub:embed-zoom`). Needed because browser zoom is a no-op on this page: the Looker embed always rescales the report to fit the iframe width. Fix keeps the iframe width and makes it taller (`100%/z`) before scaling down — an **asymmetric** scale is what reveals extra rows

---

### Phase 5.7: Discover Page Compact & Multi-View Redesign ✅ COMPLETED

**Goal:** Multi-view modes (Grid/Compact/List), collapsible folder groups, card limits

- [x] **View Mode Switcher UI** — 3-mode toggle (Grid/Compact/List) with localStorage persistence
- [x] **Compact Card Mode** — smaller cards (80px thumbnail), 5-6 column grid, whole-card clickable
- [x] **List View Components** — `DashboardListItem.vue`, `DashboardList.vue` (horizontal row layout, ~48px/row)
- [x] **List View Grouped & Wiring** — `GroupedDashboardList.vue`, integrated into `discover.vue`
- [x] **Collapsible Folder Groups** — collapse/expand with chevron animation, expand/collapse all buttons
- [x] **Card Limit Per Folder** — max 4 (grid), 6 (compact), 8 (list) with "ดูทั้งหมด" link
- [x] **Responsive Testing** — Desktop/Tablet/Mobile breakpoints, 200ms transitions

**Plan:** ~~[discover-redesign-tasks.md](archive/discover-redesign-tasks.md)~~ *(archived — completed)*

---

### Phase 5.8: Discover Tree View & Group By System ✅ COMPLETED

**Goal:** Unified tree view, group-by switcher (folder/tag/company/none), slim dividers, adaptive columns

- [x] **Breadcrumb Actions Slot** — `#breadcrumb-actions` slot in PageLayout + search bar moved (PR #120)
- [x] **GroupBySwitcher** — 4-mode icon button group (folder/tag/company/none) with localStorage (PR #121)
- [x] **Group By Logic** — computed grouping by tag, company, none + `DisplayGroup` interface (PR #122)
- [x] **Adaptive Columns** — list view columns change based on group-by mode (PR #123)
- [x] **TreeDashboardList** — unified tree table replacing GroupedDashboardList (PR #124)
- [x] **GroupDivider** — slim dividers for grid/compact views, 28px/24px height (PR #125)
- [x] **Flat Mode** — no-grouping mode for all views (PR #126)
- [x] **Responsive & Polish** — mobile/tablet breakpoints, accessibility, transitions (PR #127)
- [x] **Bugfix** — button style overrides, column alignment, default view (PR #128)

**Plan:** [discover-tree-view-groupby-plan.md](archive/discover-tree-view-groupby-plan.md) *(completed)*

---

### Phase 6: Enhancement & Polish ✅ COMPLETED

**Goal:** UX improvements, real Firebase integration, deploy

- [x] **Dashboard Lazy Loading** — Intersection Observer, 12 items/batch
- [x] **Looker Embed Security Hardening** (P0 — Critical)
  - [x] Server auth middleware (Firebase ID token verification)
  - [x] Server-side permission check before returning embed URLs
  - [x] CSP headers + referrer restriction
  - [x] Signed/expiring embed URLs (token-based proxy `/api/embed/[token]`)
- [x] **Server-Side Company Access Control**
  - [x] Middleware validation
  - [x] API endpoint enforcement
  - [x] Client-side guards (`useCompanyAccess`)
- [x] **Real Firebase Integration** — Firestore replacing mock API in production
- [x] **Cross-browser testing + performance optimization**
- [x] **Deploy to Firebase Hosting** — `streamhub-1c27a.web.app`

---

### Phase 7: QA & Bug Fixes ✅ COMPLETED

**Goal:** Manual test plan execution, bug fixes, production stability

- [x] **Pre-launch checklist A–E PASSED** (2026-07-18) — Route Protection, Admin Edit/Delete, Invitations, Permissions, Moderator folder-scoped access — see [pre-launch-checklist.md](archive/pre-launch-checklist.md). App launch-ready at <https://streamhub-1c27a.web.app>
- [x] **Manual Test Plan** — [manual-test-plan.md](manual-test-plan.md): 145 cases at the time, **215 today** (201 ✅ / 1 🔍 / 0 ☐ / 11 ⊘ / 2 🐛, 2026-09-28) — current totals in its [§ 9 Test Case Summary](manual-test-plan.md#9-test-case-summary)
  - [x] Section 1: Authentication & Onboarding (TC 1.1–1.2) ✅
  - [x] Section 2.1: Dashboard Home ✅
  - [x] Section 2.2: Dashboard Discover (12/12 passed; BUG-001/002/003 fixed) ✅
  - [x] Section 2.3+: remaining dashboard, admin, moderator pages ✅ — run page by page after pre-launch A–E (2026-07-26 → 2026-08-20), every section closed
- [x] **Recent Dashboards tracking** — เปลี่ยนจาก `updatedAt` → localStorage per-user (PR #237)
- [x] **Fix embed URL in production** — `/api/embed/request` อ่าน user+dashboard จาก Firestore (PR #239)
- [x] **Quick Actions uniform style** — ลบ primary style จากปุ่ม "สร้างแดชบอร์ด" (PR #241)
- [x] **Sidebar folder tree removal documented** — Phase 5 design decision บันทึกแล้ว (PR #243)

**Plans:**

- [archive/phase6-implementation-plan.md](archive/phase6-implementation-plan.md) *(archived — completed)*
- [archive/user-invitations-plan.md](archive/user-invitations-plan.md) *(archived — completed)*

---

### Phase 8: Production Readiness Hardening ✅ COMPLETED

**Goal:** Harden dev/production boundary, automated CI checks

- [x] Harden Auth Middleware (PR #202)
- [x] Fix Localhost Fallbacks + Env Validation (PR #203)
- [x] Fix Audit Log Fallback (PR #205→#206)
- [x] Health Check API + Status Page (PR #207→#208) — `/admin/health`
- [x] Production Readiness Test Suite — 12 test files / 134 tests, CI runs `npm test` on deploy + preview
- [x] Standardize service-mode flag — `useServiceMode` composable (Firestore vs JSON mock)
- [x] Disable Mock API in production — `server/middleware/blockMockApi.ts` returns 404 for `/api/mock/*` in prod builds

---

### Phase 9: Lint & Typecheck Debt ✅ COMPLETED

**Goal:** Get the verify commands back to a meaningful signal

- [x] **eslint 716 → 382** (PR #353) — autofix, dead-code removal, and every remaining rule cleared except `no-explicit-any`. Two rules turned off with rationale in `eslint.config.mjs`: `vue/multi-word-component-names` for the `ui/` primitives, `vue/require-default-prop` for type-first props
- [x] **vue-tsc 44 → 0** (PR #353) — surfaced two live bugs: `QuickShareDialog` read `user.id` on a type that only has `uid` (share from Discover emitted `userIds: [undefined]`), and `PermissionsPage` wrote `setByName: user.value?.name`, recording provenance blank
- [x] **`no-explicit-any` 382 → 85** — reviewed PRs, all on `main`:
  - **#354** — added `shared/utils/errors.ts` (auto-imported into both `app/` and `server/`) and moved all 71 `catch (e: any)` to `unknown`. 382 → 311
  - **#355** — validators, type guards, debug logs, `PermissionsPage` props, and casts that were covering nothing. 311 → 268
  - **#356** — reused types that already existed elsewhere; `($firebase as any).db` turned out to be four leftover casts. 268 → 245
  - **#357** — all of `tests/`, but only after adding `tests/tsconfig.json`: no generated `.nuxt/tsconfig.*` project covers `tests/`, so the directory had never been typechecked. It immediately caught 34 errors, including `healthEndpoint.test.ts` reading `result.checks` off an unnarrowed union. 245 → 171
  - **#358** — generic constraints to `T extends object`. Surfaced a Timestamp-vs-Date mismatch in `useFirestoreService` and a value round-tripped through an untyped bag in `invitations/[id].put.ts`. 171 → 137
  - **#359** — `jsonDatabase` gains a `JsonRecord` constraint; every `readJSON`/`findById` call passes its row type. **Found a live bug:** `GET /api/mock/dashboards?company=X` indexed `access.company` (a list) as if it were a map, so the filter returned nothing for every company. 137 → 85
  - **#361** — invitation and audit API response types, written against the handlers rather than guessed. Consolidated three conflicting definitions of `AuditEntry` and six copies of a stored-user shape. 85 → 57
  - **#364** — the permission path, all 40 sites: `companyAccess.ts` (17), `useDashboardService` (14), `useFirestoreService` (5), `useJSONMockService` (4). The access rules now read named shapes (`AccessDashboard`/`AccessFolder`/`AccessUser`) instead of `any`, and `CompanyAccessResult` became a discriminated union. **Found four live bugs:** expiries never fired on the Firestore path (`new Date(timestamp)` → `Invalid Date` → compares false → access granted), `getDashboardCard` dropped its `currentUserId`, the JSON wrapper called `saveDashboardPermissions` with two arguments against a one-parameter method, and `getAuditLog` discarded `limit`. Added `shared/utils/dates.ts`. 57 → 17
  - **#365** — everything outside the permission path. **Found a live bug:** `/admin/dashboards` wired the modal's save button straight to `handleSave`, so create/update received FormModal's native FormData scrape — and `FormField` names its inputs `field-${Math.random()}`, so the payload carried random keys, never `name`/`folderId`/`lookerEmbedUrl`, and skipped validation. Also surfaced the multi-select emitting `(string | number)[]` into a `string[]` prop. 17 → 3
  - **#366** — the last two decision-sites, both closed by deleting code: the store's company getters filtered on a field no document has and nothing called (always `[]`), and `useAdminResource`'s extension index signature typed every property `any` to serve three helpers, which moved into `useAdminFolders`/`useAdminDashboards`. 3 → **0**
- [x] **`no-explicit-any` — 0 left.** Backlog closed. eslint baseline is now 0, so any violation is a regression
- [x] **Two unreachable code paths deleted** (PR #371) — `MockDashboardService` (~510 lines) sat behind `else` in `useDashboardService`, but `useServiceMode` exposes exactly two modes (`isMock = !isFirestore`), so the `else if (useJsonMock)` before it was already exhaustive and the branch could never run. It was not inert: its access check read `if (access.company.length === 0) return true` — "no company means everyone" — the pre-DESIGN-001 rule, so wiring it back up would have handed out public access to every private dashboard. `useAdminInvitations`' `fetchByCompany` / `fetchByStatus` went too: both `GET /api/invitations`, which has no handler (`server/api/invitations/` has no `index.get.ts`), and nothing called either — the list page reads Firestore through `useAdminResource.fetch`
- [x] **`scripts/` brought under a compiler** (PR #370) — the same gap `tests/` had before #357: none of the four generated `.nuxt/tsconfig.*` projects covers `scripts/`, so `seed-firestore.ts` had never been typechecked and carried a real `TS2345` (`convertDatesToTimestamps` took `Record<string, unknown>` but its own recursive call passes a value narrowed to `object`, which has no index signature). Covers `.ts` only — `allowJs` + `checkJs` over the five `.mjs` scripts reports 70 errors, every one of them inference noise rather than a defect

### Phase 10: Google Sheets Embeds ✅ COMPLETED

**Goal:** Let a dashboard be a link-shared Google Sheet, not only a Looker report

Decided 2026-09-06 after the measurement spike ([google-sheets-spike-plan.md](archive/google-sheets-spike-plan.md)); built to [google-sheets-embed-plan.md](archive/google-sheets-embed-plan.md). What works where today: [google-sheets-embeds.md](../REFERENCE/google-sheets-embeds.md).

- [x] **Sheets through the existing embed-token pipe** (PR #472) — `Dashboard.type` widened to `'looker' | 'sheet'`; the URL is stored whole (`sheetEmbedUrl`) because a published sheet is served under `/d/e/2PACX-…`, a different id from the file id and not derivable from it. The AES-256-GCM seal, the session cookie and the 302 needed no change — none of them knew about domains
- [x] **The response strip became one list** — `lookerEmbedUrl` had been stripped at three sites with the field name spelled out in each. One missed `sheetEmbedUrl` leaks the URL out of the API listing and voids the embed token, so `EMBED_URL_FIELDS` in `shared/utils/embedUrl.ts` holds the list. A **fourth site the plan had not listed** (`[id]/embed-url.get.ts`) named the looker field directly and would have answered `null` for every sheet dashboard
- [x] **`POST /api/sheet/check-sharing`** — probes the sheet's CSV export from the server with no credentials attached (200 = link-shared, 401 = not). Admin/moderator only, and the probe URL is rebuilt from the parsed sheet id rather than taken from the request body, so it cannot be used as a URL prober on our IP
- [x] **Type icons in every list** (PR #473) — `DashboardTypeIcon.vue` holds the type→glyph mapping once, used by the admin explorer, the search dropdown, `DashboardCard` and `DashboardListItem`. Before it, the workaround for telling a sheet from a report was writing the type into the dashboard's name
- [x] **Manual testing found two bugs nothing automated could see** — the segmented pickers showed no selection at all (BUG-033: `main.css` forces background and colour onto every `button` not named in its exclusion list, which is exactly how those controls mark the selected option), and the sharing check was advisory rather than a guard (BUG-034: it reported 401 and the form saved anyway, producing the Safari dead-end it exists to prevent)

- [x] **Google's menu bar on every sheet** (PR #476, 2026-09-26) — stakeholders asked for File / Edit / View… inside the frame. New `full` mode (`/edit`, no `rm`) is the default; `interactive` and `view` stay. The 3 existing sheet dashboards were moved with `scripts/migrate-sheet-full-mode.mjs`. The sheet iframe lost `allow-top-navigation-by-user-activation`, which had let Google's in-frame "Sign in" take the whole tab out of StreamHub. Spike: [google-sheets-menubar-spike.md](archive/google-sheets-menubar-spike.md)
- [x] **Every sheet was blank on production Safari and iPhone — since #472** (BUG-036, PR #477, 2026-09-27) — Google sends a cookieless frame through `accounts.google.com/ServiceLogin?passive=…` first, and `frame-src` did not list that origin. localhost never took that detour, which is how it shipped. Fixing it also made desktop Safari **edit** like Chrome: the passive sign-in now completes inside the frame
- [x] **The read-only hint moved to phones** (PR #478) — #476's bar told all of WebKit "read-only, use Chrome"; that was the CSP bug talking. What is read-only is a phone, where Google serves its mobile page whatever the mode. `isPhone()` in `app/utils/browser.ts`

**Not done, deliberately:** Drive permission sync, writing back to a sheet, Google Docs/Slides. A type filter on Discover was considered and deferred — the icons answer the question a filter would, and one sheet among thirty dashboards does not need one yet.

### Phase 11: Sheets Follow-ups ✅ COMPLETED

**Goal:** Close what the Sheets work (#472–#479) left open, and make sure BUG-036 cannot come back quietly

Listed 2026-09-27. Background for every item: [google-sheets-embeds.md](../REFERENCE/google-sheets-embeds.md).

All four code/QA items done 2026-09-28 (#481–#487). What is left below needs a person or a decision, not code.

**Items 1 and 2 together** (small, no user-facing change):

- [x] **1. Guard the CSP with a test** ✅ DONE — [securityHeaders.test.ts](../../tests/server/securityHeaders.test.ts) runs the middleware for real and reads the static copy out of `firebase.json`. It asserts that `frame-src` in [securityHeaders.ts](../../server/middleware/securityHeaders.ts) **and** [firebase.json](../../firebase.json) both contain `https://docs.google.com`, `https://accounts.google.com` and `https://lookerstudio.google.com`, and that the two lists agree apart from the runtime `authDomain` the middleware appends. Removing `accounts.google.com` from either file fails two tests. BUG-036 shipped because nothing checked this: lint, typecheck and the suite all passed while every sheet on prod Safari was blank
- [x] **2. Fix the stale Phase 9 marker** ✅ DONE — Phase 9 read 🔄 IN PROGRESS although every item was `[x]` and the `any` backlog closed; its `#359 … not yet back-merged` line was dropped too (#359 reached `main` on 2026-08-14)

**Found and fixed while running items 1–4** (all on prod, verified by hand):

- [x] **BUG-037** (#482) — `/admin/explorer` on iPad showed no folder or dashboard names: a bare `1fr` next to 520px of fixed columns resolved to 0. The name column now has a floor; below 720px a container query hides the type column
- [x] **`SegmentedControl`** (#484) — one `ui/` component for the dashboard type and sheet mode pickers: a joined strip, the chosen option filled, keyboard-accessible. It also removed the stale "edits on Chrome only" hint
- [x] **BUG-038** (#486) — cached chunks re-injected an old `entry.*.css` after a trip to a dashboard, because Vite writes file names into `__vite__mapDeps` after hashing. Two build plugins in `nuxt.config.ts` fix it — see [deployment.md § Browser caching](deployment.md#browser-caching-of-_nuxt)
- [x] **Housekeeping** (#490–#492) — dead `QuickShareInput` type removed; the permissions page lost its own dashboard/folder picker (toggle + search dropdown, reachable only by typing the URL since the sidebar entry went in March) — without `?dashboard`/`?folder` it now redirects to Explorer (#491 moved the toggle to `SegmentedControl`, #494 removed it; TC 3.10.24, 4.2.1, 4.2.5 ✅ on prod); a tab left open across a deploy gets a "มี StreamHub เวอร์ชันใหม่ — โหลดใหม่" bar (TC 5.2.6 ✅ — first seen on the deploy after #492) ([deployment.md § Browser caching](deployment.md#browser-caching-of-_nuxt))

**When a device is at hand:**

- [x] **3. Measure sheets on iPad** ✅ DONE 2026-09-27 — as expected: `SAI` in `full` mode on iPad Safari got the desktop page with the menu bar, a typed cell saved (deleted at once), and no sheet hint bar. Recorded in manual-test-plan 7.1.i and the reference doc. The same session found **BUG-037** (admin Explorer showed no names on iPad), fixed in the same PR. Planned as: open a `full`-mode sheet (e.g. SAI) with an account that can edit it, type into an empty cell and delete it at once. Expected: iPadOS asks for the desktop site, so it edits like macOS Safari and shows **no** sheet hint bar (`isPhone` excludes iPad). Record the result in [manual-test-plan.md](manual-test-plan.md) 7.1.i and the reference doc. **Android: no device available** — stays unmeasured; expected to behave like iPhone (read-only mobile page, hint bar shown)
- [x] **4. Numbered test cases for sheet dashboards** ✅ DONE 2026-09-28 — [manual-test-plan.md](manual-test-plan.md) 3.13.10–3.13.13, all four passed on prod (Chrome + iPhone Safari). 3.13.12 surfaced **BUG-038** (stale chunks re-injecting an old `entry.*.css`, fixed in #486); 3.13.11's first draft asked for 150% zoom, but zoom stops at 100% by design (#351). Running 3.13.10 also led to replacing both pickers in the dashboard form with one `SegmentedControl`. Planned as: the P5 pass was ad hoc. Add to [manual-test-plan.md](manual-test-plan.md): an unshared sheet is refused at save (BUG-034 guard), zoom on a sheet grows rows *and* columns, switching mode rewrites the stored URL, and the phone hint bar

**Waiting on a person, not code** — do not start these without the decision:

- [x] **M6 — viewer download switch** — measured 2026-10-06 (TC 3.13.14): with the owner's switch off, File > Download greys out in the frame and `export` → 401, but anonymous `gviz/tq?tqx=out:csv` still returns the data — the switch does not stop a link holder ([google-sheets-embeds.md](../REFERENCE/google-sheets-embeds.md))
- **Tell the meeting the result beat the decision** — they accepted "edit on Chrome only"; desktop Safari edits too, only phones are read-only
- **Watch, don't build:** Google's `RotateCookiesPage` is refused inside our frame, so a sheet left open for hours on Safari may lose its session — measure before acting. The Discover type filter stays deferred until there are enough sheets to need it

### Tester feedback — 2026-09-30

- [x] **BUG-039** (#497) — the user menu showed the Google account name, not the name an admin set on `/admin/users`; it now reads `users.name` first · verified on prod 2026-09-30
- [x] **Groups in the permission editor** (#498) — groups under each user in the picker (green = already granted through it), member names under each granted group, a warning for a group that grants nobody · TC 3.10.25–3.10.26
- [x] **BUG-040 group membership drift** (#500) — accepting an invitation now writes `groups.members[]` and `folders.assignedModerators[]` in the same batch as the user; the permission page's access preview reads members from `users.groups[]` like the server; `audit:orphans` reports one-sided membership; `scripts/sync-group-members.mjs` repairs existing data (prod: `admin` group gains three admins) · TC 3.9.11
- [x] **Groups in the user menu + profile polish** (#499) — the menu shows the user's groups (two chips + `+N`, no green: there is no dashboard to compare against) and the role in Thai, the same label as the profile badge (`roleLabel`); the profile's group card drops deleted-group ids and says what groups are for · TC 2.4.6–2.4.7 · **2d** (#501, option A chosen over a per-dashboard "why can I see this" card): a `แดชบอร์ด · เข้าถึงได้ N รายการ ดูทั้งหมด →` row, counted from the same access-checked list as Discover · TC 2.4.8
- [x] **`/admin/users` shows group names** (#502) — the groups column printed `users.groups[]` ids (`marketing`), so a group rename never reached it; now `#cell-groups` via `userGroupChips`, colour keyed by id so it survives a rename · the `isGroupsColumn` flag had no other user and was removed from `DataTable` · TC 3.2.13
- [x] **"แชร์ให้ฉัน" counts group and company grants** (#503) — the home card counted only `access.direct.users`, so "ก ข" saw 3 while Discover and the profile said 4 (SAI via group Sales). It now counts the same access-checked list, with a `สิทธิ์ตรง 3 · ผ่านกลุ่ม 1` line (hidden for admins, who see everything by role) · TC 2.1.8 · note: Discover ignores the card's `?filter=shared`, so "ดูเพิ่มเติม →" lands on the full list
- [x] **Admins hold no groups** (#504) — three admins had been invited into an `Admin` group, which the permission editor then offered as something to grant. The group was **deleted on prod 2026-09-30** (by script: `groups/admin` removed and the id stripped from the three users in one batch; no dashboard or folder granted it; `audit:orphans` 0 after; no Audit Log entry because it did not go through the UI). To stop it coming back: the user form and both invite forms hide the group picker for role admin, and `groupsForRole()` (`shared/utils/roleGroups.ts`) empties groups for admins on save, accept and reactivate — a user promoted to admin loses their groups on save, one demoted to moderator/user starts with none and gets them from the form · TC 3.2.14, 3.9.12
- [x] **Reactivate mirrors groups** (#505) — `invitations/reactivate` (Firestore + mock) now writes `groups.members[]` in the same batch as the user: `planGroupMembership` compares against every group, so the uid ends up listed by exactly the groups its `groups[]` names — including leaving stale entries from before deactivation, and leaving all of them when reactivated as admin
- [x] **`vue-tsc` back to 0 on a fresh `nuxi prepare`** (#505) — `SegmentedControl`'s `ariaLabel` prop is now `label`. vue-tsc types `aria-label` on a component as the built-in ARIA attribute, so it never bound to the prop, generic `T` fell back to `string`, and both call sites (`DashboardForm`, `SheetUrlInput`) failed typecheck since #484 — invisible on a stale `.nuxt`. camelCase `ariaLabel=` at the call site also works but trips `vue/attribute-hyphenation`

All nine PRs are on prod; every new test case except two passed on prod the same day ([manual-test-plan.md](manual-test-plan.md) §9: 228 cases, 212 ✅, 2 ☐). Data changes on prod: `admin` group members synced, then the group deleted (BUG-041); `audit:orphans` 0 after both. The `SegmentedControl` pickers were re-checked in the browser after #505.

**Still open — start here next session:**

- [ ] **TC 3.9.11** — accept an invitation end to end (BUG-040 fix): needs a Google account not yet in StreamHub; delete it afterwards through `/admin/users` so the cascade runs
- [ ] **TC 3.9.13** — reactivate a deactivated account with a different group (#505): needs a disposable test account
- [x] **Invitation rows show the company at invite time** (#508) — decided 2026-10-02: an accepted row shows the user's current company, matched through `acceptedByUid` (`invitationCompany`); `เชิญใน …` appears under it only when the user moved to another company and the old code still exists — ORAY was renamed to OAYT, not left, so survey's row shows OAYT alone; the company filter uses the same value. Pending rows keep the invitation's company · TC 3.9.14 · same branch: "ล้างตัวกรอง" had no border on prod after #507 — its CSS read `var(--color-border)`, which is not a token, so the whole `border` was dropped · the tag chips had the same disease: `.tag-filter__chip` was never registered with the global button rule, so unselected tags had no outline and the selected one swelled into a filled block · TC 2.2.17
- [x] **Discover ignores `?filter=my` / `?filter=shared`** (#507) — Discover reads `?filter=` as a removable chip and `?company=` for its company filter; "แดชบอร์ดบริษัท" used to count every dashboard in the system and link to a `?scope=company` nothing read — it now counts company-granted dashboards the user can open (0 on prod: no dashboard has a company grant yet). All three home counts come from one access-checked list, archived left out · a role user, who cannot own a dashboard, gets one card "แดชบอร์ดที่เข้าถึงได้" instead of "mine 0 / shared N" and no folder UI in Discover · **Looker Studio / Google Sheets type filter** (asked for at the 2026-09-30 meeting) as a `ทั้งหมด | Looker Studio | Google Sheets` strip, `?type=` — tag-style toggles were tried first and dropped because "none" and "both" showed the same list · TC 2.1.9, 2.2.13–2.2.16

**Follow-up round — 2026-10-02** (#506 docs, #507, #508; both code PRs back-merged and deployed the same day, `c39085f` and `060e653`): the two items above, plus what the tester's screenshots turned up along the way —

- [x] **Role user sees one home card and no folders** (#507) — "แดชบอร์ดของฉัน" was always 0 for a user and "แชร์ให้ฉัน" everything they can open, so its filter changed nothing; Discover hides the folder dropdown, column and group-by from them (decision: folders are an admin/moderator concept) · TC 2.1.9, 2.2.16
- [x] **Looker Studio / Google Sheets filter** (#507) — asked for at the 2026-09-30 meeting; shipped as a `ทั้งหมด | Looker Studio | Google Sheets` strip after a tag-style first version · TC 2.2.15
- [x] **Global button rule, three more victims** (#507, #508) — "ล้างตัวกรอง" painted solid blue, then borderless (`var(--color-border)` is not a token), and the tag chips (no outline, selected one swollen) · TC 2.2.17
- [x] **Retired code moved to [archive/](../../archive/README.md)** — nine components/composables/utils nothing rendered or called (found by scanning for references outside comments) and three one-off scripts; `eslint` ignores `archive/**`

Verified on prod 2026-10-02: survey's single card (4), n.noikaeo's "แดชบอร์ดบริษัท" 0, the tag chips and bordered "ล้างตัวกรอง", survey's invitation row reading `OAYT`. Test plan §9: 235 cases, 219 ✅, 2 ☐ (3.9.11, 3.9.13 — both need a disposable account).

### Meeting — 2026-10-06: technicians export CSV through StreamHub

Technicians download a Looker table (Hotline Daily Report: ⋮ › Export chart › Export data › CSV (Excel)) to build their site-visit compensation claims. The meeting agreed they should do it **through StreamHub**, so everyone uses one tool.

- [x] **Looker export blocked in the frame** (#510, on prod 2026-10-04) — measured on prod Chrome 2026-10-04: Looker shows the same Export data dialog inside StreamHub, Export gives no file, the console says `Download is disallowed … 'allow-downloads' is not set`. The Looker iframe now gets `allow-downloads`; the sandbox moved to [embedSandbox.ts](../../app/utils/embedSandbox.ts) with tests pinning every keyword per type · TC 2.3.15 ✅ on prod Chrome 2026-10-04 (129 KB file, Thai correct in Excel); Safari cannot open this report at all — BUG-032; with cross-site tracking prevention turned off it opens, but export still gave no file: our CSP `frame-src` refused the `blob:` URL Safari navigates the frame to (#513 added `blob:`; Safari then got the file, prod 2026-10-04) — so Safari exports work wherever the report opens, but the report is shared with named accounts, so a Safari/iPhone technician needs the report owner to switch to link sharing + Enable embedding · **trade-off:** everyone who can open a Looker dashboard can export its data, and the watermark does not travel with the file; a report owner can still turn viewer downloads off in Looker
- [x] **Sheets download** (#511, on prod 2026-10-04; deployed before the meeting so the One Data team can try it) — TC 3.13.14: Chrome downloads .xlsx (every tab) and .csv; **Safari gets no file** — Google's `frame-ancestors` on the export response refuses StreamHub as an ancestor, not fixable on our side — the sheet frame gets `allow-downloads` too, so File > Download works in StreamHub · `blob:` in `frame-src` from #513 already covers Safari's download path · TC 3.13.14 · **bigger trade-off than Looker:** File > Download hands out the whole file, every tab, not one table; the only per-sheet brake left is the owner's "viewers can download, print and copy" switch in Google (M6)
- [ ] **BUG-042** — `check-sharing` probes `export`, so a link-shared sheet with viewer downloads off reads as "not shared (401)" and cannot be added or edited. Probe `gviz` and require `text/csv` instead — first measure gviz on a sheet that is not shared at all

### Meeting — 2026-10-06: One Data PIC permission check

The One Data team wants StreamHub access to match their PIC sheet (One_Data_PIC_v2). Agreed: **no connection between StreamHub and the PIC, and no new columns or work for tool admins**. StreamHub exports CSV; someone pastes it next to the PIC.

- [x] **CSV export** (#518, on prod 2026-10-06) — `/admin/users`: group filter + 📥 users file (ชื่อ อีเมล บริษัท กลุ่ม สถานะ) · permissions page, dashboard mode, admin **and** moderator: 📥 everyone who can open that dashboard (ชื่อ อีเมล บริษัท กลุ่ม ได้สิทธิ์ผ่าน), saved grants only, folder moderators listed, admins / disabled / restricted left out — pinned to the server's `checkDashboardAccess` by [accessExport.test.ts](../../tests/utils/accessExport.test.ts) · TC 3.2.15–16, 3.10.27–28, 4.2.6 ✅
- [x] **BUG-043** — "ทุกบริษัท" (`company: ['ALL']`) granted nobody on the server or client checks, though the page counted everyone. **Removed the option** (decided 2026-10-07): the editor no longer offers it, and the page, home-card count and Discover company filter read a stored `ALL` as the server does — no one. 🌐 public is the one way to share with everyone. Prod checked 2026-10-07 with `node scripts/audit-company-all.mjs`: **0 of 34 dashboards, 0 of 13 folders** use it — removing the option changes no one's access
- [x] **Editors only, by email** (2026-10-08) — One Data first asked for an อ่าน/แก้ไข dropdown column in the access CSV, then withdrew it: every report and sheet is link-shared viewer, so tool admins add only editors, pasting the emails from the CSV into Google's share dialog at once (verified). Steps for tool admins: [looker-sharing-policy.md](looker-sharing-policy.md), section "เพิ่มผู้แก้ไข (Editor) ให้รายงานหรือชีต"
- [ ] **Comparison file, every tool at once** — One Data kept the PIC as it is and asked for a **separate file** shared only with their team (2026-10-08): `One_Data_PIC_StreamHub_Check`, owned by the One Data account, reads the PIC with `IMPORTRANGE` and never writes to it. Matching is by name (the company code is shown, not matched — one person can sit under two companies in the PIC), with a ชื่อแทน table for names spelled differently. Built and verified for **Master List** first: 2 people open it in StreamHub, 114 are named in the PIC — the gap is staff without a StreamHub account yet, not wrong grants · for all 17 tools at once, StreamHub writes **every dashboard's access in one CSV** (`/admin/users` → 📥 ดาวน์โหลดสิทธิ์ทุกแดชบอร์ด, TC 3.2.17) — the same rows each dashboard's own 📥 writes, with the dashboard id and name in front · the sheet side still needs a tool → dashboard table filled in by One Data
- [x] **Looker "community visualization" warning** — measured 2026-10-06: Hotline's Search box is a community visualization; embedded, Looker covers it with a warning whose Continue button cannot be clicked, so search is unusable — StreamHub cannot fix it (Google's own `/embed/` URL does the same; the non-embed URL sends `X-Frame-Options: DENY`). Recorded as a rule for new reports in [looker-sharing-policy.md](looker-sharing-policy.md), section "ห้ามใช้ community visualization ที่ต้องโต้ตอบในรายงานที่จะฝัง" (#520) · fixing Hotline itself is the report owner's call

### Meeting — 2026-11: One Data asks admins to set who a user is

One Data reviewed `/admin/invitations` and `/admin/users` and asked that the admin, not the Google account, decide a user's name — the PIC keys people by ชื่อ and นามสกุล, and names taken from Google ("ช่าง STSB", "Hotline Streamwash") matched nobody. Every screen was agreed on a mock-up before any code.

- [x] **PR A — names, Gmail only, field order** (#527, on prod 2026-11-24)
  - `users.name` replaced by optional `firstName` / `lastName`, read only through `fullName` / `userLabel` ([userName.ts](../../shared/utils/userName.ts)); a user with no name shows the email. At acceptance the typed name wins, else the Google name split at the first space
  - Invitations go to `@gmail.com` only: the forms show the suffix as fixed text ([GmailInput.vue](../../app/components/ui/GmailInput.vue)) and every server path that creates, edits or reactivates checks again ([gmail.ts](../../shared/utils/gmail.ts))
  - Field order on invite, bulk invite and edit user: ชื่อ · นามสกุล · บริษัท · กลุ่ม · Gmail · บทบาท
  - CSV columns: users `ชื่อ, นามสกุล, บริษัท, กลุ่ม, gmail, สถานะ` · per dashboard `ชื่อ, นามสกุล, บริษัท, กลุ่ม, gmail, role, ได้สิทธิ์ผ่าน` · every dashboard: `แดชบอร์ด id, แดชบอร์ด` + the per-dashboard columns. One Data first asked for `role` in place of `ได้สิทธิ์ผ่าน` in the all-dashboards file, then kept both, so the two files still hold the same rows
  - Data: `migrate-user-names.mjs split --apply` ran **before** the deploy (2026-11-24, 6/6 users — the new build reads only the two parts), `drop-name --apply` after it was live and checked (2026-11-25, 6/6). The script is retired to [archive/scripts/](../../archive/README.md#scripts)
  - TC 3.2.18, 3.9.15–3.9.17 new; 3.2.16, 3.2.17, 3.10.27, 4.2.6 to re-run
- [x] **PR B — import invitations from CSV** (#528, on prod 2026-11-25, [invite-csv-template.md](invite-csv-template.md)) — template on Google Sheets with dropdowns for company code, groups 1–3 and role (CSV itself cannot hold a dropdown); columns `ชื่อ, นามสกุล, บริษัท, กลุ่ม 1, กลุ่ม 2, กลุ่ม 3, gmail, บทบาท`; company by code only, role `user`/`moderator`/`admin` only; rows that fail are listed with the reason and never queued; reads UTF-8, falls back to `windows-874` for a file saved by Thai Excel. `.xlsx` deferred — no parser is installed and adding one drags lock-file churn
- [x] **Template link** (#530, on prod 2026-12-01) — the admin built the template sheet 2026-12; `INVITE_TEMPLATE_SHEET_URL` now points at its `กรอกข้อมูล` tab (`#gid=0`), so the ↗ เปิด template button shows. TC 3.9.21 new
- [x] **Re-run on prod** (#529, #531) — 2026-11-25 and 2026-12-01: TC 3.2.16–3.2.18, 3.9.15, 3.9.16, 3.9.18, 3.9.20, 3.9.21, 3.10.27, 4.2.6 all ✅. Still open: 3.9.17 (acceptance takes the invitation's name — needs a new Google account) and 3.9.19 step 3 (Excel on Windows)

---

### Phase 12: Go-Live Readiness — Security & Operations

**Goal:** close what the production readiness assessment (2026-12-23) found before StreamHub opens to about 150 users across companies. New features, #540 included, wait until this is done. No go-live date is fixed yet.

**P0-1 — Firestore exposure and account-state enforcement** ([Technical Design v2](technical-design-v2.md), Option C approved in principle):

- **A** — embed URLs move out of `dashboards` into the server-only `dashboardSources`. Every read requires an active profile, **except `users/{self}`**: any signed-in account may still read its own doc, missing or not, because sign-in (finding out whether a profile exists and is active) and invitation acceptance depend on it. Dashboard and folder writes move to server routes (D1)
- **B** — dashboards and folders are read through server APIs that check access, so names and grants stop crossing companies. B is part of the plan *before* real users from different companies go live

Decisions (2026-12-23):

| # | Decision |
|---|---|
| D1 | Dashboard and folder writes move to the server |
| D2 | Migration runs one transaction per document. Maintenance and verification are strengthened (A3, A5) |
| D3 | Archive instead of delete for the first release. A tombstone, if built, is kept 30 days |
| D4 | Admins alone manage grants at first: no grants by moderators |
| D5 | Moderators may archive within scope, with an audit entry. They may not change inheritance or restrictions, or move folders, at first |
| D6 | `checkRevoked` on routes that manage sensitive data or permissions. The list is to be proposed |
| D7 | Folder depth is not fixed yet. Split on 2026-12-24: **D7-A0** create the read-only service account `streamhub-audit-ro` (no key, no binding), **D7-A** one production run of the audit, **D7-B** the maximum folder depth, decided after reading the result. D7-A0 was approved and executed on 2026-12-24 (pass with observations, still open); D7-A and D7-B are not approved |
| D8 | `@firebase/rules-unit-testing` plus a narrow emulator exception in `workflows.test.ts` |
| D9 | Release order follows Design v2 § 7.2, and every other section must match it |
| D10 | Rehearsals use synthetic data |
| D11 | `migrationBackups` (server-only) plus PITR and scheduled backups. No URL backups on a laptop |
| D12 | The pilot list will be set later |
| D13 | The timeline is not confirmed. Re-estimate full scope against a go-live minimum scope that drops operations, never security controls |

Design amendments to settle before the PR they block:

| # | Amendment | Blocks |
|---|---|---|
| A1 | Inventory every client write to `dashboards` and `folders`, including `admin/users/index.vue`, `utils/cascadeDelete.ts` and `utils/folderAssignment.ts`, because R1 denies them all | 2b–2e, 3a/3b, R1 |
| A2 | Move moderator assignment to the server before R1 (PR-2d). Close hard delete of **users, dashboards and folders, empty folders included**, in both the UI and the rules, so a delete can never succeed while its cascade fails (widened from users only, 2026-12-24) | R1 |
| A3 | Check the maintenance flag inside each write transaction, not only at the start of the request. Check the migration `runId` and refuse concurrent migrations | 2a, 2b, 5 |
| A4 | Make the release order, compatibility matrix, rehearsal and D9 agree, including how long new rules take to reach listeners that are already open | release plan |
| A5 | Migration verify covers the full id set, each URL against its original, the backup, unchanged metadata and grants, type and mode, `MISSING_URL`, `ORPHAN_SOURCE` and `ALREADY_DONE` | 5 |
| A6 | Who may read `system/config.sourceMode`, and how, plus what happens when it is missing, unreadable or malformed after migration | 2a, 3a |
| A7 | Access decisions use typed decision codes, never a `reason` string, with View / Manage / Source / Permissions / Delete kept apart | 0b |
| A8 | Removing a restriction or turning inheritance on widens access, so both stay admin-only at first | 2d, 2e |
| A9 | Tests for deactivate then reactivate within one session, a failed revoke, a retry after signing in again, and an embed token issued before its source changed | 1b, 1c, 2b |
| A10 | The access matrix fixture is shared, but expected results are kept per layer (client, server API, Firestore rules), because a direct client write is denied even where the server allows it | 0b, R1 |

Progress:

- [x] **PR-0a** (#556, `73e2836`) — rules emulator infrastructure and the **R0 baseline** (`npm run test:rules`, [firestore-rules-tests.md](../REFERENCE/firestore-rules-tests.md)). It covers 502 cases: 450 matrix cells (every collection × operation × ten principals) and 52 scenarios. Those include moderators reading profiles from a second, made-up company (KR-5). Each over-wide cell is tagged KR-1…KR-7, with the stage that closes it. The emulator safety guard is unit tested in `npm test`. CI runs it as `rules-emulator.yml`, and `firestore.rules` itself is unchanged
- [x] **PR-A2 — close hard delete temporarily** (#565, `c541889`) for `users`, `dashboards` and `folders`, empty folders included, in the UI and the rules, with regression tests. #540 itself stays paused. Details: [Technical Design v2 § PR-A2](technical-design-v2.md#pr-a2-as-built)
  - **Implemented:** no delete button or delete code for the three in the app, `allow delete: if false` for every role, and the folder `isActive` switch hidden on `/admin/folders`
  - **Merged into `develop`** 2026-12-26 10:18:20. Independent review approved the head `ab93ed9` in round 2, after one revision. The post-merge review passed, and the merged tree equals that head
  - **Not released:** `main` does not have it, and production was not inspected for this record. TC 3.2.20 stays open until hosting and functions, then the rules, are deployed and checked
  - **Amendment A2 is not finished:** this is only its hard-delete half. Moderator assignment is still a client write and has to move to the server (PR-2d) before R1
  - **Later PRs:** moderator assignment on the server, the folder close/reopen API with its switch, moderator archive with an audit entry, admin-only unarchive, and closing a report that is already open when its dashboard is archived (B4). PR-1a (#567), on `develop`, stops non-admins from opening an archived dashboard again through StreamHub; an active admin who passes the access checks can still open it
- [ ] **KR-1 and KR-2** (#583, draft) — reads of six collections and the role helpers in `firestore.rules` need an active profile. The first part of R1, not merged and not deployed. KR-3 stays open. Details: [Technical Design v2](technical-design-v2.md) and [firestore-rules-tests.md](../REFERENCE/firestore-rules-tests.md#accounts-without-an-active-profile)
- [x] **PR-0b** (#558, `a0d64d5`) — shared authorization module [shared/utils/dashboardAccess.ts](../../shared/utils/dashboardAccess.ts): typed decision codes, five actions kept apart (A7), a folder walk that ends on a cycle, and the access-matrix fixture with server and client expectations kept apart (A10). The server uses it, and the client is unchanged. Details: [Technical Design v2 § PR-0b](technical-design-v2.md#pr-0b-as-built)
- [x] **PR-0c** (#559, `7c6ba47`) — read-only effective-access and folder-integrity audit, [effective-access-audit.md](effective-access-audit.md). It uses the shared view decision for each dashboard and user and never the admin listing. Archived dashboards and disabled or status-less accounts are counted apart. The client is compared with the server through a model pinned to the real client. Two review rounds (F1–F8, F9–F11), approved, merged 2026-12-24 with the tree equal to the approved head `f527efe`. Developed and tested on the emulator only; **never run on production**
- [x] **PR-0c.1** (#560, `591dd58`, Development PR 4) — the production path for the audit, **closed in code**: no identity is pinned, so every production run is refused with `AUDIT_IDENTITY_NOT_PINNED` before stdin, file or network. When opened it runs as `streamhub-audit-ro` through a 900-second token on stdin, never `.env.local` or a key; the token is checked with tokeninfo and handed to Firestore as its only credential. Offline transport proof, report file outside the repository, cleanup wrapper. Three design rounds (F12–F27) and four PR review rounds (F28–F32, F33–F34, F35, approval); merged 2026-12-24 08:38:51 with the tree equal to the approved head `0643776`: [Technical Design v2 § PR-0c.1](technical-design-v2.md#pr-0c1-as-built)
- [x] **D7-A0 executed** (2026-12-24, by the owner in the Console) — `streamhub-audit-ro` created with no key, no role and no binding, then disabled. Codex reviewed the evidence V1–V8: **pass with observations**, and the observations are **still open** — they are closed by the read-only assessment before D7-A, not by D7-A0 itself: create to disable took 5 min 10.617 s (a deviation from "immediately"), Firebase Admin SDK holds inherited Token Creator and Service Account User on the account, Admin Activity alone cannot show whether a token was issued, and six SetIamPolicy events shortly before are unexplained. [Technical Design v2 § D7-A0](technical-design-v2.md#d7-a0-result)
- [x] **PR-0c.2a** (#561, `56dac57`, Development PR 5) — tests only: the real CLI and the real wrapper run in isolated git clones that force each identity state (unpinned and a synthetic pin) under a fail-closed network guard, so no test depends on what the repository pins and none reaches the network. The repository's identity stays `null`. Plan review F36–F56, PR review round 1 F57–F61, approved in round 2; merged 2026-12-24 15:47:02 with the tree equal to the approved head `0d5f8e1`: [Technical Design v2 § PR-0c.2a](technical-design-v2.md#pr-0c2a-as-built)
- [ ] **PR-0c.2b → assessment → D7-A → D7-B** — PR-0c.2b pins the unique ID (a Configuration PR when it holds only the pin, comments, docs and the one expected literal of M1). Pinning opens production in code only: before D7-A the owner still decides on the read-only security assessment (inherited access, the IAM Credentials logs, the six SetIamPolicy events before D7-A0), and D7-A itself is a separate approval. **No production read is approved.** The runbook is in [effective-access-audit.md § Production](effective-access-audit.md#production-closed-until-pr-0c2)
- [x] **PR-S1** (#563, `ea74928`) — `scripts/seed-firestore.ts` runs on the emulator only, in every mode. It used to load `.env.local` and replace or delete documents in whatever project the service account named. It also checks every mock file (strict UTF-8, document ids) before the first delete or write. Three review rounds (F91–F92, F101, approval); merged 2026-12-25 23:53:37 with the tree equal to the approved head `2b3be0c`. **On `develop` only:** `main` still has the old script, so do not run `npm run seed:firestore*` from `main` or from a branch cut before this merge. A Development PR outside the go-live path. Details: [Technical Design v2 § PR-S1](technical-design-v2.md#pr-s1-as-built)
- [x] **PR-1a — server hardening** (#567, `fb982d6`). Details: [Technical Design v2 § PR-1a](technical-design-v2.md#pr-1a-as-built)
  - **Merged into `develop`** 2026-12-26 12:09:37. Independent review approved the head `c1f285b` in round 2, after one revision. The post-merge review passed, and the merged tree equals that head
  - **Not released, deployed or verified on production:** `main` does not have it, and production was not inspected for this record. TC 2.3.16 and 3.12.9 stay open until hosting and functions are deployed and checked
  - `/api/audit`, `/api/audit/export` and `/api/health` need an active admin, and `/api/audit/log` needs an active account
  - An archived dashboard opens for an active admin only, checked when the embed token is minted and again when it is redeemed, together with the account, the grants and the current URL
  - Both embed routes count an account as active only when `isActive` is the boolean `true` (owner decision 2026-12-26). They used to refuse on `!isActive`, so a malformed truthy value got in. The effective-access audit computes the same numbers as before; only its wording changed
  - `/api/livez` added, `/api/thumbnail` removed
  - Known limit, older than this PR: the dashboard page still decides access with the client's own check, so "archived" can show to someone the server refuses for a folder restriction or a folder cycle. No report opens. Proposed for PR-3b
  - It does not close a report that is already open (B4), the Looker or Sheets URL itself, or a moderator undoing an archive (2b, 3a, R1)
- [x] **PR-1b — session revocation and account checks** ([#569](https://github.com/nnoikaeo/streamhub/pull/569), `9e1eeb4`). Details: [Technical Design v2 § PR-1b](technical-design-v2.md#pr-1b-as-built)
  - **Merged into `develop`** 2026-12-26 20:34:26. Independent review approved the head `9a16eb6` in round 4, after three revisions. The post-merge review passed, and the merged tree equals that head
  - **Not released, deployed or verified on production:** `main` does not have it, no deployment came from this merge, and production was not inspected for this record. TC 3.2.21 stays open until the deploy
  - Turning an account off now ends its Firebase Auth sessions, after the commit. A failure leaves the account off and is shown in a dialog; `POST /api/users/:uid/revoke-sessions` and a button on the row try again
  - 13 routes check the token against the live Auth account (D6). A bad token is 401 with a code; a check that could not be made is 503, never let through
  - The emulator guard no longer steps aside for an Admin app that already exists, and `?uid=` stands in for a sign-in only in local JSON mode without an Authorization header
  - Owner decisions OD-1 to OD-12 (2026-12-26) are in the design section. OD-9 accepts that ending a session is not guaranteed: **after a failed revoke, end the sessions before turning the account back on**
  - **Before Rel-1**, on top of the requirements Rel-1 already had: F122 in its own PR (OD-7; since merged in #571), PR-1c (since merged in #573), and the owner's check of the runtime service account's Auth permissions (OD-8) and of the runtime project. After the deploy: production smoke tests and TC 3.2.21
- [x] **F122 — only the boolean `true` is an active account** ([#571](https://github.com/nnoikaeo/streamhub/pull/571), `1155dc8`), its own Development PR. Details: [Technical Design v2 § F122](technical-design-v2.md#f122-as-built)
  - **Merged into `develop`** 2026-12-27 00:15:24 ICT (2026-12-26 17:15:24 UTC). Independent review approved the head `b485554` in round 1 and the post-merge review passed, both with non-blocking observations. The merged tree equals that head. This meets the implementation requirement of OD-7
  - **Not released, deployed or verified on production:** `main` does not have it, no deployment came from this merge, and production was not inspected for this record
  - `POST /api/sheet/check-sharing` and `validateCompanyAccess` used to refuse on `!isActive`, so a malformed truthy value counted as active. The response shapes, the error texts in the code and the order of the checks are the same, but an account with such a value can get a different answer: an admin or moderator gets 403 before the URL is checked or Google is called, and a `user` still gets 403, now for the account instead of the role
  - Known limit: it does not change what the dashboard form lets someone save. A 403 from the check counts as "could not check", which does not block saving
- [x] **PR-1c — client authentication** ([#573](https://github.com/nnoikaeo/streamhub/pull/573), `e86e012`). Details: [Technical Design v2 § PR-1c](technical-design-v2.md#pr-1c-as-built)
  - **Merged into `develop`** 2026-12-27 11:08:08 ICT (04:08:08 UTC). Independent review verified the head `a8f34a5` after three rounds of fixes before the PR, and the pre-merge and post-merge reviews passed, all with non-blocking observations. The merged tree equals that head. F135–F139 are closed at development level
  - **Not released, deployed or verified on production:** `main` does not have it, no deployment came from this merge, and production was not inspected for this record
  - With F122 (#571) this meets the requirement that both be in `develop` before Rel-1. The other Rel-1 requirements are still open, and Rel-1 is not approved
  - A session that is revoked, disabled or deleted ends in the browser with a reason, and signing in goes back to the same page. A 403, a 503 or a dropped connection never signs anyone out
  - A failed embed request says why and can be tried again. `view` is logged only when the server issues a proxy URL
  - A lost answer to accepting an invitation is looked up, never sent twice
  - Signing out, or in as somebody else, reaches the other open tabs. It never did before: `setPersistence()` left the SDK's listener on another store
  - After the release: TC 1.1.7, 1.1.8, 1.2.7 and 2.3.17
- [ ] The PRs after PR-1c: not started, each waiting on its own approval

Scope and timeline (2026-12-23):

- **Full scope**, with D3/D4/D5 as amended: grants stay admin-only, moderator folder moves are paused, and archive is the main operation at first
- D6: PR-1b proposes the list of routes that use `checkRevoked`. Settled by OD-1 (2026-12-26): 13 routes, listed in [Technical Design v2 § PR-1b](technical-design-v2.md#pr-1b-as-built)
- No timeline is locked. Actual effort, review wait and revision rounds are recorded from PR-0a on, and the timeline is re-estimated after the first five Development PRs. PR-0c.1 is the fourth (decided 2026-12-24) and PR-0c.2a the fifth, merged 2026-12-24, so the re-estimate is due now; it is in review and no date is set here until it is approved. PR-0c.2b is a Configuration PR and does not count, as long as it holds only the pin, comments, docs and the one expected literal of M1 — anything more needs a new decision

Actual timeline (ICT, 2026-12-23 to 27), from reflog, commits and GitHub events. Lead time runs from the branch's creation to the merge. Work done before the branch existed (reading, design) has no timestamp and is not counted. The arrival of each review was recovered afterwards from the working sessions; the split into development, review wait and revision is in the second table.

| PR | Estimate | Branch | First commit | Draft opened | Revision commit | All CI green | Merged | Lead time | Branch → Draft | Review rounds |
|---|---|---|---|---|---|---|---|---|---|---|
| PR-0a #556 | 3 days | 21:47:46 | 21:55:22 | 21:55:47 | 22:09:50 | — | 22:18:35 | 30 min 49 s | 8 min 01 s | 1 revision |
| PR-0b #558 | 2 days | 22:31:20 | 22:33:24 | 22:38:09 | 23:04:19 | 23:07:26 | 23:31:33 | 60 min 13 s | 6 min 49 s | 1 revision + final approval |
| PR-0c #559 | 1.5 days | 23:43:23 | 23:54:08 (`b7ffe02`) | 23:54:31 | 00:15:09 (`455618b`), 00:33:01 (`f527efe`) | 00:34:58 | 00:40:17 (24th) | 56 min 54 s | 11 min 08 s | 2 revisions (F1–F8, F9–F11) + approval |
| PR-0c.1 #560 | — | 01:19:20 (24th) | 01:41:10 (`e6379d2`) | 01:41:43 | 02:00:24 (`659cffa`, `7100084`), 02:08:10 (`f282053`), 02:23:07 (`e8a63a7`, `46bc886`), 02:37:06 (`a93d034`, `0643776`) | 02:40:18 | 08:38:51 | 7 h 19 min 31 s | 22 min 23 s | design rounds before the branch: F12–F16, F17–F22, F23–F27 (not timed); PR review: 3 revisions (F28–F32, F33–F34, F35) + approval |
| PR-0c.2a #561 | — | 14:24:06 (24th) | 14:38:27 (`db008ca`) | 14:39:06 | 14:46:14 (`3f6f755`, CI fix before review), 15:24:47 (`380150f`), 15:29:51 (`c0d880c`), 15:34:47 (`0d5f8e1`) | 15:37:29 | 15:47:02 | 1 h 22 min 56 s | 15 min 00 s | design rounds before the branch: F36–F42, F43–F49, F50–F56; PR review: 1 revision (F57–F61) + approval |
| PR-S1 #563 (outside the go-live path) | — | 16:34:19 (24th) | 16:40:53 (`263c464`) | 16:46:03 | 23:28:09 (`736cb3e`, 25th), 23:45:10 (`2b3be0c`) | 23:48:00 | 23:53:37 | 31 h 19 min 18 s | 11 min 44 s | 2 revisions (F91–F92, F101) + approval |
| PR-A2 #565 | — | 02:00:08 (26th) | 02:09:23 (`b4e49c2`) | 02:10:55 | 09:19:53 (`ab93ed9`) | 09:24:46 | 10:18:20 | 8 h 18 min 12 s | 10 min 47 s | 1 revision + approval |
| PR-1a #567 | 2.5 days | 11:08:28 (26th) | 11:13:26 (`f664dd6`) | 11:22:51 | 11:37:26 (`c2a0b42`), 11:39:11 (`c1f285b`) | 11:42:39 | 12:09:37 | 1 h 01 min 09 s | 14 min 23 s | 1 revision + approval |
| PR-1b #569 | 2 days | 16:33:08 (26th) | 16:53:21 (`f254d4d`) | 16:53:25 | 17:32:15 (`f64c885`), 17:58:38 (`4063366`), 18:25:16 (`9a16eb6`) | 18:30:51 | 20:34:26 | 4 h 01 min 18 s | 20 min 17 s | scope rounds before the branch: 3 (not timed); PR review: 3 revisions + approval |
| F122 #571 | — | 23:53:16 (26th) | 23:55:30 (`4569ec2`) | 23:58:51 | — | 00:01:32 (27th) | 00:15:24 | 22 min 08 s | 5 min 35 s | scope rounds before the branch: 2 (not timed); PR review: approval, no revision |
| PR-1c #573 | 2.5 days | 02:06:01 (27th) | 02:36:47 (`50075f6`) | 04:29:56 | — | 04:33:40 | 11:08:08 | 9 h 02 min 07 s | 2 h 23 min 55 s | scope rounds before the branch: 3 (not timed); before the PR: 3 fix rounds (03:04:59, 03:39:41, 04:10:26) + verification; PR review: approval, no revision |

Where the time went for the first five Development PRs (h:mm:ss), measured from session timestamps: work runs from the message that started a round to the last activity of that round, so it includes local test runs and waiting for CI. Review wait runs from there to the next message, so it holds Codex's review, the owner's decision and any time away from the keyboard; those three cannot be told apart.

| PR | Design rounds | Development | Revisions | Design review wait | PR review wait | PR review rounds, approval included |
|---|---|---|---|---|---|---|
| PR-0a #556 | — | 0:12:22 | 0:06:57 | — | 0:11:41 | 2 |
| PR-0b #558 | — | 0:10:52 | 0:06:51 | — | 0:44:43 | 2 |
| PR-0c #559 | — | 0:14:32 | 0:21:05 | — | 0:20:47 | 3 |
| PR-0c.1 #560 | 0:12:39 | 0:28:49 | 0:40:11 | 0:14:27 | 6:11:31 (5:56:56 of it overnight) | 4 |
| PR-0c.2a #561 | 0:10:05 | 0:27:18 | 0:21:32 | 3:18:45 | 0:32:43 | 2 |
| Total | 0:22:44 | 1:33:53 | 1:36:36 | 3:33:12 | 8:01:25 | 13 |

None of the five changed what the app does for users beyond moving the server onto the shared access module (PR-0b), and none needed a browser test or a release, so these times do not carry over one to one to the PRs that follow. The design of Option C itself (2026-12-23, before PR-0a) is not in the table.

PR-0c detail: CI went green for round 0 at 23:57:06 and for round 1 at 00:17:30. The three PR-0c.1 design rounds happened in chat before the branch existed, so they are not in its lead time.

PR-0c.1 detail: the 7 h 19 min lead time is mostly waiting for the merge decision — the last revision was green at 02:40:18 and merged at 08:38:51. D7-A0 ran between the two PRs: the account was created at 09:39:07.484 and disabled at 09:44:18.101. PR-0c.2a went through three plan rounds in chat (F36–F42, F43–F49, F50–F56) before its branch.

PR-S1 detail: CI was green for the first head at 16:49:36 on the 24th and for the second at 23:32:51 on the 25th. Its lead time is mostly the 30 h 42 min between the Draft and the first revision commit, which holds the review, the owner's decision, time away and the revision itself. That split was not measured, so PR-S1 is not in the second table or its totals.

PR-A2 detail: CI was green for the first reviewed head (`c9b20f0`) at 02:14:33 on the 26th and for the approved head at 09:24:46. Measured from session timestamps in the same way as the second table: development 0:15:09, revision 0:08:00, and PR review wait 7:54:21 in two parts, 7:02:07 overnight and 0:52:14. It is not one of the first five Development PRs, so it is not in that table or its totals.

PR-1a detail: CI was green for the first reviewed head (`d2d5ba2`) at 11:25:57 on the 26th and for the approved head at 11:42:39. The split into development, revision and review wait was not measured. It is not one of the first five Development PRs, so it is not in the second table or its totals.

PR-1b detail: CI was green for the three earlier heads at 16:56:22 (`f254d4d`), 17:35:59 (`f64c885`) and 18:05:12 (`4063366`) on the 26th, and for the approved head at 18:30:51. The PR was marked Ready at 20:33:49. The 2 h 03 min 35 s between the last green CI and the merge hold the review, the owner's decision and any time away; those were not measured apart, and neither was the split into development and revision. It is not one of the first five Development PRs, so it is not in the second table or its totals.

F122 detail: the PR was marked Ready at 00:14:47 on the 27th. The 13 min 52 s between the last green CI and the merge hold the developer's final checks, the review and the owner's decision, not measured apart. It is not one of the first five Development PRs, so it is not in the second table or its totals.

PR-1c detail: the fix rounds came before the push, so they fall between the branch and the Draft. The PR was marked Ready at 11:07:38. Development, review and waiting were not measured apart. It is not one of the first five Development PRs, so it is not in the second table or its totals.

PR-0b detail: round-1 feedback arrived between 22:38:09 and 23:01:45, and the final approval between 23:07:26 and 23:31:14. The PR-0a CI time is not recorded here. For PR-0b, #557 (the shared design docs) was opened 22:30:51 and merged 23:02:08 as `b9c1f1f`.

## Remaining Backlog (non-blocking)

Feature stubs, optional — app fully functional without them:

- [x] **Reactivate in one transaction** (#538) — `POST /api/invitations/reactivate` re-reads the actor, finds the target, rewrites `groups.members[]` and writes its `REACTIVATE_USER` entry in one Firestore transaction, like `PUT /api/users/:uid/active`. Before, the account and groups committed in a batch and the audit was a separate write afterwards: five concurrent reactivates on the emulator all succeeded (one per request), and an admin disabled after the up-front check still reactivated. Response, 404 for an account already active, and the audit's event and metadata are unchanged. Real-Firestore tests: `npm run test:emulator`. On production since release `f3ffecc` (#553). On 2026-12-10 production confirmed a normal reactivate and that a repeat after the commit is refused (200 then 404, one `REACTIVATE_USER`). On 2026-12-23 production confirmed truly overlapping requests: two reactivate API calls sent concurrently from the DevTools Console in an admin's own session (not two UI submissions, which never overlapped in the rounds whose server logs were checked) reached the server in the same millisecond and both started 1.7–2.5 s before the first one committed, judged from Cloud Run request logs and the route's start log line against the audit document's Firestore `createTime` — 200 and 404, one `REACTIVATE_USER`. TC 3.9.25 ✅
- [x] **QuickActions create dashboard** ✅ DONE (PR #413) — the button pointed at `/dashboard/create`, a page that was never written, so moderators and admins hit a full-screen 404. It now goes to Explorer by role (`/admin/explorer`, `/manage/explorer`), where dashboards are actually created; no second copy of the create form
- [x] **BUG-005 delete direction** ✅ DONE (PR #409, #410) — deleting a group or a user now warns about what it will touch, then clears `user.groups[]` / `group.members[]` / `folders.assignedModerators[]`; `audit:orphans` gained a moderator check that immediately found five stale folders on prod, cleaned with the new `scripts/clean-orphan-refs.mjs` · **verified on prod 2026-08-20** (PR #416, TC 3.2.11) — the user side had shipped unexercised because no account was disposable, so `scripts/qa-cascade-user.mjs` now seeds and removes a `uid_qa_` fixture referenced from both a group and a moderated folder
- [x] **BUG-026** ✅ DONE (PR #413) — an offline banner now says the save will hang and that nothing is lost. No timeout: cutting the promise short would abandon a write the SDK still completes once the connection returns
- [x] **BUG-027** ✅ DONE (PR #413) — saving a role change away from moderator now asks first, naming how many folders the user will lose and that promoting them back does not restore them
- [x] ~~Home page **create folder** button~~ **ปิดด้วยการลบ** (PR #395) — ปุ่ม `+` กดไม่ถึงอยู่แล้ว: `PageLayout` ส่ง `:allow-create` ต่อให้ `UnifiedSidebar` ซึ่ง render แค่ `AdminAccordion` ไม่เคย render `FolderSidebar` · Explorer สร้างโฟลเดอร์ได้จริงอยู่แล้ว จึงลบทั้งสาย prop/event/handler แทนที่จะต่อ
- [x] ~~Home page **share** button~~ ลบไปพร้อม Quick Share (2026-08-18, BUG-017)
- [x] ~~Explorer **folder creation dialog**~~ ลบพร้อมกัน (PR #395) — `handleCreateFolder` ใน `useDashboardPage` เป็น `console.log` ที่ไม่มีทางถูกเรียก
- [x] **Profile page** + nav ✅ **DONE** (PR #396) — `/profile` อ่านอย่างเดียว: ตัวตน, บทบาท, บริษัท, สถานะ, วันเข้าร่วม, กลุ่ม + โฟลเดอร์ที่ดูแล (moderator) · อ่าน `users/{uid}` ของตัวเอง + lookup companies/groups ซึ่งอยู่ในสิทธิ์ที่ rules ให้อยู่แล้ว
- [x] ~~**Settings page** + nav~~ **ปิดด้วยการลบ** (PR #396) — ยังไม่มีค่าอะไรให้ผู้ใช้ตั้ง (ธีม/ภาษา/แจ้งเตือน ไม่มีในระบบ) เมนูที่กดแล้วเงียบถูกเอาออก · **wireframe `admin-system-settings-page.md` ถูกลบตามไปด้วย** — ค้างอยู่อีก 4 เดือนหลังการตัดสินใจนี้ โดยเขียนว่า "to be created" ซึ่งอ่านเหมือนงานที่รอทำ ทั้งที่ถูกปิดไปแล้ว
- [x] **Dashboard view back button returns to origin** ✅ DONE (PR #328, #329) — `handleGoBack()` in `app/pages/dashboard/view/[id].vue` now uses `router.back()` when in-app history exists, falling back to `/dashboard/discover` on cold entry. Archive flow keeps the explicit push to Discover (previous listing is stale after archiving)
- [x] **Back-navigation cold-entry guard** ✅ DONE (PR #329, #330) — back handlers must test `window.history.state?.back` (the previous **in-app** entry, `null` on cold entry), not `window.history.length` (counts the whole tab, so a direct link opened after visiting another site navigated out of the app). Applied in `app/pages/dashboard/view/[id].vue` → `handleGoBack()` and `app/components/features/PermissionsPage.vue` → `goBackToExplorer()`. Use the same check for any new back button

---

## Current Implementation

### Pages (23 pages)

```text
app/pages/
├── index.vue                          Redirect
├── login.vue                          Google OAuth login
│
├── profile.vue                        Read-only profile (all roles)
│
├── dashboard/
│   ├── index.vue                      Dashboard home
│   ├── discover.vue                   Browse dashboards (all roles)
│   └── view/[id].vue                  Single dashboard view (dynamic route)
│
├── admin/
│   ├── index.vue                      Admin dashboard overview
│   ├── overview.vue                   Admin overview
│   ├── permissions.vue                Permission editor (3-layer)
│   ├── audit.vue                      Audit logs
│   ├── health.vue                     System health
│   ├── explorer/[[folderId]].vue      Admin folder explorer
│   ├── companies/index.vue            Company CRUD
│   ├── dashboards/index.vue           Dashboard CRUD (orphan route)
│   ├── folders/index.vue              Folder CRUD
│   ├── groups/index.vue               Group CRUD
│   ├── invitations/index.vue          Invitation management
│   ├── regions/index.vue              Region CRUD
│   ├── tags/index.vue                 Tag CRUD
│   └── users/index.vue                User CRUD
│
├── manage/
│   ├── permissions.vue                Moderator permission editor
│   └── explorer/[[folderId]].vue      Moderator folder explorer
│
└── invite/
    └── accept.vue                     Invitation acceptance
```

### Stores (4 stores)

| Store | Purpose |
|-------|---------|
| `auth.ts` | Authentication state, user session |
| `dashboard.ts` | Dashboard state management |
| `permissions.ts` | Role-based permissions (canManageTags, canAssignTags, etc.) |
| `tags.ts` | Tag CRUD + caching |

### Composables (25 composables)

| Category | Composables |
|----------|-----------|
| **Admin CRUD (11)** | useAdminBreadcrumbs, useAdminCompanies, useAdminCrudPage, useAdminDashboards, useAdminFolders, useAdminGroups, useAdminInvitations, useAdminRegions, useAdminResource, useAdminTags, useAdminUsers |
| **Moderator (2)** | useModeratorFolders, useModeratorDashboards |
| **Core (11)** | useAppToast, useAuth, useCompanyAccess, useDashboardPage, useDashboardService, useExplorer, useForm, useJSONMockService, useRecentDashboards, useRoleNavigation, useSidebarVisibility |

### Mock API Endpoints

All entities have REST endpoints under `server/api/mock/`:

- **Companies** — GET, POST, PUT/:code, DELETE/:code
- **Dashboards** — GET, POST, GET/:id, PUT/:id, DELETE/:id
- **Folders** — GET, POST, GET/:id, PUT/:id, DELETE/:id
- **Groups** — GET, POST, PUT/:id, DELETE/:id
- **Invitations** — GET, POST, PUT/:id, DELETE/:id, verify, accept, bulk, reactivate, check
- **Regions** — GET, POST, PUT/:code, DELETE/:code
- **Tags** — GET, POST, GET/:id, PUT/:id, DELETE/:id
- **Users** — GET, POST, GET/:uid, PUT/:uid, DELETE/:uid

### Mock Data (`.data/`)

9 JSON files: audit-log, companies, dashboards, folders, groups, invitations, regions, tags, users

---

## Success Criteria

- [ ] All 150 users can login with Google OAuth
- [x] Users Management functional (CRUD + invitations)
- [x] Dashboard Management working (CRUD + permissions)
- [x] Looker Studio URL input, validation, and live embed preview
- [x] Google Sheets embeds: link-shared sheets through the same embed-token pipe, with an automatic sharing check that blocks saving an unshared sheet
- [x] Role-based access control working (permissions store)
- [x] Tag system: Admin CRUD, Moderator assign, User filter
- [x] Sidebar navigation: role-based menus
- [x] Moderator dual-view: Viewer mode + Manager mode
- [x] Dashboard discovery: multi-view modes (Grid/Compact/List), collapsible folders, card limits
- [x] Discover page: tree view, group-by (folder/tag/company/none), slim dividers, adaptive columns
- [x] Looker embed security hardening (auth middleware, CSP, signed URLs)
- [x] Dashboard lazy loading (Intersection Observer)
- [x] Performance: Page load < 2 seconds
- [x] Mobile responsive
- [x] Replace mock API with real Firestore

---

## Related Documents

- [Roles & Permissions](../GUIDES/roles-and-permissions.md) — RBAC rules
- [Database Schema](../GUIDES/database-schema.md) — Firestore collections
- [Component Architecture](../DESIGN/COMPONENT_ARCHITECTURE.md) — 4-layer system
