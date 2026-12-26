# Component Architecture & Layout System

> **Purpose:** Component hierarchy, architecture strategy, and layout patterns for StreamHub
> **Strategy:** Strategy 4 (Hybrid Approach) — Pinia stores + composables + permission-based UI
> **Current Implementation:** `app/components/` directory with 4-layer architecture
> **Note:** Includes Strategy 4 (Hybrid Approach) content, merged into this single document

---

## 🎯 Core Principles

StreamHub uses a **4-layer component architecture**:

1. **Layout Components** (Foundation) - Page structure, headers, sidebars
2. **Composition Components** (Reusable Sections) - Combine layouts with features
3. **Feature Components** (Page-Specific) - Dashboard cards, folder sidebar, grids
4. **UI Components** (Building Blocks) - Buttons, cards, modals, forms

**Benefits:**

- ✅ Reusable across pages
- ✅ Single responsibility (each layer has clear purpose)
- ✅ Easy to test and maintain
- ✅ Consistent structure across app

---

## 🏗️ Component Hierarchy

```text
StreamHub Application
│
├── Layout Components (Foundation)
│   ├── AppLayout
│   ├── AdminLayout
│   └── AuthLayout (future)
│
├── Composition Components (Reusable Sections)
│   ├── TwoPaneLayout
│   ├── DiscoverPageLayout
│   └── AdminPanelLayout
│
├── Feature Components (Page-Specific)
│   ├── DashboardViewHeader
│   ├── DashboardGrid
│   ├── TagBadge              (NEW - display tag on dashboard cards)
│   ├── TagFilter             (NEW - tag chip filter on View All page)
│   ├── TagSelector           (NEW - add/remove tags on dashboard edit)
│   └── TagManager            (NEW - admin CRUD page for tags)
│
└── UI Components (Building Blocks)
    ├── Buttons, Cards, Modals
    ├── Forms, Inputs, Selects
    └── Alerts, Badges, Spinners
```

---

## 📐 Layer 1: Layout Components (Foundation)

### AppLayout

**File:** `app/components/layouts/AppLayout.vue`

**Purpose:** Standard application layout with fixed header/footer

**Props:**

- `showSidebar?: boolean` - Optional sidebar support

**Structure:**

```text
┌─────────────────────────┐
│  offline banner         │ Only when navigator.onLine is false
├─────────────────────────┤
│    <AppHeader>          │ Fixed · carries the ☰ toggle ≤768px
├─────────────────────────┤
│  <slot> Page Content    │ Scrollable
├─────────────────────────┤
│    <AppFooter>          │ Fixed
└─────────────────────────┘
```

**Also owns:**

- **Mobile drawer state** — below 768px the sidebar leaves the flow; `AppHeader` emits `toggle-sidebar`, an overlay `<div>` closes it on tap, and a click on any `<a>` inside closes it too (a link to the page you are already on triggers no navigation, so a route watcher alone left it stuck open — BUG-025)
- **Offline banner** — `useOnlineStatus()` drives a strip saying saves will hang while offline and that nothing is lost, because the Firestore SDK queues writes with no timeout (BUG-026)

**Usage:** All main application pages

---

### TwoPaneLayout

**File:** `app/components/compositions/TwoPaneLayout.vue`

**Purpose:** Generic two-pane composition (sidebar + main content)

**Props:**

