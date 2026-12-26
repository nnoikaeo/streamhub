import type { H3Event } from 'h3'
import { getQuery } from 'h3'
import { queryAuditLogs, getAuditSummary } from '../../utils/auditLog'
import type { AuditAction } from '#shared/types/audit'
import { requireActiveAdmin } from '../../utils/invitationAuth'

export default defineEventHandler(async (event: H3Event) => {
  // Before anything is read — 401 without a verified identity, 403 for anyone
  // but an active admin
  await requireActiveAdmin(event)

  const query = getQuery(event)

  // If requesting summary stats
  if (query.summary === 'true') {
    const summary = await getAuditSummary()
    return { success: true, ...summary }
  }

  // Query logs with filters + pagination
  const result = await queryAuditLogs({
    action: query.action as AuditAction | undefined,
    userId: query.userId as string | undefined,
    company: query.company as string | undefined,
    dashboardId: query.dashboardId as string | undefined,
    dateFrom: query.dateFrom as string | undefined,
    dateTo: query.dateTo as string | undefined,
    search: query.search as string | undefined,
    page: query.page ? Number(query.page) : 1,
    limit: query.limit ? Number(query.limit) : 25,
  })

  return { success: true, ...result }
})
