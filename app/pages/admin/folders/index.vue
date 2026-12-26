<script setup lang="ts">
import PageLayout from '~/components/compositions/PageLayout.vue'
/**
 * Admin Folders Management Page
 *
 * Features:
 * - Display all folders in DataTable
 * - Create, read and update. Hard delete is closed (see app/utils/hardDelete.ts)
 * - Active status is read-only: inactive does not control access, so there is no switch
 * - Search by name
 * - Protected by admin middleware
 *
 * Route: /admin/folders
 * Middleware: auth, admin
 *
 * WORKFLOW:
 * 1. Page loads → auth & admin middleware checks
 * 2. onMounted → fetchFolders() loads all folders from useAdminFolders composable
 * 3. DataTable renders folders with columns (name+description, parentName, status badge)
 * 4. User actions:
 *    - Click "เพิ่มโฟลเดอร์ใหม่" → handleAddFolder → showFolderModal
 *    - Click "แก้ไข" → handleEditFolder → showFolderModal with selectedFolder
 * 5. FormModal with FolderForm → folderFormRef.submit() → validates → handleSaveFolder
 *
 * COMPONENTS USED:
 * - AdminPageContent: Shared layout wrapper (header, filters, table structure + styles)
 * - DataTable: Generic table component
 * - FormModal: Modal wrapper for folder form
 * - FolderForm: Form component for editing folder data
 * - HardDeleteNotice: Says that delete is closed and empty folders stay for now
 *
 * COMPOSABLES USED:
 * - useAdminFolders: Fetch, create, update folders + buildFolderTree
 * - useAdminBreadcrumbs: Generate breadcrumb navigation
 */

import { ref, computed, onMounted } from 'vue'
import type { Folder } from '~/types/admin'
import { useAdminBreadcrumbs } from '~/composables/useAdminBreadcrumbs'
import { useAdminFolders } from '~/composables/useAdminFolders'
import { useAdminCrudPage } from '~/composables/useAdminCrudPage'
import { FOLDER_STATUS_LABELS, folderStatus, matchesFolderStatus, type FolderStatus } from '~/utils/folderStatus'

definePageMeta({
  middleware: ['auth', 'admin'],
  layout: 'default',
})

console.log('📄 [admin/folders/index.vue] Folders management page initialized')

const { breadcrumbs } = useAdminBreadcrumbs()
const { folders, loading, fetchFolders, createFolder, updateFolder, buildFolderTree } = useAdminFolders()

// CRUD page state (modal, dialog, handlers)
const {
  showFormModal: showFolderModal,
  selectedItem: selectedFolder,
  formRef: folderFormRef,
  handleAdd: handleAddFolder,
  handleEdit: handleEditFolder,
  handleSave: handleSaveFolder,
} = useAdminCrudPage<Folder>({
  idKey: 'id',
  displayKey: 'name',
  createFn: createFolder,
  updateFn: updateFolder,
  resourceLabel: 'โฟลเดอร์',
})

// Filters
const searchQuery = ref('')
const filterStatus = ref<FolderStatus | null>(null)

/**
 * Column definitions for DataTable
 * - Name: folder name with description as subtitle
 * - Parent: parent folder name
 * - Status badge (read-only, #cell-status slot; rules in ~/utils/folderStatus)
 * - Actions (icons only)
 */
const columns = [
  { key: 'name', label: 'ชื่อโฟลเดอร์', sortable: true, width: '280px', subtitleKey: 'description' },
  { key: 'parentName', label: 'โฟลเดอร์หลัก', width: '180px' },
  { key: 'status', label: 'สถานะ', sortable: true, width: '100px', align: 'center' as const },
]

const getParentFolderName = (parentId: string | null): string => {
  if (!parentId) return 'Root'
  const parent = folders.value.find(f => f.id === parentId)
  return parent ? parent.name : '-'
}

/**
 * Filter and search folders
 */
