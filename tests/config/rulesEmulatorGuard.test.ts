/**
 * tests/rules/emulatorTarget.ts — the guard that stops `npm run test:rules`
 * from sending a request anywhere but a local emulator on a demo-* project.
 *
 * Runs in `npm test` with a made-up env object: no emulator, no Java. The rules
 * tests themselves only ever run under `firebase emulators:exec`, so without
 * this the refusal paths would never execute at all.
 */

import { describe, it, expect } from 'vitest'
import { emulatorTarget } from '../rules/emulatorTarget'

const ok = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'demo-streamhub' }

describe('emulatorTarget', () => {
  it.each([
    ['127.0.0.1:8080', '127.0.0.1', 8080],
    ['localhost:8080', 'localhost', 8080],
    ['[::1]:8080', '[::1]', 8080],
    ['127.0.0.1:1', '127.0.0.1', 1],
    ['127.0.0.1:65535', '127.0.0.1', 65535],
  ])('accepts the loopback address %s', (hostPort, host, port) => {
    expect(emulatorTarget({ ...ok, FIRESTORE_EMULATOR_HOST: hostPort }))
      .toEqual({ host, port, projectId: 'demo-streamhub' })
  })

  it('accepts any demo-* project and returns it', () => {
    expect(emulatorTarget({ ...ok, GCLOUD_PROJECT: 'demo-other-1' }).projectId).toBe('demo-other-1')
  })

  it('refuses when FIRESTORE_EMULATOR_HOST is missing or empty', () => {
    expect(() => emulatorTarget({ GCLOUD_PROJECT: 'demo-streamhub' })).toThrow(/FIRESTORE_EMULATOR_HOST is not set/)
    expect(() => emulatorTarget({ ...ok, FIRESTORE_EMULATOR_HOST: '' })).toThrow(/FIRESTORE_EMULATOR_HOST is not set/)
  })

  it.each([
    '10.0.0.5:8080',
    '192.168.1.10:8080',
    'firestore.googleapis.com:443',
    'example.com:8080',
    '0.0.0.0:8080',
    '127.0.0.1.example.com:8080',
    '[2001:db8::1]:8080',
  ])('refuses the non-loopback host %s', (hostPort) => {
    expect(() => emulatorTarget({ ...ok, FIRESTORE_EMULATOR_HOST: hostPort })).toThrow(/loopback/)
  })

  it.each([
    '127.0.0.1',
    '127.0.0.1:',
    '127.0.0.1:abc',
    '127.0.0.1:8080/path',
    'http://127.0.0.1:8080',
    '127.0.0.1:123456',
    '127.0.0.1:-1',
  ])('refuses the malformed host:port %s', (hostPort) => {
    expect(() => emulatorTarget({ ...ok, FIRESTORE_EMULATOR_HOST: hostPort })).toThrow(/loopback host:port/)
  })

  it.each(['127.0.0.1:0', '127.0.0.1:65536', '127.0.0.1:99999'])('refuses %s — the port is outside 1–65535', (hostPort) => {
    expect(() => emulatorTarget({ ...ok, FIRESTORE_EMULATOR_HOST: hostPort })).toThrow(/outside 1–65535/)
  })

  it('refuses when GCLOUD_PROJECT is missing', () => {
    expect(() => emulatorTarget({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' })).toThrow(/GCLOUD_PROJECT is not set/)
  })

  it.each(['streamhub-1c27a', 'my-project', 'demo', 'demo-', 'Demo-streamhub', 'xdemo-streamhub', 'demo-Streamhub'])(
    'refuses the project %s — not demo-*',
    (projectId) => {
      expect(() => emulatorTarget({ ...ok, GCLOUD_PROJECT: projectId })).toThrow(/demo-\* project/)
    },
  )
})
