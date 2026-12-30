# Deployment to Production

> **Firestore rules do not deploy with anything else.** CI cannot push them — the service
> account lacks `firebaserules.googleapis.com` — so they go out by hand:
>
> ```bash
> firebase deploy --only firestore:rules --project streamhub-1c27a
> ```
>
> Run **`npm run rules:verify`** afterwards, and any time you want to know where things stand.
> It compares the ruleset Google is actually enforcing against `firestore.rules` and exits 1 if
> they differ. Without it, a rules change that was reviewed and merged but never deployed is
> indistinguishable from one that is live.

StreamHub deploys to **Firebase Hosting** (static SPA) + **Cloud Functions for Firebase 2nd gen** (Nitro server API routes).

## Architecture

```text
┌─────────────────────────────────────────────┐
│  Firebase Hosting (CDN)                     │
│  Serves: .output/public (SPA, assets)       │
│  Rewrites: /** → index.html (SPA routing)   │
│            /api/** → Cloud Function "server" │
├─────────────────────────────────────────────┤
│  Cloud Functions for Firebase (2nd gen)     │
│  Serves: .output/server (Nitro API routes)  │
│  Routes: /api/audit/*, /api/embed/*,        │
│          /api/mock/*, …                      │
└─────────────────────────────────────────────┘
```

### Browser caching of `/_nuxt/**`

[firebase.json](../../firebase.json) serves scripts, stylesheets and fonts as `no-cache`, and the SPA HTML as `no-cache, no-store`. `no-cache` lets the browser keep a file, but it has to ask Hosting before each use.

They used to be `immutable` for a year. That broke rollbacks (COD-GL07B-02): Hosting answers a file it does not have with `index.html` and picks headers by address, so the browser kept that page under the script's name and never asked again. Two ways led there: a cached chunk that named an old entry script, and a tab left open across a deploy that asked for a page chunk the new release no longer had. After a rollback the app was a white page, or one route showed "500", until a hard reload. A 404 does not help, because it carries the same header. [assetCache.test.ts](../../tests/config/assetCache.test.ts) fails if `immutable` comes back.

The price is one short question per file on every full page load. Moving between pages inside the app is not affected once a page's files are loaded.

Three plugins in [nuxt.config.ts](../../nuxt.config.ts) are the second layer. File names written into a chunk's `__vite__mapDeps` list do not affect that chunk's hash, so a cached chunk could name files of an older build (BUG-038):

