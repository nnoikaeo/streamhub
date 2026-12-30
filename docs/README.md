# StreamHub Documentation

Every document in `docs/` is listed on this page, and every link on it is checked in CI
(`npm run docs:links`). If a file is not here, it is not findable — adding a doc means adding
its row.

> Deep operational rules — deploy, error handling, Looker embed constraints — live in
> [CLAUDE.md](../CLAUDE.md) at the repo root, not here.

---

## Start here

1. [Installation & Setup](GETTING-STARTED/installation.md) — get it running locally
2. [Roles & Permissions](GUIDES/roles-and-permissions.md) — the access model everything else assumes
3. [Component Architecture](DESIGN/COMPONENT_ARCHITECTURE.md) — how a page is built here

---

## GETTING-STARTED — setup & onboarding

| Doc | Contents |
|---|---|
| [installation.md](GETTING-STARTED/installation.md) | `npm install`, `.env.local`, running the dev server |
| [setup-firebase.md](GETTING-STARTED/setup-firebase.md) | Creating and wiring the Firebase project |
| [first-deployment.md](GETTING-STARTED/first-deployment.md) | Walkthrough of a first deploy to Hosting |

## GUIDES — how the system behaves

| Doc | Contents |
|---|---|
| [roles-and-permissions.md](GUIDES/roles-and-permissions.md) | ⭐ RBAC, folder-level permissions, tag permissions, moderator dual-view, conflict detection |
| [database-schema.md](GUIDES/database-schema.md) | ⭐ Every Firestore collection and its fields |
| [PERMISSIONS_STORE.md](GUIDES/PERMISSIONS_STORE.md) | `usePermissionsStore()` API and usage examples |
| [authentication.md](GUIDES/authentication.md) | Google OAuth + Firebase Auth flow, redirect and `authDomain` caveats |
| [company-management.md](GUIDES/company-management.md) | Multi-company isolation pattern |

## DESIGN — how it looks and is assembled

| Doc | Contents |
|---|---|
| [COMPONENT_ARCHITECTURE.md](DESIGN/COMPONENT_ARCHITECTURE.md) | ⭐ 4-layer component system, auto-import conventions |
| [DESIGN_SYSTEM.md](DESIGN/DESIGN_SYSTEM.md) | CSS tokens, colors, spacing, theme |
| [user-flows.md](DESIGN/user-flows.md) | Journey maps per role |

### Wireframes (ASCII, page-level)

| Page | Wireframe |
|---|---|
| Sidebar | [sidebar-navigation.md](DESIGN/wireframes/sidebar-navigation.md) |
| Dashboard discover | [dashboard-discover-page.md](DESIGN/wireframes/dashboard-discover-page.md) |
| Dashboard view | [dashboard-view-page.md](DESIGN/wireframes/dashboard-view-page.md) |
| Explorer (admin + moderator) | [admin-explorer-page.md](DESIGN/wireframes/admin-explorer-page.md) |
| User management | [admin-user-management-page.md](DESIGN/wireframes/admin-user-management-page.md) |
| Company management | [admin-company-management-page.md](DESIGN/wireframes/admin-company-management-page.md) |
| Permission management | [admin-permission-management-page.md](DESIGN/wireframes/admin-permission-management-page.md) |
| Admin home | [admin-dashboard-home-page.md](DESIGN/wireframes/admin-dashboard-home-page.md) |
| Tag management + filter | [tag-management-page.md](DESIGN/wireframes/tag-management-page.md) |

## ARCHITECTURE — system shape

| Doc | Contents |
|---|---|
| [overview.md](ARCHITECTURE/overview.md) | High-level component map |
| [tech-stack.md](ARCHITECTURE/tech-stack.md) | Nuxt, Vue, Firebase, Pinia, Tailwind versions |
| [folder-structure.md](ARCHITECTURE/folder-structure.md) | Directory layout and conventions |
| [data-flow.md](ARCHITECTURE/data-flow.md) | Client ↔ Firestore ↔ Functions data flow |

## OPERATIONS — running it