const filteredFolders = computed(() => {
  return folders.value.filter(folder => {
    if (searchQuery.value) {
      const query = searchQuery.value.toLowerCase()
      if (!folder.name.toLowerCase().includes(query)) return false
    }

    return matchesFolderStatus(folder, filterStatus.value)
  })
})

/**
 * Add parentName and status for DataTable display. The table sorts on the
 * status, not on the raw isActive, which may be missing or not a boolean.
 */
const displayFolders = computed(() =>
  filteredFolders.value.map(folder => ({
    ...folder,
    parentName: getParentFolderName(folder.parentId ?? null),
    status: folderStatus(folder),
  }))
)

const clearFilters = () => {
  searchQuery.value = ''
  filterStatus.value = null
}

/**
 * Action buttons for table rows
 */
const actions = [
  {
    label: 'แก้ไข',
    icon: '✏️',
    onClick: handleEditFolder,
    variant: 'primary' as const,
  },
]

onMounted(async () => {
  try {
    console.log('🚀 [Lifecycle] onMounted - Starting to fetch folders...')
    await fetchFolders()
    console.log('✅ [Lifecycle] onMounted - Folders fetched successfully')
  } catch (error) {
    console.error('❌ [Lifecycle] Error loading folders:', error)
  }
})

/**
 * Folder tree for sidebar — built via shared buildFolderTree from useAdminFolders
 */
const folderTree = computed(() => buildFolderTree(folders.value))
</script>

<template>
  <PageLayout
    :folders="folderTree"
    :allow-search="true"
    :breadcrumbs="breadcrumbs"
  >
    <AdminPageContent>
      <template #header>
        <h1 class="page-header__title">จัดการโฟลเดอร์</h1>
        <button class="page-header-action-btn" @click="handleAddFolder">
          ➕ เพิ่มโฟลเดอร์ใหม่
        </button>
      </template>

      <template #summary>
        <HardDeleteNotice resource="folders" />
      </template>

      <template #filters>
        <div class="filter-group">
          <input
            v-model="searchQuery"
            type="text"
            class="theme-form-input"
            placeholder="ค้นหาตามชื่อโฟลเดอร์..."
          >
        </div>

        <div class="filter-group">
          <select v-model="filterStatus" class="theme-form-select">
            <option :value="null">-- สถานะทั้งหมด --</option>
            <option value="active">{{ FOLDER_STATUS_LABELS.active }}</option>
            <option value="inactive">{{ FOLDER_STATUS_LABELS.inactive }}</option>
          </select>
        </div>

        <button class="theme-btn theme-btn--ghost" @click="clearFilters">
          🔄 ล้างตัวกรอง
        </button>
      </template>

      <template #table>
        <DataTable
          :columns="columns"
          :data="displayFolders"
          :loading="loading"
          :actions="actions"
          empty-message="ไม่พบโฟลเดอร์"
        >
          <template #cell-status="{ item }">
            <span class="status-badge" :class="`status-badge--${item.status}`">
              {{ FOLDER_STATUS_LABELS[item.status] }}
            </span>
          </template>
        </DataTable>
      </template>

      <!-- Folder Form Modal -->
      <FormModal
        v-model="showFolderModal"
        :title="selectedFolder ? 'แก้ไขโฟลเดอร์' : 'เพิ่มโฟลเดอร์ใหม่'"
        :loading="loading"
        @save="folderFormRef?.submit()"
        @cancel="showFolderModal = false"
      >
        <FolderForm ref="folderFormRef" :folder="selectedFolder" :all-folders="folders" @submit="handleSaveFolder" />
      </FormModal>
    </AdminPageContent>
  </PageLayout>
</template>

<style scoped>
.status-badge {
  display: inline-block;
  padding: 0.25rem 0.625rem;
  border-radius: 9999px;
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
}

.status-badge--active { background: #f0fdf4; color: #15803d; }
.status-badge--inactive { background: #f3f4f6; color: #6b7280; }
.status-badge--invalid { background: #fee2e2; color: #991b1b; }
</style>
