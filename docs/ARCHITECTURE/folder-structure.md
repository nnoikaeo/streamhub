# Folder Structure

Understanding how files are organized in StreamHub.

## Directory Tree

```text
streamhub/
│
├── 📁 app/                          # Nuxt application
│   │
│   ├── 📁 composables/              # Vue 3 composables (business logic)
│   │   ├── useAdminBreadcrumbs.ts   # Breadcrumb navigation for admin pages
│   │   ├── useAdminCompanies.ts     # Company CRUD
│   │   ├── useAdminCrudPage.ts      # Generic CRUD page state + toast integration
│   │   ├── useAdminDashboards.ts    # Dashboard CRUD
│   │   ├── useAdminFolders.ts       # Folder CRUD + tree building
│   │   ├── useAdminGroups.ts        # Group CRUD
│   │   ├── useAdminInvitations.ts   # Invitation management
│   │   ├── useAdminRegions.ts       # Region CRUD
│   │   ├── useAdminResource.ts      # Generic REST resource (base for all admin composables)
│   │   ├── useAdminTags.ts          # Tag CRUD (wraps useAdminResource + syncs tag store)
│   │   ├── useAdminUsers.ts         # User CRUD
│   │   ├── useAppToast.ts           # Centralized toast notifications (useState singleton)
│   │   ├── useAuth.ts               # Authentication (Firebase + Pinia)
│   │   ├── useCompanyAccess.ts      # Company-scoped access control
│   │   ├── useDashboardPage.ts      # Dashboard page state
│   │   ├── useDashboardService.ts   # Dashboard service interface + mock implementation
│   │   ├── useExplorer.ts           # Folder/dashboard explorer state
│   │   ├── useForm.ts               # Generic form state + validation
│   │   ├── useJSONMockService.ts    # JSON-based mock data service
│   │   ├── useModeratorDashboards.ts # Moderator dashboard management
│   │   ├── useModeratorFolders.ts   # Moderator folder management
│   │   ├── useRoleNavigation.ts     # Role-based sidebar menu config
│   │   └── useSidebarVisibility.ts  # Sidebar show/hide state
│   │
│   ├── 📁 components/               # Reusable Vue components
│   │   ├── ErrorDialog.vue          # Global error dialog
│   │   │
│   │   ├── 📁 admin/
│   │   │   ├── 📁 forms/            # Admin form components
│   │   │   │   ├── CompanyForm.vue
│   │   │   │   ├── DashboardForm.vue
│   │   │   │   ├── FolderForm.vue
│   │   │   │   ├── GroupForm.vue
│   │   │   │   ├── TagForm.vue
│   │   │   │   └── UserForm.vue
│   │   │   └── RegionForm.vue
│   │   │
│   │   ├── 📁 compositions/         # Composition patterns (multi-slot layouts)
│   │   │   ├── AdminPageContent.vue # Admin page header + filters + table slots
│   │   │   ├── DataTable.vue        # Generic sortable data table
│   │   │   ├── FormModal.vue        # Generic form modal wrapper
│   │   │   ├── ConfirmDialog.vue    # Confirmation dialog
│   │   │   └── PageLayout.vue       # Standard two-pane page layout
│   │   │
│   │   ├── 📁 dashboard/            # Dashboard-specific components
│   │   │   ├── QuickActions.vue     # Dashboard homepage quick action buttons
│   │   │   ├── RecentDashboards.vue # Recently viewed dashboards list
│   │   │   └── StatCard.vue         # Stats card for admin/moderator overview
│   │   │
│   │   ├── 📁 features/             # Feature components
│   │   │   ├── DashboardCard.vue    # Dashboard card with preview thumbnail + hover overlay
│   │   │   ├── DashboardGrid.vue    # Responsive dashboard grid
│   │   │   ├── DashboardPreview.vue # Quick view modal with live Looker iframe
│   │   │   ├── DashboardViewHeader.vue # Top nav for dashboard view (breadcrumb + actions)
│   │   │   ├── FolderTree.vue       # Recursive folder tree component
│   │   │   ├── LookerUrlInput.vue   # Looker Studio URL input + validation + live preview
│   │   │   ├── PermissionEditor.vue # 3-layer permission editor UI
│   │   │   ├── QuickShareDialog.vue # Quick share modal
│   │   │   ├── TagBadge.vue         # Tag chip display
│   │   │   ├── TagFilter.vue        # Tag filter bar
│   │   │   └── TagSelector.vue      # Multi-tag selector input
│   │   │
│   │   ├── 📁 layouts/              # Layout components
│   │   │   └── UnifiedSidebar.vue   # Role-based sidebar (uses useRoleNavigation)
│   │   │
│   │   └── 📁 ui/                   # Design system (global, no prefix)
│   │       └── AppToast.vue         # Global toast notifications (Teleport + TransitionGroup)
│   │
│   ├── 📁 layouts/
│   │   ├── auth.vue                 # Auth page layout (centered card)
│   │   └── default.vue              # Main app layout (sidebar + content)
│   │
│   ├── 📁 middleware/
│   │   ├── admin.ts                 # Admin-only route guard
│   │   └── auth.ts                  # Auth route protection
│   │
│   ├── 📁 pages/
│   │   ├── index.vue                # Redirect to dashboard/discover
│   │   ├── login.vue                # Google OAuth login
│   │   │
│   │   ├── 📁 admin/
│   │   │   ├── index.vue            # Admin redirect
│   │   │   ├── overview.vue         # Admin dashboard overview
│   │   │   ├── permissions.vue      # Permission editor (3-layer)
│   │   │   ├── 📁 companies/
│   │   │   ├── 📁 dashboards/
│   │   │   ├── 📁 folders/
│   │   │   ├── 📁 groups/           # Group CRUD + sortOrder reordering
│   │   │   ├── 📁 invitations/
│   │   │   ├── 📁 regions/          # Region CRUD + sortOrder reordering
│   │   │   ├── 📁 tags/             # Tag CRUD + sortOrder reordering
│   │   │   └── 📁 users/
│   │   │
│   │   ├── 📁 dashboard/
│   │   │   ├── index.vue            # Dashboard home
│   │   │   ├── discover.vue         # Browse all dashboards
│   │   │   └── 📁 view/
│   │   │       └── [id].vue         # Single dashboard view (dynamic route, Looker embed)
│   │   │
│   │   ├── 📁 manage/
│   │   │   ├── permissions.vue      # Moderator permission editor
│   │   │   └── 📁 explorer/         # Moderator folder explorer
│   │   │
│   │   └── 📁 invite/
│   │       └── accept.vue           # Invitation acceptance page
│   │
│   ├── 📁 plugins/
│   │   └── firebase.ts              # Firebase initialization
│   │
│   ├── 📁 stores/
│   │   ├── auth.ts                  # Auth state + user session (Pinia)
│   │   ├── dashboard.ts             # Dashboard state management
│   │   ├── permissions.ts           # Role-based permissions (canManageTags, etc.)
│   │   └── tags.ts                  # Tag CRUD + caching
│   │
│   ├── 📁 types/
│   │   ├── admin.ts                 # Region, Company, AdminGroup types
│   │   ├── dashboard.ts             # User, Folder, Dashboard, Permission types
│   │   ├── invitation.ts            # Invitation types
│   │   └── tag.ts                   # Tag interface
│   │
│   ├── 📁 utils/
│   │   ├── errorMessages.ts         # Centralized error message strings
│   │   ├── firebase.ts              # Firebase config + initialization
│   │   ├── folderStatus.ts          # Folder isActive → active / inactive / invalid, for display and filtering
│   │   ├── formValidators.ts        # Form validation helpers
│   │   ├── hardDelete.ts            # Collections where hard delete is closed + the notices shown
│   │   └── lookerUrl.ts             # Looker Studio URL validation + embed URL conversion
│   │
│   └── app.vue                      # Root component (mounts AppToast globally)
│
├── 📁 archive/                      # Retired code + one-off scripts — not built, imported or linted (see archive/README.md)
├── 📁 assets/
│   ├── 📁 css/
│   │   ├── main.css                 # Global styles
│   │   └── theme.css                # CSS variable definitions (design tokens)
│   └── 📁 images/
│
├── 📁 .data/                        # Mock JSON data (runtime, gitignored in prod)
│   ├── audit-log.json
│   ├── companies.json
│   ├── dashboards.json
│   ├── folders.json
│   ├── groups.json
│   ├── invitations.json
│   ├── regions.json
│   ├── tags.json
│   └── users.json
│
├── 📁 server/
│   └── 📁 api/
│       ├── health.get.ts            # Service checks (active admin)
│       ├── livez.get.ts             # Liveness, no sign-in
│       └── 📁 mock/                 # Nitro mock API handlers
│           ├── companies/
│           ├── dashboards/
│           ├── folders/
│           ├── groups/
│           ├── invitations/
│           ├── regions/
│           ├── tags/
│           └── users/
│   └── 📁 utils/                    # Server-only helpers (auto-imported by Nitro)
│       ├── apiResponse.ts           # sendUnauthorized / sendForbidden envelopes
│       ├── auditLog.ts              # Audit entry write + normalise
│       ├── companyAccess.ts         # validateCompanyAccess (caller lookup + company match)
│       ├── embedAccess.ts           # May this account open this report now, and at which URL
│       ├── firebaseAdmin.ts         # Admin SDK init + token verification
│       ├── firestoreAdmin.ts        # Firestore Admin read/write helpers
│       └── jsonDatabase.ts          # .data/*.json CRUD (exports the JsonRecord constraint)
│
├── 📁 shared/                       # Code auto-imported by BOTH app/ and server/
│   ├── 📁 types/
│   │   └── audit.ts                 # AuditEntry + /api/audit response shapes
│   └── 📁 utils/
│       ├── dashboardAccess.ts       # checkDashboardAccess + typed decisions (view/source/manage/permissions/delete)
│       └── errors.ts                # getErrorStatus / getErrorMessage / getErrorCode / toError
│
├── 📁 rules/emergency/              # ER-1, ER-2: emergency Firestore rules, never deployed by default (REFERENCE/emergency-rules.md)
│
├── 📁 tests/                        # Vitest suite (see tests/tsconfig.json)
│   ├── 📁 composables/
│   ├── 📁 config/                   # nuxt.config / routeRules / build-output guards
│   ├── 📁 rules/                    # Firestore rules on the emulator (npm run test:rules)
│   ├── 📁 scripts/
│   ├── 📁 server/
│   ├── 📁 utils/
│   ├── setup.ts                     # Nitro + shared/utils globals for handler tests
│   └── tsconfig.json                # The only project that typechecks tests/
│
├── 📁 docs/                         # 📖 Documentation
│   ├── README.md                    # Documentation index
│   ├── ARCHITECTURE/
│   ├── CONTRIBUTING/
│   ├── DESIGN/
│   ├── GETTING-STARTED/
│   ├── GUIDES/
│   ├── OPERATIONS/
│   ├── REFERENCE/
│   └── TROUBLESHOOTING/
│
├── 📁 public/
│   └── robots.txt
│
├── 📄 nuxt.config.ts                # Nuxt configuration
├── 📄 tsconfig.json                 # Root config — "files": [], references only
└── 📄 package.json                  # Dependencies + scripts
```