| Doc | Contents |
|---|---|
| [Technical Design v2](OPERATIONS/technical-design-v2.md) | Shared Phase 12 design for Claude and Codex |
| [roadmap.md](OPERATIONS/roadmap.md) | ⭐ Phases, progress, what shipped in which PR |
| [effective-access-audit.md](OPERATIONS/effective-access-audit.md) | Read-only audit of who can open each dashboard, folder integrity, client vs server (P0-1 PR-0c) |
| [deployment.md](OPERATIONS/deployment.md) | Deploy procedures, CI/CD, rollback |
| [manual-test-plan.md](OPERATIONS/manual-test-plan.md) | Manual QA cases by role, and the BUG-0xx register |
| [invite-csv-template.md](OPERATIONS/invite-csv-template.md) | Inviting users from a CSV file — the columns, the Google Sheets template in use (its dropdowns and link), and how a company fills it |
| [looker-sharing-policy.md](OPERATIONS/looker-sharing-policy.md) | Sharing rules for embedded reports — Looker and Google Sheets — and why the 30 existing Looker reports cannot be fixed (BUG-032) |
| [versioning.md](OPERATIONS/versioning.md) | Version numbering policy |

### archive/ — finished plans, kept as history

Read these to learn *why* something is shaped the way it is. Do not copy code out of them:
the snippets predate the current types.

