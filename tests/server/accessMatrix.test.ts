/**
 * The access-matrix fixture against the server's view decision (A10).
 *
 * Every dashboard × principal cell in tests/fixtures/accessMatrix.ts, checked
 * for `allowed` and the `reason` text the 403 responses carry. Run once
 * against the old `server/utils/companyAccess.ts` before the move, then
 * against the shared module after it, with the same expectations — that is
 * the evidence the move changed nothing except the cases marked `changedFrom`.
 */

import { describe, it, expect } from 'vitest'
import { checkDashboardAccess } from '../../server/utils/companyAccess'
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

const cells = dashboards
  .filter(d => !d.changedFrom)
  .flatMap(d => PRINCIPAL_IDS.map(p => ({ d, p, code: d.expected.server[p] })))

describe('access matrix — server view decision', () => {
  it.each(cells)('$d.id × $p → $code', ({ d, p, code }) => {
    const result = checkDashboardAccess(d, principals[p], folders)
    expect(result.allowed).toBe(isAllowCode(code))
    expect(result.reason).toMatch(LEGACY_REASON[code])
  })
})
