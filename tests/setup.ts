import { vi } from 'vitest'
import * as errorUtils from '../shared/utils/errors'
import * as dateUtils from '../shared/utils/dates'
import * as embedUrlUtils from '../shared/utils/embedUrl'
import * as sheetUrlUtils from '../shared/utils/sheetUrl'
import * as roleGroupsUtils from '../shared/utils/roleGroups'
import * as userNameUtils from '../shared/utils/userName'
import * as gmailUtils from '../shared/utils/gmail'
import * as emulatorEnvUtils from '../shared/utils/emulatorEnv'
import * as dashboardAccessUtils from '../shared/utils/dashboardAccess'

// Provide the shared/utils auto-imports as globals — the real implementations,
// so tests exercise the same narrowing the app and server run in production.
Object.assign(globalThis, errorUtils, dateUtils, embedUrlUtils, sheetUrlUtils, roleGroupsUtils, userNameUtils, gmailUtils, emulatorEnvUtils, dashboardAccessUtils)

// Provide Nitro auto-imports as globals for server handler tests.
//
// vi.stubGlobal rather than assigning through `globalThis as any`: h3's real
// signatures are already declared globally in .nuxt/types/nitro-imports.d.ts,
// so tests can refer to `getRouterParam` directly and stay typechecked.
vi.stubGlobal('defineEventHandler', <T>(handler: T) => handler)
vi.stubGlobal('createError', (opts: { statusCode?: number, message?: string }) =>
  Object.assign(new Error(opts.message), { statusCode: opts.statusCode }))
vi.stubGlobal('getRouterParam', vi.fn())
// Server handlers read secrets through useRuntimeConfig(event). Tests that care
// about a specific value re-stub it locally.
vi.stubGlobal('useRuntimeConfig', () => ({
  embedTokenSecret: 'test-embed-secret',
  public: { appVersion: 'test-version' },
}))