| Plan | Shipped as |
|---|---|
| [google-sheets-spike-plan.md](OPERATIONS/archive/google-sheets-spike-plan.md) | Spike: three ways to support Google Sheets, every number — iframe chosen 2026-09-06 |
| [google-sheets-embed-plan.md](OPERATIONS/archive/google-sheets-embed-plan.md) | Sheets embeds P1–P5 (#472–#475) |
| [google-sheets-menubar-spike.md](OPERATIONS/archive/google-sheets-menubar-spike.md) | Spike: Google's menu bar in the frame (M0–M9) and what prod showed after (P1–P6) — `full` default, CSP fix (#476–#478) |
| [looker-embed-security-plan.md](OPERATIONS/archive/looker-embed-security-plan.md) | Embed proxy + AES-256-GCM token (BUG-031) |
| [company-access-control-plan.md](OPERATIONS/archive/company-access-control-plan.md) | `server/utils/companyAccess.ts` |
| [edit-user-form-plan.md](OPERATIONS/archive/edit-user-form-plan.md) | Groups multi-select + moderator folder picker in `UserForm.vue` |
| [discover-tree-view-groupby-plan.md](OPERATIONS/archive/discover-tree-view-groupby-plan.md) | Discover tree view + group-by (Phase 5.8) |
| [discover-redesign-tasks.md](OPERATIONS/archive/discover-redesign-tasks.md) | Discover compact + multi-view redesign |
| [looker-studio-api-plan.md](OPERATIONS/archive/looker-studio-api-plan.md) | Looker Studio API integration |
| [user-invitations-plan.md](OPERATIONS/archive/user-invitations-plan.md) | Invitation system |
| [firestore-invitations-plan.md](OPERATIONS/archive/firestore-invitations-plan.md) | Invitations moved onto Firestore |
| [phase6-implementation-plan.md](OPERATIONS/archive/phase6-implementation-plan.md) | Phase 6 enhancement & polish |
| [production-readiness-plan.md](OPERATIONS/archive/production-readiness-plan.md) | Prod/dev boundary hardening |
| [pre-launch-checklist.md](OPERATIONS/archive/pre-launch-checklist.md) | Launch sign-off A–E (2026-07-18) — superseded by the manual test plan |
| [moderator-quick-share-dialog.md](OPERATIONS/archive/moderator-quick-share-dialog.md) | ⛔ Not shipped as designed — Quick Share was removed 2026-08-18 (BUG-017); sharing goes through the permissions page |
| [MOCK_DATA_STRUCTURE.md](OPERATIONS/archive/MOCK_DATA_STRUCTURE.md) | ⛔ Describes `useMockData.ts`, deleted in #372 — archived 2026-09-30. Current shapes: [database-schema.md](GUIDES/database-schema.md), `app/types/dashboard.ts`; mock data is `.data/*.json` |

## CONTRIBUTING — working on it

| Doc | Contents |
|---|---|
| [workflow.md](CONTRIBUTING/workflow.md) | Git Flow: branch from `develop`, PR, back-merge to `main` |
| [coding-standards.md](CONTRIBUTING/coding-standards.md) | Vue/TS style, error handling, avoiding `any` |
| [code-review.md](CONTRIBUTING/code-review.md) | PR review checklist |
| [prompt-playbook.md](CONTRIBUTING/prompt-playbook.md) | How to prompt an AI agent for this repo |
| [skills-playbook.md](CONTRIBUTING/skills-playbook.md) | The skills in `.claude/skills/` and when to reach for each |

## REFERENCE & TROUBLESHOOTING

| Doc | Contents |
|---|---|
| [environment-variables.md](REFERENCE/environment-variables.md) | Every env var and where it is set |
| [closed-accounts.md](REFERENCE/closed-accounts.md) | E4-T: what proves that closed accounts have no usable token before the normal rules return. Offline logic and test plan |
| [ci-offline-tests.md](REFERENCE/ci-offline-tests.md) | Why tests of a pull request have no network, exit codes, what to do when a test needs something |
| [firestore-rules-tests.md](REFERENCE/firestore-rules-tests.md) | `firestore.rules` on the emulator: principals, the R0 baseline matrix, known-risk codes, how CI runs it |
| [emergency-rules.md](REFERENCE/emergency-rules.md) | The two emergency rules files (ER-1, ER-2): requirements, what rules cannot do, tests. Not in use, never deployed by default |
| [rules-evidence.md](REFERENCE/rules-evidence.md) | `rules:evidence`: what proves that a rules deploy activated a release, its three input files, exit codes, limits |
| [rules-containment.md](REFERENCE/rules-containment.md) | `rules:containment`: what a deploy of ER-2 means for containment, full or partial: the papers, exit codes, stop codes, limits |
| [release-candidates.md](REFERENCE/release-candidates.md) | Rollback candidates RC-1 and RC-3: what each may change, and the offline check |
| [google-sheets-embeds.md](REFERENCE/google-sheets-embeds.md) | ⭐ Sheets embeds as measured: modes, what edits on which browser, CSP/sandbox values that must stay, console noise, how to test |
| [common-issues.md](TROUBLESHOOTING/common-issues.md) | Known issues and their fixes |
| [faq.md](TROUBLESHOOTING/faq.md) | Frequently asked questions |
| [functions-package.md](REFERENCE/functions-package.md) | Where the packages of the deployed function come from, how the uploaded files are compared with the build, refusal codes, how to change the `firebase-functions` version |

---

## By use case

| I want to… | Read |
|---|---|
| understand who can see what | [roles-and-permissions.md](GUIDES/roles-and-permissions.md), then [PERMISSIONS_STORE.md](GUIDES/PERMISSIONS_STORE.md) |
| work on tags | [database-schema.md § Tags](GUIDES/database-schema.md#7-tags-collection), [roles-and-permissions.md § Tag Permissions](GUIDES/roles-and-permissions.md#-tag-permissions), [tag-management-page.md](DESIGN/wireframes/tag-management-page.md) |
| add a page | [COMPONENT_ARCHITECTURE.md](DESIGN/COMPONENT_ARCHITECTURE.md) |
| change styling | [DESIGN_SYSTEM.md](DESIGN/DESIGN_SYSTEM.md) |
| understand the data model | [database-schema.md](GUIDES/database-schema.md) |
| ship a change | [workflow.md](CONTRIBUTING/workflow.md), then [deployment.md](OPERATIONS/deployment.md) |
| debug a Looker or Sheets embed | [looker-sharing-policy.md](OPERATIONS/looker-sharing-policy.md), [common-issues.md](TROUBLESHOOTING/common-issues.md) |

---

## Single source of truth

One authoritative document per topic. If two documents disagree, this column wins.

| Topic | Source |
|---|---|
| Roles & permissions | [roles-and-permissions.md](GUIDES/roles-and-permissions.md) |
| Data model | [database-schema.md](GUIDES/database-schema.md) |
| Component system | [COMPONENT_ARCHITECTURE.md](DESIGN/COMPONENT_ARCHITECTURE.md) |
| Styling | [DESIGN_SYSTEM.md](DESIGN/DESIGN_SYSTEM.md) |
| Progress & history | [roadmap.md](OPERATIONS/roadmap.md) |
| Deploy & operational rules | [CLAUDE.md](../CLAUDE.md), [deployment.md](OPERATIONS/deployment.md) |
