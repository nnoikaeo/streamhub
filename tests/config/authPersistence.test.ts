/**
 * Signing out, or in as somebody else, must reach the other open tabs (PR-1c, D6).
 *
 * The SDK listens for other tabs on the store it starts with, and
 * `setPersistence()` moves the session without moving that listener. With
 * `getAuth()` followed by it, no tab ever heard of another. Only a real browser
 * shows this; here we keep the calls from coming back.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const code = readFileSync('app/plugins/firebase.ts', 'utf8').replace(/^\s*\/\/.*$/gm, '')

it('T28: localStorage is the first store, set when Auth is created', () => {
  expect(code).toMatch(/initializeAuth\(app, \{\s*persistence: \[browserLocalPersistence,/)
  expect(code).not.toMatch(/setPersistence|getAuth\(/)
})
it('the popup resolver, which getAuth() used to add, is passed', () => {
  expect(code).toMatch(/popupRedirectResolver: browserPopupRedirectResolver/)
})