---

## Directory Purposes

### `/app` - Nuxt Application

| Folder | Purpose |
|--------|---------|
| `composables/` | Vue 3 Composition functions (logic reuse) |
| `components/` | Reusable Vue components |
| `layouts/` | Page wrapper layouts |
| `middleware/` | Route guards & protection |
| `pages/` | Application pages (auto-routing) |
| `plugins/` | Initialize plugins (Firebase, etc.) |
| `stores/` | Pinia state management |
| `utils/` | Helper functions, constants |

### `/shared` - Shared Between Layers

Nuxt 4 auto-imports `shared/utils/*` and `shared/types/*` into **both** `app/` and `server/`, so anything used by both layers belongs here rather than being duplicated or reached across with a relative import.

| File | Purpose |
|------|---------|
| `utils/errors.ts` | Narrowing helpers for caught values — `getErrorStatus`, `getErrorMessage`, `getErrorDataMessage`, `getErrorCode`, `toError` |
| `utils/dates.ts` | `toDate`, `isExpired` — read a stored date in any of its three shapes (`Date`, ISO string, Firestore `Timestamp`). Used by every `restrictions.expiry` check. `endOfDayLocal` turns a `<input type="date">` value into the end of that day in the viewer's timezone |
| `types/audit.ts` | `AuditAction`, `AuditLevel`, `AuditEntry`, `AuditSummary` and the two `/api/audit` response shapes |

