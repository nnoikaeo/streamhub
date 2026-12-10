/**
 * decideEmulatorEnv — the one check that keeps a half-set-up emulator run off
 * the production project. Local dev points at production by default, so any
 * doubt must come out as `refuse`, never `off` with an emulator host set.
 */

import { describe, it, expect } from 'vitest'
import { decideEmulatorEnv } from '../../shared/utils/emulatorEnv'

const full = {
  useEmulators: 'true',
  projectId: 'demo-streamhub',
  firestoreHost: '127.0.0.1:8080',
  authHost: '127.0.0.1:9099',
}

describe('decideEmulatorEnv', () => {
  it('is off when nothing asks for the emulators', () => {
    expect(decideEmulatorEnv({ projectId: 'streamhub-1c27a' })).toEqual({ mode: 'off' })
    expect(decideEmulatorEnv({ useEmulators: 'false', projectId: 'streamhub-1c27a', firestoreHost: '', authHost: '' })).toEqual({ mode: 'off' })
  })

  it('connects with a demo- project and both loopback hosts', () => {
    expect(decideEmulatorEnv(full)).toEqual({ mode: 'emulator', projectId: 'demo-streamhub', firestoreHost: '127.0.0.1:8080', authHost: '127.0.0.1:9099' })
    expect(decideEmulatorEnv({ ...full, useEmulators: true, firestoreHost: 'localhost:8080' }).mode).toBe('emulator')
  })

  it('refuses the production project id', () => {
    const d = decideEmulatorEnv({ ...full, projectId: 'streamhub-1c27a' })
    expect(d.mode).toBe('refuse')
  })

  it('refuses a missing project id', () => {
    expect(decideEmulatorEnv({ ...full, projectId: '' }).mode).toBe('refuse')
    expect(decideEmulatorEnv({ ...full, projectId: undefined }).mode).toBe('refuse')
  })

  it('refuses when only one host is set', () => {
    expect(decideEmulatorEnv({ ...full, authHost: '' }).mode).toBe('refuse')
    expect(decideEmulatorEnv({ ...full, firestoreHost: undefined }).mode).toBe('refuse')
  })

  it('treats any emulator host as a request, even without the flag', () => {
    // FIRESTORE_EMULATOR_HOST alone redirects the Admin SDK; it must not pass as `off`
    expect(decideEmulatorEnv({ projectId: 'streamhub-1c27a', firestoreHost: '127.0.0.1:8080' }).mode).toBe('refuse')
    expect(decideEmulatorEnv({ projectId: 'demo-x', authHost: '127.0.0.1:9099' }).mode).toBe('refuse')
  })

  it('refuses a host that is not loopback', () => {
    expect(decideEmulatorEnv({ ...full, firestoreHost: '10.0.0.5:8080' }).mode).toBe('refuse')
    expect(decideEmulatorEnv({ ...full, authHost: 'firestore.googleapis.com:443' }).mode).toBe('refuse')
    expect(decideEmulatorEnv({ ...full, authHost: '127.0.0.1' }).mode).toBe('refuse')
  })
})
