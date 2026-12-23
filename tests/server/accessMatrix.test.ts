/**
 * The access-matrix fixture against the server's view decision (A10).
 *
 * Every dashboard × principal cell in tests/fixtures/accessMatrix.ts, checked
 * for `allowed`, the typed `code` (A7) and the `reason` text the 403 responses
 * carry. The previous commit ran the same `allowed` + `reason` expectations
 * against the old `server/utils/companyAccess.ts`; they still hold here, so
 * the move changed nothing except the cases marked `changedFrom`.
 */

import { describe, it, expect } from 'vitest'
import { checkDashboardAccess } from '../../shared/utils/dashboardAccess'
import {
  PRINCIPAL_IDS,
  dashboards,
  folders,
  principals,
  isAllowCode,
  type ExpectedViewCode,
} from '../fixtures/accessMatrix'

/** The reason text each code has always carried. */
const LEGACY_REASON: Record<ExpectedViewCode, RegExp> = {
  ADMIN: /^Admin access$/,
  MODERATOR_SCOPE: /^Moderator-managed folder$/,
  DASHBOARD_GRANT: /^Dashboard access$/,
  FOLDER_GRANT: /^Inherited from folder: .+$/,
  ADMIN_REVOKED: /^Access revoked$/,
  REVOKED: /^Access revoked or expired$/,
  EXPIRED: /^Access revoked or expired$/,
  FOLDER_RESTRICTED: /^Restricted by folder: .+$/,
  NO_GRANT: /^No matching access rule$/,
  FOLDER_CYCLE: /^Folder chain has a cycle$/,
}

const cells = dashboards.flatMap(d => PRINCIPAL_IDS.map(p => ({ d, p, code: d.expected.server[p] })))

describe('access matrix — server view decision', () => {
  it.each(cells.filter(c => !c.d.changedFrom))('$d.id × $p → $code', ({ d, p, code }) => {
    const result = checkDashboardAccess(d, principals[p], folders)
    expect(result.code).toBe(code)
    expect(result.allowed).toBe(isAllowCode(code))
    expect(result.reason).toMatch(LEGACY_REASON[code])
  })

  // The one behaviour PR-0b changes: these used to hang until the function
  // timed out (no answer at all). Now they are refused, with a code.
  it.each(cells.filter(c => c.d.changedFrom))('$d.id × $p → $code (was: $d.changedFrom)', ({ d, p, code }) => {
    const result = checkDashboardAccess(d, principals[p], folders)
    expect(result.code).toBe(code)
    expect(result.allowed).toBe(isAllowCode(code))
  })
})
