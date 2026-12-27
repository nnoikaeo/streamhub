/** The real Rules API behind `RulesApi` (F153). Tests use a fake and never load this. */

import type { RulesApi } from './activeRelease'
import type { ServiceAccount } from './credential'

export async function googleRulesApi(account: ServiceAccount): Promise<RulesApi> {
  // google-auth-library's debug output includes requests; it reads this when it loads
  delete process.env.GOOGLE_SDK_NODE_LOGGING
  const { google } = await import('googleapis')
  const auth = new google.auth.GoogleAuth({
    credentials: { client_email: account.clientEmail, private_key: account.privateKey },
    projectId: account.projectId,
    // Read-only: a token for this scope cannot create a ruleset or move a release
    scopes: ['https://www.googleapis.com/auth/firebase.readonly'],
  })
  // Named here so that GOOGLE_CLOUD_UNIVERSE_DOMAIN cannot choose another host
  const api = google.firebaserules({ version: 'v1', auth, universeDomain: 'googleapis.com' })
  const options = { retry: false, timeout: 15_000 }
  return {
    getRelease: async name => (await api.projects.releases.get({ name }, options)).data,
    getRuleset: async name => (await api.projects.rulesets.get({ name }, options)).data,
  }
}