- `sidebarWidth?: number` (default: 280)
- `showSidebar?: boolean` (default: true)
- `sidebarBg?: string` (default: #f9fafb)
- `mainBg?: string` (default: #ffffff)

**Slots:**

- `#sidebar` - Sidebar content
- `default` - Main content area

**Structure:**

```text
┌──────────┬──────────────────┐
│          │                  │
│ Sidebar  │  Main Content    │
│ (Fixed)  │  (Scrollable)    │
│          │                  │
└──────────┴──────────────────┘
```

---

### DiscoverPageLayout

**File:** `app/components/compositions/DiscoverPageLayout.vue`

**Purpose:** Specialized composition for Dashboard Discover page

**Structure:** Combines AppLayout + TwoPaneLayout

**Usage:** See [dashboard-discover-page.md](wireframes/dashboard-discover-page.md)

---

### AdminLayout

**File:** `app/components/layouts/AdminLayout.vue`

**Purpose:** Admin panel layout with dark header and sidebar navigation

**Features:**

- Fixed dark header (#1f2937)
- Left sidebar navigation
- Right content area
- Desktop-only (Phase 1)

---

### AuthLayout (To Be Created)

**File:** none — an unused draft was moved to [archive/code/](../../archive/README.md) on 2026-10-02; `/login` uses its own page layout

**Purpose:** Simple centered layout for authentication pages (login, register)

**Structure:** Centered form container with minimal navigation

---

## 🎨 Layer 2: Composition Components

Combine layout components with feature components for specific pages.

### AdminPanelLayout

**File:** `app/components/compositions/AdminPanelLayout.vue`

**Purpose:** Admin pages combining AdminLayout + TwoPaneLayout

**Usage Example:**

```vue
<CompositionAdminPanelLayout>
  <template #sidebar>
    <!-- Admin navigation -->
  </template>
  <!-- Admin content -->
</CompositionAdminPanelLayout>
```

---

## 🔧 Layer 3: Feature Components

Page-specific components for dashboard functionality.

### DashboardViewHeader

**File:** `app/components/features/DashboardViewHeader.vue`

**Purpose:** Header for dashboard view page with breadcrumb and actions

**Props:**

- `breadcrumbItems: BreadcrumbItem[]`
- `dashboardTitle: string`
- `creatorName: string`
- `updatedTime: Date`

---

### FolderSidebar (archived)

**File:** moved to [archive/code/](../../archive/README.md) on 2026-10-02 with `FolderAccordion`, its only caller — kept here for the design notes

**Purpose:** Hierarchical folder navigation with accordion behavior

**Props:**

- `folders: Folder[]` - Folder tree data
- `selectedFolderId: string`
- `allowSearch: boolean`

**Features:**

- Smart collapse for 4-5 level deep hierarchies
- Search box to find folders
- Accordion expand/collapse behavior

> ⚠️ **ไม่ได้ถูก render ที่ไหนเลยตอนนี้** — มีแต่ `FolderAccordion` ที่เรียก และ `FolderAccordion` ก็ไม่มีหน้าไหนเรียกอีกที · sidebar จริงที่ผู้ใช้เห็นคือ `UnifiedSidebar` → `AdminAccordion` · prop `allowCreate` + event `create-folder` ถูกลบทิ้งพร้อม stub สร้างโฟลเดอร์ (2026-08-19, PR #395)

**See:** [dashboard-discover-page.md - Smart Collapse logic](wireframes/dashboard-discover-page.md)

---

### DashboardGrid

**File:** `app/components/features/DashboardGrid.vue`

**Purpose:** Responsive grid display of dashboard cards

**Props:**

- `dashboards: Dashboard[]`
- `loading: boolean`
- `emptyMessage: string`

**Features:**

- Infinite scroll pagination
- Responsive grid (2-3 columns on desktop)
- Dashboard card with actions

---

### QuickShareDialog — ลบแล้ว (2026-08-18)

Quick Share ถูกถอดออกทั้งชุด การให้สิทธิ์ทุกกรณีผ่านหน้าจัดการสิทธิ์ (`/admin/permissions`, `/manage/permissions`) ที่เข้าจาก Explorer ปุ่ม 🔑 เท่านั้น หัวข้อนี้เก็บไว้เป็นประวัติ เนื้อหาด้านล่างอธิบายของที่ไม่มีแล้ว

**File:** ~~`app/components/features/QuickShareDialog.vue`~~ (ลบแล้ว)

**Purpose:** Modal dialog for moderators to share dashboards

**Props:**

- `dashboardId: string`
- `availableUsers: User[]`

**Features:**

- User search and multi-select
- Expiry date options
- Layer 1 Direct Access only

**See:** [moderator-quick-share-dialog.md](../OPERATIONS/archive/moderator-quick-share-dialog.md) (archived)

---

### DashboardTypeIcon

**File:** `app/components/features/DashboardTypeIcon.vue`

**Purpose:** Draw the glyph for a dashboard's embed type, so a Google Sheet and a Looker report are distinguishable in a list

**Props:**

- `type?: DashboardType` - `'looker'` (four-panel report grid) or `'sheet'` (table with a header row); defaults to `looker`, which is what every dashboard predating Sheets support is
- `variant?: 'solid' | 'outline'` - default `solid`

**Why a component and not an inline `<svg>`:** the mapping from type to glyph must be identical everywhere. A sheet that looks like a Looker report in one list but not another is worse than all of them showing the same icon, which is exactly what happened before this existed — the workaround was writing the type into the dashboard's own name.

**Why `variant`:** the surrounding icons differ. The explorer lists sit beside a solid folder glyph; `DashboardCard` draws outline icons. Neither has to adopt the other's style to share the mapping.

**Shape changes as well as colour** (blue/grey for Looker, Google Sheets green for a sheet) — green alone is not readable for someone who cannot separate it from blue.

**Used by:** `ExplorerContentsPanel` (admin explorer rows), `ExplorerPage` (search-results dropdown), `DashboardCard` (`variant="outline"`), and `DashboardListItem`, which covers both the flat and grouped list views on Discover. On Discover's list view the swatch is a gradient derived from the dashboard's name and says nothing about the type, so the glyph is drawn on the swatch in white — readable on every colour the name hash can produce.

---

### TagBadge

**File:** `app/components/features/TagBadge.vue`

**Purpose:** Display a tag chip on dashboard cards and detail pages

**Props:**

- `tag: Tag` - Tag data (name, color)
- `size?: 'sm' | 'md'` - Badge size (default: sm)
- `removable?: boolean` - Show ✕ remove button (for TagSelector)

**Features:**

- Color-coded chip with tag color at 15% opacity background
- Max 3 tags displayed + "+N more" overflow with tooltip

**Used by:** dashboard cards, dashboard detail, `TagSelector`, `TagForm` preview, the `แท็ก` column of `/admin/tags` (via the `#cell-name` slot of `DataTable` — see below), and the Explorer list rows (second line under the dashboard name — see `ExplorerContentsPanel`). Admin sees the real badge while picking a color, so the table cannot drift from what users see.

**Switched-off tags:** a tag with `isActive: false` renders dimmed (opacity 0.55) with a dashed outline and a `<name> — ปิดใช้งาน` tooltip, so the state is not carried by colour alone. The check is `=== false`, so ad-hoc tag objects that omit the field still render as active.

---

### TagFilter

**File:** `app/components/features/TagFilter.vue`

**Purpose:** Tag chip multi-select filter on Dashboard "View All" page

**Props:**

- `tags: Tag[]` - All available tags
- `selectedTags: string[]` - Currently selected tag IDs
- `loading?: boolean`

**Events:**

- `@update:selectedTags` - Emitted when tag selection changes

**Features:**

- Horizontal chip bar with toggle selection (outline/filled states)
- AND logic: selecting multiple tags filters for dashboards with ALL selected tags
- Click active tag to deselect

**See:** [tag-management-page.md > Tag Filter](wireframes/tag-management-page.md#1-tag-filter-all-roles--view-all-page)

---

### TagSelector

**File:** `app/components/features/TagSelector.vue`

**Purpose:** Add/remove tags when editing a dashboard (Moderator Manager + Admin)

**Props:**

- `dashboardId: string`
- `currentTags: string[]` - Currently assigned tag IDs
- `availableTags: Tag[]` - All tags to choose from

**Events:**

- `@update:tags` - Emitted when tags are added/removed

**Features:**

- Dropdown with search and checkbox selection
- Current tags shown as removable chips
- Moderator: select from existing tags only
- Admin: inline "Create new tag" option

**See:** [tag-management-page.md > Tag Assignment](wireframes/tag-management-page.md#2-tag-assignment-moderator-manager-mode--admin)

---

### TagManager

**File:** `app/components/features/TagManager.vue`

**Purpose:** Admin-only full CRUD management for tags

**Props:** None (uses useTagStore internally)

**Features:**

- Table view of all tags with name, color, dashboard count, status
- Create/Edit dialog with name, slug, color picker, description
- Delete confirmation with impact warning (shows affected dashboards)
- Search/filter tags

**See:** [tag-management-page.md > Tag Management](wireframes/tag-management-page.md#3-tag-management-page-admin-only)

---

## 🎛️ Layer 4: UI Components (Building Blocks)

Basic reusable components (buttons, cards, forms, etc.).

**Theme Classes Available:**

- `.theme-btn` / `.theme-btn--primary` / `.theme-btn--secondary`
- `.theme-card` / `.theme-card--primary`
- `.theme-modal` / `.theme-modal__header` / `.theme-modal__body`
- `.theme-form-group` / `.theme-form-label` / `.theme-form-input`
- `.theme-alert` / `.theme-badge` / `.theme-spinner`

**See:** [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) for complete reference

---

### SegmentedControl

**File:** `app/components/ui/SegmentedControl.vue` (global, no prefix)

**Purpose:** Pick exactly one of a few options — one joined strip, chosen option filled, its hint shown once under the strip

**Props:** `modelValue: T`, `options: { value: T, label: string, hint?: string }[]`, `ariaLabel: string` (generic `T extends string`) · **Events:** `update:modelValue`

**Used by:** `DashboardForm` (Looker / Sheets), `SheetUrlInput` (Full / Interactive / View). Registered in the global button rule as `segmented-control__*`; reuse it rather than writing another row of toggle buttons.

**See:** [DESIGN_SYSTEM.md > SegmentedControl](DESIGN_SYSTEM.md#-segmentedcontrol--pick-one-of-a-few)

---

### DataTable

**File:** `app/components/admin/DataTable.vue`

**Purpose:** Shared table for every `/admin/*` list page — sorting, pagination, row actions, status toggle

**Props:** `columns: Column[]`, `data: T[]`, `loading?`, `emptyMessage?`, `actions?: Action<T>[]`, `selectable?`, `hoverable?`, `striped?`

**Events:** `@select`, `@rowClick`, `@toggleActive`

**Custom cells — `#cell-<key>` slot:**

```vue
<DataTable :columns="columns" :data="filteredTags" :actions="actions">
  <template #cell-name="{ item }">
    <TagBadge :tag="item" size="md" />
  </template>
</DataTable>
```

- Slot props: `item` (whole row), `value` (that column's raw value), `index` (0-based position in the filtered list, page offset included)
- The default text rendering is the slot's **fallback content**, so pages that pass no slot are unaffected
- Prefer this over adding another `isXxxColumn` flag — it keeps `DataTable` from importing feature components. The three remaining flags (`isNameColumn`, `isStatusColumn`, `isRoleColumn`) predate the slot and stay as-is; `isGroupsColumn` moved to `#cell-groups` in `/admin/users` to show group names instead of ids.

**See:** [coding-standards.md > Custom Cells in DataTable](../CONTRIBUTING/coding-standards.md#custom-cells-in-datatable)

---

### ExplorerContentsPanel

**File:** `app/components/admin/ExplorerContentsPanel.vue`

**Purpose:** Right panel of the Explorer page — subfolders first, then dashboards (Windows Explorer convention)

**Props:** `subfolders`, `dashboards`, `isAdmin`, `loading`, `currentFolderId`, `allUsers?`, `availableTags?`, `showModeratorColumn?`, `dashboardCounts?`

**Layout:** CSS grid, not a table. The templates live in CSS (`.contents-table--moderators` adds the moderator column), and **every row must declare the same number of cells** — that is why folder rows carry an empty `<span>` where the moderator column sits. The name column is `minmax(12rem, 1fr)`: a bare `1fr` next to 520px of fixed columns resolved to 0 on an iPad and every name vanished (BUG-037). Below 720px of panel width a container query hides the type column — the row icon already says folder, report or sheet.

**No delete button:** hard delete is closed, so the panel shows [HardDeleteNotice.vue](../../app/components/admin/HardDeleteNotice.vue) under the toolbar instead (also used on `/admin/users`, `/admin/dashboards` and `/admin/folders`; texts in `app/utils/hardDelete.ts`).

**Dashboard tags:** rendered as a second line under the name (`TagBadge` size sm), so no column is added and folder rows are untouched. `getDashboardTags()` resolves the ids stored on the dashboard and drops two kinds of bad data: ids whose tag was deleted (orphan refs, the kind `npm run audit:orphans` reports) and tags with `isActive: false`. Both still appear in the edit modal, so nothing is silently unassigned.

**See:** [tag-management-page.md > In the Explorer list](wireframes/tag-management-page.md#in-the-explorer-list-adminexplorer-manageexplorer)

---

## 🔐 State Management (Strategy 4)

**Pinia Stores:**

- `useDashboardStore` - Dashboard data and operations
- `usePermissionsStore` - Permission checks and role-based access (includes `canManageTags`, `canAssignTags`)
- `useFolderStore` - Folder hierarchy and navigation
- `useTagStore` - **(NEW)** Tag CRUD operations, caching, and dashboard-tag relationships

**Composables:**

- `useDashboardPage()` - Encapsulates dashboard page logic
- `useTags()` - **(NEW)** Tag CRUD logic, tag filtering, tag assignment to dashboards
- `useRoleNavigation()` - **(NEW)** Role-based sidebar menu generation (see [Sidebar Navigation](wireframes/sidebar-navigation.md))
- Permission-aware data loading (built into stores)

**Benefits:**

- State shared across app
- Permissions integrated at data level
- Tag filtering integrated with dashboard queries
- Role-based navigation generated from user role
- Easy to extend and test

---

## 📱 Responsive Design

**Desktop (>1024px):**

- Two-pane layout with full sidebar
- 2-3 column grid
- All navigation visible

**Tablet (768-1024px):**

- Collapsible sidebar
- 2 column grid
- Touch-friendly spacing

**Mobile (<768px):**

- Hamburger menu
- 1 column list
- Full-width content

**Details:** See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)

---

## 📋 Component File Structure

```text
app/components/
├── layouts/
│  ├── AppLayout.vue              # Standard layout
│  ├── AdminLayout.vue            # Admin panel layout
│  └── UnifiedSidebar.vue         # Role-based sidebar (uses useRoleNavigation)
│
├── ui/                           # Design system (reusable)
│  ├── AppToast.vue               # Global toast notifications (Teleport + TransitionGroup)
│  ├── Button.vue
│  ├── Card.vue
│  ├── Modal.vue
│  ├── Input.vue
│  ├── Select.vue
│  ├── Breadcrumb.vue
│  ├── SegmentedControl.vue       # Pick-one strip (dashboard type, sheet mode)
│  └── Badge.vue
│
├── compositions/                 # Composition patterns
│  ├── TwoPaneLayout.vue
│  ├── DiscoverPageLayout.vue
│  └── AdminPanelLayout.vue
│
└── features/                     # Domain-specific
   ├── DashboardCard.vue
   ├── DashboardGrid.vue
   ├── FolderTree.vue
   ├── PermissionEditor.vue       # 3-column grant editor + restrictions; badges who
   │                               # already has access and why
   ├── AuditLog.vue
   ├── TagBadge.vue               # (NEW) Tag display chip
   ├── TagFilter.vue              # (NEW) Tag filter bar for View All page
   ├── TagSelector.vue            # (NEW) Tag add/remove in dashboard edit
   └── TagManager.vue             # (NEW) Admin tag CRUD page

app/utils/                        # Pure logic, testable without the ~ alias — see
├── effectiveAccess.ts            # who reaches an item and why — picker badges, the
│                                 # "ผลลัพธ์รวม" bar and the save-time check for
│                                 # stranded restrictions all read this
├── expiryWrite.ts                # every expiry write normalised to a Timestamp
└── groupSync.ts

app/composables/
├── ... existing ...
├── useAppToast.ts                # (NEW) Centralized toast — useState singleton, auto-dismiss 3.5s
├── useTags.ts                    # (NEW) Tag CRUD + filtering logic
└── useRoleNavigation.ts          # (NEW) Role-based sidebar menu config

app/stores/
├── ... existing ...
└── tags.ts                       # (NEW) Tag store (Pinia)

app/types/
├── dashboard.ts                  # Updated: Dashboard.tags: string[]
├── admin.ts
└── tag.ts                        # (NEW) Tag interface
```

---

## 🏷️ Auto-Import Conventions

Nuxt auto-imports components based on their folder — each layer uses a specific prefix:

| Layer | Folder | Prefix | Example |
|-------|--------|--------|---------|
| Layout | `components/layouts/` | `Layout` | `<LayoutAppLayout>` |
| Composition | `components/compositions/` | `Composition` | `<CompositionTwoPaneLayout>` |
| Feature | `components/features/` | `Feature` | `<FeatureDashboardCard>` |
| UI | `components/ui/` | *(none)* | `<Button>`, `<Card>` |

### nuxt.config.ts Registration

```typescript
components: [
  { path: '~/components/layouts', prefix: 'Layout', global: false },
  { path: '~/components/compositions', prefix: 'Composition', global: false },
  { path: '~/components/ui', prefix: '', global: true },
  { path: '~/components/features', prefix: 'Feature', global: false }
]
```

### Common Mistakes

**❌ Missing prefix** — Feature/Layout/Composition components require their prefix:

```vue
<!-- ❌ WRONG -->
<DashboardCard />

<!-- ✅ CORRECT -->
<FeatureDashboardCard />
```

**❌ Manual imports conflict with auto-import:**

```vue
<!-- ❌ WRONG -->
<script setup>
import DashboardCard from '~/components/features/DashboardCard.vue'
</script>
<template>
  <DashboardCard />  <!-- won't match FeatureDashboardCard -->
</template>

<!-- ✅ CORRECT — no import needed -->
<template>
  <FeatureDashboardCard />
</template>
```

### Debugging Auto-Import

1. **Verify the generated name:**

   ```bash
   cat .nuxt/components.d.ts | grep YourComponent
   ```

2. **Clear cache after changing nuxt.config.ts:**

   ```bash
   rm -rf .nuxt node_modules/.vite && npm run dev
   ```

3. **Browser console** — look for `[Vue warn]: Failed to resolve component: X`

### Component Lifecycle Order

Always follow this order inside `<script setup>`:
git

```vue
<script setup lang="ts">
// 1. Props & emits
const props = defineProps<{ title: string }>()
const emit = defineEmits<{ action: [] }>()

// 2. State
const isOpen = ref(false)

// 3. Computed
const displayTitle = computed(() => props.title.toUpperCase())

// 4. Watchers
watch(() => props.loading, (val) => { if (!val) isOpen.value = false })

// 5. Methods
const handleAction = () => emit('action')

// 6. Lifecycle
onMounted(() => { /* setup */ })
</script>
```

---

## 🔗 Related Documents

| Document | Purpose | Link |
|----------|---------|------|
| **Dashboard Discover Page** | Two-pane layout with folder sidebar | [dashboard-discover-page.md](wireframes/dashboard-discover-page.md) |
| **Dashboard View Page** | Two-pane layout with dashboard info | [dashboard-view-page.md](wireframes/dashboard-view-page.md) |
| **Sidebar Navigation** | Role-based sidebar wireframe | [sidebar-navigation.md](wireframes/sidebar-navigation.md) |
| **Tag Management Page** | Tag CRUD + filter + assignment UI | [tag-management-page.md](wireframes/tag-management-page.md) |
| **Admin Permissions** | Admin permission management page | [admin-permission-management-page.md](wireframes/admin-permission-management-page.md) |
| **Design System** | CSS tokens, colors, spacing, theme variables | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) |

---

## 🛠️ Implementation Guide (Strategy 4)

### Creating a New Feature with Strategy 4

**Step 1: Pinia Store** — Centralized state:

```typescript
// stores/myFeature.ts
export const useMyFeatureStore = defineStore('myFeature', () => {
  const items = ref([])
  const selectedId = ref(null)
  const setItems = (newItems) => { items.value = newItems }
  const selectedItem = computed(() => items.value.find(i => i.id === selectedId.value))
  return { items, selectedId, selectedItem, setItems }
})
```

**Step 2: Composable** — Reusable logic:

```typescript
// composables/useMyFeaturePage.ts
export const useMyFeaturePage = () => {
  const store = useMyFeatureStore()
  const service = useMyFeatureService()
  const loadItems = async () => { /* fetch → store.setItems */ }
  onMounted(() => loadItems())
  return { items: computed(() => store.items), isLoading: computed(() => store.isLoading), loadItems }
}
```

**Step 3: Page** — Thin presentation:

```vue
<template>
  <MyLayout>
    <MyGrid :items="items" :loading="isLoading" />
  </MyLayout>
</template>
<script setup lang="ts">
const { items, isLoading } = useMyFeaturePage()
</script>
```

---

## 🔑 Permission-Based UI Control

### Permission Flow

```text
Auth Change → permissionsStore.initializePermissions(user) → computed permissions
     ↓
Composable (data level)     →  if (!can('view')) return null
Handler (action level)      →  if (!can('edit')) return error
Template (UI level)         →  v-if="can('delete')"
```

### Example

```vue
<template>
  <button v-if="canCreateDashboard" @click="create">Create</button>
</template>
<script setup lang="ts">
const { canCreateDashboard } = useDashboardPage()
</script>
```

---

## ⚡ Performance

- **Store Caching**: Avoid redundant API calls with `isDashboardsCacheValid()`
- **Computed Properties**: Reactive and cached — only recompute when dependencies change
- **Infinite Scroll** for browse/discover, **Traditional Pagination** for admin tables

---

## 🧪 Testing (Strategy 4)

```typescript
describe('useDashboardPage', () => {
  it('loads dashboards on mount', async () => {
    const { dashboards, isLoading } = useDashboardPage()
    await flushPromises()
    expect(dashboards.value).toHaveLength(1)
    expect(isLoading.value).toBe(false)
  })
})
```

---

## 📌 Best Practices

1. **One Store per Domain** — `useDashboardStore`, `useUserStore` (not `useGlobalStore`)
2. **Composable = Page Logic** — `useDashboardPage` (specific), `useAdminCrudPage` (generic)
3. **Components = Presentation Only** — Template + minimal logic
4. **Permissions at 3 Levels** — Data, Action, UI
5. **Cache Invalidation** — Clear cache when permissions/role change

---

## 🔧 Troubleshooting

| Problem | Solution |
|---------|----------|
| Store state not syncing across pages | Use `useDashboardStore()` — don't re-define stores |
| Permissions not blocking actions | Ensure `permissionsStore.initializePermissions(user)` runs on auth change |
| Memory leaks from watchers | Watchers in `<script setup>` are auto-cleaned on unmount |

---

## ✨ Changelog

- **v5.2** (2026-03-22): Merged COMPONENT_CONVENTIONS.md — Auto-Import rules, common mistakes, debugging, lifecycle order
- **v5.0** (2026-03-22): Merged Strategy 4 Hybrid Approach into this document (Single Source of Truth)
- **v4.0** (2026-02-13): Consolidated from separate docs, merged LAYOUT_COMPONENTS.md
- **v3.x**: Separate documents for layout, strategy, and components

---

**Created:** 2024-01-25
**Updated:** 2026-03-22 (v5.2 — Merged COMPONENT_CONVENTIONS.md into this document)
**Designer:** Development Team
