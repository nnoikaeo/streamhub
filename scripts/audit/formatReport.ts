/**
 * The effective-access report as text. Counts and labels only — the report
 * object holds no email, uid, name or URL, so neither can this.
 */

import type { AccessReport } from './effectiveAccess'

const kv = (rec: Record<string, number | undefined>) =>
  Object.entries(rec).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ') || '—'

export function formatReport(r: AccessReport, meta: { target: string, reads: number }): string {
  const out: string[] = []
  const line = (s = '') => out.push(s)
  const inv = r.inventory

  line(`Effective access audit — ${meta.target} — read-only, ${meta.reads} document reads`)
  line('StreamHub policy only: access to the Looker report or Google Sheet by its own URL is set on Google\'s side and not measured.')
  line('Viewers = profile isActive === true and the server view decision (checkDashboardAccess) allows, as POST /api/embed/request checks.')
  line('That route does not read isArchived yet (C3, PR-1a): archived dashboards are listed apart, not dropped.')
  line()
  line('## Inventory')
  line(`Dashboards ${inv.dashboards.total} (active ${inv.dashboards.active}, archived ${inv.dashboards.archived}) · by type: ${kv(inv.dashboards.byType)}`)
  line(`Folders ${inv.folders} · Groups ${inv.groups}`)
  for (const [role, c] of Object.entries(inv.users)) line(`Users ${role}: active ${c.active}, disabled ${c.disabled}, status missing ${c.unknown}`)
  line()
  line('## Per dashboard')
  line('label | type | archived | viewers a/m/u = total | by code | denied (active) | granted but disabled / status missing | undetermined | own grants pub/usr/grp/co | inheriting folders | revoke / expired / future | folder')
  for (const d of r.dashboards) {
    const g = d.grants
    const x = d.restrictions
    line([
      d.id ?? d.label, d.type, d.archived ? 'yes' : 'no',
      `${d.viewers.admin}/${d.viewers.moderator}/${d.viewers.user} = ${d.viewers.total}`,
      kv(d.viewersBy), kv(d.deniedBy),
      `${d.grantedButDisabled} / ${d.grantedButStatusUnknown}`, String(d.undetermined),
      `${g.public ? 'Y' : '-'}/${g.directUsers}/${g.directGroups}/${g.companies}`,
      `${g.inheritingFolders} (${x.restrictingFolders} restricting)`,
      `${x.revoked} / ${x.expiryPast} / ${x.expiryFuture}`,
      d.folder,
    ].join(' | '))
  }
  line()
  line('## Dashboards each active user can open (non-archived)')
  for (const [role, s] of Object.entries(r.perUser)) {
    line(`${role}: ${s.users} users · none ${s.zero} · min ${s.min} · median ${s.median} · max ${s.max}`)
  }
  line()
  line('## Highlights (non-archived)')
  const h = r.highlights
  line(`No grant of its own, yet opened by non-admins: ${h.effectiveWithoutOwnGrant.length}${h.effectiveWithoutOwnGrant.map(e => `\n  ${e.label}: ${kv(e.via)}`).join('')}`)
  line(`No role-user viewer: ${h.noRoleUserViewer.length} ${h.noRoleUserViewer.join(' ')}`)
  line(`No non-admin viewer: ${h.noNonAdminViewer.length} ${h.noNonAdminViewer.join(' ')}`)
  line(`Admin × dashboard cells denied by an explicit revoke: ${h.revokedAdminCells}`)
  line(`Cells denied by FOLDER_CYCLE (bad folder data): ${h.folderCycleCells}`)
  line()
  line('## Folder integrity')
  const f = r.folders
  line(`Folders ${f.total} · inactive ${f.inactive} · roots ${f.roots}`)
  line(`Self-parent: ${f.selfParent.length} ${f.selfParent.join(' ')}`)
  line(`On a cycle: ${f.onCycle.length} ${f.onCycle.join(' ')} · below a cycle: ${f.aboveCycle}`)
  line(`Missing parent: ${f.missingParent.length} ${f.missingParent.join(' ')}`)
  line(`Depth: max ${f.depth.max ?? '—'} · histogram ${kv(f.depth.histogram)} · undetermined ${f.depth.undetermined}`)
  for (const s of f.subtrees) line(`  subtree ${s.root}: height ${s.height}, folders ${s.folders}, dashboards ${s.dashboards}`)
  line(`Dashboards with no folderId: ${f.dashboardsWithoutFolder} · in a folder that does not exist: ${f.dashboardsInMissingFolder}`)
  const m = f.moderators
  line(`Moderator assignments ${m.assignments}: user missing ${m.missingUser} · role not moderator ${kv(m.notModeratorRole)} · not active ${m.notActive} · also assigned above ${m.redundant}`)
  line()
  line('## Client (today) vs server view decision')
  line(r.clientVsServer.scope)
  line(`client/server: ${kv(r.clientVsServer.cells)}`)
  line(`mismatches by server code: ${kv(r.clientVsServer.mismatchByServerCode)}`)
  line()
  line('## Anomalies')
  const a = r.anomalies
  line(`Users that cannot be decided (by field): ${kv(a.usersUndecidable)} · decisions that threw: ${a.decisionThrew}`)
  line(`Malformed grant/restriction fields (counted as the server reads them): dashboards ${a.malformedAccessFields.dashboards}, folders ${a.malformedAccessFields.folders}`)
  line(`Dashboard grants naming a missing user: ${a.grantsToMissingUsers} · a missing group: ${a.grantsToMissingGroups} · user group refs to missing groups: ${a.userGroupsMissing}`)
  return out.join('\n')
}
