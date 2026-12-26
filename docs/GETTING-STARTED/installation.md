# Installation & Setup

Get StreamHub running locally in 5 minutes.

## Prerequisites

Before you start, ensure you have:

- **Node.js 18+** - [Download here](https://nodejs.org/)
- **npm or pnpm** - Comes with Node.js
- **Git** - [Download here](https://git-scm.com/)
- **Firebase Account** - [Create free account](https://firebase.google.com/)
- **GitHub Account** - [Sign up here](https://github.com/)

**Check versions:**

```bash
node --version    # Should be v18.0.0 or higher
npm --version     # Should be 9.0.0 or higher
git --version
```

---

## Step 1: Clone Repository

```bash
git clone https://github.com/nnoikaeo/streamhub.git
cd streamhub
```

---

## Step 2: Install Dependencies

```bash
npm install
```

Or if using pnpm:

```bash
pnpm install
```

This installs all packages from `package.json`.

---

## Step 3: Setup Environment Variables

Create `.env.local` file in project root:

```bash
cp .env.example .env.local
```

Edit `.env.local` and add your Firebase credentials:

```env
NUXT_PUBLIC_FIREBASE_API_KEY=your_api_key_here
NUXT_PUBLIC_FIREBASE_AUTH_DOMAIN=your_project.firebaseapp.com
NUXT_PUBLIC_FIREBASE_PROJECT_ID=your_project_id
NUXT_PUBLIC_FIREBASE_STORAGE_BUCKET=your_project.appspot.com
NUXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=your_sender_id
NUXT_PUBLIC_FIREBASE_APP_ID=your_app_id
```

**Don't have these?** → [See Firebase Setup Guide](setup-firebase.md)

`.env.local` ต้องมี **`GOOGLE_SERVICE_ACCOUNT_KEY`** ด้วย (service account JSON บรรทัดเดียว) ไม่ใช่แค่คีย์ `NUXT_PUBLIC_*` ข้างบน — คีย์สาธารณะทำให้หน้าเว็บทำงาน แต่ Nitro route ที่ใช้ Admin SDK (`/api/embed/*`, `/api/health`, `/api/audit/*`, `/api/invitations/*`) ต้องใช้ตัวนี้ ถ้าไม่มีจะได้ `500` หรือ `503` เฉพาะบางเส้นโดยหน้าอื่นดูปกติดี

ใน JSON mode (`NUXT_PUBLIC_USE_FIRESTORE=false`) ที่ sign in แล้วแต่ไม่มีคีย์นี้ ทุก API ตอบ `503 AUTH_CHECK_UNAVAILABLE` และหน้า login จะบอกว่าไม่พบผู้ใช้ เพราะ server ไม่รับ `?uid=` แทน token ที่ตรวจไม่ได้อีกแล้ว ให้ตั้งคีย์ หรือใช้ `npm run dev:emulator` ([วิธีใช้](#testing-against-the-firebase-emulator)) ซึ่งไม่ต้องมี credential

> `npm run dev` ตั้งค่าให้อ่าน `.env.local` ผ่าน `--dotenv .env.local` ใน `package.json` — **ค่าปริยายของ Nuxt คือ `.env`** ถ้าธงนี้หายไปจะกลับไปอ่านไฟล์ผิด ดู [environment-variables.md](../REFERENCE/environment-variables.md)

---

## Step 4: Start Development Server

```bash
npm run dev
```

You should see:

```text
✨ Nuxt DevTools Press Shift + Option + D to open DevTools
➜ Local:    http://localhost:3000/
```

---

## Step 5: Open in Browser

Visit **<http://localhost:3000>** and you should see:

1. **Login Page** with "Sign in with Google" button
2. Click button → Google OAuth popup
3. Sign in with your Google account
4. Redirected to **Dashboard** page

---

## Testing against the Firebase Emulator

`npm run dev` talks to the **production** Firestore and Auth. When a manual test needs to write, such as switching a user off or trying a write the rules should refuse, run the app against the local Emulator Suite instead. Nothing in this setup can reach `streamhub-1c27a`.

Turning an account off, or ending its sessions, works **only** here and on the deployed site. `npm run dev` answers `503 AUTH_MUTATION_DISABLED` without writing anything, because it would sign a real person out.

Requirements: JDK 21 (`brew install openjdk@21`; it is keg-only, so put `/opt/homebrew/opt/openjdk@21/bin` on `PATH` for the emulator terminal).

```bash
npm run emulators       # terminal 1: Auth :9099 and Firestore :8080, rules from firestore.rules, project demo-streamhub
npm run seed:emulator   # terminal 2: wipes the emulators, then creates the test accounts below
npm run dev:emulator    # terminal 3: the app, with .env.emulator instead of .env.local
```

Sign in with "ลงชื่อเข้าด้วย Google". The emulator's popup lists the seeded accounts:

| Account | Role | `isActive` |
|---|---|---|
| `admin.active@demo.test` | admin | `true` |
| `admin.inactive@demo.test` | admin | `false` |
| `user.plain@demo.test` | user | `true` |
| `target.on@demo.test` / `target.off@demo.test` | user | `true` / `false` |
| `legacy.noflag@demo.test` | user | field missing |

**Mock data.** `npm run seed:firestore` writes the JSON in `.data/` to the same emulator: eight collections, replacing whole documents with the same id. `seed:firestore:dry` prints what it would write, and `seed:firestore:clean` deletes the documents in those collections first, which removes the profiles `seed:emulator` made (run `seed:emulator` again for them). It works on the emulator only, in every mode. It exits 1 without writing when:

- the project is not `demo-*`, or a host is not a loopback IP and port (`localhost` is refused, because a name can resolve differently for the check and for the SDK)
- the shell exports a Google credential, `FIREBASE_CONFIG`, a proxy, or another project id. `--env-file` does not override exported variables, so unset the one it names
- either host does not answer as the emulator within 3 seconds per request
- the host or project the Firestore SDK resolved is not the one that was checked
- any of the eight files is not valid UTF-8, or holds a document id that is missing, contains `/`, breaks another Firestore id rule, or appears twice in that file. Every file is checked before the first delete or write

Two limits of what it does to the emulator:

- `seed:firestore:clean` deletes top-level documents only. A subcollection under a deleted document stays
- a run is many batches, not one transaction. If one fails, the batches before it stay, so the emulator may hold part of the data and some collections may be empty. The emulators keep nothing on disk, so restart them to start from nothing

**Rules tests.** `npm run test:rules` needs the same JDK but no running emulator: it starts the Firestore emulator itself, runs [tests/rules/](../../tests/rules/) against `firestore.rules`, and stops it. See [firestore-rules-tests.md](../REFERENCE/firestore-rules-tests.md).

**Guards.** The client, the Admin SDK and the seed script all go through `decideEmulatorEnv` ([emulatorEnv.ts](../../shared/utils/emulatorEnv.ts)). Each refuses to start unless:

- the project id starts with `demo-`
- both emulator hosts are loopback addresses

An emulator host set without the rest is refused, not ignored. Emulator mode is also refused outside dev.

Before it wipes anything, the seed script also checks that the two hosts answer as the emulators ([emulatorProbe.ts](../../scripts/emulatorProbe.ts)), using GET requests only:

- **Auth:** `authEmulator.ready` at `/`, and a `signIn` config at `/emulator/v1/projects/demo-streamhub/config`
- **Firestore:** `rules.files` at `/emulator/v1/projects/demo-streamhub:ruleCoverage`

Another service on 8080 or 9099 that answers with a bare 200, a 404 or a plain "Ok" is refused, with no DELETE sent. No request in the script follows a redirect (`redirect: 'error'`): the check, the wipe and the account sign-ups all stop on a 3xx. Without that, a 307 or 308 would replay a DELETE at whatever host it names. The emulators do not report which project they were started for, so the project is tied by the `demo-` check and these project-scoped paths. In emulator mode the CSP `frame-src` gains `http://<auth emulator>` (dev only). Without it the sign-in popup fails with "Auth Emulator Internal Error: No matching frame".

**Route tests on the emulator.** `npm run test:emulator` runs [tests/emulator/](../../tests/emulator/) against the running emulators: server route handlers called directly, on real Firestore transactions (contention, retries, a commit the server rejects), where `npm test` uses an in-memory fake. It reads `.env.emulator` only, never `.env.local`, and refuses to start under the same guards and probe as the seed script. It does not wipe anything: every doc it writes carries a per-run id. `npm test` leaves this folder out, so it needs no Java.

**What it is not.** A browser test against the emulator checks the app and the rules together. It does not replace checking the live ruleset after a rules deploy (`npm run rules:verify`).

## ✅ Verification

Your setup is complete if:

- ✅ Development server running on localhost:3000
- ✅ Login page loads without errors
- ✅ Google Sign-in button works
- ✅ Can sign in and see dashboard
- ✅ No red errors in browser console

---

## 🐛 Troubleshooting

**Port 3000 already in use?**

```bash
npm run dev -- --port 3001
```

**Firebase credentials not working?**

- Double-check `.env.local` has correct values
- Make sure keys don't have extra spaces
- See [Firebase Setup Guide](setup-firebase.md)

**Dependencies installation fails?**

```bash
rm -rf node_modules package-lock.json
npm install
```

**Still stuck?** → [See Troubleshooting Guide](../TROUBLESHOOTING/common-issues.md)

---

## 📚 Next Steps

1. **Understand the structure** → [Architecture Overview](../ARCHITECTURE/overview.md)
2. **Learn authentication flow** → [Authentication Guide](../GUIDES/authentication.md)
3. **Deploy to production** → [Deployment Guide](../OPERATIONS/deployment.md)
4. **Start contributing** → [Contributing Guide](../CONTRIBUTING/workflow.md)

---

## 🆘 Need Help?

- Check the [FAQ](../TROUBLESHOOTING/faq.md)
- Read [Common Issues](../TROUBLESHOOTING/common-issues.md)
- Ask in team Slack channel