- `streamhub:drop-entry-css-from-deps` — keeps the entry stylesheet and the entry script out of every deps list. Both are already in `<head>`. The build stops if Vite writes the list in another shape, or if the finished files still preload an entry
- `streamhub:chunk-hash-salt` — a constant mixed into every chunk hash. Changing it renames every script. It was changed on 2026-09-28 (#486) and on 2026-12-30
- `streamhub:css-name-tag` — a tag behind the content hash of every stylesheet: `profile.COYe358Z-r20261230.css`. Stylesheets are named after their own content, so the salt alone leaves their names as they were

Both values come from one constant, `ASSET_NAMES`, so that neither is forgotten. A new value renames every script and every stylesheet on the next deploy, and no browser uses an old copy. Images keep their names

**Tabs left open across a deploy** keep the old build in memory. `app/plugins/version-check.client.ts` fetches `/` after navigation, and when the tab regains focus, at most every 5 minutes. When the entry script differs from the one the tab loaded, `NewVersionBanner` offers "โหลดใหม่". The reload is not forced, so unsaved work is never lost. The first deploy that can show the banner is the one *after* the plugin shipped, because a tab needs the plugin in order to notice.

**Checking a UI fix after deploy:** test on a browser that showed the bug, with a normal reload (Cmd+R), not a hard reload. A hard reload bypasses the cache and hides the problem.

## CI/CD (Automated)

Deployment is automated via GitHub Actions:

- **Push to `main`** → auto-deploy to production (`deploy.yml`). A manual run (`workflow_dispatch`) deploys only from `main`; any other ref is skipped
- **Pull request** → checks only (`pr-checks.yml`): tests, lint, typechecks (app, server, scripts, tests), build. No secrets, no deploy
- **Pull request** → `rules-emulator.yml`: `firestore.rules` on the Firestore emulator (`npm run test:rules`). It installs a pinned Firebase CLI to run the emulator on `demo-streamhub` and nothing else, with no secrets. See [firestore-rules-tests.md](../REFERENCE/firestore-rules-tests.md)

`vue-tsc` is pinned exactly in `devDependencies` (3.3.8), and it uses the project's own TypeScript (5.9.3). PR CI runs it as `node_modules/.bin/vue-tsc`, never `npx vue-tsc`: npx runs whatever copy it can find — its own cache, or the latest release with the TypeScript that release brings — even with `--no`, and exits 0 when the project has none installed. Before the pin, CI got TypeScript 6.0.3 that way: its DOM lib added `scrollMargin` to `IntersectionObserver`, the mock in `useLazyLoad.test.ts` stopped implementing it, and the tests typecheck failed with no change in this repo (#550). A missing binary is exit 127 and fails the job, and [workflows.test.ts](../../tests/config/workflows.test.ts) fails if `npx vue-tsc` comes back. To upgrade, change the version in `package.json` and run the four typechecks locally (`npx vue-tsc` on your machine resolves the pinned copy) before pushing.

**Packages of the function** are named in the upload as `package-lock.json` of the commit has them, `firebase-functions` included, not as npm finds newest on the day. That Google's build installs those is expected and not verified. The code and pages that go up are compared with the ones the build of the same run wrote, the last time right before the credential. A refused step names a code: [functions-package.md](../REFERENCE/functions-package.md).

**PR CI never deploys.** `preview.yml` used to run `firebase deploy --only functions` against production on every PR push. Functions have no preview channel, so the last PR pushed replaced the live `server` function, five times in two hours on 2026-12-10 while `main` stayed put. The workflow was disabled the same day, production was redeployed from `main`, and the file was replaced by `pr-checks.yml`. [workflows.test.ts](../../tests/config/workflows.test.ts) fails if a PR workflow reads `secrets.*` or calls Firebase. The hosting preview could not sign in anyway, because its CSP `'self'` does not cover the auth domain.

**Owner settings, outside the repo.** The test cannot see these:

1. Create **Settings → Environments → `production`** with **Deployment branches: `main` only**. Add required reviewers if releases need an approval step.
2. Move `FIREBASE_SERVICE_ACCOUNT` and `FIREBASE_PROJECT_ID`, and the `NUXT_PUBLIC_*` build values if wanted, from repository secrets to that environment. Then delete the repository copies. Until then, any workflow file a branch adds can still read them on a PR.
3. Delete the disabled **Preview Deploy (PR)** workflow entry once this file is gone from every branch.

### Required GitHub Secrets

Set these in **Settings → Secrets and variables → Actions**:

| Secret | Description |
|--------|-------------|
| `FIREBASE_SERVICE_ACCOUNT` | Firebase service account key JSON (for CI deploy) |
| `FIREBASE_PROJECT_ID` | Firebase project ID |
| `NUXT_PUBLIC_FIREBASE_API_KEY` | Firebase client API key |
| `NUXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Firebase auth domain — **ต้องใช้ `web.app` domain** (ดูหมายเหตุด้านล่าง) |

> **⚠️ หมายเหตุ authDomain:** ต้องตั้งเป็น `streamhub-1c27a.web.app` ไม่ใช่ `streamhub-1c27a.firebaseapp.com`
> ถ้าใช้ `firebaseapp.com` Chrome Bounce Tracking Mitigation จะลบ state ทำให้ `getRedirectResult` return `null`
> และต้องเพิ่ม `https://streamhub-1c27a.web.app/__/auth/handler` ใน **Authorized redirect URIs**
> ใน [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials) ด้วย
| `NUXT_PUBLIC_FIREBASE_PROJECT_ID` | Firebase project ID |
| `NUXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | Firebase storage bucket |
| `NUXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Firebase messaging sender ID |
| `NUXT_PUBLIC_FIREBASE_APP_ID` | Firebase app ID |

### Generating `FIREBASE_SERVICE_ACCOUNT`

1. Go to [Firebase Console](https://console.firebase.google.com) → Project Settings → Service accounts
2. Click **Generate new private key**
3. Copy the entire JSON content as the secret value

## Manual Deploy

### Deploy ทุกอย่าง (Hosting + Functions) ผ่าน CI

Push to `main` → GitHub Actions build และ deploy ให้อัตโนมัติ เป็นวิธีหลักที่แนะนำ

### Deploy Hosting เท่านั้น จาก Local

ใช้เมื่อ CI deploy แล้ว production ยังแสดงโค้ดเก่า (chunk hash ไม่ตรง) หรือ hotfix เล็กน้อย:

```bash
bash scripts/deploy-hosting.sh
```

Script นี้จะ:

1. โหลด env vars จาก `.env.local` อัตโนมัติ
2. `npm run build`
3. `node scripts/generate-spa-index.mjs` (พร้อม Firebase config)
4. `firebase deploy --only hosting`

> **⚠️ อย่า** run `generate-spa-index.mjs` โดยตรงโดยไม่ set env vars — index.html จะมี apiKey ว่างเปล่าทำให้ login ไม่ได้

### Firestore Security Rules (Manual เท่านั้น)

CI service account **ไม่มีสิทธิ์** deploy Firestore rules ต้อง deploy มือเสมอ:

```bash
firebase deploy --only firestore:rules --project streamhub-1c27a
```

> **หมายเหตุ:** rules ไฟล์อยู่ที่ `firestore.rules` ใน root เพิ่ม section `"firestore"` ใน firebase.json ถ้าต้องการ (**แต่ CI จะ fail** เพราะ SA ไม่มีสิทธิ์ `firebaserules.googleapis.com`)

**ถ้า rules ชุดใหม่ปิดทางเขียนที่หน้าเว็บเวอร์ชันเดิมยังใช้อยู่ ให้ deploy rules เป็นอย่างสุดท้าย:**

1. merge → back-merge ไป `main` ⇒ CI deploy functions และ hosting ชุดที่ใช้ API ใหม่ (ถ้า CI แดงที่ขั้น "Verify deployment" ให้รัน `bash scripts/deploy-hosting.sh`)
2. ตรวจว่า entry ที่ใช้งานจริงเป็น build ใหม่: `curl -s https://streamhub-1c27a.web.app/ | grep -o 'entry[.][^"]*js'`
3. `firebase deploy --only firestore:rules --project streamhub-1c27a` แล้วรัน `npm run rules:verify`

ถ้า deploy rules ก่อน หน้าเวอร์ชันเดิมจะเขียนไม่ผ่านจนกว่า build ใหม่จะขึ้น ส่วนแท็บที่เปิดค้างไว้ตั้งแต่ก่อน deploy ยังรันโค้ดเดิมอยู่ ถ้าหน้านั้นกดแล้วได้ `permission-denied` ให้ reload (แถบเวอร์ชันใหม่ไม่บังคับ reload) — ตัวอย่างล่าสุดคือ `users.isActive` (TC 3.2.19)

**ปิด Hard Delete (PR-A2, TC 3.2.20)** ใช้ลำดับเดียวกัน แท็บเก่าที่ยังมีปุ่มลบจะได้ `permission-denied` ข้อมูลไม่เปลี่ยน และการล้าง reference ของผู้ใช้จะไม่เริ่ม เพราะโค้ดเดิมลบก่อนแล้วจึงล้าง

**ถ้าต้องถอย:**

- **Rules:** ห้ามถอยไปชุดที่อนุญาตให้ลบ ให้ออก rules ฉบับแก้ไขแทน
- **Rules ที่ตรวจบัญชี active (KR-1, KR-2):** ห้ามถอยไปชุดก่อนหน้าเช่นกัน เพราะบัญชีที่ปิดแล้วจะอ่านและเขียนได้อีก ถ้ามีคนเข้าได้แต่เห็นรายการว่างหรือหน้าโหลดไม่สำเร็จ ให้ตรวจว่า `isActive` ในโปรไฟล์เป็น boolean `true` แล้วแก้ที่โปรไฟล์ ชุดนี้ไม่ผูกกับลำดับ hosting เพราะ query ของแอปไม่เปลี่ยน แต่ต้องตรวจโปรไฟล์ที่ไม่มี `isActive` ก่อน deploy
- **Hosting:** การถอยไปก่อน PR-A2 ไม่ได้ปลอดภัยทุกด้าน ต้องดูผลสองข้อนี้ก่อนตัดสินใจ
  - **การลบ:** ปุ่มลบเดิมอาจกลับมาปรากฏ แต่กดแล้วถูกปฏิเสธ ตราบใดที่ rules ชุดที่ปิดการลบยังมีผลอยู่ ถ้า rules ชุดนั้นยังไม่ขึ้น การลบจะสำเร็จจริง
  - **สถานะโฟลเดอร์:** สวิตช์ `isActive` ใน `/admin/folders` อาจกลับมาปรากฏ และ**เปลี่ยนค่าได้จริง** เพราะ rules ยังให้ client แก้ฟิลด์นี้จนถึง R1 ซึ่งขัดกับมติที่ให้ซ่อนสวิตช์ไว้จนกว่า API, UI และการตรวจข้อมูลจะพร้อม

ถ้าแก้ไปข้างหน้าได้ ให้ออก hosting ฉบับแก้ไขแทนการถอย ถ้าจำเป็นต้องถอย ให้แจ้ง Admin ว่าห้ามใช้สวิตช์สถานะโฟลเดอร์ และตรวจว่ามีโฟลเดอร์ใดถูกเปลี่ยนสถานะระหว่างนั้นหรือไม่

**การเปิดรายงาน (PR-1a, TC 2.3.16)** เปลี่ยนเฉพาะ hosting และ functions ไม่มี rules

- token ของ embed ที่ออกก่อน deploy ใช้ไม่ได้ทันที ผู้ใช้ที่กำลังเปิดหน้าอยู่พอดีอาจเห็นกรอบรายงานตอบ 403 ให้โหลดหน้าใหม่ กระทบไม่เกิน 300 วินาที รายงานที่แสดงอยู่แล้วไม่กระทบ
- ถ้าต้องถอย functions: token รูปแบบใหม่ใช้กับโค้ดเดิมไม่ได้เช่นกัน ให้โหลดหน้าใหม่ และผลที่ตามมาคือแดชบอร์ดที่เก็บถาวรเปิดได้อีกครั้งสำหรับผู้ที่มีสิทธิ์ รวมถึงบัญชี Admin ที่ถูกปิดอ่าน audit log ได้อีก

### Workflow แดงโดยไม่มี step ไหนรันเลย — ปัญหาฝั่ง GitHub ไม่ใช่โค้ด

อาการ: run เป็น **`startup_failure`** หรือ job ถูก **cancelled** โดยที่ **step count = 0** และ
annotation เขียนว่า

```text
The job was not acquired by Runner of type hosted even after multiple attempts
```

แปลว่า **ไม่มี runner มารับงาน** — ไม่ใช่โค้ดพัง ไม่ใช่ workflow ผิด อย่าเสียเวลาไล่หาบั๊ก

**แยกให้ออกจากของจริง:**

| สัญญาณ | อ่านว่า |
|---|---|
| step count = **0** | ไม่เคยเริ่มรัน ⇒ ฝั่ง GitHub |
| มี step ที่รันแล้ว fail | ของเราจริง อ่าน log ต่อ |
| workflow ไฟล์เดิมเพิ่งผ่านเมื่อครู่ | ยิ่งชัดว่าเป็นฝั่ง GitHub |
| run ค้าง `queued` นานผิดปกติ | คิว/ความจุของ Actions |

**ทำอย่างไร:**

1. เช็ค <https://www.githubstatus.com/> ดูว่ามี incident ของ Actions ตรงกับเวลาที่ push ไหม
2. ถ้าใช่ **รอให้ GitHub ประกาศ recovery ก่อน** — re-run ระหว่าง incident ก็เข้าคิวเดิม
3. run ที่ค้างข้ามคืนจะไม่เริ่มเอง และ `gh run cancel` อาจตอบ `Cannot cancel a workflow run
   that is completed` ทั้งที่ยังแสดง `queued` — สถานะไม่ตรงกันเองเป็นเศษจาก incident ปล่อยไว้
4. ยิงใหม่ด้วย dispatch แทนการ push commit เปล่า:

   ```bash
   gh workflow run "Build & Deploy to Firebase" --ref main
   gh run watch <run-id> --exit-status
   ```

**อย่า deploy มือแทน** ถ้าการเปลี่ยนแปลงแตะฝั่ง server — `scripts/deploy-hosting.sh` ส่งแค่
hosting และ functions deploy จากเครื่องไม่ได้ (build และตรวจ package บน CI เท่านั้น) ⇒ จะได้ hosting กับ functions
คนละรุ่น ซึ่งแย่กว่ารอ

**เกิดขึ้นจริง 2026-08-26:** push `584ec03` เวลา 15:20 UTC ตกอยู่กลาง incident
"degraded availability for Actions" (15:11–18:01 UTC) · Docs 3 run กับ Preview 1 run แดงหมด
โดยไม่มี step ไหนรัน และ deploy ค้างคิว 10 ชั่วโมง · หลัง GitHub ยืนยัน recovery ยิง
`gh workflow run --ref main` ใหม่ ผ่านทุก step ทันที เนื้อหา commit เดิมไม่ได้แก้อะไรเลย
· ตรวจว่า prod เปลี่ยนจริงด้วย entry chunk: `curl -s <url>/ | grep -o '"#entry":"[^"]*"'`
ต้องเปลี่ยนจากค่าเดิม

### Service Account Key หมดอายุ / ไม่ถูกต้อง

ถ้า CI fail ด้วย `Failed to authenticate`:

1. ไปที่ [GCP Console → IAM → Service Accounts](https://console.cloud.google.com/iam-admin/serviceaccounts) → `firebase-adminsdk-fbsvc@streamhub-1c27a.iam.gserviceaccount.com`
2. Tab **Keys** → Add Key → JSON → Download
3. อัปเดต GitHub Secret `FIREBASE_SERVICE_ACCOUNT` ด้วย JSON content ทั้งหมด
4. ลบ key เก่าออกจาก GCP (ป้องกัน leak)

```bash
# Deploy ทุกอย่างด้วย manual (ถ้าต้องการ)
npm run build
export $(grep NUXT_PUBLIC .env.local | xargs)
export NUXT_PUBLIC_USE_FIRESTORE=true NUXT_PUBLIC_USE_JSON_MOCK=false
node scripts/generate-spa-index.mjs
firebase deploy
```

## Pre-deployment Checklist

- [ ] All tests passing (`npm test`)
- [ ] No console errors/warnings (ทดสอบด้วย role: user, moderator, admin)
- [ ] Environment variables set correctly ใน GitHub Secrets
- [ ] Firestore security rules อัปเดตแล้ว (deploy manual ถ้ามีเปลี่ยนแปลง)
- [ ] Firestore indexes deployed (`firebase deploy --only firestore:indexes`)
- [ ] หลัง CI deploy ตรวจสอบ smoke test pass ใน Actions log

## Custom Domain + SSL

1. Go to **Firebase Console → Hosting → Add custom domain**
2. Add your domain (e.g., `streamhub.app`)
3. Update DNS records as instructed by Firebase:
   - Add `TXT` record for domain verification
   - Add `A` records pointing to Firebase IPs
4. SSL certificate is **automatically provisioned** by Firebase (Let's Encrypt)
5. Wait for DNS propagation (can take up to 24 hours)

## Preview Channels

PRs no longer get a preview channel (see [CI/CD](#cicd-automated)). Channels left over from before 2026-12-10 expire on their own, within 3 days. To manage one by hand:

```bash
firebase hosting:channel:list
firebase hosting:channel:delete <channel-id>
```

## Rollback

```bash
# List recent deploys
firebase hosting:releases:list --limit 5

# Rollback to a previous release
firebase hosting:rollback
```

**Browser cache.** A rollback restores the headers of that release too:

- **To a release with `no-cache` assets:** nothing more to do.
- **To an older release, with `immutable` assets:** it works, but browsers can again keep a page under the name of a missing file. Before the next release, set `ASSET_NAMES` in [nuxt.config.ts](../../nuxt.config.ts) to a value never used before, for example the date. That renames the scripts and the stylesheets. Never release the build from before the rollback again, and never go back to an old value: the names would be the ones a browser may hold a page under, and the route shows "500" or has no styles.
- **A user who still sees a white page, "500" or a page without styles:** hard reload (Cmd+Shift+R, or Ctrl+Shift+R). `Clear-Site-Data: "cache"` did not help in Chrome.

## Environment Variables for Cloud Functions

For server-only secrets (Resend API key, Google service account), set them as Cloud Functions environment config:

```bash
# Set secrets for Cloud Functions (2nd gen uses Secret Manager)
firebase functions:secrets:set RESEND_API_KEY
firebase functions:secrets:set GOOGLE_SERVICE_ACCOUNT_KEY
```

---

## See Also

- [Versioning](versioning.md)