⚠️ Anything added under `shared/utils/` — that is, anything with a **runtime value** — must also be registered as a global in `tests/setup.ts`. Plain Vitest does not run Nuxt's auto-import, so server-handler tests fail with `... is not defined` otherwise. Type-only files under `shared/types/` need no such registration; import them explicitly from `#shared/types/…` inside SFCs, where type auto-import does not always resolve.

### `/tests` - Vitest Suite

| Folder | Covers |
|--------|--------|
| `composables/` | `app/composables/**` |
| `config/` | Nuxt/runtime config expectations |
| `scripts/` | `scripts/**` |
| `server/` | Nitro handlers and `server/utils/**` |
| `utils/` | `app/utils/**` and `shared/utils/**` |

⚠️ `tests/` is **not** covered by any generated `.nuxt/tsconfig.*` project — Nuxt only looks at `tests/nuxt/**`. `tests/tsconfig.json` exists so the directory is typechecked at all; run it with `npx vue-tsc --noEmit -p tests/tsconfig.json`.

### `/assets` - Static Assets

- Global CSS
- Images
- Icons
- Fonts

### `/docs` - Documentation

See [Documentation Structure](../README.md) for details.

### `/public` - Static Files

Served as-is, no processing:

- `favicon.ico`
- `robots.txt`
- `sitemap.xml` (future)

