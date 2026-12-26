# Authentication System

Complete guide to StreamHub authentication.

## Overview

StreamHub uses **Google OAuth 2.0** as the sole authentication method, through a **popup** (`signInWithPopup`). The popup resolves inline, so there is no return leg to process — the same call that opens the window also returns the credential.

```text
User → signInWithPopup → หน้าต่าง accounts.google.com → ผู้ใช้เลือกบัญชี → หน้าต่างปิด
     → credential กลับมาที่ promise เดิม → โหลด users/{uid} → Dashboard
```

> **ประวัติของ flow นี้ อ่านก่อนคิดจะสลับกลับ** — เคยเป็น popup → เปลี่ยนเป็น `signInWithRedirect` เพื่อแก้ COOP บน production (`891ed43`) → **เปลี่ยนกลับเป็น popup** เมื่อ 2026-07-18 (`37dda62`) เพราะ redirect พึ่ง third-party cookie ที่ Chrome บล็อกโดยปริยาย ทำให้ local dev ติด redirect loop · `handleRedirectResult` ถูกลบทิ้งพร้อมกัน · และ COOP ที่เป็นเหตุผลเดิมของ redirect ตอนนี้ไม่มีอยู่ใน [firebase.json](../../firebase.json) แล้ว — header ที่ตั้งไว้มีแค่ `X-Frame-Options`, `Referrer-Policy`, `X-Content-Type-Options`, `Content-Security-Policy`, `Cache-Control`

---

## Files Involved

```text
app/
├── pages/login.vue           # Login UI
├── composables/useAuth.ts    # Auth logic
├── stores/auth.ts            # Auth state
├── middleware/auth.ts        # Route protection
├── plugins/firebase.ts       # Firebase init
└── utils/firebase.ts         # Firebase config
```

---

## Implementation Details

### 1. Login Page (`pages/login.vue`)

```vue
<script setup>
const { signInWithGoogle } = useAuth()

async function handleGoogleSignIn() {
  const result = await signInWithGoogle()
  if (result.success) {
    await navigateTo('/dashboard')
  }
}
</script>

<template>
  <button @click="handleGoogleSignIn">
    Sign in with Google
  </button>
</template>
```

### 2. Auth Composable (`composables/useAuth.ts`)

[useAuth.ts](../../app/composables/useAuth.ts) ต่อ Firebase เข้ากับกติกาของ session ใน [authSession.ts](../../app/utils/authSession.ts) ทุก component ที่เรียก `useAuth()` ใช้ session และ Firebase listener ตัวเดียวกันของ tab นั้น

```typescript
const { user, isAuthenticated, signInWithGoogle, logout, session } = useAuth()

await signInWithGoogle()                                // หน้า login: รับคำเชิญที่ค้างอยู่ให้ด้วย
await signInWithGoogle({ invite: { alive: () => alive } }) // หน้าคำเชิญ: หน้าเป็นผู้กดรับเอง

// เรียก API ในนามของ session นี้ ถ้าบัญชีเปลี่ยนระหว่างทาง ผลจะเป็น 'stale'
const outcome = await session().request(token => $fetch(url, { headers: { Authorization: `Bearer ${token}` } }))
```

> **ไม่มี `handleRedirectResult` แล้ว** — popup คืนผลกลับมาที่ promise เดิม หน้า `/login` จึงไม่ต้องมีขั้นตอน "ประมวลผลตอนกลับมา" ถ้าเจอโค้ดที่เรียก `getRedirectResult` แสดงว่าเป็นซากเก่า
>
> ผู้ใช้ปิดหน้าต่างเองไม่นับเป็น error `signInWithGoogle` คืน `{ success: false }` เฉย ๆ

### 3. Auth Store (`stores/auth.ts`)

| ค่า | ความหมาย |
|---|---|
| `user` | ผู้ใช้ที่เข้าแอปได้ มีค่าเฉพาะเมื่อ session เป็น `active` |
| `pendingIdentity` | ลงชื่อเข้า Google บนหน้าคำเชิญแล้วแต่ยังไม่มี profile ไม่นับเป็นผู้ใช้ของแอป |
| `session.phase`, `session.notice` | สถานะของ session และเหตุผลล่าสุด ข้อความอยู่ใน [errorMessages.ts](../../app/utils/errorMessages.ts) |

