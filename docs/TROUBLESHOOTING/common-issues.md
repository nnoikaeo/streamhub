# Common Issues & Solutions

## Issue: "Port 3000 already in use"

**Error:** `EADDRINUSE: address already in use :::3000`

**Solution:**

```bash
# Use different port
npm run dev -- --port 3001

# Or kill process on port 3000
# macOS/Linux
lsof -i :3000 | grep LISTEN | awk '{print $2}' | xargs kill -9

# Windows
netstat -ano | findstr :3000
taskkill /PID <PID> /F
```

---

## Issue: Firebase Credentials Not Working

**Error:** `Invalid API Key` or authentication fails

**Solution:**

1. Check `.env.local` file exists
2. Verify all keys are correct (copy-paste from Firebase Console)
3. Ensure no extra spaces or quotes
4. Restart dev server: `npm run dev`

---

## Issue: เปิดแดชบอร์ดบน localhost แล้วได้ `500` จาก `/api/embed/request` (แก้แล้ว 2026-08-21)

**อาการ** — หน้าแดชบอร์ดขึ้น placeholder "Looker dashboard embed URL not configured" ทั้งที่แดชบอร์ดตัวนั้นมี `lookerEmbedUrl` และ**เปิดบน production ได้ปกติ** ใน console:

```text
POST http://localhost:3000/api/embed/request?uid=... 500 (Server Error)
❌ [FirestoreService] getDashboardEmbedUrl error: FetchError: [POST] "/api/embed/request?uid=...": 500 Server Error
```

**สาเหตุ** — `nuxt dev` โหลด `.env` เป็นค่าปริยาย ไม่ใช่ `.env.local` และ `.env` **ไม่มี `GOOGLE_SERVICE_ACCOUNT_KEY`** ⇒ `ensureAdminInitialized()` ไม่ได้ credential ⇒ `getApps().length === 0` ⇒ [getAdminDb()](../../server/utils/firestoreAdmin.ts) คืน `null` ⇒ [request.post.ts](../../server/api/embed/request.post.ts) โยน `500 'Firestore not available'`

**ทำไมถึงหลอกตา** — ฝั่ง client ใช้ config สาธารณะคนละชุด จึงต่อ Firestore ได้ปกติ **ทุกหน้าอื่นทำงานหมด** พังเฉพาะ Nitro route ที่ต้องใช้ Admin SDK เท่านั้น (`/api/embed/*`, `/api/health`, `/api/audit/*`, `/api/invitations/*`) เป็นกับดักทรงเดียวกับ BUG-007

**วิธีเช็คเร็วสุด** — ดู `authDomain` ที่ console พิมพ์ตอนบูต ถ้าเป็น `…firebaseapp.com` แปลว่าอ่าน `.env` อยู่ ถ้าเป็น `…web.app` คืออ่าน `.env.local` ถูกแล้ว

**แก้แล้วที่ต้นทาง** — `package.json` เปลี่ยนเป็น `nuxt dev --dotenv .env.local` ⇒ dev server, `deploy-hosting.sh` และสคริปต์ใน `scripts/` อ่านไฟล์เดียวกันหมด ถ้าเจออาการนี้อีกให้เช็คว่าธง `--dotenv` ยังอยู่ไหม

> ⚠️ ผลข้างเคียงที่ต้องรู้: `.env.local` มีคีย์ Resend **ตัวจริง** ⇒ กดส่งคำเชิญบน localhost ตอนนี้**อีเมลออกจริง** ดู [environment-variables.md](../REFERENCE/environment-variables.md)

> ผลพลอยได้ที่ตามมาอีกอย่าง — พอ authDomain บน localhost เปลี่ยนจาก `…firebaseapp.com` เป็น `…web.app` **CSP บล็อก iframe ของ Firebase Auth** (`Framing 'https://…web.app/' violates … frame-src`) เพราะ [securityHeaders.ts](../../server/middleware/securityHeaders.ts) ฮาร์ดโค้ด `https://*.firebaseapp.com` ไว้ · แก้แล้วโดย derive origin จาก `authDomain` ใน runtimeConfig — prod ไม่เคยเจอเพราะ `'self'` ที่นั่นคือ authDomain พอดี

---

## Issue: แดชบอร์ด Looker ขึ้น "เข้าถึงรายงานไม่ได้" บน Safari ทุกเครื่อง (BUG-032, 2026-08-23)

**อาการ** — เปิดแดชบอร์ดบน Safari (macOS / iPhone / iPad รวมถึง Chrome และ Firefox บน iOS ซึ่งเป็น WebKit เหมือนกัน) แล้วในกรอบ iframe ขึ้นหน้าของ Looker เองว่า

```text
Data Studio
เข้าถึงรายงานไม่ได้
เว็บไซต์นี้ใช้คุกกี้จาก Google  อนุญาตคุกกี้ของบุคคลที่สาม เพื่อดำเนินการต่อ
```

**บน Chrome เดสก์ท็อปปกติดี** — นี่คือสิ่งที่ทำให้ปัญหานี้ซ่อนอยู่นาน

**อ่านอาการให้ถูกก่อน — Looker ขึ้นได้ 3 แบบ คนละสาเหตุ**

| ข้อความในกรอบ iframe | แปลว่า | แก้ที่ |
|---|---|---|
| "เว็บไซต์นี้ใช้คุกกี้จาก Google — อนุญาตคุกกี้ของบุคคลที่สาม" | Safari บล็อกคุกกี้ · รายงานยังแชร์แบบจำกัดสิทธิ์ | เปลี่ยนการแชร์เป็น "ใครมีลิงก์ก็ดูได้" |
| **"เจ้าของรายงานปิดใช้การดูในเว็บไซต์อื่น"** | แชร์ลิงก์แล้วแต่ **embedding ปิดอยู่** — ขึ้นทุกเบราว์เซอร์ ไม่เกี่ยวกับคุกกี้ | File > Embed report → Enable embedding |
| กรอบขาวเปล่า ไม่มีข้อความเลย | ไม่ใช่สองอันบน — บัญชีที่เปิดไม่มีสิทธิ์ในรายงานนั้นเลย หรือรายงานว่าง | ดูที่ตัวรายงานใน Looker |

> ช่อง Looker Studio URL ในกล่องแก้ไขแดชบอร์ดมี preview ในตัว ⇒ เห็นข้อความพวกนี้ได้ตั้งแต่ตอนวาง URL ก่อนกดบันทึก

**สาเหตุ** — Looker ยืนยันสิทธิ์ผู้ดูด้วยคุกกี้ของ Google ซึ่งใน iframe ของเราเป็น **คุกกี้บุคคลที่สาม** และ Safari บล็อกไว้โดยปริยาย ("ป้องกันการติดตามข้ามไซต์") · **ไม่ใช่ 403 ของ embed token** ถ้า token พังจะเป็นหน้า 403 ของเราเอง

**สิ่งที่ตัดทิ้งไปแล้ว (อย่าเสียเวลาซ้ำ)**

| ลองแล้ว | ผล |
|---|---|
| ล็อกอิน `lookerstudio.google.com` แบบ first-party บนเครื่องเดียวกัน | **ไม่ช่วย** — ไม่ใช่เรื่อง first-party interaction heuristic |
| ปิด "ป้องกันการติดตามข้ามไซต์" | ขึ้นทันที — ยืนยันว่าเป็นคุกกี้บุคคลที่สามล้วน ๆ (ใช้ยืนยันสาเหตุเท่านั้น ไม่ใช่ทางแก้ที่จะบอกผู้ใช้) |
| เติม `allow-storage-access-by-user-activation` ใน `sandbox` | อยู่ในโค้ดแล้วแต่ **วัดบน prod ไม่เปลี่ยนอะไร** — Looker ไม่เรียก `requestStorageAccess()` เอง |