---

## Key Files Explained

### `app.vue`

- Root Vue component
- Wraps all pages
- Initialize app-level logic

### `nuxt.config.ts`

- Nuxt configuration
- Module imports
- Build settings
- Runtime config

### `package.json`

- Dependencies list
- Script commands
- Project metadata

### `.env`

- Secret credentials (⚠️ gitignored)
- Never commit this file!

### `.env.example`

- Template for `.env`
- Shows required variables
- **Commit this file!**

### `.gitignore`

- Files not tracked by Git
- Dependencies, builds, secrets

### `tsconfig.json`

- TypeScript compiler options
- Path aliases (`~` = root)

---

## Auto-Generated Folders (Gitignored)

### `.nuxt/`

- Dev build artifacts
- Auto-generated types
- Re-created on `npm run dev`

### `.output/`

- Production build
- Created by `npm run build`
- Deployed to Firebase Hosting

### `node_modules/`

- Installed dependencies
- Large (1000+ files)
- Always gitignored

---

## Naming Conventions

### Files

- **Components:** PascalCase (e.g., `DataTable.vue`)
- **Pages:** kebab-case for multi-word (e.g., `accept.vue`, `discover.vue`)
- **Composables:** camelCase with `use` prefix (e.g., `useAdminGroups.ts`)
- **Stores:** camelCase, named by domain (e.g., `auth.ts`, `permissions.ts`)
- **Utilities:** camelCase (e.g., `errorMessages.ts`)

### Folders

- **Parent:** PascalCase (e.g., `GETTING-STARTED/`)
- **Nested:** kebab-case (e.g., `user-management/`)

---

## File Relationships

```text
pages/login.vue
    ↓
uses middleware auth.ts
uses composable useAuth.ts
    ↓
uses store auth.ts
    ↓
uses plugin firebase.ts
    ↓
uses util firebase.ts (config)
```

---

## Adding New Features

Example: Adding "Users" page

```bash
# 1. Create page
touch app/pages/dashboard/users.vue

# 2. Create composable (if needed)
touch app/composables/useUsers.ts

# 3. Add store (if needed)
touch app/stores/users.ts

# 4. Create component (if needed)
mkdir -p app/components/Users
touch app/components/Users/UserCard.vue

# 5. Add guide
touch docs/GUIDES/users-feature.md
```

---

## Best Practices

✅ **DO:**

- Keep components focused & small
- Use composables for logic reuse
- Store in Pinia for global state
- Document new files

❌ **DON'T:**

- Put logic in components
- Create deeply nested folders
- Use app.vue for page content
- Ignore TypeScript errors

---

## See Also

- [Architecture Overview](overview.md)
- [Tech Stack Details](tech-stack.md)
- [Contributing Guide](../CONTRIBUTING/workflow.md)