### 4. Route Middleware (`middleware/auth.ts`)

```typescript
export default (to, from) => {
  const authStore = useAuthStore()
  
  // Wait for auth to load
  if (authStore.loading) return
  
  // Redirect logic
  if (authStore.isAuthenticated && to.path === '/login') {
    return navigateTo('/dashboard')
  }
  
  if (!authStore.isAuthenticated && to.path !== '/login') {
    return navigateTo('/login')
  }
}
```

---

## Security Considerations

✅ **Current Security:**

- OAuth 2.0 (industry standard)
- Google handles credential verification
- JWT tokens from Firebase
- Tokens encrypted in browser storage

⚠️ **Never Do:**

- Store passwords in code
- Expose Firebase credentials
- Trust client-side validation alone
- Skip server-side verification

---

## User Sessions

### Session Lifecycle

```text
1. User signs in
2. Firebase creates JWT token
3. Token stored in browser
4. Token sent with each request
5. Firebase validates token
6. User logged out → Token cleared
```

### Token Expiration

- **Access Token:** ~1 hour
- **Refresh Token:** Months
- **Auto-refresh:** Firebase handles it
- **Manual refresh:** Not needed (usually)

### Server check of the ID token

[server/middleware/auth.ts](../../server/middleware/auth.ts) runs before every protected API route. The handler runs only with a verified token.

| Status | `code` | Meaning |
|---|---|---|
| 401 | `AUTH_MISSING`, `TOKEN_INVALID`, `TOKEN_EXPIRED` | No usable token |
| 401 | `TOKEN_REVOKED`, `AUTH_USER_DISABLED`, `AUTH_USER_NOT_FOUND` | The Auth account no longer accepts this session |
| 503 | `AUTH_CHECK_UNAVAILABLE` | The check could not be made. Nothing is wrong with the session: try again, do not sign out |
| 403 | — | From the route: the account is known but not allowed |