**ทางแก้ที่ใช้ได้จริง** — ที่ตัวรายงานใน Looker Studio ต้องเปิด **สองสวิตช์**:

1. แชร์เป็น "ใครมีลิงก์ก็ดูได้"
2. **File > Embed report > Enable embedding**

ยืนยันบน iPad 9 แล้วว่ารายงานที่เปิดครบสองอย่างนี้แสดงผลได้ทั้งที่ "ป้องกันการติดตามข้ามไซต์" เปิดอยู่

> ⚠️ **รายงานที่แชร์ลิงก์แต่ไม่เปิด embedding = กรอบขาวทุกเบราว์เซอร์** รวม Chrome บนแมคที่ไม่บล็อกคุกกี้อะไรเลย · หน้าตาเหมือนอาการคุกกี้มาก เคยทำให้เกือบสรุปผิดว่าการแชร์ลิงก์ใช้ไม่ได้ · เช็คแยกด้วยการเปิด embed URL ตรง ๆ ในแท็บใหม่

> ⚠️ **ราคาที่ต้องจ่าย** — ใครถือลิงก์ Looker เปิดรายงานได้โดยไม่ผ่านสิทธิ์ของ StreamHub · ตัว URL ยังถูกปิดผนึกอยู่ใน embed token ไม่หลุดถึง client แต่ถ้าหลุดทางอื่นก็เปิดได้จริง ⇒ **ตัดสินใจเป็นรายรายงานตามความอ่อนไหวของข้อมูล**

**ผู้ใช้เจอแล้วต้องทำยังไง** — หน้าแดชบอร์ดมีแถบคำแนะนำขึ้นเองบนเบราว์เซอร์ WebKit ([browser.ts](../../app/utils/browser.ts)) บอกวิธีผ่อนคุกกี้ · แถบขึ้นกับรายงานที่ใช้งานได้ด้วย เพราะฝั่งเราแยกไม่ออกว่ารายงานไหนพัง (cross-origin) · กด ✕ ปิดถาวรได้

---

## Issue: Google Sheets ที่ฝังขึ้นหน้า "อนุญาตให้ Google ชีต เข้าถึงคุกกี้ที่จำเป็น" (2026-09-06)

**อาการ** — แดชบอร์ดชนิด Google Sheets เปิดบน Safari / iPhone / iPad แล้วในกรอบขึ้นหน้าของ Google เองว่า *"อนุญาตให้ Google ชีต เข้าถึงคุกกี้ที่จำเป็น"* พร้อมปุ่ม **"อนุญาตคุกกี้"** · **กดปุ่มนั้นแล้วตัน** ไม่ไปไหนต่อ · บน Chrome เดสก์ท็อปของคนที่เป็นเจ้าของชีต **เปิดได้ปกติ** จึงหลอกตาว่าไม่มีปัญหา

**สาเหตุ** — ชีตใบนั้น**ยังไม่ได้แชร์แบบ "ทุกคนที่มีลิงก์ (ผู้ดู)"** ⇒ Google ต้องยืนยันตัวผู้ดูด้วยคุกกี้ ซึ่งใน iframe เป็นคุกกี้บุคคลที่สามที่ Safari บล็อก · กลไกเดียวกับ [BUG-032 ของ Looker](#issue-แดชบอร์ด-looker-ขึ้น-เข้าถึงรายงานไม่ได้-บน-safari-ทุกเครื่อง-bug-032-2026-08-23) แต่คนละหน้าจอ

**ทางแก้ทางเดียว** — เปิดชีต → **Share** → General access → **ทุกคนที่มีลิงก์ (ผู้ดู)** · ต่างจาก Looker ตรงที่**ไม่มีสวิตช์ Enable embedding** ให้กด (Google ไม่ส่ง `X-Frame-Options` บน Sheets เลย) ⇒ มีสวิตช์เดียวต้องกด

**ระบบตรวจให้แล้ว ไม่ต้องเดา** — ช่อง Google Sheets URL ในฟอร์มยิง `POST /api/sheet/check-sharing` อัตโนมัติ (debounce 800ms) · เซิร์ฟเวอร์ขอ `export?format=csv` ของชีตนั้น **โดยไม่แนบ credential ใด ๆ** แล้วดูสถานะ:

| สถานะ | แปลว่า | ฟอร์มทำอะไร |
|---|---|---|
| 200 | แชร์ลิงก์แล้ว ฝังได้ | บันทึกได้ พร้อมคำเตือนเรื่องดาวน์โหลดทั้งไฟล์ |
| 401 | ยังไม่ได้แชร์ลิงก์ | **บล็อกการบันทึก** (BUG-034) |
| ยิงไม่ถึง Google | ตอบไม่ได้ | ไม่บล็อก แต่บอกว่าตรวจไม่ได้ |

> ⚠️ **ราคาที่ต้องจ่าย หนักกว่าของ Looker** — ลิงก์ที่แชร์แล้วตอบ `export?format=csv|xlsx|pdf` และ `gviz` ให้คนที่ไม่ล็อกอิน ⇒ ลิงก์หลุด = **ได้ทั้งไฟล์** ไม่ใช่แค่รายงานที่ render แล้ว · ชีตที่มีข้อมูลอ่อนไหวต้องให้เจ้าของข้อมูลตัดสินก่อน ไม่ใช่ตัดสินตอนเพิ่มแดชบอร์ด — ดู [looker-sharing-policy.md](../OPERATIONS/looker-sharing-policy.md)

> ⚠️ **โหมด `full` (ค่าเริ่มต้น) และ `interactive` ฝัง `/edit`** ⇒ คนที่มีสิทธิ์แก้ไขบนชีตนั้นแก้ได้จริงผ่านกรอบ บน Chrome และ Safari เดสก์ท็อป · มือถืออ่านอย่างเดียว · ถ้าไม่ต้องการให้แก้ผ่านกรอบเลย ให้เลือกโหมด `view` — ตารางว่าอะไรทำได้ที่ไหนอยู่ใน [google-sheets-embeds.md](../REFERENCE/google-sheets-embeds.md)

**แถบเตือนของชีตขึ้นเฉพาะบนมือถือ** — ต่างจาก Looker ที่ขึ้นบน WebKit ทั้งหมด เพราะชีตที่แชร์ลิงก์แล้วเปิดและแก้ได้บน Safari เดสก์ท็อปตามปกติ (หลัง #477) · สิ่งเดียวที่อ่านอย่างเดียวคือมือถือ ซึ่ง Google ส่งหน้าเวอร์ชันมือถือให้

---

## Issue: Google Sheets ที่ฝังเป็นกรอบขาวว่างบน Safari / iPhone แต่ Chrome ปกติ (BUG-036, แก้แล้ว PR #477)

**อาการ** — แดชบอร์ดชนิดชีตเป็นกรอบขาว ไม่มีข้อความอะไรในกรอบ เฉพาะ Safari และทุกเบราว์เซอร์บน iPhone · Chrome เปิดได้ปกติ · Web Inspector แสดง:

```text
Refused to load https://accounts.google.com/ServiceLogin?service=wise&passive=1209600&…&continue=https://docs.google.com/spreadsheets/d/…/edit… because it does not appear in the frame-src directive of the Content Security Policy.
```

**สาเหตุ** — กรอบที่ยังไม่มีเซสชัน Google ถูก Google พาผ่าน `accounts.google.com/ServiceLogin?passive=…` ก่อนเปิดชีต · CSP ตรวจ `frame-src` ทุกช่วงของ redirect และ `accounts.google.com` ไม่อยู่ในลิสต์ ⇒ กรอบหยุดอยู่ตรงนั้น · Chrome ไม่เจอเพราะส่งคุกกี้ Google เข้ากรอบได้ ไม่ต้องเช็ก

**ทางแก้** — `https://accounts.google.com` ต้องอยู่ใน `frame-src` **ทั้งสองที่**: [securityHeaders.ts](../../server/middleware/securityHeaders.ts) และ [firebase.json](../../firebase.json) · ถ้าอาการกลับมา ให้ `curl -sI https://streamhub-1c27a.web.app/dashboard/view/<id> | grep -i content-security` ดูว่าโดเมนนี้ยังอยู่ไหม

> ⚠️ **ทดสอบบน prod เท่านั้น** — localhost ไม่ถูกพาไป passive sign-in แม้ CSP จะเหมือนกัน · preview URL ของ PR ก็ใช้ไม่ได้ เพราะล็อกอินบน preview ไม่ได้

> **อ่านผิดได้ง่าย** — ถ้าหลังแก้แล้ว Safari เปิดได้แต่แก้ไขไม่ได้ ให้ลองบัญชีเดียวกันบน Chrome ก่อน: แท็บที่มีแม่กุญแจ หรือบัญชีที่เป็นผู้ดูบนชีต แก้ไม่ได้ทุกเบราว์เซอร์ · error `frame-ancestors` ของ `drivesharing` / `hovercard` / `RotateCookiesPage` และฟอนต์ `filesystem:` เป็นเสียงรบกวน ไม่ใช่สาเหตุ

---

## Issue: หลัง deploy ปุ่มหรือหน้าตาบางส่วนกลับไปเป็นแบบเก่า และ hard reload แล้วหาย (BUG-038, แก้แล้ว PR #486)

**อาการ** — ปุ่มที่แก้ไปแล้วกลับมาหน้าตาเดิม เช่นตัวเลือกใน SegmentedControl ทึบน้ำเงินทุกตัว · กด Cmd+Shift+R แล้วหาย แต่พอเปิดแดชบอร์ดแล้วกด ← กลับมาก็เป็นอีก · lint / typecheck / เทสต์ผ่านหมด

**ตรวจ** — DevTools → Styles ที่ปุ่มนั้น ดูชื่อไฟล์ทางขวาของกฎที่ชนะ แล้วเทียบกับที่ prod ส่งจริง:

```bash
curl -s https://streamhub-1c27a.web.app/ | grep -o 'entry[.][^"]*css'
```

ถ้าชื่อไม่ตรง (รอบนั้นคือ `entry.CAY3gK_G.css` ซึ่งไม่มีบนเซิร์ฟเวอร์แล้ว) ⇒ เบราว์เซอร์ใช้ CSS เก่าจาก cache ของตัวเอง

**สาเหตุ** — Vite เขียนชื่อไฟล์ลงรายการ `__vite__mapDeps` ของ chunk **หลัง** hash ชื่อ chunk ⇒ แก้ CSS อย่างเดียว chunk ได้เนื้อหาใหม่แต่ชื่อเดิม · ตอนนั้น Hosting ตั้ง `/_nuxt/**` เป็น `immutable` 1 ปี (ตอนนี้เป็น `no-cache`) ⇒ เบราว์เซอร์ที่ถือ chunk เก่าแทรก `entry.*.css` เก่าต่อท้ายตัวปัจจุบันทุกครั้งที่ dynamic import นั้นทำงาน

**ทางแก้ (อยู่ใน build แล้ว)** — plugin `streamhub:drop-entry-css-from-deps` ใน [nuxt.config.ts](../../nuxt.config.ts) · ถ้าอาการกลับมาทั้งที่ plugin ยังอยู่ ให้ไล่ JS บน prod ว่ามี chunk ไหนอ้าง `entry.*.css` · ถ้าต้องล้าง script และ CSS ใน cache ของผู้ใช้ทุกคนอีกรอบ ให้เปลี่ยนค่า `ASSET_NAMES` · ประวัติเต็มอยู่ที่ BUG-038 ใน [manual-test-plan.md](../OPERATIONS/manual-test-plan.md)

> ⚠️ **ทดสอบการแก้ด้วย reload ธรรมดา (Cmd+R)** บนเบราว์เซอร์ที่เคยเจอ — hard reload ข้าม cache จึงทำให้ดูเหมือนหายทั้งที่ยังไม่ได้แก้

---

## Issue: หลัง rollback หน้าขาว ขึ้น "500" หรือหน้าไม่มีสไตล์ และ hard reload แล้วหาย (COD-GL07B-02)

**อาการ** — หลังถอย hosting ไปรุ่นก่อน ผู้ใช้บางคนเจอหน้าขาวทั้งแอป หรือบางหน้าขึ้น "500" · reload ปกติไม่หาย แต่ Cmd+Shift+R หาย · Console มี `Failed to load module script … MIME type of "text/html"`

**สาเหตุ** — Hosting ตอบไฟล์ที่ไม่มีด้วย `index.html` · ไฟล์ JS และ CSS เคยเป็น `immutable` 1 ปี เบราว์เซอร์จึงเก็บหน้า HTML นั้นไว้ใต้ชื่อไฟล์ JS และไม่ถามเซิร์ฟเวอร์อีก เมื่อ rollback ไปรุ่นที่ใช้ไฟล์ชื่อนั้นจึงพัง

**ทางแก้** — [firebase.json](../../firebase.json) ใช้ `no-cache` กับ JS, CSS และฟอนต์แล้ว ห้ามเปลี่ยนกลับเป็น `immutable` · ผู้ใช้ที่ยังเจอให้ hard reload หนึ่งครั้ง

**หลัง rollback ไปรุ่นที่ยังเป็น `immutable`** — ก่อนออกรุ่นถัดไป ให้เปลี่ยน `ASSET_NAMES` ใน [nuxt.config.ts](../../nuxt.config.ts) เป็นค่าที่ไม่เคยใช้ ค่านี้เปลี่ยนชื่อทั้ง JS (salt) และ CSS (tag) เพราะชื่อ CSS มาจากเนื้อหาไฟล์ salt อย่างเดียวจึงไม่พอ และหน้าจะไม่มีสไตล์ (COD-GL08B-02) · ขั้นตอนเต็มอยู่ใน [deployment.md](../OPERATIONS/deployment.md#rollback)

---

## Issue: Explorer บน iPad ไม่แสดงชื่อโฟลเดอร์/แดชบอร์ด (BUG-037, แก้แล้ว PR #482)

**อาการ** — `/admin/explorer` บน iPad แนวนอน แถวมีแต่ไอคอน แท็ก ประเภท สถานะ ไม่มีชื่อ · หัวคอลัมน์ "ชื่อ" หายใต้ "ผู้ดูแล" · ปุ่ม 🗑️ หลุดขอบขวา

**สาเหตุ** — grid เดิม `1fr 160px 130px 110px 120px` คอลัมน์คงที่รวม 520px แต่แผงขวาบน iPad กว้างราว 515px ⇒ `1fr` = 0

**ทางแก้** — คอลัมน์ชื่อ `minmax(12rem, 1fr)` · container query ซ่อนคอลัมน์ประเภทเมื่อแผงแคบกว่า 720px · ถ้าเพิ่มคอลัมน์ใหม่ใน [ExplorerContentsPanel.vue](../../app/components/admin/ExplorerContentsPanel.vue) ให้ลองที่แผงกว้าง ~516px เสมอ

---

## Issue: Google Sign-in Popup และ error COOP ใน console

**Error:** `Cross-Origin-Opener-Policy policy would block the window.closed call` (ขึ้นซ้ำหลายบรรทัดระหว่าง login)

**Cause:** login ทุกทาง — `/login` และ `/invite/accept` — ใช้ `signInWithPopup` ([useAuth.ts](../../app/composables/useAuth.ts)) หน้า Google ใน popup ส่ง COOP header ที่ทำให้ Firebase อ่าน `popup.closed` ไม่ได้ ข้อความนี้จึงขึ้นทุกครั้ง **ไม่ใช่ตัวทำให้ login ล้ม** — ผลการ login ยังส่งกลับมาได้ (เอกสารนี้เคยบอกว่าโปรเจกต์ใช้ `signInWithRedirect` — ไม่จริงแล้ว ไม่มีโค้ด redirect เหลือใน `app/`)

**ผลข้างเคียงที่เจอจริง:** เพราะ Firebase มองไม่เห็นว่า popup ถูกปิดหรือยัง หน้าเราจึงรอไปเรื่อย ๆ ถ้า popup ไปอยู่**หลังหน้าต่างหลัก** — บัญชี Google ที่เพิ่งสร้างมีหน้ายินยอมเพิ่มอีกหนึ่งขั้นใน popup ทำให้เจอบ่อย ดูหัวข้อถัดไป

---

## Issue: ผู้ใช้ใหม่ค้างที่ "กำลังตั้งค่าบัญชี..." หลังกดรับคำเชิญ

**อาการ:** กด "ลงชื่อเข้าด้วย Google เพื่อยอมรับ" แล้วหน้าหมุนอยู่ที่ "กำลังตั้งค่าบัญชี..." นานเกินนาที · console มีแต่ error COOP (หัวข้อบน) · ใน Firebase Auth ยังไม่มีบัญชีนั้น และคำเชิญยัง `pending` — แปลว่า popup ยังไม่เสร็จ ไม่ใช่ server ค้าง

**Cause:** popup ของ Google ยังเปิดรออยู่หลังหน้าต่าง Chrome (มักเป็นหน้ายินยอมของบัญชีใหม่) หรือถูกปิดไปแล้วโดยที่หน้าเรารู้ไม่ได้ — เจอจริงตอนทดสอบ TC 3.9.11 บน prod 2026-12-01 (BUG-045 ใน [manual-test-plan.md](../OPERATIONS/manual-test-plan.md#8-known-bugs))

**ตั้งแต่ BUG-045 แก้แล้ว (PR #534, prod 2026-12-08 · ยืนยัน TC 3.9.23):** หัวข้อระหว่างรอเปลี่ยนเป็น "กำลังรอการลงชื่อเข้าด้วย Google..." และเกิน 10 วินาทีหน้าจะขึ้นกล่อง "ไม่เห็นหน้าต่าง Google?" พร้อมปุ่ม "เปิดหน้าต่าง Google อีกครั้ง" (ปิด popup เดิมให้เอง) — ถ้าผู้ใช้ยังเห็น "กำลังตั้งค่าบัญชี..." ค้าง แปลว่า popup เสร็จแล้วและค้างที่การเรียก `/api/invitations/accept` ไม่ใช่เรื่อง popup · ผู้ใช้ที่ยังเปิดแท็บ build เก่าค้างอยู่จะไม่เห็นกล่องนี้ ใช้ขั้นตอนด้านล่าง

**คำแนะนำให้ผู้ใช้:**

1. หาหน้าต่าง "Sign in – Google Accounts" — เมนู Window ของ Chrome หรือ Cmd+` (Windows: Alt+Tab) แล้วทำให้จบ (เลือกบัญชี → ยินยอม/Continue) หน้าเราจะไปต่อเอง
2. ไม่เจอ หรือเผลอปิดไปแล้ว → กด "เปิดหน้าต่าง Google อีกครั้ง" (หรือโหลดหน้าคำเชิญใหม่แล้วกดปุ่มแรก) — ทำซ้ำได้ คำเชิญยังไม่ถูกใช้จนกว่าจะรับสำเร็จ
3. Chrome บล็อก popup (ไอคอนขวาสุดของช่อง URL) → อนุญาต popup ของ `streamhub-1c27a.web.app` ก่อน

ฝั่ง admin เช็คได้ว่าเกิดอะไร: คำเชิญยัง "รอตอบรับ" = ยังไม่เสร็จ ให้ผู้ใช้ลองใหม่ได้เลย ไม่ต้องส่งคำเชิญใหม่

---

## Issue: Google Sign-in Error 400: redirect_uri_mismatch

**Error:** `redirect_uri=https://streamhub-1c27a.web.app/__/auth/handler — Error 400: redirect_uri_mismatch`

**Cause:** `authDomain` ใน Firebase config ถูกเปลี่ยนเป็น `web.app` แต่ Google Cloud Console ยังไม่มี redirect URI ใหม่

**Solution:**

1. ไปที่ [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials)
2. แก้ OAuth 2.0 Client ID ที่ใช้อยู่
3. ใต้ **Authorized redirect URIs** → เพิ่ม `https://streamhub-1c27a.web.app/__/auth/handler`
4. Save

---

## Issue: Google Sign-in Popup Blocked (localhost)

**Error:** "Popup blocked" in browser

**Solution:**

- localhost ใช้ popup ได้ตามปกติ (ปัญหานี้เกิดเฉพาะ production ดูหัวข้อด้านบน)
- ถ้าถูกบล็อกบน localhost → Allow popups for localhost:3000 ใน browser settings

---

## Issue: "Page shows blank/white screen"

**Solution:**

1. Check browser console (F12) for errors
2. Verify dev server is running (`npm run dev`)
3. Hard refresh: Ctrl+Shift+R (or Cmd+Shift+R)
4. Clear browser cache
5. Check `.nuxt/` folder exists

---

## Issue: TypeScript Errors in IDE

**Solution:**

```bash
# Restart TypeScript server (VS Code)
Cmd+Shift+P → "TypeScript: Restart TS Server"

# Or regenerate types
npm run dev
# Wait for build to finish
```

---

## Issue: Hot Module Replacement (HMR) Not Working

**Error:** Changes don't auto-reload

**Solution:**

1. Check dev server terminal
2. Restart: `npm run dev`
3. Clear `.nuxt/` folder: `rm -rf .nuxt`
4. Reinstall: `npm install`

---

## Issue: Build Fails: "Cannot find module"

**Solution:**

```bash
# Clear build cache
rm -rf .nuxt .output node_modules

# Reinstall
npm install

# Build again
npm run build
```

---

## Issue: Middleware Not Protecting Routes

**Error:** Can access dashboard without logging in

**Solution:**

- Check middleware is defined in page: `definePageMeta({ middleware: 'auth' })`
- Verify auth store has correct state
- Check browser console for middleware logs

---

## Issue: Firestore Rules หมดอายุ — Login ไม่ได้

**อาการ:** Login สำเร็จแต่หน้าแรกแสดง "สิทธิ์การเข้าถึงถูกปฏิเสธ" หรือ console แสดง `Missing or insufficient permissions`

**สาเหตุ:** Firebase Firestore ใช้ "30-day trial rules" ที่หมดอายุอัตโนมัติ และ project ไม่มีไฟล์ `firestore.rules`

**วิธีแก้:**

1. ตรวจสอบ rules ปัจจุบันใน Firebase Console → Firestore → Rules
2. ถ้า rules มีข้อความ `allow read, write: if request.time < timestamp.date(...)` และวันที่ผ่านไปแล้ว → rules หมดอายุ
3. Deploy rules จาก `firestore.rules` ใน project root:

   ```bash
   firebase deploy --only firestore:rules --project streamhub-1c27a
   ```

4. CI **ไม่สามารถ** deploy rules ได้ (SA ขาดสิทธิ์ `firebaserules.googleapis.com`) ต้อง deploy มือเสมอ

---

## Issue: CI ล้มที่ `Build failed with status: EXPIRED`

**อาการ:** งาน Deploy to Firebase ล้ม ท้าย log เป็น

```text
i  functions: updating Node.js 22 (2nd Gen) function server(us-central1)...
Build failed with status: EXPIRED and message: An unexpected error occurred.
⚠  functions: Deploys failed. Skipping deletes.
Error: There was an error deploying functions
```

**สาเหตุ:** ไม่ใช่ build error — `EXPIRED` คือ Cloud Build ค้างคิวจนหมดอายุก่อนได้เริ่ม เป็นอาการฝั่ง capacity ของ us-central1 ถ้าโค้ดพังจริงจะขึ้น `FAILURE` พร้อม log คอมไพล์แทน

**พิสูจน์ให้เห็นตัวเลข:**

```bash
npm run cloudbuild:status              # 15 build ล่าสุด พร้อมเวลารอคิว/เวลารัน
npm run cloudbuild:status -- <buildId> # รายละเอียด build เดียว (id อยู่ใน log ของ CI)
```

deploy ที่ปกติของโปรเจกต์นี้ **รอคิว ~1 วินาที รัน ~40 วินาที** ถ้าเห็น `queued ~600s / ran 0s / EXPIRED` แปลว่า build ไม่เคยได้ worker เลย — เป็นเรื่อง capacity ฝั่ง Google ไม่ใช่โค้ด และ `statusDetail` กับ `failureInfo` จะว่างทั้งคู่ (ถ้า build พังจริงจะมีข้อความอยู่ในนั้น)

**เช็คซ้ำอีกทาง:** ถ้า commit ที่ล้มไม่ได้แตะโค้ดแอปเลย (เช่น แก้แต่ docs) แล้วรอบก่อนหน้าสำเร็จ = ยืนยันว่าเป็นเรื่อง infra

```bash
git diff <live-revision> <HEAD> -- app server nuxt.config.ts package.json   # ว่าง = ไม่มีอะไรค้าง deploy
```

**prod พังไหม:** ไม่ — hosting deploy ไปแล้ว (`hosting: file upload complete` มาก่อนขั้น functions) ส่วน functions ที่ deploy ไม่สำเร็จจะ**คงเวอร์ชันเดิมไว้** ไม่ได้ถูกลบหรือทับ

**วิธีแก้:** rerun งานที่ล้ม ไม่ต้องแก้โค้ด

```bash
gh run list --branch main --limit 3
gh run rerun <run-id> --failed
gh run watch <run-id> --exit-status
```

**ตรวจว่า functions ยังมีชีวิต:**

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://streamhub-1c27a.web.app/
curl -s https://streamhub-1c27a.web.app/api/livez     # {"status":"ok"} = function ตอบอยู่ (มีหลัง release PR-1a)
curl -s https://streamhub-1c27a.web.app/api/health    # 401 Unauthorized = function ตอบอยู่ ปกติ
```

> เกิดจริง 2026-08-04 บน commit d4f87d5 (docs อย่างเดียว) — rerun ผ่านทันทีโดยไม่แตะโค้ด

---

## Issue: Production แสดงโค้ดเก่าหลัง CI Deploy

**อาการ:** หลัง CI สำเร็จ แต่ browser ยังแสดง console error เก่า / UI ไม่อัปเดต แม้จะ Hard Refresh (Cmd+Shift+R) แล้ว

**สาเหตุ:** Vite chunk hash บน Linux (CI) กับ macOS (local) ต่างกัน บางครั้ง CI produce chunk ชื่อเดิมแต่ content ต่างกัน หรือ Firebase CDN ยังไม่ propagate

**วิธีตรวจสอบ:**

```bash
# เปรียบเทียบ entry chunk ระหว่าง production กับ local build
curl -s "https://streamhub-1c27a.web.app/" | grep -o '"#entry":"[^"]*"'
cat .output/public/index.html | grep -o '"#entry":"[^"]*"'
```

ถ้า hash ไม่ตรงกัน → production ยังใช้โค้ดเก่า

**วิธีแก้:** Deploy hosting จาก local:

```bash
bash scripts/deploy-hosting.sh
```

---

## Issue: `Firebase: Error (auth/invalid-api-key)` หลัง Deploy จาก Local

**อาการ:** หลัง deploy hosting จาก local เอง หน้า login แสดง blank/500 พร้อม error `Firebase: Error (auth/invalid-api-key)`

**สาเหตุ:** `generate-spa-index.mjs` ไม่ได้รับ env vars → เขียน `apiKey: ""` ลงใน index.html

**วิธีแก้:** ใช้ `scripts/deploy-hosting.sh` ซึ่งโหลด `.env.local` อัตโนมัติ แทนการ run คำสั่งแยก

```bash
# ✅ ถูกต้อง
bash scripts/deploy-hosting.sh

# ❌ อันตราย (ไม่มี env vars)
npm run build && firebase deploy --only hosting
```

---

## Issue: Firestore Rules Error

**Error:** "Permission denied" when accessing Firestore

**Solution:**

1. Go to Firebase Console → Firestore
2. Click "Rules" tab
3. Ensure rules match your use case
4. Test with Firestore Emulator locally

---

## Issue: CORS Error (Cross-Origin)

**Error:** `No 'Access-Control-Allow-Origin'`

**Solution:**

- This shouldn't happen with Firebase (handles CORS)
- Check if using custom API endpoint
- Verify origin is whitelisted

---

## Issue: Slow Performance / Lag

**Solution:**

1. Check network throttling in DevTools
2. Profile with Chrome DevTools (Performance tab)
3. Check Firestore queries are indexed
4. Reduce component re-renders with `computed` / `memo`

---

## Issue: GitHub Push Fails

**Error:** `Permission denied (publickey)`

**Solution:**

```bash
# Generate SSH key
ssh-keygen -t ed25519 -C "your@email.com"

# Add to GitHub account
cat ~/.ssh/id_ed25519.pub

# Go to GitHub Settings → SSH Keys → Add

# Test connection
ssh -T git@github.com
```

---

## Issue: Can't Log Out

**Error:** Logout button doesn't work

**Solution:**

- Check browser console for errors
- Verify `logout()` function is called
- Check Firebase session cleared

---

## Issue: แก้ไข "รหัสบริษัท (Code)" ใน `/admin/companies` ไม่ได้

**อาการ:** ช่อง Code เป็นสีเทา แก้ไม่ได้ในโหมดแก้ไข (ตอนสร้างใหม่แก้ได้)

**สาเหตุ:** ไม่ใช่บั๊ก — `code` คือ **document id ของ Firestore** (`useAdminCompanies` ตั้ง `idKey: 'code'` แล้ว `useAdminResource.create` เขียนด้วย `setDoc(docId=code)`) Firestore ไม่มีคำสั่ง rename document id ฟอร์มจึงล็อกไว้ เหมือน `slug` ของแท็กและ `code` ของ region

**วิธีเปลี่ยนรหัส:** ใช้สคริปต์ที่ทำ copy → repoint → delete ใน batch เดียว (atomic)

```bash
node scripts/migrate-company-code.mjs ORAY OAYT            # dry run — ไม่เขียนอะไร
node scripts/migrate-company-code.mjs ORAY OAYT --apply    # เขียนจริง
npm run audit:orphans                                       # ตรวจ dangling ref
```

สคริปต์จะ **ปฏิเสธที่จะรัน** ถ้าเจอ reference ที่มันย้ายไม่เป็น (dashboards / folders / groups ถือรหัสเก่าอยู่) และจะ**ไม่แก้** `invitations` (เป็นประวัติคำเชิญ) กับ `audit-log` (audit trail ต้องคงเดิม) — ทั้งสองอย่างถูกรายงานออกมาให้เห็นว่าเหลืออะไรไว้บ้าง

> ทำแบบเดียวกันด้วยมือได้ แต่ต้อง **ย้ายผู้ใช้ก่อนลบบริษัทเก่า** เสมอ ไม่งั้น `user.company` จะชี้ไปยังบริษัทที่ไม่มีอยู่ — `npm run audit:orphans` จับเคสนี้ให้ (check ข้อ 5)

---

## Issue: Zoom out ของเบราว์เซอร์ไม่มีผลกับแดชบอร์ด

**อาการ:** อยู่หน้า `/dashboard/view/[id]` กด `Cmd -` / `Ctrl -` แล้วแดชบอร์ดเหมือนเดิมเป๊ะ ทั้งที่ตัวเลข zoom ในเบราว์เซอร์เปลี่ยนเป็น 67%

**สาเหตุ:** ไม่ใช่บั๊ก — layout ของหน้านี้เป็นสัดส่วนล้วน (`.view-page` 100% → `.is-fullscreen` fixed inset 0 → `.embed-iframe` 100%) และ Looker Studio embed จะ **scale รายงานให้พอดีความกว้าง iframe เสมอ**

1. zoom out ทำให้ viewport (หน่วย CSS px) ใหญ่ขึ้น
2. iframe กว้างขึ้นตามสัดส่วนเดียวกัน
3. Looker ขยายรายงานกลับด้วยตัวคูณเดิม
4. ผลบนจอ = เท่าเดิม

สัดส่วนที่เห็น = `ความสูง container ÷ (ความกว้าง container × aspect ของรายงาน)` — ไม่ขึ้นกับระดับ zoom เลย

**วิธีแก้:** ใช้ **ปุ่ม zoom ในแอป** (`− / % / +`) ในแถบ header ของหน้า view (ช่วง 40–100%) — มันคงความกว้าง iframe ไว้เท่าเดิมแต่เพิ่มความสูงเป็น `100%/z` แล้ว `scale(z)` ลง ความสูงส่วนเกินจึงกลายเป็นแถวที่มองเห็นเพิ่ม ค่า zoom เก็บใน `localStorage` (`streamhub:embed-zoom`)

> ⚠️ ถ้าจะแก้โค้ดส่วนนี้: **ห้าม scale แบบสมมาตร** (ย่อทั้งกว้างและสูงด้วย `100%/z`) เพราะจะได้ผลเหมือน browser zoom คือไม่มีอะไรเปลี่ยน

**อยากได้พื้นที่แนวตั้งเพิ่ม:** กดปุ่ม "เต็มจอ" (Fullscreen API) — ออกด้วยปุ่ม "ย่อ" หรือ `Esc`

---

## Issue: `?company=` filter คืนลิสต์ว่างเสมอ (แก้แล้ว PR #359)

**อาการ:** เรียก `GET /api/mock/dashboards?company=STTH` แบบไม่ส่ง `uid` (เส้นทาง fallback ที่หน้า admin ใช้) แล้วได้ `data: []` ทุกบริษัท ทั้งที่มีแดชบอร์ดที่ให้สิทธิ์บริษัทนั้นอยู่จริง

**สาเหตุ:** handler เขียนว่า

```ts
filtered = filtered.filter((d) => d.access?.company?.[companyFilter])
```

`access.company` เป็น **array ของ company code** (`["STTH"]`) ไม่ใช่ map — index array ด้วยสตริงได้ `undefined` เสมอ ตัวกรองจึงตัดทุกแถวทิ้ง `server/utils/companyAccess.ts:122` ใช้ `.includes()` ถูกมาตลอด

**ทำไมไม่มีใครเห็น:** ข้อมูลในไฟล์นี้ถูก cast เป็น `any[]` ตัวตรวจสอบจึงเงียบสนิท bug โผล่ทันทีที่ใส่ type ให้ `readJSON<Dashboard>()` — ดู [Coding Standards § Avoiding `any`](../CONTRIBUTING/coding-standards.md#avoiding-any)

**แก้แล้ว:** เปลี่ยนเป็น `.includes(companyFilter)` ครอบด้วย `tests/server/dashboardsList.test.ts` (ยืนยันแล้วว่า test พังกับโค้ดเก่า)

> บทเรียน: `as any[]` บนผลลัพธ์ของ `readJSON` / `findById` ไม่ได้แค่ปิด type — มันปิดบั๊กด้วย ส่ง type argument ทุกครั้ง

**เกิดซ้ำฝั่ง client (BUG-035, แก้แล้ว PR #474)** — ตัวกรองบริษัทในหน้า `/dashboard/discover` เขียน `companyCode in companyAccess` ซึ่งเป็นความผิดพลาดเดียวกันคนละรูป: `in` บน array เช็ค**ดัชนี** ⇒ `'STTH' in ['STTH']` เป็น `false` แต่ `'0' in ['STTH']` เป็น `true` · เห็นเฉพาะ admin จึงไม่มีใครรายงานอยู่หลายเดือน

แก้ด้วยการแยกเป็น [companyFilter.ts](../../app/utils/companyFilter.ts) พร้อมเทสต์ แทนที่จะแก้ในหน้า เพราะหน้านั้นไม่มี harness ทดสอบ component และบั๊กนี้โผล่มาแล้วสองครั้ง · ตอนนั้น predicate นับ `ALL` เป็นทุกบริษัทด้วย แต่ตัวตรวจสิทธิ์จริงไม่เคยรับ `ALL` (BUG-043) — ตัวเลือก "ทุกบริษัท" ถูกเอาออก 2026-10-07 และ predicate ตรงรหัสบริษัทอย่างเดียวแล้ว

> ถ้าเจอโค้ดที่อ่าน `access.company` ด้วย `[code]` หรือ `in` ที่ไหนอีก นั่นคือบั๊กตัวเดิม ไม่ใช่สไตล์การเขียน

---

## Issue: วันหมดอายุสิทธิ์ (`restrictions.expiry`) ไม่เคยทำงานบน Firestore (แก้แล้ว PR #364)

**อาการ:** quick-share แดชบอร์ดพร้อมตั้งวันหมดอายุให้ผู้ใช้ พอเลยวันนั้นไปแล้วผู้ใช้ยังเปิดแดชบอร์ดได้ตามปกติ ไม่มี error ไม่มี log

**สาเหตุ:** ค่าเดียวกันนี้มี 3 ร่าง แล้วโค้ดอ่านได้ร่างเดียว

| ที่ | ร่างของ `expiry[uid]` |
|---|---|
| `AccessRestrictions` (type) | `Date` |
| JSON store (`.data/*.json`) | ISO string |
| Firestore | `Timestamp` — ทุกทางเขียนผ่าน `toExpiryTimestamps` (BUG-018); ค่าเก่าที่เขียนไว้ก่อนแก้ยังเป็น ISO string ได้ |

`useFirestoreService.checkAccess` อ่านกลับมาว่า

```ts
if (new Date() > new Date(expiryDate as any)) return false
```

`new Date(timestampObject)` ได้ `Invalid Date` ซึ่งเทียบกับอะไรก็ได้ `false` → ไม่เข้าเงื่อนไข → **ถือว่ายังไม่หมดอายุ → ปล่อยผ่าน** `resolveEffectiveUsers` ก็เทียบแบบเดียวกัน

**ทำไมไม่มีใครเห็น:** `as any` ตรงนั้นปิดปาก compiler ที่กำลังจะบอกว่า type กับ runtime ไม่ตรงกัน

**แก้แล้ว:** เพิ่ม `shared/utils/dates.ts` — `toDate()` / `isExpired()` อ่านได้ทั้ง `Date`, ISO string, epoch number, Firestore `Timestamp` และ Timestamp ที่ผ่าน JSON มาแล้ว (`{seconds}`) ใช้ที่ `useFirestoreService` และ `server/utils/companyAccess.ts` ครอบด้วย `tests/utils/dates.test.ts`

> ค่าที่อ่านไม่ออกถือว่า **ยังไม่หมดอายุ** โดยตั้งใจ — ข้อมูลเสียต้องไม่ล็อกผู้ใช้ออกจากแดชบอร์ดที่เขาได้สิทธิ์มาแล้ว

**ยืนยันบน prod แล้ว 2026-08-16** (TC 3.10.6–3.10.10) — แดชบอร์ดทดสอบที่สร้างแล้วลบทิ้ง + user ที่ไม่มีสิทธิ์ทางอื่น, ค่าเป็น Firestore `Timestamp` ของจริง (ตรวจร่างด้วย `firebase-admin` read-only: `object<Timestamp> +toDate()`, `new Date(value)` แบบเดิมยังได้ `Invalid Date`) ผลครบทั้ง 4 จุดที่อ่าน `expiry`:

| จุด | ผล |
|---|---|
| `useFirestoreService.checkAccess` | เปิดแดชบอร์ดไม่ได้ ("คุณไม่มีสิทธิ์เข้าถึงรายงานนี้") |
| Discover (`getDashboards` + `checkAccess`) | แดชบอร์ดหายจากลิสต์ |
| `PermissionsPage.effectiveAccess` | "ผลลัพธ์รวม: 0 คน" ทั้งที่ direct grant ยังอยู่ |
| `shared/utils/dashboardAccess.restrictionOn` (`/api/embed/request`; `server/utils/companyAccess.isRestricted` before PR-0b) | HTTP **403** `Access revoked or expired` |

แก้วันหมดอายุเป็นอนาคตแล้วยิงซ้ำ → **404** `No embed URL configured` = ผ่านด่านสิทธิ์ พิสูจน์ว่าไม่ใช่ปฏิเสธทุกกรณี

> ℹ️ **ตั้งวันหมดอายุผ่าน UI** ได้ที่หน้าจัดการสิทธิ์ → แท็บ "ข้อจำกัด" → หมดอายุ (Quick Share ถูกลบทั้งชุดแล้ว 2026-08-18) ค่าที่เขียนเป็น `Timestamp` ของ **23:59:59.999 ตามเวลาผู้ตั้ง** = วันที่เลือกคือวันสุดท้ายที่เข้าถึงได้ (BUG-018)

**จุดอ่านทั้งหมดใช้ `isExpired` แล้ว** — `checkAccess`, `resolveEffectiveUsers`, `PermissionsPage.effectiveAccess` ([PermissionsPage.vue:389](../../app/components/features/PermissionsPage.vue#L389), ย้ายใน PR #374) และ `shared/utils/dashboardAccess.restrictionOn` (เดิม `server/utils/companyAccess.isRestricted`)

---

## Issue: สร้าง/แก้แดชบอร์ดที่ `/admin/dashboards` ได้แถวว่าง ข้าม validation (แก้แล้ว PR #365)

**อาการ:** กด "เพิ่มแดชบอร์ดใหม่" กรอกแค่ชื่อ ไม่เลือกโฟลเดอร์ กดบันทึก → ขึ้น toast "เพิ่มแดชบอร์ดเรียบร้อยแล้ว" แต่ในตารางได้แถวที่ชื่อ/โฟลเดอร์/เจ้าของเป็น `-` ทั้งหมด

**สาเหตุ:** หน้านี้ต่อ `@save` ของ `FormModal` เข้า `handleSaveDashboard` โดยตรง `FormModal` จึงส่ง payload ของตัวเอง คือ `Object.fromEntries(new FormData(form))` ไม่ใช่ค่าจากฟอร์ม และ `FormField` ตั้ง `name` ของ input เป็น `field-${Math.random().toString(36)}` payload จึงเป็น key สุ่มที่ไม่ตรงกับ field ไหนเลย เอกสารที่เขียนลง Firestore เหลือแต่ `defaults`:

```json
{ "type": "looker", "isArchived": false, "access": {…}, "restrictions": {…},
  "id": "dash_1786790982303" }
```

อีก 8 หน้า admin ต่อสายแบบ `@save="xFormRef?.submit()"` + `@submit="handleSave"` หน้านี้มีแค่ครึ่งหลัง `submit()` ที่ `DashboardForm` expose ไว้จึงไม่เคยถูกเรียก validation เลยไม่ทำงาน

**ทำไมไม่มีใครเห็น:** `FormModal` ประกาศ `save: [data?: any]` — `any` ทำให้ handler ที่รับ `Partial<Dashboard>` ต่อกับ payload คนละชนิดได้โดย compiler ไม่ทัก และหน้านี้เป็น orphan (ไม่มีในเมนู ต้องพิมพ์ URL เอง) คนจริงๆ สร้างแดชบอร์ดจาก `/admin/explorer` ซึ่งต่อสายถูกอยู่แล้ว

**แก้แล้ว:** ต่อสายให้เหมือนอีก 8 หน้า + `save` เปลี่ยนเป็น `Record<string, FormDataEntryValue>`

> บทเรียน: `any` บน payload ของ emit ปิดบั๊กที่ระดับ "ต่อสายผิดเส้น" ซึ่ง test suite ไม่มีทางจับ เพราะโค้ดทั้งสองฝั่งถูกต้องในตัวมันเอง

---

## Issue: ข้อความ error ค้างหลังแก้ค่าให้ถูกแล้ว (แก้แล้ว PR #367)

**อาการ:** `/admin/dashboards` → กด บันทึก โดยไม่เลือกโฟลเดอร์ → ขึ้น "โฟลเดอร์ is required" (ถูกต้อง) → เลือกโฟลเดอร์ → ข้อความแดงยังค้างอยู่ จนกว่าจะกด บันทึก อีกรอบ เกิดกับทุกฟอร์ม admin ไม่ใช่เฉพาะหน้านี้

**สาเหตุ:** `useForm` มีโค้ดล้าง error อยู่จริง แต่ผูกไว้กับ `setFieldValue`

```ts
const setFieldValue = <K extends keyof T>(field: K, value: T[K]) => {
  formData[field] = value
  if (errors.value[field]) errors.value[field] = undefined   // ทางนี้
}
```

ทั้ง 7 ฟอร์มผูก `v-model="formData.folderId"` ซึ่ง compile เป็น `formData.folderId = $event` — assignment ตรงเข้า reactive proxy ทางนั้นจึงไม่เคยถูกเรียก ทั้งรีโปมี `CompanyForm.vue` ไฟล์เดียวที่เรียก `setFieldValue` และเรียกกับ `regionRole` / `sortOrder` ซึ่งไม่มี validator — โค้ดล้าง error จึงตายมาตั้งแต่วันแรก

**ทำไมไม่มีใครเห็น:** ไม่มี type error ไม่มี lint error ไม่มี log — ทั้งสองฝั่งถูกต้องในตัวมันเอง แค่ไม่ได้ต่อกัน และกด บันทึก ซ้ำอีกครั้งอาการก็หาย (`validateForm` เขียนทับ `errors.value` ทั้งก้อน) จึงดูเหมือนแค่จังหวะ UI

**แก้แล้ว:** `watch(formData, …, { deep: true })` ใน `useForm` แล้ว re-validate — แก้จุดเดียวครอบทั้ง 7 ฟอร์ม แทนการรื้อ `v-model` ~40 จุด

- แตะเฉพาะ field ที่มี error อยู่แล้ว → ไม่มีทางขึ้น error ให้ field ที่ผู้ใช้ยังไม่ submit/blur
- ยัง invalid → refresh ข้อความเป็น rule ที่ fail จริง ไม่ค้างข้อความเก่า
- error ที่ `validateForm` เพิ่งตั้ง ลบไม่ได้ — `formData` ไม่เปลี่ยน watcher จึงไม่ fire และต่อให้ fire `validate` ก็คืน error ตัวเดิม
- ไม่ diff key ที่เปลี่ยน เพราะ deep watch บน reactive object คืน proxy ตัวเดียวกันทั้ง new/old ต้องเก็บ snapshot เอง และ snapshot ตื้นก็ยังจับ `formData.tags.push()` ไม่ได้

ครอบด้วย `tests/composables/useForm.test.ts` 14 เคส (5 เคสแดงก่อนแก้)

> บทเรียน: helper ที่ "มีอยู่แล้ว" ไม่ได้แปลว่าถูกเรียก — `setFieldValue` ถูก export ครบ ดู reachable ทุกประการ แต่ `v-model` เลี่ยงมันได้ทั้งหมด ก่อนเชื่อว่า logic ทำงาน ให้ grep หา call site จริงก่อน

---

## Debugging Tips

### Enable Debug Logs

```typescript
// In browser console
localStorage.debug = '*'
```

### Check Firebase Initialization

```typescript
// In browser console
console.log(firebase.auth)
console.log(firebase.db)
```

### Inspect Pinia Store

```typescript
// In browser console
const store = useAuthStore()
console.log(store.$state)
```

---

## When Everything Fails

```bash
# Nuclear option: Clean slate
rm -rf node_modules .nuxt .output package-lock.json
npm install
npm run dev
```

## Issue: กดบันทึกแล้วปุ่มค้าง "กำลังบันทึก..." ไม่มีข้อความอะไรเลย

**อาการ:** ฟอร์ม admin กดบันทึกแล้วปุ่มจางค้าง ไม่มี toast ทั้งเขียวทั้งแดง รอเป็นนาทีก็ไม่เปลี่ยน

**สาเหตุ:** เน็ตหลุด · หน้า admin เขียน Firestore ตรงผ่าน SDK ซึ่ง `setDoc` จะ resolve ต่อเมื่อ server ตอบรับ และ **ไม่มี timeout** ⇒ ระหว่างออฟไลน์งานถูก queue ไว้เงียบ ๆ (BUG-026)

**ตั้งแต่ 2026-08-20 มีแถบเหลืองบอกแล้ว** — ถ้าเห็น "⚠️ ออฟไลน์ — การบันทึกจะค้างจนกว่าจะกลับมาออนไลน์" บนสุดของหน้า แปลว่าเป็นเคสนี้ · ถ้าปุ่มค้างโดย**ไม่มี**แถบนั้น แสดงว่าเบราว์เซอร์ยังคิดว่าออนไลน์อยู่ (เช่น Wi-Fi ติดแต่เน็ตไม่ออก) ให้ดู tab Network ว่า request ค้างที่ `firestore.googleapis.com` หรือไม่

**งานหายไหม:** ไม่หาย — พอเน็ตกลับมา SDK ส่งคิวที่ค้างให้เอง แล้ว toast เขียวจะเด้งตามมา modal ปิดเอง

**ทำยังไง:** เช็คเน็ตแล้วรอ อย่ากด F5 ระหว่างนั้น (แอปเป็น SPA ไม่มี service worker รีโหลดตอนออฟไลน์ = จอว่าง) · ยืนยันด้วยการทดสอบจริงแล้ว ดู TC 6.3.2 ใน [manual-test-plan.md](../OPERATIONS/manual-test-plan.md)

> **ทำไมไม่ใส่ timeout ให้ปุ่ม:** ตัด promise ทิ้งหลัง N วินาที = โกหกว่าล้มเหลว ทั้งที่ SDK ยังส่งงานนั้นสำเร็จเมื่อเน็ตกลับมา ผู้ใช้จะกดซ้ำแล้วได้ข้อมูลซ้ำแทน

---

## Issue: ลด role moderator เป็น user แล้วโฟลเดอร์ที่เขาดูแลหายหมด

**อาการ:** เปลี่ยน role เป็น `user` แล้วเปลี่ยนกลับเป็น `moderator` ปรากฏว่าโฟลเดอร์ที่เคยดูแลไม่กลับมา

**สาเหตุ:** ตอนลด role ระบบถอด uid ออกจาก `assignedModerators` ของทุกโฟลเดอร์ ([folderAssignment.ts](../../app/utils/folderAssignment.ts)) — เป็นพฤติกรรมตั้งใจ แต่ไม่มีที่เก็บประวัติ จึงคืนให้อัตโนมัติไม่ได้ (BUG-027)

**ตั้งแต่ 2026-08-20 ฟอร์มถามก่อนแล้ว** — กดบันทึกแล้วจะขึ้น "ดูแลอยู่ N โฟลเดอร์ — เปลี่ยนบทบาทแล้วจะถูกถอดออกจากทุกโฟลเดอร์ และเลื่อนกลับเป็น moderator ภายหลังจะไม่ได้คืนอัตโนมัติ" · กดยกเลิกแล้วไม่มีอะไรถูกเขียน

**ทำยังไง:** ผูกโฟลเดอร์คืนที่ Explorer (ปุ่มมอบหมายผู้ดูแล) · ก่อนลด role ของ moderator ให้จดไว้ก่อนว่าเขาดูแลอะไรอยู่ — ดูได้ที่หน้า `/profile` ของเขา หรือกรองจาก `assignedModerators`

---

---

## Issue: ช่องค้นหาในรายงาน Looker ขึ้น "คุณกำลังจะโต้ตอบกับการแสดงภาพข้อมูลจากชุมชน…" แล้วพิมพ์ไม่ได้

**อาการ:** ชี้เมาส์ที่ช่อง (เช่น Search สีเหลืองของ Hotline) ขึ้นคำเตือนที่ถูกตัดขอบ ปุ่ม "ดำเนินการต่อ" ทับตารางอยู่ กดไม่ได้ และหายเมื่อเลื่อนเมาส์ออก

**สาเหตุ:** ช่องนั้นเป็น community visualization — Looker ขึ้นคำเตือนนี้เองเมื่อรายงานถูกฝัง (เปิดลิงก์ `/embed/` ตรง ๆ ไม่ผ่าน StreamHub ก็เป็น) · ไม่ใช่บั๊กของ StreamHub และแก้จากฝั่งเราไม่ได้

**ทางแก้:** เจ้าของรายงานเปลี่ยนเป็นตัวควบคุมของ Looker เอง — รายละเอียดและผลวัด: [looker-sharing-policy.md](../OPERATIONS/looker-sharing-policy.md) หัวข้อ "ห้ามใช้ community visualization ที่ต้องโต้ตอบในรายงานที่จะฝัง"

## Getting Help

1. Check [FAQ](faq.md)
2. Search error message in Google
3. Check [GitHub Issues](https://github.com/nnoikaeo/streamhub/issues)
4. Ask in team Slack
5. Create new GitHub issue

---

## See Also

- [FAQ](faq.md)
- [Installation Guide](../GETTING-STARTED/installation.md)
- [Setup Guide](../GETTING-STARTED/setup-firebase.md)