13 routes also look the account up in Firebase Auth, so a revoked token stops at once instead of within the hour. The list is in [Technical Design v2 § PR-1b](../OPERATIONS/technical-design-v2.md#pr-1b-as-built).

### Turning an account off

`PUT /api/users/:uid/active` saves the status with its audit entry, then ends the account's sessions in Firebase Auth. The second step can fail while the account is off. The admin then sees a dialog, and the row on `/admin/users` has an "ยกเลิก session" button that calls `POST /api/users/:uid/revoke-sessions`.

**End the sessions before turning the account back on.** While it is off, the server refuses it either way. Once it is on again, a session that was never ended works again, and the button is gone. If that has happened:

1. Turn the account off again.
2. Check that no dialog appears, or press "ยกเลิก session" until it succeeds.
3. Turn the account back on. The user signs in again.

Look for a `DEACTIVATE_USER` audit entry with no `REVOKE_SESSIONS` or `REVOKE_SESSIONS_FAILED` after it: the server stopped in between, and the sessions were not ended. Accounts turned off before this was released were not either.

An admin who turned off their own account cannot use the button. Another admin has to.

If the page says the result is not known, read the status in the table and go on from there. A warning above the table means that it may still show an old status. The warning can also come back when an older answer arrives late. Press "โหลดรายการใหม่" until it is gone, then read the table. That button only reads. It never repeats the change.

One account request runs at a time on the page. While it runs, the other buttons are off and the status switch only answers with a message.

---

### What the browser does with those answers

Only `TOKEN_REVOKED`, `AUTH_USER_DISABLED` and `AUTH_USER_NOT_FOUND` for the current session sign the user out, and only as a 401: the same code with another status says nothing about the session. The page goes to `/login?reason=…&returnTo=…`. Anything else keeps the session: the page says what happened and offers another try.

The rules, the full table and the known limits are in [Technical Design v2 § PR-1c](../OPERATIONS/technical-design-v2.md#pr-1c-as-built).

---

## Logout Implementation

`logout()` closes the app first, then signs out of Firebase, then loads a new document at `/login`. The new document comes only after the sign-out is confirmed.

The SDK forgets the user before it deletes the stored session, so `currentUser === null` does not prove the sign-out worked. If it is refused, or takes over 3 seconds, the login page says so and offers "ลองออกจากระบบอีกครั้ง". Until that succeeds, opening the site again can restore the session. Do not hand over a shared computer before then.

Other tabs follow a sign-out or a change of account. This needs localStorage to be the first store given to `initializeAuth()` in [firebase.ts](../../app/plugins/firebase.ts). Do not go back to `setPersistence()`: it moves the session but not the listener.

---

## Error Handling

`signInWithGoogle` จับ error เองทั้งหมดและคืน `{ success, error? }` — ไม่ throw ออกมาให้ผู้เรียก

```typescript
const { success, error } = await signInWithGoogle()
if (!success && error) {
  // error = ข้อความ ถ้า authStore.session.notice มีค่า ให้แสดงข้อความจาก SESSION_NOTICES
}
// success === false โดยไม่มี error = ผู้ใช้ปิดหน้าต่างเอง ไม่ต้องแสดงอะไร
```

| code | เกิดเมื่อ | ระบบทำอะไร |
|---|---|---|
| `auth/popup-closed-by-user` | ผู้ใช้ปิดหน้าต่าง Google | เงียบ — `{ success: false }` ไม่มี error |
| `auth/cancelled-popup-request` | เปิด popup ซ้อนกัน (กดปุ่มรัว) | เงียบเหมือนกัน |
| `auth/popup-blocked` | เบราว์เซอร์บล็อก popup | คืน `error` แล้วหน้า login แสดงข้อความ |
| อื่น ๆ | เช่น เครือข่ายล่ม, บัญชีถูกปิดใช้งาน | เหมือนกัน |

> ⚠️ `auth/popup-blocked` เป็นความเสี่ยงที่มีเฉพาะ flow นี้ และเป็นจุดที่เบราว์เซอร์ต่างกันมากที่สุด — ดู §7 ของ [manual-test-plan](../OPERATIONS/manual-test-plan.md) ก่อนทดสอบข้ามเบราว์เซอร์

---

## Testing Authentication

### Local Development

```bash
npm run dev
# Visit localhost:3000/login
# Click "Sign in with Google"
# Use your test Google account
```

> ⚠️ **authDomain caveat — ผลการทดสอบ login บน localhost ไม่แทน production**
>
> `NUXT_PUBLIC_FIREBASE_AUTH_DOMAIN` = `streamhub-1c27a.web.app` ซึ่ง**เป็น origin เดียวกับตัวแอปบน production** แต่ตอนรัน `npm run dev` แอปอยู่ที่ `localhost:3000` ⇒ กลายเป็น cross-site
>
> ต่างกันตรงที่ storage/cookie ของ popup ถูกกันคนละแบบ:
>
> - **Chrome บน localhost** — ผ่าน เพราะ popup ส่งผลกลับทาง `postMessage` ไม่ได้พึ่ง third-party cookie (นี่คือเหตุผลที่ย้ายกลับมาใช้ popup ตั้งแต่แรก)
> - **Safari บน localhost** — ITP กันการเข้าถึง storage ข้าม site ⇒ login อาจล้มด้วยอาการที่ **ไม่มีอยู่จริงบน production** เพราะที่นั่นเป็น origin เดียวกัน
>
> จะสรุปว่า login พังบนเบราว์เซอร์ไหน **ต้องกดที่ `https://streamhub-1c27a.web.app` เท่านั้น** อาการบน localhost ใช้ยืนยันไม่ได้

### Test Account

Create a Google test account for development:

1. Go to [Google Account](https://myaccount.google.com/)
2. Create test email
3. Use only for development

### Debugging

```typescript
// In console
const auth = useAuthStore()
console.log(auth.user)         // See user data
console.log(auth.isAuthenticated) // Auth status
```

---

## Permissions & Scopes

Current OAuth scopes:

- `email` - User email address
- `profile` - User display name, photo

Adding more scopes:

```typescript
const provider = new GoogleAuthProvider()
provider.addScope('https://www.googleapis.com/auth/calendar')
```

---

## Next Steps

- [Database Schema](database-schema.md)
- [Route Protection](../ARCHITECTURE/overview.md)
- [Firebase Setup](../GETTING-STARTED/setup-firebase.md)
