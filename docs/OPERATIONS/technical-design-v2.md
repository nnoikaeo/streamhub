# Technical Design v2 — StreamHub P0-1

## ข้อกำหนดร่วมสำหรับ Claude และ Codex

ใช้ไฟล์นี้เป็นเอกสารออกแบบกลางของ Phase 12 ทั้งตอนพัฒนาและรีวิว อ่านมติ D1–D13 และข้อแก้ไข A1–A10 ใน [Roadmap Phase 12](roadmap.md#phase-12-go-live-readiness--security--operations) ประกอบทุกครั้ง หากข้อเสนอเดิมด้านล่างขัดกับมติที่อนุมัติแล้ว ให้ยึดมติใน Roadmap และคำสั่งล่าสุดของเจ้าของโครงการ

Claude รับผิดชอบการพัฒนาและส่ง Draft PR พร้อม head SHA และผลทดสอบ Codex รีวิวอย่างอิสระโดยตรวจ diff และทดสอบซ้ำ เจ้าของโครงการตัดสินใจเรื่อง merge, release และการเปลี่ยนแปลง production แยกกัน เอกสารนี้ไม่ได้อนุมัติการดำเนินการเหล่านั้น

### จุดเริ่มต้นสำหรับ PR-0b

- PR-0a (#556) เข้า develop ที่ `73e2836` แล้ว เมื่อ 23 ธ.ค. 2569 ชุดทดสอบในเครื่องผ่าน 768 ข้อและ [Rules R0](../REFERENCE/firestore-rules-tests.md) ผ่าน 502 ข้อ ผล R0 บันทึกพฤติกรรมเดิมรวมถึงความเสี่ยงที่ยังเปิดอยู่
- ย้ายการตัดสินสิทธิ์จาก `server/utils/companyAccess.ts` ไปยัง `shared/utils/dashboardAccess.ts` โดยไม่มี dependency เฉพาะ Server หรือ Browser ให้ Server เรียกใช้ก่อน คงพฤติกรรม Client จนตรวจ effective access ใน PR-0c
- A7 กำหนดให้ใช้ typed decision code สำหรับ View, Manage, Source, Permissions และ Delete เก็บ `reason` ไว้แสดงผล ห้ามใช้ข้อความดังกล่าวตัดสินสิทธิ์ตามตัวอย่างเดิมใน §4.6
- A10 ใช้ข้อมูลทดสอบร่วมกันได้ แต่แยกผลที่คาดหวังของ UI, Server API และ Firestore Rules ตรวจพฤติกรรมเดิมก่อนและหลังย้ายโค้ด รวมการสืบทอดสิทธิ์ การเพิกถอน การหมดอายุ ข้ามบริษัท และ Moderator ในและนอกขอบเขต
- ป้องกันวงจรและการวนไม่สิ้นสุดเมื่อข้อมูลโฟลเดอร์ผิดปกติ ระบุผลเมื่อ parent หายและทุกกรณีที่พฤติกรรมเปลี่ยน รอผล PR-0c ก่อนกำหนดเพดานความลึก
- PR-0b ไม่เปลี่ยน `firestore.rules` หรือข้อมูลจริง ไม่รัน PR-0c บน production ใช้ข้อมูลจำลองและ Emulator สำหรับการทดสอบ

### PR-0b as built

- สถานะ: **เสร็จแล้ว** — #558 squash-merge เข้า develop ที่ `a0d64d5` เมื่อ 23 ธ.ค. 2569 · โมดูล [shared/utils/dashboardAccess.ts](../../shared/utils/dashboardAccess.ts) แทนส่วนตัดสินสิทธิ์ใน `server/utils/companyAccess.ts` ซึ่งเหลือเพียง `validateCompanyAccess` Server เรียก `checkDashboardAccess()` (view decision) โดยตรงที่ `POST /api/embed/request` และ route JSON (`/api/mock/*`) และเรียก `filterAccessibleDashboards()` ที่ `GET /api/mock/folders` ส่วน Client ยังใช้ `checkAccess` เดิม
- ทุกผลตัดสินมี `code` แบบ typed (A7) และเก็บ `reason` เป็นข้อความเดิมทุกตัวอักษร ข้อความ 403 จึงไม่เปลี่ยน
  - อนุญาต: `ADMIN`, `MODERATOR_SCOPE`, `DASHBOARD_GRANT`, `FOLDER_GRANT`
  - ปฏิเสธ: `ADMIN_REVOKED`, `REVOKED`, `EXPIRED`, `FOLDER_RESTRICTED`, `NO_GRANT`, `FOLDER_CYCLE`, `NOT_IN_SCOPE`, `ADMIN_ONLY`, `ROLE_NOT_ALLOWED`
- `decideDashboardAction()` เป็น Action API ที่เตรียมไว้สำหรับ route เขียนตั้งแต่ PR-2b ขึ้นไป ยังไม่มี route ใดเรียก แต่มี test ตรึงผลทั้ง 5 action ตาม A7
  - `view` เท่ากับ `checkDashboardAccess`
  - `source` ให้ Admin ใช้ผลเดียวกับ view (ยังเคารพ revoke) ส่วน Moderator ได้เฉพาะผล `MODERATOR_SCOPE` (ตรวจ restrictions ก่อนตาม §4.6) หาก Moderator เห็นได้ผ่าน grant อื่นจะได้ `NOT_IN_SCOPE`
  - `manage` ให้ Admin ผ่านเสมอ (revoke จำกัดการดู ไม่จำกัดการดูแล) ส่วน Moderator ใช้เงื่อนไขเดียวกับ `source`
  - `permissions` และ `delete` ให้เฉพาะ Admin ส่วน Moderator ได้ `ADMIN_ONLY` (D3, D4, D5)
  - Role `user` ได้ `ROLE_NOT_ALLOWED` ในทุก action ยกเว้น view
- การไล่โฟลเดอร์ (`walkFolderChain`) ผ่านแต่ละโฟลเดอร์ไม่เกินหนึ่งครั้ง และบอกว่าการไล่จบแบบ `root`, `missing` หรือ `cycle` ยังไม่กำหนดเพดานความลึกตาม D7
  - parent หาย: หยุดที่จุดนั้น และใช้โฟลเดอร์ที่พบแล้ว เหมือนเดิม
  - วงจร: เดิม request ค้างจน function timeout ตอนนี้ปฏิเสธ non-admin ด้วย `FOLDER_CYCLE` และ `managesFolder` ตอบ `false` ส่วน Admin ไม่ไล่โฟลเดอร์ จึงได้ผลเหมือนเดิม นี่เป็นพฤติกรรมเดียวที่เปลี่ยน
- Fixture [accessMatrix.ts](../../tests/fixtures/accessMatrix.ts) มี 17 แดชบอร์ดและ 6 principal พร้อมผลที่คาดหวังแยกตามชั้นตาม A10
  - `server` เก็บ code ของ view decision
  - `client` เก็บผลของ `canAccessDashboard` วันนี้ ซึ่งบันทึกช่องว่าง C2 ไว้ครบ (inheritance, folder restrictions, admin ข้าม revoke และการวนไม่จบ 2 ช่อง)
  - ชั้น Rules เข้ามาพร้อม R1 (PR-4) เพราะใน R0 ทุกบัญชีอ่านเอกสาร dashboards ได้หมด
- หลักฐานก่อนและหลังย้ายโค้ด: commit แรกของ PR รันคอลัมน์ server กับ `companyAccess.ts` เดิม (96 ช่อง ไม่รวมเคสวงจรซึ่งค้าง) commit ถัดมาย้ายโค้ด แล้วชุดคาดหวังเดิมยังผ่าน พร้อมตรวจ `code`
- `filterAccessibleDashboards()` คืนรายการทั้งหมดให้ Admin ซึ่งเป็นรายการสำหรับบริหาร ไม่ใช่หลักฐานว่า Admin เปิดได้ทุกแดชบอร์ด Admin ที่ถูก revoke ยังอยู่ในรายการ แต่ view และ source ถูกปฏิเสธ ([dashboardAccess.test.ts](../../tests/utils/dashboardAccess.test.ts) ตรวจไว้) PR-0c ต้องนับผู้มีสิทธิ์ดูจริงด้วย view decision รายแดชบอร์ด ห้ามนับจากรายการนี้
- Known issue: test ฝั่ง client ที่ skip 2 ข้อ (`d_cycle` × Moderator ทั้งสองคน) ค้างเพราะ client ไล่โฟลเดอร์โดยไม่มีตัวกันวงจร ต้องเปลี่ยนเป็น test ที่รันจริงและผ่านใน PR-3b หรือเร็วกว่านั้นหาก PR-0c พบวงจรในข้อมูลจริง
- มติจากรีวิวรอบแรก (Codex และเจ้าของโครงการ 23 ธ.ค. 2569)
  1. อนุมัติให้ปฏิเสธ non-admin ด้วย `FOLDER_CYCLE` (fail-closed)
  2. Admin ที่ถูก revoke โดยตรงยัง `manage` ได้ แต่ `view` และ `source` ต้องถูกปฏิเสธ
  3. `manage` ใช้แทนสิทธิ์ `source` โดยอัตโนมัติไม่ได้ นโยบายเรื่อง Admin ถอน revoke ของตนเองและการแก้ source ที่ตนดูไม่ได้ ต้องกำหนดให้ชัดก่อน PR-2b และ PR-2e
  4. `delete` ของ Moderator เป็น `ADMIN_ONLY` ใน shared module ตาม D3, D4 และ D5 รอบนี้ยังไม่เปลี่ยน Client และ Rules

### PR-0c as built

- สถานะ: Merged #559 เป็น `7c6ba47` เมื่อ 24 ธ.ค. 2569 เวลา 00:40:17 (ICT) tree ตรงกับ head `f527efe` ที่ Codex อนุมัติ Codex รีวิว 2 รอบ (F1–F8, F9–F11) และตรวจหลัง merge ผ่านแล้ว ไม่แตะ app, server, shared หรือ rules ยังไม่เคยรันบน Production ส่วน production path ย้ายไปออกแบบใหม่ใน [PR-0c.1](#pr-0c1-as-built)
- Script อ่านอย่างเดียว `scripts/audit-effective-access.ts` พร้อม module ใน `scripts/audit/` คู่มือและข้อจำกัดอยู่ที่ [effective-access-audit.md](effective-access-audit.md)
- ตัดสินสิทธิ์ด้วย `checkDashboardAccess()` ราย Dashboard และรายผู้ใช้ จากข้อมูลดิบแบบเดียวกับที่ Server ส่งเข้าไป ไม่ normalize ก่อน ไม่สร้าง logic ชุดใหม่ และไม่นับจาก `filterAccessibleDashboards()` ถ้าการตรวจ throw จะได้ UNDETERMINED ส่วนข้อมูลผิดรูปจะถูก flag และนับช่องที่ตัดสินบนข้อมูลผิดรูปไว้แยก (แก้ตามรีวิว F1, F3)
- นับผู้มีสิทธิ์ดูตามเงื่อนไขของ `POST /api/embed/request` คือ `isActive === true` และ view decision อนุญาต
  - Dashboard ที่ archive แล้วแยกรายงาน เพราะ route ยังไม่ตรวจ `isArchived` (C3)
  - บัญชีที่ปิดใช้งานหรือไม่มีสถานะ นับแยก
  - ข้อมูลที่ตัดสินไม่ได้ รายงานเป็น anomaly
- เทียบ Client กับ Server ผ่าน `clientModel.ts` ซึ่งประกอบจาก shared module และมี test ผูกกับ `FirestoreService.canAccessDashboard` จริงทุกช่อง ไม่เรียก client ตัวจริง จึงไม่ค้างเมื่อเจอวงจร
  - จำลองกรณี `company` เป็น string ตาม `String.includes` ของ client (F2)
  - รูปข้อมูลผิดแบบอื่นได้ UNDETERMINED
  - ทุกช่องรวมกันเท่ากับจำนวน active user × dashboard ที่ไม่ archive
- อ่านผ่าน `select()` เฉพาะ field ที่ระบุ ไม่ดึง Embed URL, email หรือชื่อออกจาก Firestore ไม่เขียน Firestore และ PR-0c ไม่เขียนดิสก์ (PR-0c.1 เพิ่มไฟล์รายงานสำหรับ Production เท่านั้น)
- Guard: ต้องระบุ target ทุกครั้ง Production ต้องมี `--project` และ `--confirm-production-read` และจะปฏิเสธเมื่อรันภายใต้ CI หรือ Vitest หรือเมื่อมีตัวแปร Emulator (PR-0c.1 เพิ่มเงื่อนไข ดูหัวข้อถัดไป)
- ความเสี่ยงที่ยังเปิด
  - Service Account ของ Production เขียนได้ ความ read-only มาจากโค้ด ไม่ได้มาจาก IAM — PR-0c.1 เลิกใช้ key นี้และเปลี่ยนเป็น SA อ่านอย่างเดียว
  - อ่าน 4 collection แยก query กัน ไม่ใช่ snapshot เดียว รายงานบอกเวลาเริ่มและสิ้นสุดไว้ ข้อเสนอเรื่อง read-only transaction อยู่ในคู่มือ (F8 ยอมรับแนวทางนี้แล้วในรอบ 2)
- แก้ตามรีวิวรอบ 1 (Request Changes, head หลังแก้ `455618b`)
  - F1: ช่องที่การตรวจ throw เป็น UNDETERMINED ทุกที่ รายการ "ไม่มีผู้ชม" นับเฉพาะกรณีที่ยืนยันแล้ว ผู้ใช้ที่มีช่อง undetermined นับเป็น incomplete และช่อง client/server รวมกันเท่ากับ active user × dashboard ที่ไม่ archive เสมอ
  - F2: client model ทำตาม client กับ `access.company` ที่เป็น string (substring) รูปข้อมูลผิดแบบอื่นเป็น UNDETERMINED
  - F3: ส่งข้อมูลดิบเข้า `checkDashboardAccess` ตามที่ route ส่ง ไม่ normalize และแยกสถานะ `isActive` เป็น active, disabled, missing, malformed truthy และ malformed falsy
  - F4: type นอก looker/sheet แสดงเป็น `unknown` CLI พิมพ์เฉพาะข้อความที่ audit เขียนเอง
  - F5: expiry แยกเป็น past, future และ invalid (invalid เป็น anomaly)
  - F6: โฟลเดอร์ไม่เป็น ancestor ของตัวเอง และความซ้ำซ้อนบนวงจรเป็น undetermined
  - F7: สถิติเป็นจำนวน query, เอกสารที่ได้ และประมาณการ billed reads ไม่ใช่ "reads"
  - F8: รายงานเวลาเริ่ม เวลาจบ และเวลาที่อ่านแต่ละ collection (ยอมรับแนวทางไม่ใช้ read-only transaction ในรอบ 2)
- แก้ตามรีวิวรอบ 2 (head `f527efe`, อนุมัติ)
  - F9: ตัวเลขที่นับเฉพาะผู้ใช้ `isActive === true` เปลี่ยนชื่อเป็น *strict* และรายงานบัญชีที่ `isActive` เป็นค่า truthy ผิดชนิดแยกไว้ ซึ่ง Server อนุญาตจริงในเวลานั้น (PR-1a เปลี่ยนให้ปฏิเสธ) แบ่งตาม role ทั้งใน summary และ highlight
  - F10: ความลึกของโฟลเดอร์คิดตามโครงสร้าง `parentId` ที่ผิดชนิด (`false`, `0` หรือชนิดอื่น) ทำให้โฟลเดอร์นั้นและลูกหลานมีความลึกเป็น undetermined ส่วน access decision ยังใช้ walk ของ Server ตามเดิม
  - F11: CLI ไม่ echo input ที่ไม่รู้จัก และแสดงเฉพาะ error name และ code ที่อยู่ใน allowlist

### PR-0c.1 as built

- **สถานะ:** Merged #560 เป็น `591dd58` เมื่อ 24 ธ.ค. 2569 เวลา 08:38:51 (ICT) tree ตรงกับ head `0643776` ที่ Codex อนุมัติ นับเป็น Development PR ลำดับที่ 4 ออกแบบ 3 รอบ (F12–F27) และรีวิว PR 4 รอบ (F28–F32, F33–F34, F35, อนุมัติ) production ยังปิดในโค้ด
- **ขอบเขต:** `scripts/`, `tests/` และ docs เท่านั้น ไม่แตะ app, server, shared, rules, `package.json` หรือ lockfile และไม่เพิ่ม dependency
- **Production ปิดในโค้ด:**
  - `AUDIT_SA_UNIQUE_ID = null` จึงไม่มี identity ของ production
  - การรันบน production ทุกแบบ (รวม `--preflight`) ถูกปฏิเสธด้วย `AUDIT_IDENTITY_NOT_PINNED`
  - การปฏิเสธเกิดก่อนอ่าน stdin, ก่อนสร้างไฟล์ และก่อนเรียก network
  - ไม่มี flag หรือ environment variable สำหรับ bypass test ส่ง identity สังเคราะห์เข้า `runProductionAudit` โดยตรงเท่านั้น
- **มติของรอบนี้ (รีวิวรอบ 3):**
  1. ใช้ access token อายุสั้นที่ส่งผ่าน stdin
  2. ใช้ SA ชื่อ `streamhub-audit-ro`
  3. ลำดับงาน: PR-0c.1 → D7-A0 (สร้าง SA) → PR-0c.2 (pin unique ID; ถ้ามีแค่ pin และ docs นับเป็น Configuration PR) → D7-A (รันหนึ่งครั้ง) → D7-B (ตัดสินความลึก) — ภายหลังแยก PR-0c.2 เป็น 2a/2b และเพิ่มการประเมินความปลอดภัยก่อน D7-A ดู [PR-0c.2a](#pr-0c2a-as-built)
  4. Timeout 120 s, token lifetime 900 s และต้องเหลืออายุ > 150 s
  5. ยอมรับ retry ภายใน SDK แต่ไม่มี retry ระดับ application
  6. IAM `generateAccessToken` เป็นทางสำรอง ยังไม่ implement
  7. Revoke และ cleanup เป็นแนวทางหลัก การอนุมัติใช้งานจริงพิจารณาภายหลัง
- **ทำไมไม่ใช้ `applicationDefault()` (F12):**
  - firebase-admin 13.10.0 ส่ง ADC ให้ Firestore เป็นแค่ `projectId`
  - Firestore จึงหา credential ใหม่เองผ่าน google-gax ซึ่งใช้ google-auth-library 9 อีกชุดหนึ่ง
  - ลำดับการหา: `GOOGLE_APPLICATION_CREDENTIALS` / `google_application_credentials` → ไฟล์ของ gcloud → metadata server และหาแบบ lazy
  - ผลคือสิ่งที่ตรวจกับสิ่งที่ใช้จริงอาจไม่ใช่ชุดเดียวกัน
  - ส่วน `getRequestHeaders()` ของ google-auth-library 10 คืน `Headers` ซึ่ง grpc-js อ่านได้เป็นค่าว่าง
- **ลำดับของหนึ่งการรัน:** identity → git สะอาด (บันทึก SHA) → ไฟล์รายงาน → token จาก stdin → tokeninfo → `testIamPermissions` → Firestore → ตรวจ runtime binding → เขียนรายงาน
  - ขั้นใดล้ม ขั้นถัดไปจะไม่ทำงาน
  - `--preflight` หยุดก่อน Firestore และไม่เขียนไฟล์
- **การผูก credential (F12, F18):**
  - Firestore ได้ `auth` object ของเราเองผ่าน `options.auth` ของ gax จึงไม่มีการค้นหา credential เพิ่ม
  - Proxy อนุญาตเฉพาะสิ่งที่ SDK จริงใช้: อ่าน `getClient` และ `getUniverseDomain`; เขียน `useJWTAccessWithScope`, `defaultServicePath` และ `defaultScopes`
  - `then` และ symbol คืน `undefined`
  - การเข้าถึงอื่นทั้งหมดถูกปฏิเสธและบันทึกไว้ รายการที่ไม่ว่างทำให้การรันล้ม
  - client มีตัวเดียว ทุก header เป็น `{ authorization: 'Bearer <token ที่ validate แล้ว>' }`
  - ปิด gRPC DNS TXT lookup ด้วย `grpc.service_config_disable_resolution` เพราะวัดได้ว่าถ้าไม่ปิดจะมีการ query ออกไปจริง
- **Identity ของ token (F17, F25):**
  - ต้องมี email ตรงกับ SA และ verified
  - `azp` ต้องตรงกับ unique ID และ `aud`/`sub` ต้องตรงด้วยถ้ามี
  - ไม่มี email ถือว่าไม่ผ่าน แม้ `azp` ตรง
  - `expires_in` และ `exp` อ่านได้ทั้งแบบ string และ number แต่ต้องเป็นจำนวนเต็มเท่านั้น
  - scope ต้องมีทั้ง `userinfo.email` และ `cloud-platform`
- **JSON (F26):** ตรวจ duplicate key จาก text ก่อนส่งเข้า `JSON.parse` ใน `strictJson.ts` โดยไม่เพิ่ม dependency
- **Retry (F21) ที่วัดได้:**
  - เมื่อได้ `PERMISSION_DENIED` ก่อน response แรก SDK ส่ง RunQuery รวม 3 ครั้ง client ได้ status 7 พร้อม trailer ของ server
  - สาเหตุคือ `retry-request` (`noResponseRetries: 2`) ใน legacy server-streaming path ของ google-gax ซึ่งไม่ดู status code
  - สาเหตุไม่ใช่ retry codes ของ RunQuery ซึ่งไม่มี `PERMISSION_DENIED`
  - CLI หยุดทุกอย่างเมื่อครบ 120 s
- **ไฟล์รายงาน (F16, F22, F27):**
  - umask 077
  - directory ต้องมี mode 700 เป็นของผู้รัน ไม่เป็น symlink และอยู่นอก repo (ตรวจจาก realpath)
  - เปิด `<out>.partial` ด้วย `O_EXCL|O_NOFOLLOW` mode 0600 แล้วเปลี่ยนเป็น `<out>` ด้วย link() จึงไม่ overwrite
  - timeout, SIGINT และ SIGTERM เขียน failure record แบบ synchronous ก่อนออก (exit 1 / 130 / 143)
  - SIGKILL ทิ้ง `.partial` ไว้ ทำให้รันครั้งถัดไปถูกปฏิเสธ
- **Evidence:** รายงานแยก `expectedPrincipal`, `validatedPrincipal` (จาก tokeninfo), `runtimeBinding` (หลักฐานใน process) และ `serverConfirmed` (`not-collected` ถ้าไม่เปิด Data Access log)
- **Wrapper (F13, F22, F27):** [run-production-audit.sh](../../scripts/run-production-audit.sh)
  - สร้าง `CLOUDSDK_CONFIG` ใหม่ด้วย `mktemp -d`
  - หยุดถ้าพบ directory เก่า และไม่ลบให้
  - cleanup ตรวจ inode และ owner ก่อนลบ
  - รายงาน `AUDIT_RESULT` และ `CLEANUP_RESULT` แยกกัน ไม่มี `|| true`
  - ถ้า revoke ล้ม จะแสดง `CLEANUP INCOMPLETE` และ exit ไม่เป็น 0

ความครอบคลุมของ findings

| Finding | หลักฐาน |
|---|---|
| F12 Credential binding | `productionAuth.test.ts`; transport test ใช้ decoy ADC ทั้ง 3 ที่ (`decoyReads` ต้องว่าง) |
| F13 ADC isolation | `productionWrapper.test.ts`: gcloud ทุกครั้งใช้ directory ของ wrapper และ `~/.config/gcloud` ไม่ถูกสร้าง |
| F28 Wrapper identity lock | `productionIsolated.test.ts` M7 (wrapper จริงใน clone ที่บังคับ `null`: gcloud 0 ครั้ง, directory 0, ไม่มีไฟล์รายงาน — ย้ายมาใน PR-0c.2a); `productionWrapper.test.ts` (fixture: identity check คุมทุกอย่าง) |
| F29 Revoke recovery | `productionWrapper.test.ts` (เก็บ directory ไว้ 700, คำสั่งกู้คืนใช้ได้จริง, รันครั้งถัดไปหยุด, directory ถูกสลับ → ไม่แตะ) |
| F30 Report write failure | `productionTransport.test.ts` (write, fsync, link ล้มหลังอ่านครบ 4 collection) |
| F31 Overall timeout | `productionTransport.test.ts` (terminate ค้าง → TIMEOUT, terminate reject → SHUTDOWN_FAILED) |
| F32 Wrapper exit 70 | `productionWrapper.test.ts` (fixture matrix) |
| F33 Directory ที่ถูกสลับไม่ถูกแก้ | `productionWrapper.test.ts` (เทียบเนื้อหาก่อนและหลัง 4 แบบ + สลับระหว่าง revoke + ไม่เขียนลง directory หลังสร้าง marker) |
| F34 ลบ `.partial` ไม่ได้ | `productionTransport.test.ts` (fault ที่ unlink ทั้ง report ที่ complete และ failure record) |
| F35 คำสั่งกู้คืนเมื่อ identity ไม่ตรง | `productionWrapper.test.ts` (สลับระหว่าง revoke × revoke สำเร็จ/ล้ม × audit สำเร็จ/ล้ม, สลับก่อน revoke) |
| F14 IAM Conditions | Runbook ใน [effective-access-audit.md](effective-access-audit.md#before-the-run-owner-under-d7-a) (IAM จริง พิสูจน์ด้วย test ไม่ได้) |
| F15 CLI guards | `auditTarget.test.ts`, `auditCliOutput.test.ts`, `productionRun.test.ts`; CLI จริงที่ถูกปฏิเสธด้วย `AUDIT_IDENTITY_NOT_PINNED` ย้ายไป `productionIsolated.test.ts` M4 ใน PR-0c.2a |
| F16 Output/evidence | `reportFile.test.ts`, `productionRun.test.ts`, transport test `ok` |
| F17 Token identity | `tokenCheck.test.ts` (ไม่มี email, delegated token, `email_verified`, `expires_in` แบบ string/number, `exp`) |
| F18 Transport proof | `productionTransport.test.ts`: ทุก RPC มีค่า authorization หนึ่งค่าพอดีและตรงกับ token ที่ validate |
| F19 Identity placeholder | `productionAuth.test.ts` M1 (ID ใน repo เป็น null), `productionRun.test.ts` M2 (inject `null`: ไม่อ่าน stdin, ไม่สร้างไฟล์, ไม่เรียก network), `productionIsolated.test.ts` M4 (CLI จริงใน clone ที่บังคับ `null`) |
| F20 Effective permissions | `tokenCheck.test.ts` (write permission ทำให้หยุด) และ Policy Troubleshooter ใน runbook |
| F21 SDK retry | transport `permanent-direct` (3 RPC, status 7 พร้อม trailer); timeout ทั้งแบบ in-process และ process จริง |
| F22 Cleanup/partial | wrapper (directory เก่า, signal); transport SIGKILL → `.partial` → รันครั้งถัดไปถูกปฏิเสธ |
| F23 Transport assertions | negative controls: token ผิด, ไม่มี header, header ซ้ำ (grpc-js ไม่ส่ง และ checker ปฏิเสธ) |
| F24 Network isolation | ปิด socket ก่อน connect เหลือเฉพาะ 127.0.0.1:port ของ test; ปิด DNS, UDP, http(s) และ fetch; `blocked` ต้องว่าง |
| F25 Scopes | `tokenCheck.test.ts` (scope `datastore` อย่างเดียวไม่ผ่าน) |
| F26 Duplicate JSON | `strictJson.test.ts`, `tokenCheck.test.ts` |
| F27 Cleanup/timeout evidence | wrapper (revoke ล้ม → `CLEANUP INCOMPLETE`), SIGINT/SIGTERM/timeout ทั้งใน process จริงและ in-process |

แก้ตามรีวิว PR รอบ 1 (Request Changes บน head `d3eb4a7`)

- **F28 (High):** wrapper ตรวจ identity ก่อนทำอย่างอื่น
  - ถามจาก [audit-identity-check.ts](../../scripts/audit-identity-check.ts) ซึ่งอ่าน `pinnedIdentity()` ตัวเดียวกับ CLI ไม่มี flag หรือ env สำหรับ bypass
  - ถ้า identity ไม่ได้ pin จะปฏิเสธก่อนสร้าง directory และก่อนเรียก gcloud ทุกชนิด
  - test ยืนยันว่า gcloud calls = 0, audit directories = 0 และไม่มีไฟล์รายงาน ทั้งโหมด preflight และ run
- **F29 (High):** cleanup ทำ revoke ก่อน แล้วจึงลบ directory
  - revoke สำเร็จหรือไม่มี login ที่เก็บไว้ → ลบ directory
  - revoke ล้ม → **เก็บ** directory ไว้ (mode 700) พร้อมแสดงคำสั่งกู้คืนที่ใช้ได้จริง test รันคำสั่งที่พิมพ์ออกมาแล้วผ่าน
  - directory ไม่ตรงกับที่สร้าง (inode, owner หรือ marker สุ่มที่เขียนไว้ตอนสร้าง) → ไม่แตะเลย ต้องมี marker เพราะบน Linux directory ที่ลบแล้วสร้างใหม่อาจได้ inode เดิม ซึ่ง CI จับได้
  - cleanup ไม่ครบต้อง exit ไม่เป็น 0 และ directory ที่เก็บไว้จะทำให้รันครั้งถัดไปหยุดเอง
- **F30 (Medium):** ถ้า write, fsync หรือ link ของไฟล์รายงานล้ม → `REPORT_WRITE_FAILED` ที่ stage `WRITE`
  - writer เข้าสถานะ write-failed และไม่อ้างว่ามี failure record
  - `.partial` คงอยู่เป็นหลักฐาน ไม่แสดง path หรือ raw error
  - transport test ยืนยันว่าอ่าน 4 collection ครั้งเดียว ไม่ query ซ้ำ และไม่ overwrite
- **F31 (Medium):** deadline ครอบทุกอย่างจนจบ
  - เรียก `terminate()` ของ Firestore client ก่อนเขียนรายงาน
  - terminate ค้าง → `TIMEOUT` ที่ `FIRESTORE_SHUTDOWN`; terminate reject → `SHUTDOWN_FAILED` (fail closed)
  - git แต่ละครั้งมี timeout 10 s
  - งาน synchronous (analysis, write และ fsync) timer ขัดจังหวะไม่ได้ ระบุข้อจำกัดนี้ไว้ใน runbook
- **F32:** wrapper fixture
  - สำเนา script จริงแบบ byte ต่อ byte คู่กับ fake tsx และ fake gcloud โดยไม่มี bypass ใน code จริง
  - matrix: สำเร็จ, ล้ม, ถูก interrupt × revoke สำเร็จหรือล้ม, directory ถูกสลับ และ login ล้ม
  - กรณี audit สำเร็จแต่ revoke ล้ม → exit 70

แก้ตามรีวิว PR รอบ 2 (Request Changes บน head `f282053`; F28, F31 และ F32 ปิดแล้ว)

- **F33 (High):** wrapper ไม่เขียนอะไรลงใน directory ของ audit หลังจากสร้าง marker
  - ผลของ pipeline ส่งกลับทาง exit code ของ subshell (254 = mint token ไม่ได้) ไม่ใช้ไฟล์ `pipe-status` อีกแล้ว
  - cleanup ตรวจ identity (inode, owner, marker) ทั้งก่อนและหลัง revoke ถ้าไม่ตรงจะไม่ลบและไม่ chmod
  - regression test เทียบเนื้อหา directory ก่อนและหลังรันจริง ครอบคลุม 4 กรณี: directory ถูกสลับโดยไม่มี `pipe-status`, มี `pipe-status` อยู่ก่อน, `pipe-status` เป็น symlink ไปยัง sentinel และ marker หายแต่ inode เดิม รวมถึงกรณี directory ถูกสลับระหว่าง revoke
  - test ชุดนี้ล้ม 6 ข้อเมื่อรันกับ wrapper เวอร์ชันก่อนแก้
- **F34 (Medium):** report ถูก publish แล้วแต่ลบ `.partial` ไม่ได้ → `REPORT_PARTIAL_CLEANUP_FAILED`, exit 1
  - ข้อความบอกว่า report มีอยู่ แต่การรันยังไม่สมบูรณ์ ไม่ overwrite และไม่ query ซ้ำ
  - writer รายงานสถานะ `partialLeft` และ `onDisk()` อ่านสถานะจริงจาก writer ทุกครั้ง ไม่เดาเอง
  - กรณีลบ `.partial` ของ failure record ไม่ได้ ข้อความจะบอกว่า record ถูกบันทึกแล้ว และ `.partial` ยังค้างอยู่
  - transport harness ทำให้ `unlinkSync` ล้มหลังอ่านครบ 4 collection

แก้ตามรีวิว PR รอบ 3 (Request Changes บน head `46bc886`; F34 ปิดแล้ว, F33 ผ่าน, ยอมรับ TOCTOU)

- **F35 (High):** cleanup ตัดสินจาก state ไม่ใช่ข้อความที่แสดง
  - state ที่ใช้: `identity` = `ours` / `changed-before-revoke` / `changed-during-revoke`; `revoke` = `ok` / `failed` / `skipped` / `not-attempted`; `dir` = `removed` / `remove-failed` / `kept` / `not-touched`
  - identity ที่ไม่ตรงมี priority สูงกว่า revoke failure เสมอ แสดงทั้งสองสถานะ และไม่พิมพ์คำสั่ง `revoke` หรือ `rm` ที่ชี้ไปยัง path นั้น
  - แจ้งว่ายืนยันตำแหน่งของ login ไม่ได้ และต้องตรวจด้วยมือ
  - คำสั่งกู้คืนยังแสดงตามเดิมเมื่อ revoke ล้มแต่ identity ยังตรง
  - exit 70 เมื่อ audit สำเร็จ และคง exit code ของ audit เมื่อ audit ล้ม
  - regression test `FAKE_REVOKE=swap-fail` ทั้งกรณี audit สำเร็จและ audit ล้ม ตรวจว่าไม่มีคำสั่งที่ไม่ปลอดภัย และ sentinel กับเนื้อหา directory ก่อนและหลังคงเดิม
  - test ใหม่ล้ม 4 จาก 24 ข้อเมื่อรันกับ wrapper เวอร์ชันก่อนแก้ ทำซ้ำโดยตรงแล้วพบว่า wrapper เก่าพิมพ์ `gcloud auth revoke --all && rm -rf` ชี้ไปยัง directory ที่ถูกสลับ

Residual risks ที่ Emulator และข้อมูลสังเคราะห์พิสูจน์ไม่ได้

- ยังไม่รู้ว่า gcloud จะให้ scope `userinfo.email` กับ `--impersonate-service-account --lifetime=900` จริงหรือไม่ เพราะ reference ของ `print-access-token` ไม่ได้ระบุ scope ถ้าไม่ได้ preflight จะหยุด และทางสำรองคือ IAM `generateAccessToken` ซึ่งยังไม่อนุมัติ
- field จริงของ tokeninfo สำหรับ token ของ SA ที่ได้จาก impersonation เช่น การมี `aud`/`sub`
- IAM condition ระดับ database และเวลาหมดอายุ ตรวจได้ด้วย Policy Troubleshooter บน IAM จริงเท่านั้น และ `testIamPermissions` ระดับ project มองไม่เห็น grant ระดับ database
- บน production ดัก metadata จริงไม่ได้ หลักฐานส่วนนี้คือ transport test ใน CI และ invariant ที่มี token เพียงตัวเดียวใน process
- wrapper ทดสอบกับ gcloud และ audit CLI ปลอม (fixture) ส่วนพฤติกรรมจริงของ `gcloud auth revoke` เมื่อล้มยังไม่ได้วัด
- fsync ที่ค้างบนดิสก์มีปัญหาอยู่นอก deadline 120 s
- retry ภายใน SDK ควบคุมได้แค่ด้วย overall timeout ถ้าอัปเกรด SDK ต้องตรวจจำนวนที่ test pin ไว้ (3) ใหม่
- เครื่องของเจ้าของถูกเจาะในช่วงที่ login ของ gcloud อยู่ใน directory ชั่วคราว
- ระหว่างการตรวจ identity ครั้งสุดท้ายกับ `rm -rf` ยังมีช่องว่างสั้น ๆ (TOCTOU) ซึ่ง process ของผู้ใช้คนเดียวกันอาจใช้ได้ ผู้ใช้คนนั้นทำอะไรกับ directory นี้ได้อยู่แล้ว จึงไม่นับเป็นภัยใหม่

### D7-A0 result

- **สถานะ:** เจ้าของดำเนินการใน Google Cloud Console เมื่อ 24 ธ.ค. 2569 และ Codex ตรวจหลักฐาน V1–V8 แล้ว ผลคือ **PASS with observations** ข้อสังเกตด้านล่าง**ยังเปิดอยู่** และจะปิดด้วยการประเมินก่อน D7-A ไม่ได้ปิดด้วย D7-A0
- **SA:** `streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com` display name "StreamHub audit (read-only)" สถานะ Disabled ไม่มี organization
- **Unique ID:** `"110469128178397293320"` เก็บเป็น **string** เท่านั้น (ค่าเกิน 2^53 ถ้าเป็น number ของ JS จะเพี้ยน) ช่องที่ติดป้าย Unique ID มีจริง และตรงกับ `unique_id` ใน CreateServiceAccount รอบนี้ `oauth2_client_id` มีค่าเดียวกัน แต่ token check ยังเทียบ `azp` กับ unique ID ตาม design
- **V3:** resourceName ของ DisableServiceAccount คือ `projects/-/serviceAccounts/110469128178397293320` ตรงกับ V2
- **V4/V6:** user-managed key 0; Create 1/0, Disable 1/0 (ok/err); CreateServiceAccountKey, UploadServiceAccountKey, SetIAMPolicy (SA) และ EnableServiceAccount 0 ครั้ง
- **V5:** direct grant บน SA 0 รายการ; inherited principal 11 รายการ (เปิด Google-provided grants) รวม Owner, Editor, Service Account Token Creator และ Service Account User
- **V7:** project SetIamPolicy ในช่วงที่ทำ 0 ครั้ง; policy ไม่ได้ระบุ audit SA; จำนวน principal 17/17, `principalSet` 0/0, `allUsers` 0/0, `allAuthenticatedUsers` 0/0
- **ข้อสังเกต (แก้ตาม F39):**
  - Create 09:39:07.484 → Disable 09:44:18.101 ICT ใช้เวลา 5 นาที 10.617 วินาที เป็น **deviation** จากคำว่า "ทันที" กรอบ retry 10 นาทีใช้เมื่อ disable ล้มเหลวเท่านั้น จึงไม่ใช่ข้อยกเว้นของกรณีนี้
  - หลักฐานยังไม่พอจะสรุปว่าไม่มี exposure ในช่วงนั้น: Admin Activity ไม่บอกว่ามีการออก token หรือไม่ และยังไม่ได้วัดสิทธิ์จริงของ SA บน resource อื่น
  - 17/17 เป็นการนับ principal ไม่ได้พิสูจน์ว่าทุก binding เหมือนเดิม
  - Firebase Admin SDK มี Token Creator และ Service Account User แบบ inherited บน audit SA ต้องประเมินก่อน D7-A
  - พบ SetIamPolicy 6 รายการเวลา 09:09:22–09:09:27 ก่อนสร้าง SA ราว 30 นาที อยู่นอกช่วงที่ทำ บันทึกเป็นประเด็นตรวจเพิ่มเติมก่อน D7-A ไม่ขวาง PR-0c.2a/2b
- **ก่อน D7-A (ยังไม่อนุมัติ):** การประเมินแบบอ่านอย่างเดียว — R8 (log ของ IAM Credentials ซึ่งตามเอกสารของ Google เปิดเป็นค่าเริ่มต้นและปิดด้วย AuditConfig ไม่ได้ แต่ถูกตัดได้ด้วย exclusion ของ `_Default` sink) และ permission/resource mapping กับเกณฑ์ Go / Conditional Go / No-Go (F47–F49)

### PR-0c.2a as built

- **สถานะ:** merge แล้ว 24 ธ.ค. 2569 15:47:02 ICT (#561, squash `56dac57`) tree ตรงกับ head ที่อนุมัติ `0d5f8e1` F57–F61 ปิดครบในรีวิวรอบ 2 นับเป็น Development PR ลำดับที่ 5 จึงถึงกำหนด re-estimate timeline (อยู่ระหว่างรีวิว) เวลาจริงอยู่ใน [roadmap.md](roadmap.md)
- **ขอบเขต:** `tests/` และ docs เท่านั้น ไม่แตะ `scripts/` (production runtime), app, server, shared, rules, `package.json` หรือ lockfile `AUDIT_SA_UNIQUE_ID` ใน repo ยังเป็น `null`
- **ปัญหาที่แก้:** test เดิมสองชุดรัน CLI และ wrapper จริงจาก repo นี้และพึ่งค่า `null` ถ้า PR-0c.2b pin ค่าโดยไม่แก้ test ชุดเหล่านั้นจะผ่าน identity แล้วส่ง token ปลอมไป tokeninfo ของ Google จริง
- **Isolated clone (F37, F43, F46):** [isolatedClone.ts](../../tests/scripts/fixtures/isolatedClone.ts)
  - `git clone --shared` จาก HEAD ที่ commit แล้ว ไปไว้ใต้ temp base แล้ว**บังคับเขียน**บรรทัด identity เป็น `null` (U) หรือ unique ID สังเคราะห์ (P) แล้ว commit ใน clone tree จึงสะอาดและผ่าน `toolRevision`
  - ไม่ขึ้นกับค่าที่ repo pin ไว้: หลัง 2b merge แล้ว U ยังทดสอบกรณีไม่ pin ได้
  - `node_modules` ของ clone เป็นไดเรกทอรีจริงที่มี link ราย package ไปยัง ROOT ส่วน `.bin/` เป็นไดเรกทอรีจริงที่มีแค่ shim `tsx`
  - ทุกการเขียนตรวจก่อนว่า parent เป็นไดเรกทอรีจริง (ไม่ใช่ link) และอยู่ใน base ไฟล์ใหม่เปิดด้วย `O_CREAT|O_EXCL|O_NOFOLLOW` ส่วนไฟล์เดิมไฟล์เดียวที่แก้ คือบรรทัด identity ใน checkout ของ clone เอง เขียนทับด้วย `O_WRONLY|O_TRUNC|O_NOFOLLOW`
  - เทียบ fingerprint ของ ROOT ก่อนและหลัง: link ของ tsx, sha256 ของไฟล์ปลายทาง, รายชื่อใน `.bin` และ `git status`
  - fixture ปฏิเสธถ้า `scripts/` ใน ROOT มีการแก้ที่ยังไม่ commit เพราะ clone ทดสอบเฉพาะโค้ดที่ commit แล้ว
- **Network guard (F36, F44, F45, F50, F52):** [netGuard.mjs](../../tests/scripts/fixtures/netGuard.mjs) โหลดด้วย `node --import <guard> --import tsx` จึงทำงานก่อน tsx และก่อน CLI
  - วัดแล้วพบว่า tsx เรียก esbuild จาก **loader hooks thread** (`spawn <esbuild> --service=<v> --ping` เฉพาะตอน cache ว่าง) guard จึง register ตัวเองเข้า hooks thread ก่อน tsx ด้วย
  - แทนที่ entry point ระดับ JavaScript ไปยัง network และ process อื่น โดยไม่มี allowlist ของ host (รวม loopback): `net.connect`/`createConnection`, `tls.connect`, `http(s).request`/`get`, `http2.connect`, `fetch`, `WebSocket`, ทุก lookup/resolve/reverse ของ `dns`, `dns.promises` และ Resolver ทั้งสองแบบ (อ่านรายชื่อจาก module เอง จึงไม่พลาดฟังก์ชันที่ Node รุ่นใหม่เพิ่ม — รายการตายตัวเดิมขาด `resolveTlsa`), `dgram.createSocket` และ `dgram.Socket.prototype` `bind`/`connect`/`send`, ทุกฟังก์ชันที่ `child_process` export และ `worker_threads.Worker`
  - จุดรวม 2 จุดที่ทางอื่นต้องผ่าน: `net.Socket.prototype.connect` (TCP, TLS, Unix socket — รวม `http.ClientRequest` ที่สร้างตรงโดยไม่ผ่าน `http.request`) และ `ChildProcess.prototype.spawn` (spawn, execFile, exec, fork — รันได้เฉพาะภายในการเรียกที่ guard อนุญาต)
  - บันทึกลง log **ก่อน** throw จึงเห็น attempt แม้ผู้เรียกจะ catch ไว้
  - ไม่ครอบ native addon และ `process.binding` (audit ไม่ได้ใช้)
  - child process ที่อนุญาตมีแค่ `git rev-parse HEAD` และ `git status --porcelain --untracked-files=normal` (ผ่าน `execFileSync` เท่านั้น) และ esbuild ของ tsx ตาม real path ใน 2 รูปแบบที่ args ตรงทุกตัว: `spawn … --service=<v> --ping` (async service, Node 24) หรือ `execFileSync … --service=<v>` (sync API, Node 22)
  - guard ตั้ง `ESBUILD_WORKER_THREADS=0` ก่อนสร้าง hooks thread เพราะบน Node 22 tsx ใช้ `transformSync` ของ esbuild ซึ่งปกติรันใน Worker ที่ guard มองไม่เห็นข้างใน (CI รอบแรกจับได้) ถ้าค่านี้เป็นอย่างอื่นจะ fail closed
  - socket ภายในเครื่องของ tsx (`<tmpdir>/tsx-<uid>/<ppid>.pipe`, ช่องทางไป tsx CLI parent ซึ่งไม่มีในการรันนี้) ถูกปฏิเสธเช่นกัน แต่บันทึกแยกเป็น `denied-ipc` เพื่อให้ "external attempts = 0" ตรงตัว
  - ตรวจตัวเองในแต่ละ thread ก่อนโหลด entry: (1) ชุดที่แทนที่ต้องครอบทุกสิ่งที่ module export (completeness) (2) ทุกตัวที่แทนที่ต้องยังอยู่หลัง `syncBuiltinESMExports()` (3) **เรียกทุกตัวที่แทนที่หนึ่งครั้ง** และแต่ละครั้งต้องปฏิเสธและบันทึก log หนึ่งบรรทัดพอดี (Node 24: 88 ตัวต่อ thread) ล้มเมื่อใด exit 97 ก่อน main ทำงาน ความล้มของ hooks thread ส่งกลับมาที่ `register()` แบบ synchronous (วัดแล้ว)
  - หลักฐานแยกตาม process: `armed.<case>.<role>.<pid>` และ `hooks.<case>.<pid>` (แต่ละไฟล์มีรายชื่อที่ thread นั้น self-test) และ `attempts.<case>.<pid>.jsonl` ที่แยก `self-test` / `denied` / `denied-ipc` / `allowed`
  - `guardProblems()` ตรวจทุก case ใน M4–M9 กับชุด process ที่คาดไว้พอดี: ทุก process ต้อง armed ทั้ง main และ hooks, self-test ครบตามรายชื่อในทั้งสอง thread, ไม่มี entry จาก process อื่น และไม่มี external attempt pid มาจาก `spawnSync` (CLI ตรง) หรือจาก shim ซึ่งบันทึก pid ของตัวเองก่อน `exec` (wrapper) ไม่ใช้บรรทัดแรกของ stderr เป็นหลักฐาน
- **ไม่มี test ที่ออกแบบให้ไปถึง network:** CLI จริงที่ pin แบบสังเคราะห์หยุดที่ stdin ซึ่งว่างหรือไม่ใช่ token (`STDIN_EMPTY` / `STDIN_NOT_A_TOKEN`) ก่อน tokeninfo เส้นทางหลังจากนั้นพิสูจน์ด้วย transport harness เดิม จึงตัด OS isolation ออกจาก scope (Codex อนุมัติในรอบ 3)
- **Fake gcloud (F51):** PATH ของ wrapper test คือ**ไดเรกทอรีของ test ไดเรกทอรีเดียว** มี fake gcloud และ link ไปยัง node กับเครื่องมือที่ wrapper, fake และ audit เรียกจริง (bash, ls, awk, od, mktemp, pkill, git ฯลฯ) ไม่มี `/usr/bin` เพราะ runner ของ GitHub มี gcloud จริงอยู่ที่ `/usr/bin/gcloud` (CI รอบแรกจับได้) test ยืนยันด้วย `type -ap gcloud` ว่าเจอแค่ตัวปลอม `print-access-token` มีโหมด `empty` / `invalid` (exit 0) สำหรับ CLI จริง ส่วน token สังเคราะห์เดิมใช้กับ fixture เท่านั้น
- **Acceptance matrix:** M1 identity ใน repo (`productionAuth`), M2 inject `null` (`productionRun`), M3 transport offline (`productionTransport`), M4–M9 ใน [productionIsolated.test.ts](../../tests/scripts/productionIsolated.test.ts), M10 fixture wrapper (`productionWrapper`), M11 guard controls ใน [netGuard.test.ts](../../tests/scripts/netGuard.test.ts) ตารางเต็มพร้อม exit code, stage, สถานะรายงาน, gcloud calls, marker และ network attempts อยู่ใน Draft PR
- **M1 (F58):** ค่าที่คาดไว้อยู่ใน literal เดียว `EXPECTED_UNIQUE_ID` ใน `productionAuth.test.ts` PR-0c.2b แก้แค่บรรทัดนั้น
- **หลักฐานว่า test ไม่ว่างเปล่า (mutation ชั่วคราว คืนไฟล์ทุกครั้ง):** (1) ถอด guard ออกจาก CLI ที่รันตรง แล้ว M4–M6 กับ cold/warm ล้มทั้ง 9 กรณี (2) ถอด guard ออกจาก shim แล้ว M7–M9 ล้มทั้ง 9 กรณี (3) ลบตัวแทนที่ `dgram.Socket.prototype` แล้ว M11a ล้ม (listener ได้รับ UDP) และ completeness test ระบุชื่อ 3 ตัวที่ขาด ส่วน M11b ที่ไม่มี guard ไปถึง listener บน 127.0.0.1 จริง
- **ข้อจำกัดที่เหลือ:** guard อยู่ระดับ JavaScript จึงไม่ครอบ native addon หรือ `process.binding` (ไม่มีโค้ดใน audit ที่ใช้) และ clone ทดสอบเฉพาะโค้ดที่ commit แล้ว หลักฐานจึงต้องรันบน head ของ PR ที่ tree สะอาด

แก้ตามรีวิว PR รอบ 1 (Request Changes บน head `3f6f755`)

- **F57:** ทุก case ของ M4–M9 ตรวจหลักฐานของ guard ครบทุก process ผ่าน `guardProblems()` (เดิม M5 report และ M6 ไม่ได้ตรวจ marker) และเพิ่ม mutation ถอด guard ออกจาก CLI ที่รันตรง ผลคือ M4–M6 ล้มทุกกรณี
- **F58:** M1 ใช้ literal เดียว `EXPECTED_UNIQUE_ID` PR-0c.2b จึงเปลี่ยนแค่บรรทัดนั้น
- **F59:** cold/warm ตรวจทั้งสองรอบเท่ากัน: exit, stage `STDIN`, ไม่มีไฟล์รายงาน, git 2 ครั้งต่อ process, หลักฐาน guard ครบ และ esbuild เฉพาะรอบ cold
- **F60:** guard ลงทะเบียนตัวแทนที่ทุกตัวพร้อม probe self-test เรียกครบทุกตัว (เดิมเรียก 13 จุดจากที่แทนที่ไว้มากกว่านั้น) ตรวจ completeness เทียบกับ export ของ module (รายการ dns ตายตัวเดิมขาด `resolveTlsa`) และเพิ่มจุดรวม `ChildProcess.prototype.spawn` กับ `dgram.Socket.prototype` probe ของ M11 เพิ่มทางที่ข้าม entry point (`http.ClientRequest`, `dgram.Socket`, `ChildProcess`) ส่วนคำอธิบายในไฟล์แก้ให้ตรงกับสิ่งที่ครอบจริง ไม่อ้างว่าครอบ "ทุกทาง" บน Node 22 `http.ClientRequest` ถูกปฏิเสธด้วย label ต่างจาก Node 24 (CI บน `380150f` จับได้ listener ยังไม่ได้รับ connection) M11a จึงนับ TCP connect ที่ถูกปฏิเสธจากทั้ง 3 label (`net.connect`, `net.createConnection`, `Socket#connect`) ต้อง ≥ 3 และพิมพ์รายการ denial ทั้งหมดเมื่อล้ม
- **F61:** แก้เอกสารเรื่อง PATH (ไม่มี `/usr/bin` แล้ว), `O_TRUNC` ของไฟล์ identity ใน clone และสถานะ D7-A0 (ดำเนินการแล้ว ข้อสังเกตยังเปิด)

### PR-S1 as built

- **สถานะ:** merge แล้ว 25 ธ.ค. 2569 23:53:37 ICT (#563, squash `ea74928`) tree ตรงกับ head ที่อนุมัติ `2b3be0c` F72, F80, F91, F92 และ F101 ปิดครบในรีวิวรอบ 3 งานนี้อยู่นอกเส้นทาง Go-Live และไม่มี PR อื่นขึ้นกับงานนี้ เวลาจริงอยู่ใน [roadmap.md](roadmap.md)
- **สถานะแยกตามที่อยู่ของโค้ด (25 ธ.ค. 2569):**
  - `develop`: มี script ใหม่แล้วที่ `ea74928`
  - `main`: ยังเป็น `f3ffecc` (release #553) และยังมี script เดิมที่โหลด `.env.local` จึงห้ามรัน `npm run seed:firestore*` จาก `main` หรือ branch ที่แตกก่อน merge นี้
  - Deployment: การ merge เข้า `develop` ไม่ deploy อะไร และ workflow deploy ไม่ได้รันใหม่ script นี้รันจากเครื่องของผู้พัฒนา ไม่ได้อยู่ใน Hosting หรือ Functions ความเสี่ยงจึงขึ้นกับ branch ที่รัน ไม่ใช่สิ่งที่ deploy อยู่ ข้อสรุปนี้มาจาก Git และประวัติ workflow ไม่ได้ตรวจ production โดยตรง
- **ปัญหา:** `scripts/seed-firestore.ts` โหลด `.env.local` แล้วเขียนไปยัง project ของ service account นั้น โหมดปกติเขียนทับทั้งเอกสาร (`set` ไม่มี merge) ใน 8 collection ส่วน `--clean` ลบทั้ง 8 collection ก่อน และเมื่อล้มเหลวบางส่วนยังจบด้วย exit 0
- **ขอบเขต:** script, npm script 3 ตัว, tests และ docs ไม่แตะ lockfile, dependency, app, server, shared, rules หรือ `emulatorProbe.ts`
- **F72 ทุกโหมด:** ปกติ, `--dry-run` และ `--clean` ผ่าน guard เดียวกันก่อนเปิด Admin SDK ไม่มี flag หรือ env สำหรับข้าม และไม่มีโค้ดอ่าน credential หรือ `.env.local`
- **F80 fail closed:**
  - **Environment conflict:** `--env-file` ไม่ override ตัวแปรที่ shell export ไว้แล้ว จึงปฏิเสธเมื่อพบ credential, `FIREBASE_CONFIG`, proxy (grpc-js ใช้ proxy แม้ปลายทางเป็น loopback) หรือ project id อื่น พิมพ์เฉพาะชื่อตัวแปร ไม่พิมพ์ค่า
  - **Host:** ต้องเป็น loopback IP ไม่รับ `localhost` เพราะ probe กับ gRPC อาจ resolve คนละ address
  - **Probe timeout:** 3 วินาทีต่อ request ครอบ body ส่งผ่าน `fetchImpl` ของ `verifyEmulators`
  - **SDK destination:** SDK อ่าน `FIRESTORE_EMULATOR_HOST` เองตอนสร้าง client จึงเทียบ host, port, ssl และ project ที่ SDK resolve จริงกับค่าที่ probe แล้ว ก่อนคำสั่งแรก ค่าเหล่านี้เป็น private field ถ้า SDK เปลี่ยนชื่อ จะไม่ตรงและถูกปฏิเสธ
- **F91 ตรวจ document ID ก่อนลบหรือเขียนครั้งแรก:**
  - ตรวจครบทั้ง 8 collection ก่อนเปิด Admin SDK ในทุกโหมด รวม `--clean`
  - ปฏิเสธ ID ที่ไม่มีหรือไม่ใช่ string, มี `/`, เป็น `.` หรือ `..`, เป็นรูปแบบสงวน `__…__`, ไม่ใช่ Unicode ที่ถูกต้อง, ยาวเกิน 1500 bytes หรือซ้ำภายใน collection เดียวกัน (ID เดียวกันข้าม collection ใช้ได้)
  - เหตุผล: `doc()` รับ path ไม่ใช่ ID ดังนั้น `a/b` จะ error กลางทาง ส่วน `a/b/c` จะเขียนลง subcollection
- **F101 อ่านไฟล์เป็น UTF-8 แบบ strict:** อ่าน raw bytes แล้ว decode แบบ fatal ก่อน `JSON.parse` เพราะ `readFileSync(path, 'utf-8')` แทน byte ที่เสียด้วย U+FFFD ทำให้ ID ที่เสียผ่านการตรวจของ F91 ส่วน U+FFFD ที่ encode ถูกต้องในไฟล์ยังใช้ได้
- **F92 ข้อจำกัดของการลบและความเป็น atomic:**
  - `--clean` ลบเฉพาะเอกสารชั้นบน ไม่ recursive ลง subcollection
  - แต่ละ batch เป็น atomic แต่ทั้งกระบวนการไม่เป็น ถ้าล้มเหลวกลางทาง batch ที่ commit แล้วจะคงอยู่ และ emulator อาจเหลือข้อมูลบางส่วน script แจ้งข้อนี้เมื่อล้มเหลว
- **พฤติกรรมอื่นที่เปลี่ยน:** อ่านและตรวจไฟล์ครบก่อนเขียน, หยุดและ exit 1 เมื่อล้มเหลวครั้งแรก, `--clean` แบ่ง batch ละ 500, ปฏิเสธ argument ที่ไม่รู้จัก
- **Tests:** [seedFirestore.test.ts](../../tests/scripts/seedFirestore.test.ts) รัน script จริงกับ server บน loopback ใต้ preload ที่ปฏิเสธการต่อออกนอกเครื่อง; [seedFirestore.emulator.test.ts](../../tests/emulator/seedFirestore.emulator.test.ts) ตรวจการเขียนจริงบน emulator ใน project ของรอบนั้นเอง ข้อมูลผิดทดสอบด้วยสำเนา script ที่ไม่แก้ไข ([seedCopy.ts](../../tests/scripts/fixtures/seedCopy.ts)) เพราะ script ไม่มี option เปลี่ยนโฟลเดอร์ข้อมูล
- **ผลทดสอบบน head `2b3be0c`:**
  - Vitest ทั้งชุด 1470 passed, 2 skipped; `seedFirestore.test.ts` 53 passed; eslint, typecheck 3 ชุด และ docs 2 ชุดเป็น 0; CI ผ่าน 3/3
  - `seedFirestore.emulator.test.ts` 5 passed รันในเครื่องเท่านั้น ไม่อยู่ใน CI
  - Mutation 22 แบบถูกจับครบ และ control ที่ไม่แก้โค้ดผ่าน
  - Codex รายงานว่ารัน regression อิสระผ่าน 44/44
- **ข้อจำกัดที่ยังมี:**
  - emulator ไม่รายงานว่าเปิดให้ project ใด (ข้อจำกัดเดิมของ probe)
  - การตรวจปลายทางอ่าน private field ของ SDK ถ้า SDK เปลี่ยนชื่อ field script จะปฏิเสธการรันจนกว่าจะแก้
  - `--clean` ไม่ลบ subcollection และทั้งกระบวนการไม่ atomic (F92)
  - การทดสอบบน emulator จริงต้องรันเอง CI จึงไม่จับ regression ของการเขียนจริง
  - guard กันความผิดพลาด ไม่ได้กันคนที่แก้ script เอง

### PR-A2 as built

- **สถานะ:** MERGED เข้า `develop` 26 ธ.ค. 2569 10:18:20 ICT (03:18:20 UTC) #565, squash `c541889` ยังไม่ release เวลาจริงอยู่ใน [roadmap.md](roadmap.md)
- **ผลรีวิว:** Independent Review 2 รอบ รอบแรกขอให้แก้ รอบสองอนุมัติ head `ab93ed9` และ Post-Merge Review ผ่าน Git tree ของ merge commit ตรงกับ head ที่อนุมัติ (`191cf21`)
- **สถานะแยกตามที่อยู่ของโค้ด (26 ธ.ค. 2569):**
  - `develop`: มี PR-A2 แล้วที่ `c541889`
  - `main`: ยังเป็น `f3ffecc` และยังไม่มี PR-A2
  - Production: ยังไม่ได้ release PR-A2 การ push เข้า `develop` ไม่เรียก workflow deploy อัตโนมัติ บันทึกนี้มาจาก Git และ GitHub ไม่ได้ตรวจ production โดยตรง จึงไม่ยืนยันว่า production เปิดหรือปิดความสามารถใดอยู่
- **ความคืบหน้าของ A2:** PR นี้ทำเฉพาะส่วนปิด Hard Delete การย้ายการมอบหมาย Moderator ไป server (PR-2d) ยังไม่ได้ทำ และต้องเสร็จก่อน R1
- **ขอบเขต:** ปิด Hard Delete ผ่านแอปและ Firestore client ของ `users`, `dashboards` และ `folders` รวมโฟลเดอร์ว่าง ทุกบทบาท ไม่แตะ server, API, dependency หรือ lockfile
- **Rules:** `allow delete: if false` ทั้งสาม collection สิทธิ์ read, create และ update คงเดิมทุกช่อง ไม่มี match อื่นหรือ wildcard ที่ให้สิทธิ์ลบซ้ำ
- **App:**
  - ถอดปุ่มลบ dialog และโค้ดที่เรียกลบออกจาก `/admin/users`, `/admin/dashboards`, `/admin/folders`, `/admin/explorer` และ `/manage/explorer`
  - ถอด `deleteDashboard` ออกจาก service ทั้งสามตัว และถอด cascade ของการลบผู้ใช้
  - การลบทั่วไปใน [useAdminResource.ts](../../app/composables/useAdminResource.ts) ปฏิเสธสาม collection นี้ก่อนส่งคำขอ รายชื่ออยู่ที่ [hardDelete.ts](../../app/utils/hardDelete.ts) ที่เดียว
  - ทุกหน้าข้างต้นมีข้อความแจ้งว่าการลบปิดชั่วคราว และโฟลเดอร์ว่างจะคงอยู่ไปก่อน
- **สถานะโฟลเดอร์ (`isActive`):** `/admin/folders` แสดงเป็นป้ายอ่านอย่างเดียว ไม่มีสวิตช์ ป้าย ตัวกรอง และการเรียงใช้กติกาเดียวกันจาก [folderStatus.ts](../../app/utils/folderStatus.ts): `false` เท่านั้นที่เป็นปิดใช้งาน, `true` หรือไม่มีฟิลด์คือเปิดใช้งาน, ค่าชนิดอื่นแสดงเป็น "ข้อมูลผิดปกติ" กติกานี้ใช้เพื่อแสดงผลเท่านั้น ไม่แก้ข้อมูลและไม่ใช้ตัดสินสิทธิ์ Inactive คือการเลิกใช้โฟลเดอร์ ไม่ใช่การควบคุมสิทธิ์ และไม่ใช่สิ่งทดแทนการลบ สวิตช์จะกลับมาเมื่อ API และ UI พร้อม, R1 มีผล, ตรวจข้อมูลผ่าน และเจ้าของอนุมัติแยก
- **สิ่งที่ยังทำงานตามเดิม:** การลบ groups, tags, companies และ regions, cascade ของการลบกลุ่ม, การมอบหมายผู้ดูแลโฟลเดอร์ (ยังเขียนจาก client), การเก็บถาวรและเลิกเก็บถาวร
- **แท็บเก่าที่เปิดค้าง:** คำสั่งลบถูก rules ปฏิเสธ และ cascade ไม่เริ่ม เพราะโค้ดเดิมรอให้ลบสำเร็จก่อน
- **Tests:** [hardDelete.rules.test.ts](../../tests/rules/hardDelete.rules.test.ts) บน emulator (ทุก principal, โฟลเดอร์ว่าง, batch และ transaction ต้องถูกปฏิเสธทั้งชุดโดยข้อมูลไม่เปลี่ยน), [hardDeleteClosed.test.ts](../../tests/config/hardDeleteClosed.test.ts) กันเส้นทางลบกลับมาใน source และ [hardDeleteClosed.test.ts](../../tests/composables/hardDeleteClosed.test.ts) ตรวจการปฏิเสธก่อนส่งคำขอ ช่องที่เปลี่ยนใน baseline อยู่ใน [firestore-rules-tests.md](../REFERENCE/firestore-rules-tests.md#r0-baseline)
- **ผลทดสอบบน head `ab93ed9`** แยกตามผู้ตรวจ:
  - Claude (Dev) รันในเครื่อง: Vitest 1515 passed, 0 failed, 2 skipped; rules emulator 524 passed; eslint, typecheck 3 ชุด และ docs 2 ชุดเป็น 0
  - Claude (Dev) ตรวจด้วย Chrome headless บน emulator กับข้อมูลสังเคราะห์: ไม่มีปุ่มลบใน 5 หน้า, สถานะและตัวกรองโฟลเดอร์, มอบหมายและถอนผู้ดูแลแล้ว reload, Admin เก็บถาวรและยกเลิก ส่วนการแก้โฟลเดอร์ การลบกลุ่ม สวิตช์สถานะผู้ใช้ และการลบตรงจาก client ที่ถูกปฏิเสธ ตรวจที่ head ก่อนหน้า `c9b20f0` และไม่ได้กดซ้ำบน `ab93ed9`
  - GitHub CI ผ่าน 3/3 (`checks`, `rules`, docs) และหลัง merge workflow Docs บน `develop` ผ่าน
  - Codex รายงานว่าตรวจสถานะและตัวกรองโฟลเดอร์อย่างอิสระผ่าน 55/55 assertions ตัวเลขนี้ครอบเฉพาะส่วนนั้น ไม่ใช่การรันชุดทดสอบทั้งหมดซ้ำ
  - ยังไม่ได้ทดสอบ: Safari, Firefox, มือถือ, Moderator เก็บถาวรผ่านหน้าเว็บ, การแสดงรายงานในกรอบ และทุกขั้นบน production รายละเอียดอยู่ใน TC 3.2.20 ของ [manual-test-plan.md](manual-test-plan.md) ซึ่งยังรอตรวจหลัง release
- **ข้อจำกัดที่ยังมี:**
  - Firebase Console และ Admin SDK ไม่อยู่ใต้ client rules จึงยังลบได้ PR นี้ไม่ได้ปิดการลบทุกทาง
  - client ยังเขียนทับเอกสารแดชบอร์ดและโฟลเดอร์ได้จนถึง R1 รวมถึงเขียนทับด้วยเอกสารว่าง, แก้ `isActive` ของโฟลเดอร์ตรง และบัญชี Admin หรือ Moderator ที่ถูกปิดแล้ว (KR-2 ปิดใน `firestore.rules` แล้ว มีผลเมื่อ deploy rules)
  - การมอบหมายผู้ดูแลโฟลเดอร์ยังเขียนจาก client
  - การเก็บถาวรยังไม่ปิดการเปิดรายงานผ่าน iframe ทุกทาง: PR-1a (#567 บน `develop`) ปิดการเปิดใหม่ของผู้ที่ไม่ใช่ Admin แล้ว รายงานที่เปิดค้างอยู่ยังใช้ต่อได้ (B4)
  - Unarchive เฉพาะ Admin ยังไม่ได้ทำ
  - สวิตช์ `isActive` ของโฟลเดอร์ยังซ่อนอยู่ตามเงื่อนไขข้างต้น
- **ลำดับ release:** hosting และ functions ก่อน แล้ว rules เป็นอย่างสุดท้าย ตามด้วย `npm run rules:verify` ห้าม rollback rules ไปชุดที่อนุญาตให้ลบ และการถอย hosting อาจนำสวิตช์ `isActive` ที่ยังเขียนได้จริงกลับมา ดู [deployment.md](deployment.md)
- **อยู่ใน PR ถัดไป:** ย้ายการมอบหมาย Moderator ไป server, API ปิดและเปิดโฟลเดอร์, Moderator archive พร้อม audit, Unarchive เฉพาะ Admin ที่ active

### PR-1a as built

| สถานะ | ผล (26 ธ.ค. 2569) |
|---|---|
| Implemented | ใช่ |
| Independent Review | ผ่าน รอบแรกขอให้แก้ รอบสองอนุมัติ head `c1f285b` และ Post-Merge Review ผ่าน |
| Merged into `develop` | ใช่ 12:09:37 ICT (05:09:37 UTC) #567, squash `fb982d6` |
| Released to `main` | ยัง |
| Deployed to Production | ยัง ไม่มี deployment จากการ merge นี้ |
| Production Verified | ยัง |

- **หลักฐาน merge:** base ที่อนุมัติคือ `7bf284b` Git tree ของ merge commit ตรงกับ head ที่อนุมัติ (`aa854e2`) เวลาจริงอยู่ใน [roadmap.md](roadmap.md)
- **สถานะแยกตามที่อยู่ของโค้ด (26 ธ.ค. 2569):**
  - `develop`: มี PR-1a แล้วที่ `fb982d6`
  - `main`: ยังเป็น `f3ffecc` และยังไม่มี PR-1a
  - Production: ยังไม่ได้ release PR-1a การ push เข้า `develop` ไม่เรียก workflow deploy บันทึกนี้มาจาก Git และ GitHub ไม่ได้ตรวจ production โดยตรง จึงไม่ยืนยันว่า production ตรวจบัญชีหรือการเก็บถาวรแบบใดอยู่
- **ขอบเขต:** server hardening ตาม §7.1 แถว 1a ไม่แตะ `firestore.rules`, dependency หรือ lockfile
- **บัญชีที่ active:** `GET /api/audit`, `GET /api/audit/export` และ `GET /api/health` ใช้ `requireActiveAdmin` ส่วน `POST /api/audit/log` ต้องเป็นบัญชีที่ `isActive === true` ตรวจก่อนอ่าน body และก่อนแตะ log การอ่านโปรไฟล์ล้มเหลวให้ผล 403 ถอด `resolveUserRole()` ซึ่งตรวจแค่ role และไม่มีผู้เรียกแล้ว
  - รูปแบบของ 401 และ 403 จากสาม route แรกเปลี่ยนเป็น error ของ h3 แบบเดียวกับ route คำเชิญ ฟิลด์ `message` และ status คงเดิม
- **livez:** `GET /api/livez` ไม่ต้อง sign in ตอบแค่ `{ status: 'ok' }` ไม่อ่าน Firestore หรือ Auth จึงบอกได้แค่ว่า function ตอบอยู่ ไม่ได้บอกว่าฐานข้อมูลใช้งานได้
- **thumbnail:** ถอด `GET /api/thumbnail/:dashboardId` ไม่มีผู้เรียกในแอป (`mode="thumbnail"` ของ `DashboardPreview` วาดเองฝั่ง client)
- **เปิดรายงาน:** ทั้ง `POST /api/embed/request` และ `GET /api/embed/{token}` เรียก `resolveEmbedAccess()` ([embedAccess.ts](../../server/utils/embedAccess.ts)) ตัวเดียวกัน ตามลำดับ: บัญชี active (`isActive === true` เท่านั้น) → มีแดชบอร์ด → `canOpenEmbed()` → มี URL
  - `canOpenEmbed()` อยู่ใน [dashboardAccess.ts](../../shared/utils/dashboardAccess.ts) = view decision เดิม แล้วจึงตรวจ archive ผลใหม่คือ code `ARCHIVED` ส่วน `checkDashboardAccess` และผลของทุกช่องใน access matrix ไม่เปลี่ยน
  - `isArchived` ที่เป็น truthy ทุกแบบถือว่า archive เหมือนที่รายการฝั่ง client อ่าน
  - ตรวจ archive หลัง grant ผู้ที่ไม่มีสิทธิ์จึงได้ข้อความเดิม และไม่รู้ว่าแดชบอร์ดถูกเก็บถาวร
- **Token:** payload เป็น `{ dashboardId, uid, exp }` ไม่มี URL แล้ว อายุ 300 วินาทีและ cookie `__session` คงเดิม ตอนแลกจึงใช้ URL ปัจจุบันเสมอ
  - token แบบเดิมที่ไม่มี `dashboardId` ได้ 403 กระทบไม่เกิน 300 วินาทีหลัง deploy
  - cookie ต้องเป็น payload ของ session เท่านั้น
  - อ่าน Firestore ล้มเหลวได้ 503 ไม่ redirect และสาเหตุอยู่ใน log ของ server เท่านั้น
- **ค่า `user.isActive` ผิดชนิด:** มติเจ้าของ 26 ธ.ค. 2569 ให้เฉพาะ Boolean `true` เป็นบัญชี active ทั้งตอนขอ token และตอนแลก ทั้งโหมด Firestore และ JSON ก่อน PR นี้ embed ปฏิเสธด้วย `!isActive` ค่าอย่าง `"false"`, `1` หรือ `{}` จึงผ่าน มตินี้ไม่เกี่ยวกับ `folder.isActive`
  - รายงาน effective-access ยังนับและจำแนกค่าผิดชนิดเหมือนเดิมทุกตัวเลข แก้เฉพาะคำอธิบายว่า view decision ไม่อ่านสถานะ และค่าเหล่านี้เข้าได้จริงเฉพาะบนเวอร์ชันที่ยังไม่มี PR-1a ([effective-access-audit.md](effective-access-audit.md#what-the-numbers-mean))
- **หน้า `/dashboard/view/{id}`:** ผู้มีสิทธิ์ที่ไม่ใช่ Admin เห็น "แดชบอร์ดนี้ถูกเก็บถาวร" และหน้าไม่ขอ embed การตรวจสิทธิ์ฝั่ง client ยังเป็น `checkAccess` เดิมจนถึง PR-3b
- **ผลสิทธิ์เปิดรายงาน:**

| ผู้ใช้ | ปกติ | Archive ก่อน 1a | Archive หลัง 1a |
|---|---|---|---|
| Admin ที่ active | ได้ | ได้ | ได้ |
| Admin ที่ถูก revoke | ไม่ได้ | ไม่ได้ | ไม่ได้ |
| Moderator ในขอบเขต | ได้ | ได้ | **ไม่ได้** |
| User ที่มี grant | ได้ | ได้ | **ไม่ได้** |
| Moderator นอกขอบเขตหรือ User ที่ไม่มี grant | ไม่ได้ | ไม่ได้ | ไม่ได้ |
| บัญชีที่ถูกปิด ไม่มีสถานะ หรือไม่มีโปรไฟล์ | ไม่ได้ | ไม่ได้ | ไม่ได้ |
| บัญชีที่ `isActive` เป็น truthy แต่ไม่ใช่ `true` | ก่อน 1a ได้ตามสิทธิ์ หลัง 1a **ไม่ได้** | ได้ตามสิทธิ์ | **ไม่ได้** |

- **Tests:** [embedProxy.test.ts](../../tests/server/embedProxy.test.ts) (ทั้งโหมด Firestore และ JSON ด้วยการเข้ารหัสจริง), [auditRoutes.test.ts](../../tests/server/auditRoutes.test.ts), [routeInventory.test.ts](../../tests/server/routeInventory.test.ts) (route ใหม่ที่เปิดโดยไม่ต้อง sign in ทำให้ test ล้ม), [accessMatrix.test.ts](../../tests/server/accessMatrix.test.ts) และ [embed.emulator.test.ts](../../tests/emulator/embed.emulator.test.ts)
- **ผลตรวจของ Claude (Dev) ในเครื่อง ด้วยข้อมูลสังเคราะห์:** Vitest 1932 passed, 2 skipped (สองข้อเดิม); rules emulator 524 passed; emulator tests 34 passed; ลองทำโค้ดให้ผิด 15 แบบในรอบแรก test จับได้ครบ และเมื่อคืนเงื่อนไขเป็น `!isActive` ในรอบแก้ตามรีวิว test ล้ม 100 ข้อ; HTTP 9 บทบาทและ Chrome headless 4 บทบาทบน emulator ทำในรอบแรกเท่านั้น
- **ผลตรวจของผู้อื่น:**
  - Codex รายงานว่ารัน unit tests อย่างอิสระได้ 1932 passed, 2 skipped ส่วนตัวเลขของ rules emulator, emulator tests และการลองทำโค้ดให้ผิด เป็นผลที่ Claude รายงาน
  - GitHub CI บน head `c1f285b` ผ่าน 3/3 (`checks`, `rules`, docs) และหลัง merge workflow Docs บน `develop` ผ่าน
- **ข้อจำกัดที่ยังมี:**
  - รายงานที่เปิดค้างอยู่ในกรอบใช้ต่อได้จนออกจากหน้า (B4)
  - ลิงก์ต้นทางของ Looker และ Google Sheets เปิดได้ตามการแชร์ของต้นทาง StreamHub ปิดไม่ได้
  - ผู้ sign in ยังอ่านเอกสาร `dashboards` พร้อม URL ตรงจาก Firestore ได้จนถึง R1, migration และ R2
  - Moderator ในขอบเขตยังยกเลิกการเก็บถาวรผ่านฟอร์มได้จนถึง PR-2b, 3a และ R1
  - ยังไม่ตรวจ `checkRevoked` (เพิ่มแล้วใน [PR-1b](#pr-1b-as-built) #569 บน `develop`)
  - หน้า view ตัดสินสิทธิ์ด้วย `checkAccess` ของ client ซึ่งกว้างกว่า server บางกรณี ดูหัวข้อถัดไป
  - ณ PR นี้ `POST /api/sheet/check-sharing` และ `validateCompanyAccess` ยังตรวจสถานะบัญชีด้วย `!user.isActive` ขั้นตรวจนี้จึงยังยอมรับค่าผิดชนิดที่เป็น truthy ส่วนการตรวจขั้นอื่นของแต่ละจุดยังมีผลตามเดิม ทั้งสองจุดอยู่นอกขอบเขตของ PR นี้ และไม่กระทบการขอหรือแลก token ของ embed ซึ่งรับเฉพาะ `isActive === true` (แก้ภายหลังใน [F122](#f122-as-built) [#571](https://github.com/nnoikaeo/streamhub/pull/571) ซึ่ง merge เข้า `develop` แล้ว)
  - ยังไม่ได้ทดสอบ Safari, Firefox, มือถือ, การแสดงรายงานจริงในกรอบ และทุกขั้นบน production

#### ข้อจำกัดที่ทราบ: หน้า view กับ server ตัดสินสิทธิ์ไม่ตรงกัน

มีมาก่อน PR-1a (C2) หน้า view ใช้ `canAccessDashboard` ซึ่งไม่อ่านการสืบทอดและ restrictions ของโฟลเดอร์ ไม่ปฏิเสธเมื่อโฟลเดอร์วน และให้ Admin ข้าม revoke ข้อความ "ถูกเก็บถาวร" ใหม่จึงอาจแสดงแก่ผู้ที่ server ปฏิเสธด้วยเหตุผลอื่น

| แดชบอร์ดที่ archive แล้ว | หน้า view | Server | ผลที่ผู้ใช้เห็น |
|---|---|---|---|
| User มี grant ตรง แต่ถูก revoke หรือหมดอายุที่โฟลเดอร์แม่ | อนุญาต | `FOLDER_RESTRICTED` | เห็นข้อความเก็บถาวร ควรเห็นว่าไม่มีสิทธิ์ |
| User มี grant ตรง แต่โฟลเดอร์วน | อนุญาต | `FOLDER_CYCLE` | เห็นข้อความเก็บถาวร ควรเห็นว่าไม่มีสิทธิ์ |
| Admin ที่ถูก revoke | อนุญาต | `ADMIN_REVOKED` | ไม่เห็นข้อความเก็บถาวร หน้าขอ embed แล้วได้ 403 |
| ได้สิทธิ์ผ่านโฟลเดอร์เท่านั้น | ไม่อนุญาต | `ARCHIVED` | เห็นว่าไม่มีสิทธิ์ |

ทุกกรณีไม่มี token ใหม่ ไม่มี redirect และรายงานไม่เปิด สิ่งที่ผู้ใช้รู้เพิ่มคือแดชบอร์ดถูกเก็บถาวร ซึ่งบัญชีที่ sign in อ่านจากเอกสารใน Firestore ได้อยู่แล้วจนถึงงาน rules รายการช่องที่ต่างกันตรึงไว้ใน [firestoreServiceAccess.test.ts](../../tests/composables/firestoreServiceAccess.test.ts) ข้อเสนอคือปิดใน PR-3b ซึ่งย้ายหน้า view ไปใช้การตัดสินร่วม รอเจ้าของและผู้รีวิวตัดสิน

### PR-1b as built

| ขั้น | สถานะ (26 ธ.ค. 2569) |
|---|---|
| Developer Validation | เสร็จ ในเครื่องด้วยข้อมูลสังเคราะห์และ emulator |
| Independent Implementation Review | ผ่านในรอบ 4 ที่ head `9a16eb6` รอบ 1–3 ขอให้แก้ (`f254d4d`, `f64c885`, `4063366`) |
| Merged into `develop` | ใช่ 20:34:26 ICT (13:34:26 UTC) [#569](https://github.com/nnoikaeo/streamhub/pull/569), squash `9e1eeb4` |
| Independent Post-Merge Review | ผ่าน |
| Released to `main` | ยัง |
| Deployed to Production | ไม่พบ deployment จากการ merge นี้ |
| Production Verified | ยัง |

#### หลักฐาน merge

| รายการ | ค่า |
|---|---|
| Base ที่อนุมัติ | `671590df50c4f8307d6a916982a7d67c3cd94be0` |
| Head ที่อนุมัติ | `9a16eb627aea03b60c2eb613cdd64883893963a4` |
| Tree ที่อนุมัติ | `49d80b70491be29791e5ccefffa9e822f3fe7b58` |
| Merge commit | `9e1eeb4b68474f15ccf5ce2a2420842cf2dfff83` |
| Parent ของ merge commit | `671590df50c4f8307d6a916982a7d67c3cd94be0` ตัวเดียว ตรงกับ base ที่อนุมัติ |
| Tree ของ merge commit | `49d80b70491be29791e5ccefffa9e822f3fe7b58` ตรงกับ tree ที่อนุมัติ |
| Diff ระหว่าง head ที่อนุมัติกับ merge commit | ไม่มี |

PR นี้ใช้ squash merge ตาม [workflow.md](../CONTRIBUTING/workflow.md) head ที่อนุมัติจึง**ไม่ได้เป็น ancestor** ของ `develop` ซึ่งเป็นผลปกติของ squash หลักฐานที่ใช้รับรองคือ head ของ PR, parent, tree และ diff ข้างต้น commit ทั้งสี่ยังอยู่บน branch `feat/pr-1b-session-revocation`

การ merge เข้า `develop` ไม่เรียก workflow deploy บันทึกนี้มาจาก Git และ GitHub ไม่ได้ตรวจ production โดยตรง

#### ขอบเขตและโค้ด

- **ขอบเขต:** §4.9 ส่วน server กับหน้า `/admin/users` ไม่แตะ `firestore.rules`, schema, dependency, CI หรือเวลาของ function การ sign out ฝั่ง client เป็นของ PR-1c
- **โค้ดหลัก:** [firebaseAdmin.ts](../../server/utils/firebaseAdmin.ts) (environment, ตรวจ token), [auth.ts](../../server/middleware/auth.ts), [sessionRevocation.ts](../../server/utils/sessionRevocation.ts) (เวลา, guard, revoke, audit), [active.put.ts](<../../server/api/users/[uid]/active.put.ts>) และ [revoke-sessions.post.ts](<../../server/api/users/[uid]/revoke-sessions.post.ts>)

#### มติของเจ้าของ (26 ธ.ค. 2569)

| OD | มติ |
|---|---|
| 1 | ตรวจ `checkRevoked` 13 route รวม check-sharing และ route ใหม่ |
| 2 | ตรวจไม่ได้ให้ปฏิเสธด้วย 503 `AUTH_CHECK_UNAVAILABLE` |
| 3 | PUT ด้วยสถานะเดิมไม่มีผลใดเลย รวมถึงไม่ revoke |
| 4 | Retry เฉพาะ `isActive === false` นอกนั้น 409 `ACCOUNT_NOT_DISABLED` |
| 5 | Audit ทั้ง revoke ที่สำเร็จและไม่สำเร็จ |
| 6 | Dialog ที่ไม่หายเอง ปุ่มลองใหม่ และปุ่มในแถวของบัญชีที่ปิด |
| 7 | F122 แยก PR และเป็นเงื่อนไขก่อน Rel-1 |
| 8 | เจ้าของตรวจ IAM ของ runtime ก่อน Rel-1 โดยอนุมัติแยก |
| 9 | ไม่เพิ่ม schema และรับความเสี่ยงคงเหลือ 7 กรณีด้านล่าง |
| 10 | ห้ามแก้บัญชี Auth ใน JSON mode และใน dev ที่ไม่ใช่ emulator ครบชุด |
| 11 | Embed token อายุ 300 วินาทีเท่าเดิม ตรวจสดตอนแลก จึงใช้ได้อีกถ้าเปิดบัญชีกลับก่อนหมดอายุ |
| 12 | ไม่มีบัญชี Auth: 200 พร้อม `auth-user-not-found` ไม่มีปุ่มลองใหม่ |

#### Route ที่ตรวจ revocation (D6)

| ผล | Route |
|---|---|
| ตรวจ (13) | `POST /api/embed/request`, `GET /api/audit`, `GET /api/audit/export`, `POST /api/audit/log`, `GET /api/health`, `POST /api/invitations`, `POST /api/invitations/bulk`, `PUT /api/invitations/:id`, `POST /api/invitations/reactivate`, `POST /api/invitations/accept`, `PUT /api/users/:uid/active`, `POST /api/users/:uid/revoke-sessions`, `POST /api/sheet/check-sharing` |
| ยกเว้น (1) | `GET /api/invitations/check` อ่านอย่างเดียวและใช้ทันทีหลัง sign in |
| ไม่ใช้ ID token (3) | `GET /api/invitations/verify`, `GET /api/embed/:token`, `GET /api/livez` |

รวม route จริง 17 กับ mock 43 เป็น 60 ไฟล์ เดิม 59 ก่อนเพิ่ม `revoke-sessions`

Route ใหม่ใต้ prefix ที่ป้องกันจะถูกตรวจเป็นค่าเริ่มต้น การยกเว้นระบุทั้ง method และ path [routeInventory.test.ts](../../tests/server/routeInventory.test.ts) เทียบทุกไฟล์กับตารางนี้

Test ข้างบนอ่านเฉพาะ `server/api` จึงไม่เห็น route ที่ framework หรือ module เพิ่มเอง ทุก production build รวมถึงใน CI จึงตรวจ server ที่ build เสร็จแล้วอีกชั้น ([serverRoutes.ts](../../scripts/build/serverRoutes.ts) เรียกจาก `hooks` ใน [nuxt.config.ts](../../nuxt.config.ts)) และ build ไม่ผ่านเมื่อ:

- มี route หรือ method ที่ไม่อยู่ใน `BUILT_ROUTES`, รายการใดหายไปหรือซ้ำ หรือไม่ตรงกับรายชื่อ path ที่ auth middleware ใช้ นอกจาก 17 route นี้มีได้เพียง `/__nuxt_error` กับ `/**` ซึ่งตอบหน้าเปล่าของแอป ส่วน `/api/mock/**` มีไว้พัฒนาในเครื่องและนับเป็นกลุ่มเดียว
- จำนวน ลำดับ หรือไฟล์ต้นทางของ middleware และ server plugin เปลี่ยน ข้อยกเว้นเดียวคือ rollback candidate RC-3 ที่มีไฟล์ปิด API ตาม hash ที่ตรึงไว้อยู่หน้าสามตัวเดิม ([release-candidates.md](../REFERENCE/release-candidates.md))
- `ssr`, `experimental.componentIslands` หรือ `vue.runtimeCompiler` ไม่เป็น `false`, `icon.provider` ไม่เป็น `none` หรือ `icon.fallbackToApi` ไม่เป็น `false`
- route rule มีอย่างอื่นนอกจาก `cache: false` หรือ header `cache-control` ของ `/_nuxt/**` ที่ Nitro ใส่เอง (ไม่ตรวจค่าของ header)

การตรวจนี้ดูรายการ route และการตั้งค่าตอน build ไม่ใช่การทดสอบพฤติกรรมตอนทำงาน

`@nuxt/icon` (มากับ `@nuxt/ui`) ถูกปิดการดึง icon จากภายนอกและถอด route ออก เพราะไม่มีหน้าไหนใช้ ถ้าจะใช้ icon ของ module นี้ต้องทบทวนส่วนนี้ก่อน

#### ผลของการตรวจ token

| HTTP | `code` | ความหมาย |
|---|---|---|
| 401 | `AUTH_MISSING`, `TOKEN_INVALID`, `TOKEN_EXPIRED`, `TOKEN_REVOKED`, `AUTH_USER_DISABLED`, `AUTH_USER_NOT_FOUND` | ตัวตนนี้ใช้ไม่ได้ |
| 503 | `AUTH_CHECK_UNAVAILABLE` | ยังตรวจไม่ได้: init ล้ม, ดึง certificate ไม่ได้, network, สิทธิ์ของ service account, เกิน 5 วินาที หรือ error ที่ไม่รู้จัก |
| 403 | — | มาจาก handler เท่านั้น |

- ข้อความ 401 เดิมคงไว้ และเพิ่ม `code`
- SDK ใช้ code เดียวกันทั้งลายเซ็นผิดและดึง certificate ไม่ได้ จึงแยกด้วยข้อความที่รู้จัก และมี test กับ SDK ตัวจริง ([verifyToken.test.ts](../../tests/server/verifyToken.test.ts))

#### Environment

- ตัดสินจากค่าตั้งก่อนดู Admin app ที่มีอยู่ เดิมถ้ามี app อยู่แล้วจะข้าม guard ของ emulator และ `getAdminDb()` ก็ไม่ดูผล init
- App ที่มีอยู่และ app ที่สร้างใหม่ใช้กฎเดียวกันก่อนใช้งาน: ต้องเป็นโปรเจกต์เดียวกับที่ตั้งไว้ และนอก emulator ห้ามเป็น `demo-*` ทั้งตัว app และค่าที่ตั้ง app ที่สร้างเองแล้วไม่ผ่านจะถูกถอดออกจาก SDK และผลที่ปฏิเสธคงอยู่จนจบ process
- App ที่ไม่บอกโปรเจกต์ใช้ได้เฉพาะนอก emulator ได้แก่ Application Default Credentials รวมถึงไฟล์ใน `GOOGLE_APPLICATION_CREDENTIALS` เพราะ SDK รู้โปรเจกต์ภายหลังเท่านั้น จึงเทียบตอนเริ่มไม่ได้
- `?uid=` แทนตัวตนได้เฉพาะ dev + JSON mode + ไม่มี Authorization header + `/api/mock/**` หรือ `POST /api/embed/request` header ที่ว่างหรือผิดรูปถือว่ามี header

| สภาพแวดล้อม | ตรวจ token | ปิดบัญชี / ยกเลิก session | เปิดบัญชี |
|---|---|---|---|
| Function ที่ deploy | ได้ | ได้ | ได้ |
| Dev + emulator ครบทั้งสองตัว | ได้ | ได้ | ได้ |
| Dev บน backend จริง หรือ production build ที่รันเอง | ได้ | 503 `AUTH_MUTATION_DISABLED` ไม่เขียน | ได้ตามเดิม |
| JSON mode | ได้ถ้ามี credential | 503 `AUTH_MUTATION_DISABLED` | 503 ใช้ mock route แทน |
| Emulator ตั้งไม่ครบ หรือ init ล้ม | 503 | 503 | 503 |

`K_SERVICE` และ `FUNCTION_TARGET` เป็นเพียงตัวบ่งชี้ว่ารันบน function ตั้งเองได้ และไม่พิสูจน์ว่าเป็นโปรเจกต์ใด

#### ปิดบัญชีแล้วยกเลิก session

1. Transaction เดิมเขียนสถานะพร้อม audit
2. หลัง commit จึง revoke ไม่เกินหนึ่งครั้งต่อคำขอ ไม่ revoke เมื่อเปิดบัญชี สถานะเดิม commit ล้ม หรือไม่รู้ผล commit
3. เขียน audit `REVOKE_SESSIONS` หรือ `REVOKE_SESSIONS_FAILED` ลองได้สองครั้งด้วย id เดิม

| `revoke.outcome` | ความหมาย | PUT | Retry |
|---|---|---|---|
| `revoked` | สำเร็จ | 200 | 200 |
| `auth-user-not-found` | ไม่มีบัญชี Auth | 200 | 200 |
| `failed` | Firebase ปฏิเสธ | 200 + warning | 503 `SESSION_REVOKE_FAILED` |
| `unknown` | หมดเวลาหรือ network error อาจสำเร็จไปแล้ว | 200 + warning | 503 `SESSION_REVOKE_FAILED` |
| `not-attempted` | เวลาไม่พอ หรือบัญชีถูกเปิดกลับแล้ว (`reason`) | 200 + warning | — |

`warnings` มี `SESSION_REVOKE_FAILED` และ `AUDIT_WRITE_FAILED` พร้อมกันได้ เมื่อ commit สำเร็จและแอปยังควบคุม response อยู่ ความล้มเหลวของ revoke หรือ audit ไม่ทำให้ PUT เป็น 500

**Commit ที่คำตอบหาย:** Firestore SDK รัน callback ซ้ำหลัง error ที่ commit อาจสำเร็จไปแล้ว รอบใหม่จะเห็นว่าบัญชีปิดอยู่และข้าม revoke โดยไม่เตือน หรือตอบ 403 ถ้า admin ปิดตัวเอง

- คำขอหนึ่งใช้ audit id เดียว รอบใหม่อ่านเอกสารนั้นก่อน ถ้าผู้ทำ เป้าหมาย action และสถานะตรงกัน จึงถือเป็น commit ของคำขอนี้
- ยืนยันไม่ได้: 503 `COMMIT_OUTCOME_UNKNOWN` และไม่ revoke

#### หน้า `/admin/users`

- ผลของบัญชี ผลของ session และผลการโหลดรายการแยกกัน โหลดรายการไม่สำเร็จไม่เปลี่ยนผลสองอย่างแรก แต่หน้าแสดงแถบ "ยังยืนยันไม่ได้ว่าตารางเป็นข้อมูลล่าสุด" พร้อมปุ่มโหลดใหม่ ปุ่มนี้อ่านอย่างเดียว ไม่ส่งคำสั่งเดิมซ้ำ
- เมื่อออฟไลน์ Firestore ตอบ `getDocs` จาก cache ด้วยข้อมูลเดิมและไม่มี error หน้าจึงอ่านรายชื่อจาก server โดยตรงอีกครั้งแล้วเทียบกับตาราง ค่าใช้จ่ายคืออ่านรายชื่อเพิ่มหนึ่งรอบต่อการโหลดใหม่ รอไม่เกิน 15 วินาที
- แถบหายได้ทางเดียว คือโหลดใหม่แล้วตรงกับ server รายการที่มาถึงเองภายหลังไม่ทำให้แถบหาย ไม่ว่ามาจาก cache คำขอเก่า หรือส่วนอื่นของหน้า แม้ข้อมูลจะกลับมาตรงกับผลที่ยืนยันไว้ก่อนหน้า
- หน้าห้ามคำขอเก่าเขียนทับตารางไม่ได้ เพราะ `useAdminResource` ใช้ร่วมกันหลายหน้า จึงตรวจพบแทน: ถ้ารายการที่มาช้าต่างจากผลที่ยืนยันแล้ว หรือสถานะหรือรายชื่อบัญชีในตารางไม่ตรงกับผลนั้น แถบจะกลับมาและค้างไว้จนกว่าจะยืนยันใหม่ การแก้ชื่อหรือบทบาทตามปกติไม่ทำให้แถบขึ้น ข้อความใน dialog ที่เปิดอยู่เปลี่ยนตามด้วย
- เปลี่ยนสถานะ ยกเลิก session และโหลดรายการ ทำได้ทีละอย่างต่อหน้าจอ กันที่ทั้งปุ่ม handler และ composable การทำพร้อมกันจากคนละหน้าจอหรือคนละ Admin ยังเป็นความเสี่ยงข้อ 1, 5 และ 6 ด้านล่าง

#### เวลาของคำขอ

Function มี 60 วินาที แอปวางแผนไว้ 50 นับจาก middleware ตัวเลขมาจากการแบ่งงบ ไม่ได้วัดจาก production

| ส่วน | วินาที | ถ้าไม่พอ |
|---|---|---|
| ตรวจ token | 5 | 503 |
| ก่อนเริ่ม transaction | เหลืออย่างน้อย 30 | 503 `REQUEST_DEADLINE_EXCEEDED` ยังไม่เขียน |
| ก่อน revoke ใน Retry | เหลืออย่างน้อย 15 | เหมือนกัน |
| Revoke | 8 | `unknown` หรือ `not-attempted` |
| Audit รวมลองใหม่ | 5 | `AUDIT_WRITE_FAILED` |
| กันไว้ตอบ | 2 | — |

การหมดเวลาคือการเลิกรอ ไม่ใช่การยกเลิกงานของ SDK จึงไม่ตัด transaction ด้วย timer

#### ความเสี่ยงคงเหลือที่เจ้าของรับแล้ว (OD-9)

ระบบไม่รับประกันว่าตัด session ได้ทุกกรณี

| # | กรณี | วิธีแก้ |
|---|---|---|
| 1 | Revoke ที่เรียกหลังผู้ใช้ sign in ใหม่ ตัด session ใหม่ด้วย | Sign in อีกครั้ง |
| 2 | **Revoke ไม่สำเร็จแล้วเปิดบัญชีกลับ: session เดิมใช้ได้อีก** | ยกเลิก session ให้สำเร็จก่อนเปิดกลับ ถ้าเปิดแล้ว ให้ปิดใหม่ ดูว่ายกเลิก session สำเร็จ แล้วจึงเปิด |
| 3 | Function หยุดหลัง commit: ไม่มี warning ค้างไว้ | หา `DEACTIVATE_USER` ที่ไม่มีรายการ `REVOKE_SESSIONS*` ตามมา แล้วใช้ปุ่มในแถว |
| 4 | Sign in ในวินาทีเดียวกับ revoke: session นั้นรอด | Revoke ซ้ำขณะบัญชียังปิด |
| 5 | Retry หลังเปิดบัญชีกลับ: 409 ป้องกันเฉพาะเมื่ออ่านเห็นว่าเปิดแล้ว | เหมือนข้อ 1 |
| 6 | Retry พร้อมกับการเปิดบัญชีกลับ | เหมือนข้อ 1 |
| 7 | บัญชีที่ปิดก่อน release ไม่ถูก revoke ย้อนหลัง | ใช้ปุ่มในแถวก่อนเปิดกลับ |

#### ผลของ findings

ทั้ง 11 ข้อปิดแล้วใน Independent Implementation Review และ Independent Post-Merge Review การปิดนี้ไม่ได้หมายความว่าตรวจบน production แล้ว

| Finding | ระดับ | เรื่อง |
|---|---|---|
| F124 | High | การจำแนก error ของการตรวจตัวตน |
| F125 | High | การลองซ้ำและการชนกันของคำขอ ตาม OD-9 โดยความเสี่ยงคงเหลือยังอยู่ |
| F126 | High | การแยก environment |
| F127 | Medium | Audit ที่ล้มเหลวและข้อมูลอ่อนไหวใน log |
| F128 | Medium | รายการ route ของ D6 |
| F129 | Medium | ขอบเขตของหลักฐานจาก emulator |
| F130 | Medium | Test ของ transaction |
| F131 | Medium | เวลาของคำขอและ commit ที่คำตอบหาย |
| F132 | High | โปรเจกต์ของ Admin app ตอน cold start |
| F133 | Medium | ความถูกต้องของการโหลดรายการและแถบเตือนที่ต้องค้างไว้ |
| F134 | Medium | คำสั่งต่างชนิดที่ซ้อนกันบนหน้า |

#### Tests และขอบเขตของหลักฐาน

หลักฐานแยกตามแหล่ง ผลของแหล่งหนึ่งไม่ใช้แทนอีกแหล่ง

| แหล่ง | Head | ผล |
|---|---|---|
| Claude (Dev) ในเครื่อง | `9a16eb6` | Vitest 89 ไฟล์ 2206 passed, 2 skipped, 0 failed, 0 errors · rules emulator 524 passed · emulator tests 45 passed ใน 5 ไฟล์ |
| Claude (Dev) ทำโค้ดให้ผิดในสำเนาชั่วคราว | `9a16eb6` | จับได้ 65 จาก 65 แบบ (M1–M28 และแบบเพิ่ม) โค้ดที่ไม่แก้ได้ 612 passed, 2 skipped |
| Claude (Dev) หน้า `/admin/users` ใน Chrome headless บน emulator | `9a16eb6` | ถูกต้องทุกกรณีที่ตรวจ บางกรณีใช้คำตอบที่จำลองหรือหน่วงไว้ |
| GitHub CI ก่อน merge ซึ่ง Codex ตรวจจาก log | `9a16eb6` | [checks](https://github.com/nnoikaeo/streamhub/actions/runs/51941060874): 89 ไฟล์ 2204 passed, 4 skipped · [rules](https://github.com/nnoikaeo/streamhub/actions/runs/51941060886): 3 ไฟล์ 524 passed · [Docs](https://github.com/nnoikaeo/streamhub/actions/runs/51941060974) ผ่าน |
| GitHub CI หลัง merge | `9e1eeb4` | [Docs](https://github.com/nnoikaeo/streamhub/actions/runs/51955119168) ผ่าน |
| Codex ทำโค้ดให้ผิดอย่างอิสระ | `f254d4d` | โค้ดที่ไม่แก้ 101 passed · M13 ล้ม 37 · M17b ล้ม 12 · M21c ล้ม 1 |
| Codex รัน unit tests ใน sandbox | `f254d4d` | 82 ไฟล์ผ่าน 6 ไฟล์ล้ม · 2051 passed, 81 failed, 9 skipped, 119 errors · **ยังไม่ยืนยันสาเหตุ** |
| Codex รัน tests ในเครื่องซ้ำบน head สุดท้าย | — | **ไม่ได้ทำ** |

- **Skip:** 2 ข้อที่เหมือนกันทุกแหล่งบน head สุดท้ายคือ folder cycle ที่ทราบแล้ว ([firestoreServiceAccess.test.ts](../../tests/composables/firestoreServiceAccess.test.ts)) CI ข้ามเพิ่ม 2 ข้อใน [productionReadiness.test.ts](../../tests/config/productionReadiness.test.ts) เพราะไม่มีไฟล์ `.env`
- **Unit และ rules ไม่ได้รันซ้ำบน merge commit** เพราะ workflow ทั้งสองทำงานเฉพาะ `pull_request` แต่ tree ของ merge ตรงกับ head ที่ CI ตรวจแล้ว
- **A9 ส่วนของ PR-1b:** ปิดแล้วเปิดใน session เดียว, revoke ล้ม, retry หลัง sign in ใหม่ อยู่ใน [sessionRevocation.test.ts](../../tests/server/sessionRevocation.test.ts) และ [sessionRevocation.emulator.test.ts](../../tests/emulator/sessionRevocation.emulator.test.ts) ส่วนฝั่ง client เป็นของ 1c และ embed token ก่อนเปลี่ยน source เป็นของ 2b
- **Emulator ไม่พิสูจน์:** การส่ง `checkRevoked` (SDK ตรวจเสมอเมื่อใช้ emulator จึงใช้ unit test), การตัด refresh token, ลายเซ็น token, IAM และเวลาจริงบน production
- **ข้อจำกัดอื่น:**
  - ก่อน R1 การปิดบัญชีและ revoke session ไม่รับประกันว่าผู้ใช้อ่าน Firestore ตรงไม่ได้ บัญชี Firebase Auth ไม่ได้ถูก disable ผู้ใช้จึงอาจ sign in ใหม่ได้ ความเสี่ยงนี้ไม่ได้จบเมื่อ ID token เดิมหมดอายุ
  - หน้า `/admin/users` ห้ามรายการที่มาช้าเขียนทับตารางไม่ได้ ทำได้เพียงตรวจพบและเตือน เพราะ `useAdminResource` ใช้ร่วมกันหลายหน้า
  - การโหลดใหม่ที่ตรวจกับ server อ่าน Firestore ประมาณ 2N เมื่อ N คือจำนวนบัญชี เดิมประมาณ 1N
  - `requireActiveAdmin` ตอบ 403 เมื่ออ่านโปรไฟล์ผู้เรียกไม่ได้ ตามพฤติกรรมเดิม
  - ณ PR นี้ หน้าแดชบอร์ดยังไม่บอกสาเหตุของ 401 และ 503 (แก้ภายหลังใน [PR-1c](#pr-1c-as-built) [#573](https://github.com/nnoikaeo/streamhub/pull/573) ซึ่ง merge เข้า `develop` แล้ว)
  - ณ PR นี้ F122 ยังอยู่ที่ check-sharing การตรวจ revocation ไม่ได้แก้ข้อนี้ (แก้ภายหลังใน [F122](#f122-as-built) [#571](https://github.com/nnoikaeo/streamhub/pull/571) ซึ่ง merge เข้า `develop` แล้ว)

#### ต้องทำก่อนและหลัง Rel-1

1. F122 (OD-7) และ PR-1c ต้องเข้า `develop` ก่อน **ครบแล้ว:** [F122](#f122-as-built) ใน [#571](https://github.com/nnoikaeo/streamhub/pull/571) และ [PR-1c](#pr-1c-as-built) ใน [#573](https://github.com/nnoikaeo/streamhub/pull/573) ข้อนี้เป็นเงื่อนไขด้าน Development เท่านั้น ข้ออื่นยังต้องทำ และ Rel-1 ยังไม่ได้รับอนุมัติ
2. เจ้าของตรวจสิทธิ์ของ service account ที่ function ใช้ (OD-8) ผลของการขาดแต่ละสิทธิ์ต่างกัน
   - `firebaseauth.users.get`: ถ้าอ่านบัญชี Auth ไม่ได้ การตรวจ revocation อาจล้ม และ route ใน D6 ตอบ 503
   - `firebaseauth.users.update`: ถ้า revoke ไม่สำเร็จหลัง commit แล้ว PUT ยังตอบ 200 พร้อม warning เมื่อแอปยังส่งคำตอบได้ ส่วน Retry อาจตอบ 503
3. ยืนยันโปรเจกต์ของ runtime ถ้า app หรือ credential มี project ID ที่ตรวจได้และไม่ตรงกับที่ตั้งไว้ ระบบปฏิเสธการ initialize แต่ Application Default Credentials ที่ไม่บอก project ID ในตอนนั้นตรวจไม่พบ จึงต้องตรวจเองก่อน release และยืนยันว่า runtime มี `K_SERVICE` หรือ `FUNCTION_TARGET`
4. หลัง deploy ทำ TC 3.2.21

### F122 as built

| ขั้น | สถานะ (27 ธ.ค. 2569) |
|---|---|
| Developer Validation | เสร็จ ในเครื่องด้วยข้อมูลสังเคราะห์และ emulator |
| Independent Implementation Review | ผ่านในรอบแรกที่ head `b485554` พร้อมข้อสังเกตที่ไม่ขวางการ merge |
| Merged into `develop` | ใช่ 27 ธ.ค. 00:15:24 ICT (26 ธ.ค. 17:15:24 UTC) [#571](https://github.com/nnoikaeo/streamhub/pull/571), squash `1155dc8` |
| Independent Post-Merge Review | ผ่าน พร้อมข้อสังเกตที่ไม่ขวาง |
| Released to `main` | ยัง |
| Deployed to Production | ไม่พบ deployment จากการ merge นี้ |
| Production Verified | ยัง |

การ merge นี้ทำให้เงื่อนไขด้าน implementation ของ OD-7 ครบ เจ้าของยืนยันแล้วว่า finding F122 ปิดที่ระดับ Development (CLOSED AT DEVELOPMENT LEVEL)

#### หลักฐาน merge ของ F122

| รายการ | ค่า |
|---|---|
| Base ที่อนุมัติ | `5e5884a107ef034e3554acb1b52bff249bf6e228` |
| Head ที่อนุมัติ | `b485554f79d556926e2077368f482cc2de57e391` |
| Tree ที่อนุมัติ | `2ddd061a982fb62ff535098157d156dddcbc9e55` |
| Merge commit | `1155dc8a2677090810cbb8c04826857006b34096` |
| Parent ของ merge commit | `5e5884a107ef034e3554acb1b52bff249bf6e228` ตัวเดียว ตรงกับ base ที่อนุมัติ |
| Tree ของ merge commit | `2ddd061a982fb62ff535098157d156dddcbc9e55` ตรงกับ tree ที่อนุมัติ |
| ขนาด | 7 ไฟล์ +485 −19 |

ใช้ squash merge head ที่อนุมัติจึงไม่ได้เป็น ancestor ของ `develop` เหมือน PR-1b การ merge เข้า `develop` ไม่เรียก workflow deploy บันทึกนี้มาจาก Git และ GitHub ไม่ได้ตรวจ production

#### พฤติกรรมของ F122

F122 คือสองจุดที่ตรวจสถานะบัญชีด้วย `!user.isActive` จึงนับค่าผิดชนิดที่เป็น truthy ว่าเปิดใช้งาน ตอนนี้ทั้งสองจุดรับเฉพาะ boolean `true` เหมือน route ของ embed

| จุดที่แก้ | ใช้เมื่อ |
|---|---|
| [check-sharing.post.ts](../../server/api/sheet/check-sharing.post.ts) | `POST /api/sheet/check-sharing` ทั้งโหมด Firestore และ JSON |
| `validateCompanyAccess` ใน [companyAccess.ts](../../server/utils/companyAccess.ts) | check-sharing ในโหมด JSON และ mock routes 4 เส้นทาง ตรวจก่อนทางผ่านของ Admin |

ผลของการตรวจสถานะบัญชี (ขั้นอื่น เช่น บทบาท ตรวจต่อจากนี้):

| `isActive` ที่เก็บไว้ | เดิม | ตอนนี้ |
|---|---|---|
| `true` | ผ่าน | ผ่าน |
| `false`, ไม่มี field, `null`, `0` | 403 | 403 |
| `"true"`, `"false"`, `1`, `{}`, `[]` | **ผ่าน** | 403 |

คำตอบของ check-sharing ที่เปลี่ยนไป เมื่อ `isActive` เป็นค่าผิดชนิดที่เป็น truthy:

| บทบาท | URL | เดิม | ตอนนี้ |
|---|---|---|---|
| Admin, Moderator | ถูกต้อง | เรียก Google แล้วตอบผล | 403 เรื่องสถานะบัญชี ไม่เรียก Google |
| Admin, Moderator | ไม่ใช่ชีต | 400 | 403 เรื่องสถานะบัญชี ก่อนตรวจ URL |
| User | ใดก็ได้ | 403 เรื่องบทบาท | 403 เรื่องสถานะบัญชี |

- **ผลที่ mock routes:** ใช้เฉพาะตอนพัฒนา ทุกบทบาทที่มีค่าผิดชนิดได้ 403
- **ไม่เปลี่ยน:** ลำดับการตรวจ, โครงสร้างของคำตอบ, ข้อความ error ที่กำหนดไว้ในโค้ด, การตรวจบทบาทและบริษัท, uid จาก token ที่มาก่อน `?uid=`, การสร้าง URL ที่ใช้ตรวจ และการตรวจ revocation ของ PR-1b
- **Tests:** [sheetCheckSharing.test.ts](../../tests/server/sheetCheckSharing.test.ts) และ [companyAccess.test.ts](../../tests/server/companyAccess.test.ts) ใช้ handler, ฟังก์ชันตรวจ และ JSON store ตัวจริงกับข้อมูลจำลอง `fetch` เป็น stub เสมอ

#### หลักฐานการทดสอบ F122

| แหล่ง | Commit | ผล |
|---|---|---|
| Claude (Dev) ในเครื่อง | `b485554` | Vitest 90 ไฟล์ 2475 passed, 2 skipped · ESLint และ docs checks 0 |
| Claude (Dev) ในเครื่อง | `4569ec2` | typecheck ทั้ง 3 ชุด 0 · rules emulator 524 passed · emulator tests 45 passed ใน 5 ไฟล์ |
| Claude (Dev) ทำโค้ดให้ผิดในสำเนาชั่วคราว | `4569ec2` | จับได้ 18 จาก 18 แบบ รอด 0 โค้ดที่ไม่แก้ได้ 281 จาก 281 ทั้งก่อนและหลัง |
| GitHub CI ก่อน merge | `b485554` | [checks](https://github.com/nnoikaeo/streamhub/actions/runs/51979043998): 90 ไฟล์ 2473 passed, 4 skipped · [rules](https://github.com/nnoikaeo/streamhub/actions/runs/51979043965): 524 passed · [Docs](https://github.com/nnoikaeo/streamhub/actions/runs/51979043985) ผ่าน |
| GitHub CI หลัง merge | `1155dc8` | [Docs](https://github.com/nnoikaeo/streamhub/actions/runs/51981075028) ผ่าน |
| Codex ก่อน merge | `b485554` | ตรวจ source, diff, PR, log ของ CI และหลักฐาน mutation ผลคือ PASS WITH NON-BLOCKING OBSERVATIONS |
| Codex หลัง merge | `1155dc8` | ตรวจ merge commit, parent, tree และ Actions ผลคือ PASS WITH NON-BLOCKING OBSERVATIONS |
| Codex รัน tests ในเครื่องหรือ mutation ซ้ำ | — | **ไม่มีบันทึกว่าได้ทำ** |

- `b485554` ต่างจาก `4569ec2` เฉพาะเอกสาร source และ tests เหมือนกัน
- **แบบ M14:** รอบแรก script ระบุว่าผลใช้ไม่ได้ เพราะไม่รู้จักข้อความของ `.rejects` ใน Vitest แก้ script แล้วรันใหม่ทั้ง 18 แบบโดยไม่แก้ source หรือ tests Codex ยอมรับว่าเป็นการจับได้จริง
- **Unit และ rules ไม่ได้รันซ้ำบน merge commit** แต่ tree ตรงกับ head ที่ CI ตรวจแล้ว
- **ข้อจำกัดของหลักฐาน:** tests เรียก handler โดยตรง ไม่ได้ผ่าน HTTP server ของ Nitro และไม่ได้ตรวจ Google Sheet จริง
- **ข้อจำกัดที่ยังมี:**
  - บัญชีที่เก็บค่าผิดชนิดไว้จริงจะใช้ check-sharing ไม่ได้จนกว่า Admin ตั้งสถานะใหม่ ยังไม่ได้ตรวจว่ามีบัญชีแบบนี้บน production หรือไม่
  - อ่านโปรไฟล์จาก Firestore ไม่ได้ handler จะโยน error ตามเดิม ไม่ได้ตอบ 503 เหมือน route ของ embed
  - **การบันทึกชีตในฟอร์มไม่เปลี่ยน:** เมื่อ check-sharing ตอบ 403 [SheetUrlInput.vue](../../app/components/features/SheetUrlInput.vue) ตั้งผลการตรวจเป็น `error` แต่ [sheetSharingGuard.ts](../../app/utils/sheetSharingGuard.ts) หยุดการบันทึกเฉพาะ `not-shared` และ `checking` จึงยังบันทึกได้ถ้าเงื่อนไขอื่นอนุญาต F122 ตรวจสถานะบัญชีก่อนเรียก Google เท่านั้น ไม่ได้แก้นโยบายการแชร์, หน้าฟอร์ม หรือตัวกันการบันทึก

#### เวลาจริงของ F122

| เหตุการณ์ (ICT) | เวลา | นับจากสร้าง branch |
|---|---|---|
| สร้าง branch | 26 ธ.ค. 23:53:16 | — |
| เปิด Draft PR | 26 ธ.ค. 23:58:51 | 5 นาที 35 วินาที |
| CI เริ่ม | 26 ธ.ค. 23:58:54 | 5 นาที 38 วินาที |
| PR Checks เสร็จ | 27 ธ.ค. 00:01:32 | 8 นาที 16 วินาที |
| Developer ตรวจงานเสร็จ | 27 ธ.ค. 00:02:00 | 8 นาที 44 วินาที |
| Ready for Review | 27 ธ.ค. 00:14:47 | 21 นาที 31 วินาที |
| Merge | 27 ธ.ค. 00:15:24 | 22 นาที 8 วินาที |
| Docs หลัง merge เสร็จ | 27 ธ.ค. 00:15:40 | 22 นาที 24 วินาที |
| Developer ตรวจหลัง merge เสร็จ | 27 ธ.ค. 00:15:44 | 22 นาที 28 วินาที |

เวลามาจาก reflog และ GitHub ยกเว้นสองแถวที่ Developer ตรวจงานเสร็จ ซึ่งมาจากรายงานของ Developer รอบแก้หลัง Implementation Review คือ 0 รอบ scope ก่อนสร้าง branch ไม่ได้จับเวลา

### PR-1c as built

| ขั้น | สถานะ (27 ธ.ค. 2569) |
|---|---|
| Developer Validation | เสร็จ ในเครื่องด้วยข้อมูลสังเคราะห์และ emulator |
| Final Independent Development Verification | ผ่านที่ head `a8f34a5` พร้อมข้อสังเกตที่ไม่ขวาง หลังแก้สามรอบก่อนเปิด PR |
| Independent Pre-Merge Review | ผ่าน พร้อมข้อสังเกตที่ไม่ขวาง |
| Merged into `develop` | ใช่ 11:08:08 ICT (04:08:08 UTC) [#573](https://github.com/nnoikaeo/streamhub/pull/573), squash `e86e012` |
| Independent Post-Merge Review | ผ่าน พร้อมข้อสังเกตที่ไม่ขวาง |
| Released to `main` | ยัง |
| Deployed to Production | ไม่พบ deployment จากการ merge นี้ |
| Production Verified | ยัง |

#### หลักฐาน merge ของ PR-1c

| รายการ | ค่า |
|---|---|
| Base ที่อนุมัติ | `8281ed642fd39c1253a95842e470024de9439f1b` |
| Head ที่อนุมัติ | `a8f34a5dd74148b5415df96f5279f9a37d9d8298` |
| Tree ที่อนุมัติ | `75329be56bfa555c66611523f1263e5fa90ecc5b` |
| Merge commit | `e86e0129b49b8b96f8dc84d6fe1b53941522c089` |
| Parent ของ merge commit | `8281ed642fd39c1253a95842e470024de9439f1b` ตัวเดียว ตรงกับ base ที่อนุมัติ |
| Tree ของ merge commit | `75329be56bfa555c66611523f1263e5fa90ecc5b` ตรงกับ tree ที่อนุมัติ และกับ tree ที่ CI ตรวจก่อน merge |
| ขนาด | 13 commits รวมเป็นหนึ่ง, 29 ไฟล์ +4731 −531 |

ใช้ squash merge head ที่อนุมัติจึงไม่ได้เป็น ancestor ของ `develop` เหมือน PR-1b การ merge เข้า `develop` ไม่เรียก workflow deploy บันทึกนี้มาจาก Git และ GitHub ไม่ได้ตรวจ production

#### ผลของ findings ใน PR-1c

F135–F139 พบในการตรวจอิสระระหว่างพัฒนา ปิดที่ระดับ Development ทั้งหมด (CLOSED AT DEVELOPMENT LEVEL) การปิดนี้ไม่ได้หมายความว่าตรวจบน production แล้ว สาเหตุและการแก้อยู่ในหัวข้อของแต่ละรอบด้านล่าง

| Finding | ระดับ | เรื่อง | ผ่านการตรวจอิสระหลัง |
|---|---|---|---|
| F135 | High | สิทธิ์และหน้าเดิมค้างเมื่อมี session ใหม่ของบัญชีเดิม | F135-A: Fix Round 2 · F135-B: รอบสุดท้าย |
| F136 | Medium | code ที่ไม่ได้มากับ 401 | Fix Round 1 |
| F137 | Medium | คำตอบเก่าทำให้ sign out | Fix Round 1 พร้อมข้อสังเกตเรื่องเวลารอรวมที่ไม่ขวาง |
| F138 | Medium | ปุ่ม "ลองอีกครั้ง" ใช้ context เดิม | Fix Round 1 |
| F139 | Medium | ผลตรวจคำเชิญเก่ากระทบ session หรือลิงก์ใหม่ | Fix Round 2 |

#### ขอบเขตของ PR-1c

ฝั่ง client เท่านั้น ไม่แตะ `server/**`, `firestore.rules`, schema, dependency หรือ CI ไม่เปลี่ยน `checkAccess` และไม่เปลี่ยนนโยบาย login ของ F122: หน้า login ปฏิเสธเฉพาะ `isActive === false` ส่วน server รับเฉพาะ `true`

| ไฟล์ | หน้าที่ |
|---|---|
| [authSession.ts](../../app/utils/authSession.ts) | กติกาของ session ทั้งหมด ไม่ผูกกับ Vue, Nuxt หรือ Firebase |
| [authFailure.ts](../../app/utils/authFailure.ts) | ความหมายของคำตอบที่ล้ม, คำขอ embed และ audit ของการเปิดหน้าหนึ่งครั้ง |
| [useAuth.ts](../../app/composables/useAuth.ts) | ต่อกติกากับ Firebase, store และ route มี listener เดียวต่อ tab |
| [returnTo.ts](../../app/utils/returnTo.ts) | ตรวจ path และ query ที่พากลับหลัง login |
| [firebase.ts](../../app/plugins/firebase.ts) | ตั้ง localStorage ตอนสร้าง Auth เพื่อให้ tab อื่นรับรู้ |

#### กติกาของ session

- **ผลลัพธ์เป็นของ session ที่ถาม** session คือ uid, `auth_time` และ `generation` ที่เอกสารนับเอง ผลที่กลับมาให้ session อื่นถูกทิ้ง ไม่แก้ store ไม่ navigate ไม่เขียน audit และไม่ sign out
- **ปิดแอปกับ sign out เป็นคนละเรื่อง** ถ้ายังไม่รู้ผล (503, เครือข่ายล่ม, อ่าน profile ไม่ได้) แอปปิด แต่เก็บ Firebase session ไว้ให้ลองใหม่
- **sign out ที่ยังไม่ยืนยันเป็นสถานะของตัวเอง** SDK ลืมผู้ใช้ก่อนลบ session ที่เก็บไว้ `currentUser === null` จึงไม่พิสูจน์อะไร หลังครบ 3 วินาทีหรือถูกปฏิเสธ หน้าแสดง `end-failed` พร้อมปุ่มลองใหม่ คำสั่งเดิมไม่ถูกยกเลิก และไม่มีสองคำสั่งพร้อมกัน
- **refresh token เป็นเพียงสัญญาณประกอบ** ค่าที่เปลี่ยนไม่ถือว่าเป็นการ sign in ใหม่ แต่ทำให้คำตอบที่ถามไว้ก่อนหน้าไม่แน่ชัดพอที่จะ sign out ไม่เก็บ token ใน storage, Pinia, URL, audit หรือ log
- **session ใหม่เริ่มจากศูนย์** แม้เป็นบัญชีเดิม ถ้ามีหน้าของแอปเปิดอยู่ ระบบล้าง user และสิทธิ์ ซ่อนทั้งหน้าทันที แล้วโหลดเอกสารใหม่ที่ URL เดิม เนื้อหา ปุ่ม iframe และรายการที่โหลดด้วยสิทธิ์เดิมจึงหายไปพร้อมกัน เอกสารใหม่อ่าน profile เอง ถ้าอ่านไม่ได้จะไป `/login` พร้อมปุ่ม "ลองตรวจสอบอีกครั้ง" และ `returnTo` โดยเก็บ Firebase session ไว้ ถ้าอยู่ที่ `/login` อยู่แล้วไม่โหลดใหม่ แต่เข้าแอปด้วยการโหลดเอกสาร ส่วน token refresh ของ session เดิมไม่ล้างอะไร
- **sign out อัตโนมัติต้องยืนยัน session ก่อน** ครอบคลุม profile ที่ไม่มีหรือถูกปิด, คำเชิญที่ถูกปฏิเสธ, การกู้ผลของ accept, สาม code ในตาราง และการลอง sign out ซ้ำ ถ้า refresh token เปลี่ยนระหว่างทาง ระบบอ่าน profile ใหม่ก่อน รวมไม่เกินสามครั้ง ยังไม่แน่ชัดก็เป็น `unavailable` การอ่าน profile จำกัดครั้งละ 15 วินาที เวลารวมจึงอาจถึง 45 วินาที บวกเวลาอ่าน token ซึ่งแอปไม่ได้จำกัด ส่วน logout ที่ผู้ใช้สั่งเองไม่ผ่านเงื่อนไขนี้

ผลของ refresh token ที่เปลี่ยนระหว่างคำขอ API ขึ้นกับว่าเปลี่ยนเมื่อใด

| เปลี่ยนเมื่อใด | ผล |
|---|---|
| ก่อนตัดสินใจ retry คือระหว่างที่คำขอแรกยังไม่ตอบ | ไม่ retry เองแม้ได้ `TOKEN_EXPIRED` และไม่ sign out แม้ได้ `TOKEN_REVOKED` หน้าแสดงข้อความพร้อมปุ่ม "ลองอีกครั้ง" |
| จาก refresh ที่ระบบสั่งเอง หลังตัดสินใจ retry แล้ว | ส่งคำขอครั้งที่สองตามปกติ ถ้า uid และ `auth_time` ยังตรง และใช้คำตอบที่สำเร็จได้ ถ้าครั้งนี้ได้ `TOKEN_REVOKED` จะยังไม่ sign out จนผู้ใช้กดลองอีกครั้ง |

สถานะที่มี: `initializing`, `signed-out`, `loading`, `active`, `pending-invite`, `unavailable`, `ending`, `end-failed` มีเพียง `active` ที่ตั้ง `user`

code ทุกตัวในตารางมีผลเมื่อมาพร้อม HTTP 401 เท่านั้น code เดียวกันที่มากับ status อื่นนับตาม status นั้น

| คำตอบ | ผลกับ session | ลองใหม่ |
|---|---|---|
| `TOKEN_REVOKED`, `AUTH_USER_DISABLED`, `AUTH_USER_NOT_FOUND` ของ session ปัจจุบัน | จบ session แล้วไป `/login?reason=…` | — |
| `TOKEN_EXPIRED` | คงไว้ | คำขอ embed ลองเองหนึ่งครั้งหลัง refresh ส่วน accept ไม่ลองเอง |
| `TOKEN_INVALID` | คงไว้ | เมื่อผู้ใช้กด โดยขอ token ใหม่ |
| 401 ที่ไม่มี code, 403, 404, 408, 5xx, เครือข่ายล่ม | คงไว้ | เมื่อผู้ใช้กด |

`reason` ใน URL รับเฉพาะ `session`, `revoked`, `disabled` และ `account-changed` ข้อความมาจากโค้ดเท่านั้น

#### คำเชิญ

- ผู้ที่ยังไม่มี profile เป็น `pending-invite` เข้าแอปไม่ได้ ออกจากหน้าโดยยังไม่ accept หรืออีเมลไม่ตรง ระบบ sign out ให้ ส่วนผู้ที่มี profile คง session ไว้เสมอ
- accept ส่งครั้งเดียว ถ้าคำตอบหาย ระบบอ่าน profile หนึ่งครั้งแทนการส่งซ้ำ `Already processed` และ `Profile exists` ไม่ถูกบอกว่า "รับคำเชิญสำเร็จ"
- ออกจากหน้าระหว่าง accept: คำตอบยังมีผลกับ session ที่ส่ง แต่ไม่มีผลกับบัญชีที่ login เข้ามาแทน
- ผลตรวจคำเชิญเป็นของลิงก์และ session ที่ถาม ถ้ามีคนอื่นลงชื่อเข้าระหว่างรอ ระบบตรวจใหม่ให้คนนั้นแทนการ sign out ด้วยผลเดิม
- ลิงก์ที่ใช้ได้ไม่ต้องตรวจใหม่เมื่อมีคนอื่นลงชื่อเข้าระหว่างรอ เพราะการตรวจไม่ได้ส่งตัวตน และคำตอบเป็นเรื่องของลิงก์ หน้าเทียบอีเมลในคำเชิญกับผู้ที่อยู่ในขณะนั้น ถ้าไม่ตรงจึง sign out ผู้นั้นตาม D1
- เปิดลิงก์คำเชิญอื่นใน tab เดิมเริ่มใหม่ทั้งหมด การเปิดลิงก์เดิมซ้ำนับเป็นการเปิดครั้งใหม่ ก่อนเรียก sign out ระบบถามอีกครั้งว่าลิงก์ที่ให้ผลนั้นยังเปิดอยู่หรือไม่ ถ้าไม่ session ยังรอรับลิงก์ใหม่ต่อ
- ผลที่เป็นเรื่องของบัญชีมีผลเสมอไม่ว่าลิงก์ใดเปิดอยู่ ได้แก่ accept ที่สำเร็จแล้ว, บัญชีถูกปิด และ session ถูกยกเลิก
- ลิงก์ที่ไม่มี code จบ session ของผู้ที่ยังไม่มี profile

#### Audit ของหน้าแดชบอร์ด

`view` บันทึกเมื่อ server ออก proxy URL ให้ session ที่เปิดหน้านั้น หมายความว่า server อนุญาต ไม่ได้พิสูจน์ว่ารายงานแสดงสำเร็จ `denied` บันทึกเมื่อได้ 403 หรือเมื่อ client ปฏิเสธก่อนแล้ว แต่ละ action บันทึกหนึ่งครั้งต่อการเปิดหน้า ส่วน 401, 404 และ 5xx ไม่บันทึก

หน้าแดชบอร์ดแยกสี่อย่างที่มีอายุต่างกัน

| สิ่งที่เก็บ | อายุ |
|---|---|
| visit | ตั้งแต่เปิดหน้าจนออก หรือจนมีการ sign in ใหม่ |
| รายการ audit ที่ส่งแล้ว | เท่ากับ visit การกดลองใหม่และ token refresh ไม่เริ่มนับใหม่ |
| คำขอ embed | การกดหนึ่งครั้ง คำตอบของครั้งก่อนที่มาช้าถูกทิ้ง |
| context ที่ใช้ตรวจคำขอ | ตั้งใหม่ทุกครั้งที่กด ถ้า refresh token เปลี่ยนแต่ยังเป็น session เดิม |

#### มติเจ้าของสำหรับ PR-1c

| มติ | ผล |
|---|---|
| D1 | หน้าคำเชิญ sign out อัตโนมัติเฉพาะผู้ที่ไม่มี profile |
| D2 | อ่าน profile ไม่ได้: ปิดแอป เก็บ Firebase session ให้ลองใหม่ |
| D3 | sign out อัตโนมัติเฉพาะสาม code ในตารางข้างบน |
| D4 | ข้อความของ 401 และ 503 จำกัดที่หน้าแดชบอร์ด, login และคำเชิญ |
| D5 | การยุติ session โหลดเอกสารใหม่หลังยืนยันว่า sign out สำเร็จเท่านั้น ถ้าไม่สำเร็จใช้ lock ในหน่วยความจำ ไม่โหลดใหม่ และไม่เก็บ marker ([ขยายความ](#ขยายความ-d5-และ-d6)) |
| D6 | logout และการมี session ใหม่แทนที่มีผลข้าม tab ([ขยายความ](#ขยายความ-d5-และ-d6)) |
| D7 | ความหมายของ `view` และ `denied` ตามหัวข้อ audit |
| D8 | เอกสารและ CLAUDE.md อยู่ใน PR เดียวกัน |
| D9 | auto-accept ล้มชั่วคราว: เก็บ session |
| D10 | profile หลัง accept มาจากคำตอบของ accept (BUG-044) |
| D11 | ไม่ส่ง accept ซ้ำอัตโนมัติ |

#### ขยายความ D5 และ D6

เจ้าของอนุมัติ 27 ธ.ค. 2569 D5 ใช้กับการยุติ session ส่วน D6 ใช้กับ session ใหม่ที่มาแทน

| มติ | เหตุการณ์ | หน้าของแอปที่เปิดอยู่ | sign out |
|---|---|---|---|
| D5 | ผู้ใช้สั่ง logout | โหลดเอกสารใหม่หลัง sign out สำเร็จ | ใช่ |
| D5 | ระบบยุติ session | โหลดเอกสารใหม่หลังยืนยันการยุติ | ใช่ |
| D5 | sign out ไม่สำเร็จ | ไม่โหลดใหม่ ใช้ lock ในหน่วยความจำ | ยังไม่ยืนยัน |
| D6 | บัญชีอื่นลงชื่อเข้า | ปิดทันทีแล้วโหลดเอกสารใหม่ที่ `/login` | ไม่ |
| D6 | บัญชีเดิม และยืนยันแล้วว่าเป็น session ใหม่ | ปิดทันทีแล้วโหลด URL เดิม | ไม่ |
| — | token refresh ปกติ หรือมีเพียง refresh token ที่เปลี่ยน | ไม่เปลี่ยน | ไม่ |

#### ต่างจาก §4.9

| §4.9 เดิม | ที่ทำจริง |
|---|---|
| check หรือ accept ล้ม แล้ว `signOut()` | sign out เฉพาะเมื่อได้คำตอบชัดเจนว่าไม่มีสิทธิ์ (D9) |
| accept สำเร็จ แล้วโหลด profile ใหม่ | ใช้คำตอบของ accept (D10) |
| ออกจากหน้าคำเชิญหรืออีเมลไม่ตรง แล้ว sign out ทุกคน | เฉพาะผู้ที่ไม่มี profile (D1) |
| ตั้ง user ชั่วคราวบนหน้าคำเชิญ | ใช้ `pendingIdentity` แยกจาก `user` |
| flag `authFlow` | ใช้ session context และ `generation` |

#### การรับรู้ข้าม tab

SDK ฟังการเปลี่ยนแปลงจาก tab อื่นที่ storage ตัวแรกตอนสร้าง Auth เท่านั้น และ `setPersistence()` ย้าย session โดยไม่ย้าย listener plugin เดิมเรียก `getAuth()` แล้วตามด้วย `setPersistence()` tab อื่นจึงไม่เคยรู้ว่ามีการ logout หรือเปลี่ยนบัญชี ตอนนี้ใช้ `initializeAuth()` โดยให้ localStorage เป็นตัวแรก session เดิมอยู่ที่เดิม ผู้ใช้ไม่ต้อง login ใหม่ [authPersistence.test.ts](../../tests/config/authPersistence.test.ts) ป้องกันไม่ให้ย้อนกลับ

#### ข้อจำกัดของ PR-1c

- **RR-1:** ระหว่างการตรวจบัญชีครั้งสุดท้ายกับการทำงานของ `signOut()` อีก tab ยัง sign in แทรกได้
- **RR-2:** ถ้าลบ session ใน storage ไม่สำเร็จ การเปิดหน้าใหม่ทำให้บัญชีที่ยังเปิดใช้งานกลับเข้ามาได้ หน้าจึงไม่บอกว่าออกจากระบบสำเร็จ และไม่แนะนำให้ปิดเบราว์เซอร์แทน
- sign in บัญชีเดิมจากอีก tab ภายในวินาทีเดียวกันแยกจาก token refresh ไม่ได้ เพราะ `auth_time` เท่ากัน และบน emulator refresh token เป็นค่าเดียวต่อบัญชี
- ถ้าบัญชีถูกปิดที่ Firebase Auth แล้วผู้ใช้ reload SDK จะ sign out เองก่อนที่แอปทำงาน หน้า login จึงไม่มีเหตุผลแสดง
- ช่วงเปลี่ยนเวอร์ชัน tab ที่โหลดเวอร์ชันเดิมจะย้าย session ใน localStorage ชั่วขณะ tab เวอร์ชันใหม่อาจเห็นว่าถูก sign out
- ตราบใดที่ยังอ่าน token ไม่สำเร็จเลยหลัง Firebase แจ้งเหตุการณ์ของบัญชีเดิม ระบบแยก session ใหม่จาก token refresh ไม่ได้ จึงไม่ sign out และไม่ปิดหน้า ถ้าเป็น session ใหม่จริง user และสิทธิ์เดิมยังแสดงอยู่จนกว่าจะอ่าน token ได้ ไม่ว่าจากเหตุการณ์ถัดไปหรือคำขอ API ถัดไป ระหว่างนั้น server ยังตรวจสิทธิ์เองทุกคำขอ
- ถ้าไม่รู้ `auth_time` ตั้งแต่แรก ค่าแรกที่อ่านได้ ไม่ว่าจากเหตุการณ์หรือคำขอ API ถือเป็นของ session นั้น ถ้ามี session ใหม่แทรกก่อนการอ่านครั้งแรก ระบบแยกไม่ได้ แต่ค่าที่ต่างไปหลังจากนั้นถือเป็น session ใหม่
- **RR-4:** เมื่อ session ใหม่มาแทนจาก tab อื่น รวมถึงบัญชีเดิมที่ sign in อีกครั้ง หน้าแอปที่เปิดอยู่จะโหลดใหม่ ข้อมูลในฟอร์มที่ยังไม่บันทึกหายไป เจ้าของรับความเสี่ยงนี้สำหรับ Development เท่านั้น ไม่ใช่การอนุมัติ release
- iframe ของรายงานหายไปพร้อมหน้า แต่ session ที่ Google และ token ของ embed ที่ออกแล้วไม่ได้ถูกยกเลิก (B4)
- การกลับจาก bfcache จริงยังไม่ได้พิสูจน์ ดู [T41](#t41-และ-bfcache)
- ข้อความของ 401 และ 503 บนหน้าอื่นยังเหมือนเดิม (D4)

#### การทดสอบ PR-1c

- Unit: [authSession.test.ts](../../tests/utils/authSession.test.ts), [authFailure.test.ts](../../tests/utils/authFailure.test.ts), [returnTo.test.ts](../../tests/utils/returnTo.test.ts), [useAuth.test.ts](../../tests/composables/useAuth.test.ts)
- SDK จริงบน Auth Emulator: [authClient.emulator.test.ts](../../tests/emulator/authClient.emulator.test.ts)
- Chrome จริงบน emulator รวมสอง tab ใช้สคริปต์ชั่วคราวที่ไม่ได้อยู่ใน repo
- คำเชิญ: [inviteAccept.test.ts](../../tests/utils/inviteAccept.test.ts)
- ผล emulator ไม่ใช่หลักฐานของ production หลัง release ทำ TC 1.1.7, 1.1.8, 1.2.7 และ 2.3.17

| แหล่ง | Commit | ผล |
|---|---|---|
| Claude (Dev) ในเครื่อง | `a8f34a5` | Vitest 94 ไฟล์ 2929 passed, 2 skipped · rules emulator 524 passed · emulator tests 51 passed ใน 6 ไฟล์ · ESLint, typecheck ทั้ง 4 ชุด, docs checks และ build ผ่าน |
| Claude (Dev) ใน Chrome headless บน dev server และ emulator | `a8f34a5` | 41 จาก 41 scenarios |
| Claude (Dev) ทำโค้ดให้ผิดในสำเนาชั่วคราว ตรวจด้วย unit tests | `a8f34a5` | จับได้ 123 จาก 123 แบบ โค้ดที่ไม่แก้ได้ 478 จาก 478 ทั้งก่อนและหลัง |
| Claude (Dev) ทำโค้ดให้ผิดในสำเนาชั่วคราว ตรวจด้วย Chrome | `a8f34a5` | จับได้ 17 จาก 18 แบบ อีกแบบคือ M30a ซึ่งยอมรับแล้วว่าให้พฤติกรรมเท่ากัน |
| GitHub CI ก่อน merge | `a8f34a5` | [checks](https://github.com/nnoikaeo/streamhub/actions/runs/52011422051): 94 ไฟล์ 2927 passed, 4 skipped · [rules](https://github.com/nnoikaeo/streamhub/actions/runs/52011421982): 524 passed · [Docs](https://github.com/nnoikaeo/streamhub/actions/runs/52011422049) ผ่าน |
| GitHub CI หลัง merge | `e86e012` | [Docs](https://github.com/nnoikaeo/streamhub/actions/runs/52054746494) ผ่าน |
| Codex ก่อน push, ก่อน merge และหลัง merge | `a8f34a5`, `e86e012` | PASS WITH NON-BLOCKING OBSERVATIONS ทั้งสามครั้ง |

- **Skip:** 2 ข้อที่เหมือนกันคือ folder cycle ที่ทราบแล้ว CI ข้ามเพิ่ม 2 ข้อใน [productionReadiness.test.ts](../../tests/config/productionReadiness.test.ts) เพราะไม่มีไฟล์ `.env`
- **Unit และ rules ไม่ได้รันซ้ำบน merge commit** แต่ tree ตรงกับที่ CI ตรวจแล้ว
- **T09 (reload ระหว่าง accept):** ผ่านในชุดเต็มที่เริ่มจากข้อมูลใหม่ แต่ไม่ผ่านในรอบอุ่นเครื่องหลังชุดเต็มซึ่งไม่ได้สร้างข้อมูลใหม่ คาดว่าเพราะบัญชีทดสอบรับคำเชิญไปแล้ว ไม่ได้ตรวจสาเหตุต่อ เป็นข้อสังเกตเรื่องการแยกข้อมูลของสคริปต์
- ยังไม่ได้ทดสอบ Safari

#### T41 และ bfcache

| ระดับ | สถานะ |
|---|---|
| Unit จำลอง `pageshow` ที่ `persisted` เป็นจริง | ผ่าน |
| Chrome กด Back หลัง logout บน emulator | ผ่าน ไม่เห็นข้อมูลของ session เดิม |
| เบราว์เซอร์คืนหน้าจาก bfcache จริง | ยังไม่ได้พิสูจน์ Chrome ไม่ใช้ bfcache บน dev server และแจ้งเหตุผล `MainResourceHasCacheControlNoStore`, `WebSocketUsedWithCCNS` และ `BrowsingInstanceNotSwapped` |

#### Fix Round 1 ของ PR-1c

แก้เมื่อ 27 ธ.ค. 2569 ผลตรวจอยู่ใน[รอบถัดไป](#fix-round-2-ของ-pr-1c)

| รายการ | ปัญหา | สิ่งที่แก้ |
|---|---|---|
| F135 | sign in ใหม่ด้วยบัญชีเดิมแล้วอ่าน profile ไม่ได้ สิทธิ์เดิมยังค้าง | session ใหม่เริ่มจากศูนย์เสมอ |
| F136 | code เดียวกันที่ไม่ใช่ 401 ทำให้ sign out หรือ retry ได้ | ตรวจ status คู่กับ code |
| F137 | คำตอบที่ถามไว้ก่อน token เปลี่ยน sign out ได้ | ยืนยัน session ก่อน sign out อัตโนมัติทุกทาง |
| F138 | หลัง token เปลี่ยน ปุ่ม "ลองอีกครั้ง" ใช้ context เดิมและไม่จบ session ที่ถูกยกเลิก | แยกอายุของ visit, audit, คำขอ และ context |
| F139 | ผลตรวจคำเชิญเก่ากระทบ session หรือลิงก์ใหม่ | ผูกผลตรวจกับลิงก์และ session ที่ถาม |

#### Fix Round 2 ของ PR-1c

แก้เมื่อ 27 ธ.ค. 2569 ผลตรวจอิสระของรอบนี้: F135-A และ F136–F139 ผ่าน (F137 มีข้อสังเกตเรื่องเวลารอรวม) ส่วน F135-B แก้ต่อและผ่านใน[รอบสุดท้าย](#แก้ไขรอบสุดท้ายของ-pr-1c)

| รายการ | สิ่งที่เหลือจาก Round 1 | สิ่งที่แก้ |
|---|---|---|
| F135-A | ระหว่างอ่าน profile ของ session ใหม่ ส่วนหัวของหน้าและรายงานยังแสดงอยู่ | ซ่อนหน้าทันทีและโหลดเอกสารใหม่ |
| F135-B | session ใหม่ที่พบจากการอ่าน token ถูกทิ้งโดยไม่ล้างสิทธิ์เดิม | รับ session นั้นทันทีที่พบ ส่วนกรณีที่อ่าน token ไม่ได้เป็นข้อจำกัด |
| F139-A | ตรวจแล้วเป็นการเทียบใหม่กับผู้ที่อยู่ในขณะนั้น ไม่ใช่ผลเก่า | ไม่แก้พฤติกรรม เพิ่ม test |
| F139-B | เปลี่ยนลิงก์ระหว่างยืนยัน session แล้วผลของลิงก์เก่ายัง sign out ได้ | ถามเจ้าของผลอีกครั้งก่อน sign out |

#### แก้ไขรอบสุดท้ายของ PR-1c

แก้ F135-B เมื่อ 27 ธ.ค. 2569 และผ่าน Final Independent Development Verification ที่ `a8f34a5` แล้ว F135 จึงปิดที่ระดับ Development

สาเหตุ: เมื่อคำขอ API อ่าน token ได้และพบ `auth_time` ใหม่ ระบบไม่ใช้ผลที่อ่านได้ แต่สั่งอ่าน token อีกครั้ง ถ้าครั้งหลังล้มหรือไม่ตอบ user สิทธิ์ และหน้ารายงานเดิมยังอยู่ ตอนนี้ผลที่อ่านได้มีผลทันทีก่อนรออะไรต่อ

| กรณี | ผล |
|---|---|
| ยังไม่เคยอ่าน token ได้หลังเหตุการณ์ | แยกจาก token refresh ไม่ได้ คงหน้าไว้ เป็นข้อจำกัด |
| ไม่รู้ `auth_time` ตั้งแต่เริ่ม | ค่าแรกที่อ่านได้เป็นของ session นั้น ค่าที่ต่างไปหลังจากนั้นเป็น session ใหม่ เดิมคำขอ API ไม่เก็บค่าแรก จึงไม่เห็นความต่าง |
| อ่านได้และยืนยันว่าต่าง แต่อ่านซ้ำไม่ได้ | ปิดหน้าทันที ไม่ sign out session ใหม่ ไม่เป็นข้อจำกัดแล้ว |
| มี session ที่สามแทรก | ผลอ่านที่มาช้าถูกทิ้ง session ล่าสุดไม่ถูกแทนที่และไม่เริ่มใหม่ |

การทดสอบ mutation M30a (ไม่ล้าง timer หลังรับคำเชิญ) ได้รับการยอมรับว่าให้พฤติกรรมเท่ากัน เพราะการตรวจ `alive` กันไว้อีกชั้น `clearTimeout` ยังอยู่ใน source

เจ้าของอนุมัติย้อนหลังให้แก้ [firebase.ts](../../app/plugins/firebase.ts) เฉพาะเรื่อง[การรับรู้ข้าม tab](#การรับรู้ข้าม-tab) ไม่รวม plugin อื่น

### E4-T: บัญชีที่ปิดก่อนคืน Rules ปกติ

สถานะ: ตรรกะและ tests แบบ offline เท่านั้น เจ้าของอนุมัติเมื่อ 29 ธ.ค. 2569 ยังไม่เคยอ่านบัญชีจริง และผลจากข้อมูลสังเคราะห์หรือ emulator ไม่นับเป็น operational acceptance

- `firestore.rules` ไม่ตรวจ revocation จึงต้องพิสูจน์ก่อนว่าทุกบัญชีที่ปิดไม่มี token ที่ยังใช้ได้ หลักฐานที่ขาดหรือไม่ชัดเป็น `UNKNOWN` และบัญชีเดียวที่ไม่ผ่านทำให้ต้องคง ER-1 หรือ ER-2 ไว้
- ผลดีที่สุดคือส่งให้เจ้าของตัดสิน ข้อมูลจาก emulator ได้ไม่เกิน `synthetic-only`
- เงื่อนไข test plan และส่วนที่ต้องใช้ project จริงอยู่ใน [closed-accounts.md](../REFERENCE/closed-accounts.md)

### A4-ER: Emergency Firestore Rules

สถานะ: พัฒนาและทดสอบกับ emulator ในเครื่องเท่านั้น เจ้าของอนุมัติเฉพาะการพัฒนาแบบ offline เมื่อ 28 ธ.ค. 2569 ยังไม่เคย deploy กับ project ใด และการใช้จริงแต่ละครั้งต้องขออนุมัติแยก

- มีสองชุดและไม่สร้างชุดที่สาม: ER-1 ให้สิทธิ์ตาม role เดิมเฉพาะบัญชีที่ `isActive` เป็น boolean `true` ส่วน ER-2 ปิดการเขียนจาก client ทั้งหมด และให้ Admin ที่ active อ่านได้หก collections
- ทั้งสองชุดต้องไม่ให้สิทธิ์ใดที่ `firestore.rules` ไม่ให้ ตรวจด้วยโปรแกรมทุกคำขอใน test บน emulator
- `firestore.rules`, `firebase.json` และ workflow ไม่เปลี่ยน ไม่มีคำสั่งหรือ workflow ใดเลือกสองไฟล์นี้เอง
- Rules ไม่มีผลกับ Admin SDK การปิด API เป็นมาตรการแยก
- ER-EV-1: ผลของ `rules:evidence` สำหรับ ER-1 และ ER-2 มี `CONTAINMENT_NOT_ASSESSED` ใน `limits` เพราะคำสั่งนี้ตรวจเฉพาะ deployment ไม่ได้ตรวจว่าควบคุมเหตุได้แล้ว decision, exit code และผลของ R-new ไม่เปลี่ยน และยังไม่มีเครื่องมือที่ประเมิน containment ([rules-evidence.md](../REFERENCE/rules-evidence.md#what-a-good-result-means))
- ER-EV-2: `rules:containment` ประเมินแยกจาก `rules:evidence` ว่าการ deploy ER-2 หนึ่งครั้งมีผลต่อการควบคุมเหตุอย่างไร โดยดูสถานะ server API ก่อนและหลัง deploy ใบอนุมัติ และหลักฐานที่จดไว้ ผลดีที่สุดคือ `full-candidate` (exit 10) ให้เจ้าของตัดสิน ผล `partial` (exit 13) ไม่เลื่อนเป็น full และไม่ใช่การอนุมัติ ไม่มี exit 0 ไม่กำหนดอายุสูงสุดของหลักฐาน `rules:evidence` ไม่เปลี่ยน ([rules-containment.md](../REFERENCE/rules-containment.md))
- ข้อกำหนดรายข้อ ข้อจำกัด และวิธีทดสอบอยู่ใน [emergency-rules.md](../REFERENCE/emergency-rules.md)

### A3-Pre: เตรียม rollback candidate

สถานะ: พัฒนาแบบ offline เท่านั้น เจ้าของอนุมัติช่วงแรกเมื่อ 29 ธ.ค. 2569 ยังไม่มี candidate ตัวจริง เพราะต้องสร้างจาก release commit ที่ตรึงแล้ว

- RC-1 คือ client ก่อน PR-1c บน server ของ release ส่วน RC-3 คือ release ที่เพิ่ม middleware หนึ่งไฟล์เพื่อปิด API ทั้งสองเป็น Draft PR หัวข้อ DO NOT MERGE และห้ามเข้า `develop`
- `npm run candidate:check` เทียบ candidate กับ release จาก git objects ไฟล์นอกรายการแม้ไฟล์เดียวทำให้หยุด แม้จะเขียนไว้ใน statement แล้ว หลักฐานที่ขาดไม่นับว่าผ่าน และไม่มี exit code 0
- Workflow, `firebase.json` และการ deploy ปกติไม่เปลี่ยน ไม่มีสิ่งใดเรียกคำสั่งนี้เอง
- รายการที่เปลี่ยนได้ รูปแบบ statement และข้อจำกัดอยู่ใน [release-candidates.md](../REFERENCE/release-candidates.md)

### มติที่ใช้แทนข้อเสนอเดิม

| หัวข้อเดิม | ข้อกำหนดที่ใช้ |
|---|---|
| §4.1–4.4, §7.2, §8 | ยึดลำดับ §7.2 และ A3–A6 ตรวจ freeze กับ run ID ใน transaction ป้องกัน migration ซ้อน และตรวจข้อมูลเดิมราย ID ก่อนปลด freeze ต้องซ้อมและรออนุมัติก่อนดำเนินการจริง |
| §4.5–4.8, §5 | ช่วงแรกใช้ Archive เป็นหลัก เฉพาะ Admin จัดการ grants ส่วน Moderator archive ได้ในขอบเขตพร้อม audit แต่ยังแก้ restrictions, inheritance หรือย้าย folder ไม่ได้ ย้ายการมอบหมาย Moderator ไป Server และแยก PR ปิด Hard Delete ของ users, dashboards และ folders (รวมโฟลเดอร์ว่าง) ชั่วคราวทั้ง UI และ Rules ก่อน R1 (มติ 24 ธ.ค. 2569 ขยายจากเดิมที่ปิดเฉพาะ User Delete) แทนข้อความ "users delete ยังเป็น client" ใน §4.8, §5 และ V7 |
| §4.9 | ใช้ A9 สำหรับ session และ token ที่ออกแล้ว ส่วน server ยึด [PR-1b as built](#pr-1b-as-built) รวมรายการ route ที่ตรวจ revocation, ผลของ revoke และเงื่อนไขของคำตอบ 200 ส่วน client ยึด [PR-1c as built](#pr-1c-as-built) |
| §7, §9–12 | เลือก Full Scope ประเมินกำหนดการใหม่หลัง 5 PR แรก วันที่ในต้นฉบับเป็นเพียงข้อเสนอ Pilot ผู้ใช้จริงข้ามบริษัทต้องรอ B และ R2 |

### KR-1 และ KR-2: อ่านและใช้ role ได้เฉพาะบัญชีที่ active

สถานะ: พัฒนาบน Draft PR เท่านั้น ยังไม่ deploy เจ้าของอนุมัติการพัฒนาเมื่อ 29 ธ.ค. 2569

- เป็นสองส่วนแรกของ R1: การอ่านต้องมี active profile และ helper ของ role ตรวจ `isActive` ส่วนที่เหลือของ R1 (ปิดการเขียน `dashboards` และ `folders` จาก client และเปิดอ่าน `system/maintenance`) ยังไม่ทำ
- `isActive()` ใน `firestore.rules` ถือว่า active เมื่อโปรไฟล์ของบัญชีนั้นมี `isActive` เป็น boolean `true` เท่านั้น ใช้กับการอ่าน `folders`, `dashboards`, `companies`, `regions`, `groups`, `tags` และใช้ใน `isAdmin()` กับ `isModerator()`
- ข้อยกเว้นมีสองข้อตามเดิม: `users/{self}` และคำเชิญที่ส่งถึงอีเมลของตนเอง เพราะการ sign in และการรับคำเชิญเกิดก่อนมีโปรไฟล์
- บัญชีที่ active ได้คำตอบเดิมทุกคำขอใน test ไม่มีสิทธิ์ใดเพิ่มขึ้น query ของแอปไม่ต้องเปลี่ยน และคำขอของบัญชีที่ active อ่านเอกสารโปรไฟล์เพิ่มหนึ่งครั้งต่อคำขอ
- ER-1 และ ER-2 ไม่เปลี่ยน และยังไม่กว้างกว่า `firestore.rules`
- **ยังเปิดอยู่:** KR-3 บัญชีที่ active อ่านแดชบอร์ดของทุกบริษัทพร้อม embed URL ได้
- **ก่อน deploy ต้องมี:** การอนุมัติแยก และผลตรวจแบบอ่านอย่างเดียวว่ามีบัญชีใดที่ `isActive` ไม่ใช่ boolean บัญชีเหล่านั้น sign in ได้แต่จะเห็นรายการว่างหรือหน้าที่โหลดไม่สำเร็จ
- **Rollback:** ห้ามถอยไปชุดก่อนหน้า เพราะจะเปิดให้บัญชีที่ปิดแล้วอ่านและเขียนได้อีก ให้แก้โปรไฟล์ที่ผิดหรือออก rules ฉบับแก้ไข
- ตารางผลต่อโปรไฟล์แต่ละแบบอยู่ใน [firestore-rules-tests.md](../REFERENCE/firestore-rules-tests.md#accounts-without-an-active-profile)

## ต้นฉบับ Technical Design v2 ณ 23 ธันวาคม 2569

เนื้อหาต่อไปนี้เป็นข้อเสนอเดิมของ Claude ก่อนรีวิว จัดรูปแบบเป็น Markdown เพื่ออ้างอิงเลขหัวข้อเดิม คำถามท้ายเอกสาร ตัวเลขประมาณการ และสถานะการอนุมัติในส่วนนี้เป็นข้อมูล ณ เวลาที่เขียน

**Technical Design v2: P0-1 — แยก Embed Source, ย้ายการเขียนไปที่ Server และปิดการอ่านตามสถานะบัญชี**

เขียนให้คุณรีวิวก่อนเริ่ม Implementation

ขอบเขตรอบนี้

อ่าน source code, tests และเอกสารเดิมเท่านั้น

ข้อมูล production อ้างจากรอบก่อน (2026-12-23)

ไม่ได้เข้า production เพิ่ม ไม่แก้ไฟล์ ไม่สร้าง branch, PR หรือ issue

สัญลักษณ์บอกที่มาของหลักฐาน: [S] source · [T] test · [P] ผล prod รอบก่อน · [G] เอกสารของ Google · [A] ข้อสันนิษฐาน

## 1. Executive Summary

v2 เปลี่ยนจาก v1 ในหลักการสำคัญข้อเดียว: การเขียน dashboards และ folders ทั้งหมดย้ายไปทำที่ Server ส่วนกฎ Firestore ปฏิเสธการเขียนจาก client ทั้งหมดตั้งแต่ขั้น A

เหตุผลมาจากโจทย์ v2 เกือบทุกข้อ ซึ่งกฎ Firestore ทำได้ไม่ดีหรือทำไม่ได้เลย:

transaction ที่ต้องแก้สองเอกสาร

สิทธิ์ราย field

การตรวจ cycle และความลึกของ subtree

ใช้ restrictions และ managesFolder ชุดเดียวกับ checkDashboardAccess

การหยุดเขียนชั่วคราวช่วง maintenance

ผลที่ได้

client รุ่นเก่า (แท็บค้าง) เขียนอะไรไม่ได้เลยทันทีที่กฎใหม่ขึ้น จึงไม่มีทางเขียน URL ทับข้อมูลระหว่าง migration

Source of Truth มีที่เดียวในทุกขั้น

migration ทำทีละเอกสารใน transaction (copy, ตรวจ, ลบ field ในครั้งเดียว) รันซ้ำและ resume ได้ และหยุดเมื่อข้อมูลไม่ตรงกัน

ข้อสรุปเดิมที่ต้องแก้ (รายละเอียดในหัวข้อ 3)

"แดชบอร์ด 29/35 เป็น private" ยังไม่ถูกต้อง เพราะนับเฉพาะ grant บนแดชบอร์ด ไม่รวมสิทธิ์ที่สืบทอดจากโฟลเดอร์

Client กับ Server ตรวจสิทธิ์ไม่ตรงกัน: checkAccess ฝั่ง client ไม่ได้รวมสิทธิ์ที่สืบทอดจากโฟลเดอร์และไม่ได้ใช้ restrictions ของโฟลเดอร์

embed/request ไม่ได้ตรวจ isArchived

ข้อเสนอ rollback ใน v1 ที่ให้ลบ dashboardSources ผิด เพราะจะทำให้การแก้ไขหลัง migration หายไป

Timeline ใหม่ (ประเมินจากขอบเขตจริง รวมเวลา review, regression, rehearsal และ drill)

A เสร็จประมาณปลาย ก.พ. 2570

B เสร็จประมาณปลาย มี.ค. 2570

Real User Pilot ข้ามบริษัทได้ราวต้น–กลาง เม.ย.

เปิด 150 คนราวปลาย เม.ย.–พ.ค. 2570

เป้าเดิมที่ให้เปิด 150 คนต้นเดือน ก.พ. ทำไม่ได้แล้ว ภายใต้เกณฑ์ที่คุณกำหนดในรอบนี้

## 2. ตอบ Findings ทีละข้อ

คำย่อสถานะ: ✅ = เห็นด้วย · ◐ = เห็นด้วยในหลักการ แต่เสนอวิธีอื่น · ✗ = ไม่เห็นด้วย

| # | Finding | ความเห็น | เหตุผล และสิ่งที่ v2 ทำ |
|---|---|---|---|
| 1.1 | Client เก่าเขียน URL ระหว่าง copy → client → rules → contract | ✅ | ใน v1 เป็นช่องที่มีจริง [S: useAdminResource.ts:375,422 เขียน object ทั้งก้อน] · v2 ใช้ กฎ R1 ปิดการเขียน dashboards/folders จาก client ทั้งหมด และ deploy กฎนี้ก่อน migration จึงปิดช่องได้ทุก client ไม่ว่าจะเป็นรุ่นไหน (หัวข้อ 4.3) |
| 1.2 | Maintenance หยุด create/update/delete/type | ◐ | v2 หยุดการเขียนทุกชนิด รวมการแก้สิทธิ์, archive และการย้ายโฟลเดอร์ เพราะเขียนเอกสารเดียวกัน · บังคับสามชั้น: กฎ (client เขียนไม่ได้), server (flag system/maintenance ทำให้ตอบ 503) และ UI (แสดงแถบแจ้งและปิดปุ่ม) |
| 1.3 | ระบุ Source of Truth ทุกขั้น | ✅ | ตาราง 4.2 |
| 1.4 | ตรวจซ้ำก่อน contract และหยุดเมื่อไม่ตรง | ◐ | เสนอรวม copy, ตรวจ และ contract ไว้ในการทำงานต่อเอกสารครั้งเดียวใน transaction ทำให้การตรวจเกิดบนข้อมูลชุดเดียวกับที่ลบ ไม่มีช่องว่างระหว่าง "ตรวจแล้ว" กับ "ลบ" · ยังคงมีรอบ plan (dry-run) ก่อน และ verify หลัง (หัวข้อ 4.4) |
| 1.5 | รันซ้ำ, หยุดกลางทาง, resume ได้ | ✅ | ทำงานต่อเอกสารแบบ idempotent และเก็บ checkpoint ใน migrationRuns/{runId} |
| 1.6 | ไม่ hardcode 35 | ✅ | ทุกขั้นนับจากข้อมูลจริง ณ เวลารัน และบันทึกจำนวนไว้ใน run doc |
| 2.1 | Lifecycle ครบทุก operation | ✅ | ตาราง 4.5 |
| 2.2 | ทำใน transaction เดียว | ✅ | ทำผ่าน server route ทั้งหมด |
| 2.3 | ตรวจ orphan, missing, type mismatch | ✅ | npm run audit:sources (อ่านอย่างเดียว) และรวมเข้าใน audit:orphans |
| 2.4 | ทบทวนการลบแดชบอร์ดจาก client | ✅ | ตอนนี้ Admin และ Mod ลบตรงด้วย deleteDoc [S: useFirestoreService.ts:638, useAdminResource.ts:464] · v2 ย้ายไปที่ server พร้อม tombstone |
| 2.5 | สิทธิ์ราย field | ✅ | ตาราง 4.7 ซึ่งกฎทำไม่ได้ดีจึงย้ายไปที่ server |
| 3.1 | ห้ามลบ sources แม้มี fallback | ✅ | v1 ผิด หลัง C1 ใช้งาน sources กลายเป็นข้อมูลล่าสุด ลบแล้วการแก้ไขหลัง migration จะหาย |
| 3.2 | รักษาข้อมูลหลัง migration | ✅ | rollback ของ code ต้อง forward-compatible และ rollback ของ data ไม่ย้อนเป็น D0 (หัวข้อ 4.10) |
| 3.3 | Rollback ต้องไม่เปิด URL กลับ | ✅ | ผลที่ตามมา: หลัง migration ไม่มี "full rollback" กลับเป็น URL ใน dashboards ยกเว้น break-glass ที่คุณลงนามเท่านั้น |
| 3.4 | Compatibility matrix | ✅ | หัวข้อ 4.1 |
| 3.5 | ไฟล์ backup JSON | ◐ | เสนอไม่สร้างไฟล์บนเครื่อง · ใช้ collection migrationBackups/{runId}/… ที่กฎ false + PITR + scheduled backup แทน · ถ้าคุณต้องการไฟล์ ให้เข้ารหัส, ตั้ง chmod 600, เก็บ 30 วัน แล้วลบพร้อมบันทึก (หัวข้อ 4.10) |
| 4.1 | Mod ห้ามตั้ง public หรือ grant บริษัท | ✅ | server ปฏิเสธและ UI ซ่อน · prod ตอนนี้ public 0 และ company grant 0 [P] จึงไม่ต้องย้ายข้อมูล |
| 4.2 | จำกัด grant user/group ตามขอบเขต | ◐ | เห็นด้วย แต่ข้อมูลตอนนี้ยังไม่มีอะไรนิยาม "ขอบเขต": Folder และ AdminGroup ไม่มีฟิลด์ company [S: types/dashboard.ts:57, types/admin.ts:37] ต้องให้คุณเลือกโมเดล (D4) |
| 4.3 | restrictions กับ managesFolder ต้องตรงกับ checkDashboardAccess | ✅ | ใน server restrictions ถูกตรวจก่อน managesFolder [S: companyAccess.ts:160-175] · route source ใช้ลำดับเดียวกัน · พบว่า client ทำไม่ตรง (หัวข้อ 3) |
| 4.4 | สิทธิ์ราย field ของ dashboard และ folder | ✅ | ตาราง 4.7 |
| 4.5 | กัน cycle, self-parent, ย้ายเข้า descendant, ตรวจความลึกทั้ง subtree | ✅ | กฎไล่ tree ไม่ได้ (ใช้ get() ได้ไม่เกิน 10 ครั้ง) ทำที่ server เท่านั้น |
| 4.6 | ยังไม่กำหนดความลึก | ✅ | ใช้ผลจาก PR-0c ซึ่งเป็นการนับแบบอ่านอย่างเดียว |
| 4.7 | ตรวจ effective access ก่อนสรุปว่า private | ✅ | ขอถอนตัวเลข "29 private" ของรอบก่อน (หัวข้อ 3) |
| 5.1 | SignOut ต้องไม่แข่งกับ auto-accept หรือ skipAutoAccept | ✅ | ออกแบบไว้ในหัวข้อ 4.9 และพบว่า listener ปัจจุบันไม่สนใจเหตุการณ์หลังโหลดครั้งแรก [S: useAuth.ts:181] |
| 5.2 | TC network ช้า, refresh, ผู้ใช้ใหม่ | ✅ | หัวข้อ 6 |
| 5.3 | Revoke หลัง deactivate พร้อม failure handling | ✅ | หัวข้อ 4.9 |
| 5.4 | ยังไม่ disable บัญชี Auth | ✅ | — |
| 5.5 | พฤติกรรมของ embed token ที่ออกไปแล้วและ session ค้าง | ✅ | หัวข้อ 4.9 และเสนอให้ตรวจสิทธิ์ซ้ำใน /api/embed/[token] |
| 6.1 | เพิ่ม @firebase/rules-unit-testing และรันใน CI | ✅ | ข้อควรระวัง: workflows.test.ts:50 ห้ามคำว่า firebase-tools ใน PR workflow ต้องเพิ่มข้อยกเว้นแบบแคบ (D8) |
| 6.2 | ครอบคลุมทุก principal | ✅ | หัวข้อ 6 |
| 6.3 | Migration tests | ✅ | หัวข้อ 6 |
| 6.4 | ทดสอบความสอดคล้องของ Server, Client และ Rules | ✅ | ใช้ fixture ชุดเดียวขับทั้งสามที่ และย้ายโค้ดตรวจสิทธิ์ไปไว้ที่ shared/ |
| 7.1 | แบ่ง PR ให้เล็กลง | ✅ | 17 PR (หัวข้อ 7) |
| 7.2 | เริ่มจากโครงสร้าง rules emulator และ baseline | ✅ | PR-0a/0b/0c |
| 7.3 | แยก merge order กับ release order | ✅ | ใช้ flag ขณะ runtime และ release ที่ owner ควบคุม (หัวข้อ 7.2) |
| 7.4 | ซ้อม release และ rollback ก่อน | ✅ | ใช้ emulator กับข้อมูลสังเคราะห์ ส่วนการ clone prod ต้องให้คุณอนุมัติ (D10) |
| 8.1 | Internal Technical Pilot หลัง A | ✅ | ผู้ทดสอบต้องได้รับอนุญาตให้เห็นทุกอย่างที่ยังเปิดอยู่ (หัวข้อ 10) |
| 8.2 | Real User Pilot ข้ามบริษัทหลัง B | ✅ | — |
| 8.3 | ไม่ใช้ "คนน้อยและรู้จักกัน" เป็นเหตุผล | ✅ | v1 ใช้เหตุผลนี้ใน T8 ซึ่งผิด ตัดออกแล้ว |
| 8.4 | ประเมิน timeline ใหม่ | ✅ | หัวข้อ 9 |

ไม่มีข้อที่ไม่เห็นด้วยทั้งข้อ ข้อที่เป็น ◐ คือเห็นด้วยกับเป้าหมาย แต่เสนอวิธีที่ปลอดภัยกว่า

## 3. แก้ไขข้อสรุปเดิม

| # | ข้อสรุปเดิม | ข้อเท็จจริง | หลักฐาน |
|---|---|---|---|
| C1 | "29/35 แดชบอร์ดไม่มี grant = private" | นับแค่ dashboards.access · server OR-merge สิทธิ์จากโฟลเดอร์ต้นทางที่ inheritPermissions && access · effective access ยังไม่ได้คำนวณ ยังสรุปไม่ได้ว่า private | [S: companyAccess.ts:88-106,178-186] |
| C2 | (ไม่ได้ระบุ) | checkAccess ฝั่ง client ไม่ OR สิทธิ์จากโฟลเดอร์และไม่ตรวจ restrictions ของโฟลเดอร์ · Admin ฝั่ง client ข้าม revoke ด้วย ผลคือ Discover ซ่อนแดชบอร์ดที่ server อนุญาต และแสดงแดชบอร์ดที่ server จะปฏิเสธ (กดเปิดแล้วได้ 403) | [S: useFirestoreService.ts:681-703] |
| C3 | (ไม่ได้ระบุ) | embed/request ไม่ได้ตรวจ isArchived ใครที่มีสิทธิ์และรู้ id ยังขอ embed แดชบอร์ดที่ archive แล้วได้ | [S: embed/request.post.ts ไม่มี isArchived] |
| C4 | Rollback = ลบ dashboardSources | ผิด ตามข้อ 3.1 | — |
| C5 | ใช้กฎ Mod "parent/folderId ต้องอยู่ในขอบเขต" | กฎไล่ ancestor ได้จำกัด ขณะที่ server ไล่ได้ไม่จำกัด การย้ายข้าม tree ต้องใช้ get() ทั้งต้นทางและปลายทาง ซึ่งอาจเกิน 10 · ย้ายไปทำที่ server | [S: firestore.rules isManagedFolder] |
| C6 | T8 "Pilot มีคนน้อย ยอมรับได้" | ตัดออกตาม 8.3 | — |

## 4. Design v2

### 4.1 Version และ Compatibility Matrix

Version ของแต่ละส่วน

Server

S0 = ปัจจุบัน

S1 = API การเขียนทั้งหมด + อ่าน URL จาก source ก่อน แล้ว fallback ไป dashboards + maintenance flag + hardening

S2 = เลิก fallback

Client

C0 = เขียนตรงเข้า Firestore

C1 = เขียนผ่าน API ทั้งหมด + แสดงแถบ maintenance + นโยบาย signOut

Rules

R0 = ปัจจุบัน

R1 = อ่านได้เฉพาะ active profile + helper ที่ตรวจ isActive + client เขียน dashboards, folders, dashboardSources ไม่ได้ + อ่าน system/maintenance ได้

R2 (ขั้น B) = dashboards/folders อ่านได้เฉพาะ admin หรือผ่าน API

Data

D0 = URL อยู่ใน dashboards

D1 = ทีละเอกสาร: URL อยู่ใน dashboardSources และไม่อยู่ใน dashboards

D2 = ครบทุกเอกสาร

| ชุดผสม | ทำงานได้? | หมายเหตุ |
|---|---|---|
| S0 · C0 · R0 · D0 | ✅ | วันนี้ |
| S1 · C0 · R0 · D0 | ✅ | S1 ทำงานแบบ additive และอ่าน fallback |
| S1 · C1 · R0 · D0 | ⚠️ ห้ามใช้ | C0 ในแท็บค้างยังเขียน URL ลง dashboards ได้ ทำให้ข้อมูลแยกทาง |
| S1 · C1 · R1 · D0→D2 | ✅ | ชุดเป้าหมายของ A · แท็บ C0 อ่านได้ แต่เขียนไม่ได้ (ได้ error และต้อง reload) |
| S1 · C0 · R1 | ✅ อย่างปลอดภัย | C0 แก้อะไรไม่ได้เลย มีผลเท่ากับ maintenance |
| S0 · any · R1 · D1/D2 | ⚠️ | แดชบอร์ดที่ migrate แล้วเปิดไม่ได้ (404) แต่ไม่เปิดเผยข้อมูล · เป็นสถานะ rollback ที่ยอมรับได้แค่ชั่วคราว |
| S2 · C1 · R1 · D2 | ✅ | หลัง PR-6 |
| R0 หลัง D1 | ⚠️ | ไม่เปิดเผย URL (เพราะไม่อยู่ใน dashboards แล้ว) แต่เปิดการเขียนตรงจาก client กลับมา · ห้าม rollback กฎกลับเป็น R0 ให้ใช้ R1 ร่วมกับ maintenance แทน |

### 4.2 Source of Truth ในแต่ละขั้น

| ขั้น | URL | metadata และ grant | ใครเขียนได้ |
|---|---|---|---|
| 0 ปัจจุบัน | dashboards | dashboards | client (R0) |
| 1 release S1+C1 (flag system/maintenance.dashboardWrites = "frozen" ตั้งไว้ก่อน) | dashboards | dashboards | ไม่มีใคร (server ตอบ 503 · แท็บ C0 ยังเขียนตามกฎ R0 ได้ ดูขั้น 2) |
| 2 deploy R1 | dashboards | dashboards | ไม่มีใคร (client ถูกกฎปฏิเสธ, server ตอบ 503) |
| 3 migration (ทีละเอกสาร) | เอกสารที่ทำแล้ว: dashboardSources · ที่ยังไม่ทำ: dashboards | dashboards | ไม่มีใคร |
| 4 verify ผ่าน แล้วปลด freeze | dashboardSources | dashboards | server เท่านั้น |
| B | dashboardSources | dashboards (อ่านผ่าน API) | server เท่านั้น |

ช่วงระหว่างขั้น 1 กับ 2 แท็บ C0 ยังเขียนได้ แต่ยังไม่มีเอกสารใดถูก migrate (migration เริ่มขั้น 3) และ S1 อ่าน fallback ข้อมูลจึงยังสอดคล้องกัน

ถ้าต้องการให้ช่วงนี้เป็นศูนย์ ให้สลับลำดับเป็น R1 ก่อน S1+C1 ระหว่างนั้น C0 แก้อะไรไม่ได้เลย (มีผลเหมือน maintenance) ซึ่งผมแนะนำ (D9)

### 4.3 Maintenance Window

Flag: system/maintenance = { dashboardWrites: "open" | "frozen", reason, since, by } เขียนด้วย Admin SDK ผ่าน script เท่านั้น · กฎ: active user อ่านได้ และ client เขียนไม่ได้

Server: ทุก route ที่เขียน dashboards/folders/dashboardSources เรียก assertWritable() เป็นบรรทัดแรก → 503 { code: "MAINTENANCE" } · migration script ทำงานด้วย Admin SDK แต่ต้องถือ runId ที่ตรงกับที่อยู่ใน flag

Client C1: subscribe flag แล้วแสดงแถบ "ปิดปรับปรุงชั่วคราว — ดูแดชบอร์ดได้ แก้ไขไม่ได้" และ disable ปุ่ม สร้าง/แก้/ลบ/ย้าย/สิทธิ์/archive · ถ้ายังได้ 503 ก็แสดงข้อความเดียวกัน

Client C0 (แท็บเก่า): ถูกบังคับโดยกฎ R1

ระยะเวลาโดยประมาณ: CI deploy ราว 15 นาที + deploy กฎและ rules:verify ราว 5 นาที + migration ราว 5 นาที + verify และ smoke test ราว 20 นาที ⇒ ประมาณ 45–90 นาที · การดูแดชบอร์ดยังใช้ได้ตลอด

### 4.4 Migration Algorithm

ไฟล์ scripts/migrate-dashboard-sources.mjs ทำงานด้วย Admin SDK และเป็น dry-run โดยค่าเริ่มต้น

คำสั่ง

| คำสั่ง | ทำอะไร |
|---|---|
| status | นับจากข้อมูลจริง: ทั้งหมด, มี URL ใน dashboards, มี source, orphan, mismatch |
| plan | ระบุ action ต่อเอกสาร (MIGRATE, ALREADY_DONE, CONFLICT, MISSING_URL, TYPE_MISMATCH, ORPHAN_SOURCE) · ถ้ามี CONFLICT หรือ TYPE_MISMATCH ให้ exit 1 |
| apply --run `<runId>` | ต้องมี flag frozen ที่ runId ตรงกัน และต้องมีหลักฐาน backup (--backup-ack `<backupName>`) |
| verify | ตรวจหลัง apply |
| restore-from-backup --run `<runId>` --id `<dashId>` | break-glass รายเอกสาร |

apply ทำงานต่อเอกสารใน transaction ดังนี้

อ่าน dashboards/{id} และ dashboardSources/{id}

ถ้า dashboards ไม่มี URL และ source มีแล้ว → ALREADY_DONE ข้าม (รองรับการรันซ้ำ)

ถ้า dashboards มี URL และ source ไม่มี → เขียน migrationBackups/{runId}/dashboards/{id} (ค่าเดิมของ field URL) แล้วสร้าง source {type, url…, migratedRunId} และ FieldValue.delete() field URL ใน dashboards

ถ้า dashboards มี URL และ source มีอยู่แล้ว → ถ้าค่าเท่ากันให้ลบ field (กรณี resume) · ถ้าค่าต่างกัน → CONFLICT ไม่เขียน และหยุดทั้ง run

ถ้า type ไม่ตรงกับ field ที่มี URL → TYPE_MISMATCH หยุด

บันทึก checkpoint ลง migrationRuns/{runId} (done[], lastId, counts)

ทุกเอกสารเป็น atomic: หยุดกลางทางแล้วข้อมูลยังสอดคล้อง การรันใหม่ด้วย runId เดิมจะ resume ต่อ และการรันซ้ำปลอดภัยเพราะทุกขั้นข้างบน idempotent

verify ต้องได้ผลทั้งหมดนี้

0 เอกสารใน dashboards ที่มี field ใน EMBED_URL_FIELDS

ทุกแดชบอร์ดมี source 1 ตัว และ type ตรงกัน

0 orphan source

จำนวนต้องเท่ากับที่ status นับไว้ตอนเริ่ม run (ระหว่าง freeze ไม่มีการสร้างหรือลบ)

ไม่ผ่านแม้ข้อเดียว ⇒ ไม่ปลด freeze

### 4.5 Dashboard Source Lifecycle (server เท่านั้น)

| Operation | dashboards | dashboardSources | Transaction | ตรวจ |
|---|---|---|---|---|
| Create | create (ไม่มี URL) | create | ✅ | sharing probe ก่อนเริ่ม tx · ขอบเขตโฟลเดอร์ · field whitelist · audit |
| Update metadata | update | — | ✅ (เอกสารเดียว + audit) | field whitelist |
| Update URL / sheet mode | updatedAt/By | update | ✅ | type ต้องคงเดิม · probe |
| Change type | type | type + URL ใหม่ + ลบ URL ของ type เดิม | ✅ | invariant source.type == dashboard.type |
| Move folder | folderId | — | ✅ | ขอบเขตต้นทางและปลายทาง · กฎสืบทอดของปลายทางต้องแสดงใน UI ก่อนยืนยัน |
| Permissions | access, restrictions, permissionMeta | — | ✅ | ข้อจำกัดของ Mod (4.7) |
| Archive / Unarchive | isArchived, archivedAt | — (เก็บไว้) | ✅ | embed/request ปฏิเสธที่ archive แล้วสำหรับ non-admin (แก้ C3) |
| Delete | delete | delete + เขียน deletedDashboards/{id} (snapshot ทั้งสองเอกสาร) | ✅ | Admin หรือ Mod ในขอบเขต · audit พร้อม snapshot (ไม่มี URL ใน audit) |
| Restore | create จาก tombstone | create จาก tombstone | ✅ | Admin เท่านั้น · ถ้าโฟลเดอร์ปลายทางหายต้องเลือกใหม่ · ระยะเก็บตาม D3 |

Invariant ที่ audit:sources และ test ตรวจ:

ไม่มี missing source

ไม่มี orphan source (ยกเว้นที่อยู่ใน tombstone)

type ตรงกัน

ไม่มี field URL ใน dashboards

### 4.6 การตรวจสิทธิ์ชุดเดียวกันทั้งระบบ

ย้าย checkDashboardAccess, managesFolder และ getInheritingAncestors ไปที่ shared/utils/dashboardAccess.ts แล้วให้ server และ client import จากที่เดียว · ลบ checkAccess เดิมของ client ทิ้ง (แก้ C2)

การเปลี่ยนนี้กระทบผู้ใช้: Discover จะเริ่มแสดงแดชบอร์ดที่ได้สิทธิ์ผ่านโฟลเดอร์ ต้องรัน effective-access audit (PR-0c) ก่อนเพื่อดูว่าใครจะเห็นอะไรเพิ่ม

สิทธิ์อ่านหรือแก้ source ของ Mod = checkDashboardAccess(...).reason === 'Moderator-managed folder' ซึ่งได้ลำดับ "restrictions ก่อน" ตาม server · Admin ใช้ revoke ตามเดิม

### 4.7 สิทธิ์ราย field (server whitelist; field ที่ไม่อยู่ในรายการ = 400)

Dashboard

| Field | Admin (active) | Mod ในขอบเขต | หมายเหตุ |
|---|---|---|---|
| id, owner, createdAt, createdBy | ✗ (server ตั้ง) | ✗ | immutable |
| updatedAt/By, permissionMeta | ✗ (server ตั้ง) | ✗ |  |
| name, description | ✓ | ✓ |  |
| tags | ✓ | ✓ ถ้า canAssignTags | ตรงกับ permissions store |
| folderId | ✓ | ✓ ต้นทางและปลายทางในขอบเขต |  |
| type, URL, sheetEmbedMode | ✓ | ✓ | ผ่าน operation change-type และ source |
| isArchived | ✓ | ✓ (D5) |  |
| access.public, access.company | ✓ | ✗ (ตาม 4.1) |  |
| access.direct.users, .groups | ✓ | ✓ ภายในขอบเขตที่อนุมัติ (D4) |  |
| restrictions | ✓ | ✓ (การจำกัดคือการลดสิทธิ์) | เขียนผ่าน toExpiryTimestamps |

Folder

| Field | Admin | Mod ในขอบเขต | หมายเหตุ |
|---|---|---|---|
| name, description | ✓ | ✓ |  |
| parentId | ✓ | ✓ ปลายทางในขอบเขต | ห้าม self, ห้ามย้ายเข้า descendant, ห้ามเกิด cycle, ความลึกสูงสุดของ subtree หลังย้าย ≤ N (D7) |
| assignedModerators | ✓ | ✗ |  |
| access.public, .company | ✓ | ✗ |  |
| access.direct | ✓ | ✓ ภายในขอบเขตที่อนุมัติ |  |
| inheritPermissions | ✓ | ✓ (D5) | การเปิดจะขยายสิทธิ์ทั้ง subtree · UI ต้องแสดงจำนวนแดชบอร์ดที่ได้รับผล |
| restrictions | ✓ | ✓ |  |
| isActive | ✓ | ✗ |  |
| delete | ✓ ถ้าโฟลเดอร์ว่าง | ✓ ถ้าโฟลเดอร์ว่างและสร้างเอง (ไม่ใช่ root ที่ถูก assign) | guard BUG-008 ย้ายไปที่ server |

### 4.8 สถานะผู้ใช้หลัง A (ผลรวมกับ v1)

| ผู้ใช้ | หลัง A |
|---|---|
| Anon | อ่านหรือเขียน Firestore ไม่ได้ · ใช้ได้แค่ verify และ livez |
| ไม่มี profile / Deleted | อ่าน users/{self} ได้ (ได้ "ไม่มี") · ใช้ invitations/check และ accept ได้ · นอกนั้นทำไม่ได้ |
| Disabled (ทุก role) | อ่าน users/{self} ได้ (เพื่อให้ client รู้ว่าถูกปิด) · นอกนั้นทำไม่ได้ทั้ง Firestore และ API |
| User | อ่าน metadata ของทุกแดชบอร์ดและโฟลเดอร์ (ยังไม่มี URL) จนกว่าจะถึง B · เขียนไม่ได้ |
| Mod | อ่านเหมือนเดิม + อ่านผู้ใช้ทุกคน (ปิดใน B) · เขียนผ่าน API ภายในขอบเขต |
| Admin | อ่านทั้งหมด · เขียนผ่าน API · users update ยังเขียนจาก client ได้ (ตามเดิม) · users delete ยังเป็น client ไปจน #540 |

### 4.9 Authentication และ Session

ข้อเท็จจริงปัจจุบัน [S: useAuth.ts:159-237]

initAuth ทำงานครั้งเดียว: หลังจาก resolved = true listener จะ return ทุกเหตุการณ์ จึงไม่เคยแข่งกับ signInWithGoogle

แต่ก็หมายความว่าการถูก sign out กลาง session (token ถูก revoke) จะไม่ไปถึง UI

นโยบายบัญชีที่ไม่มี profile ใน C1

| จุด | พฤติกรรม |
|---|---|
| signInWithGoogle() ปกติ (หน้า login) | ทำ check และ auto-accept ตามเดิม → ถ้าไม่พบคำเชิญหรือ accept ล้มเหลว → signOut() แล้วแสดงข้อความ · ใช้ flag authFlow = 'signing-in' กันไม่ให้ listener จัดการเหตุการณ์ซ้อน |
| signInWithGoogle({ skipAutoAccept: true }) (หน้า invite) | ไม่ signOut หน้าเป็นผู้รับผิดชอบ session ต่อ |
| หน้า /invite/accept | email_mismatch, cancelled, expired หรือการออกจากหน้าโดยยังไม่ได้ accept → signOut() · กด accept สำเร็จ → โหลด profile ใหม่ |
| initAuth ตอน reload โดยไม่มี profile | ถ้า path เป็น /invite/accept → ตั้ง user แบบชั่วคราว (เหมือน skipAutoAccept) ให้หน้า accept ทำงานต่อ · path อื่น → signOut() + ข้อความ |
| listener หลัง resolve | รับเหตุการณ์ user === null (ถูก revoke หรือ sign out จากที่อื่น) → ล้าง store แล้วไปที่ /login?reason=session · ยกเว้นตอน authFlow ทำงานอยู่ |

Revoke หลัง deactivate (ไม่ disable บัญชี Auth)

PUT /api/users/:uid/active ปิดใช้งาน → commit transaction ตามเดิม → จากนั้น revokeRefreshTokens(uid)

ถ้า revoke ล้มเหลว: ตอบ 200 { warnings: ['SESSION_REVOKE_FAILED'] } และเขียน audit REVOKE_SESSIONS_FAILED · UI แสดง "ปิดใช้งานแล้ว แต่ยกเลิก session ไม่สำเร็จ" พร้อมปุ่มลองใหม่ ที่เรียก POST /api/users/:uid/revoke-sessions (idempotent, requireActiveAdmin, มี audit)

ความปลอดภัยไม่ขึ้นกับ revoke: กฎ R1 และทุก API อ่าน isActive สด การปิดใช้งานจึงมีผลกับข้อมูลทันที ส่วน revoke เป็นชั้นป้องกันเพิ่ม

ตรวจ revocation: verifyIdToken(token, true) เฉพาะ embed/request, route ของ admin และ route ที่เขียน (มีต้นทุน lookup เพิ่มต่อ request) · route อ่านอื่นๆ พึ่ง isActive · กฎ Firestore ตรวจ revocation ไม่ได้ ID token เดิมใช้ได้อีก ≤1 ชม. แต่ isActive ปิดทางไว้แล้ว

Reactivate: ไม่ต้องแก้ ผู้ใช้ login ใหม่ได้ตามปกติ

Embed token และ session ที่ค้างอยู่เมื่อถูกถอนสิทธิ์

| สิ่งที่ค้างอยู่ | ปัจจุบัน | v2 |
|---|---|---|
| Token ที่ออกไปแล้ว (300 วินาที) | redirect ได้จนหมดอายุ ไม่ตรวจซ้ำ [S] | ใส่ dashboardId ใน payload แล้ว [token].get ตรวจ isActive + checkDashboardAccess + isArchived ซ้ำ ก่อน 302 |
| Cookie __session (1 ชม.) | ใช้คู่กับ token เท่านั้น | คงเดิม |
| iframe ที่เปิดอยู่ | ใช้ต่อได้จนกว่าจะออกจากหน้า | คงเดิมใน A · B: หน้า view เรียก access check ทุก 5 นาทีหรือเมื่อ focus ถ้าได้ 403 ให้ถอด iframe ออก |
| URL ต้นทางที่ผู้ใช้เคยได้ | ใช้ได้ถาวรถ้าต้นทางแชร์แบบลิงก์ | StreamHub แก้ไม่ได้ · ต้องแก้ที่ต้นทาง (แชร์แบบระบุชื่อ หรือสร้างสำเนาใหม่) |

### 4.10 Rollback แต่ละขั้น (ทุกทางต้องไม่เปิด URL หรือสิทธิ์กลับ)

| ขั้นที่ล้ม | Rollback | ผลด้านการเปิดเผย |
|---|---|---|
| release S1+C1 มีปัญหา | revert แล้ว release S1′ หรือ C1′ (คง R1 และ freeze ไว้) | ไม่เปิดเผยเพิ่ม |
| R1 ปฏิเสธงานปกติ | deploy R1′ ที่แก้แล้ว · ห้ามย้อนเป็น R0 · ระหว่างแก้ให้ freeze ค้างไว้ | ไม่เปิด |
| migration หยุดกลางทาง | resume ด้วย runId เดิม | ไม่มี |
| CONFLICT หรือ TYPE_MISMATCH | หยุด แล้วแก้รายเอกสารโดยดูจาก plan แล้วรันต่อ | ไม่มี |
| S1 อ่าน source ผิด | release S1 hotfix · ถ้าเร่งด่วนให้ย้อนเป็น S0 ได้ (แดชบอร์ดที่ migrate แล้วเปิดไม่ได้ แต่ไม่รั่ว) | ไม่รั่ว แต่บางส่วนใช้ไม่ได้ |
| ข้อมูล source เสียหาย | restore-from-backup รายเอกสาร คืนค่าเข้า dashboardSources (ไม่ใช่ dashboards) · หรือใช้ PITR stale read ภายใน 7 วัน | ไม่รั่ว |
| ต้องกลับเป็น D0 จริงๆ | break-glass คุณลงนามเป็นลายลักษณ์อักษร เพราะจะเปิด URL ให้ทุก active user อีกครั้ง | เปิดเผย และต้องตัดสินใจโดยรู้ตัว |

Backup

เก็บใน migrationBackups/{runId}/dashboards/{id} (กฎ read, write: if false) ร่วมกับ PITR (7 วัน) และ scheduled backup รายวัน (เก็บสูงสุด 14 สัปดาห์ [G])

ระยะเก็บ: 30 วันหลัง verify ผ่าน แล้วลบด้วย scripts/purge-migration-backup.mjs --run … --apply พร้อมบันทึก audit PURGE_MIGRATION_BACKUP

ถ้าคุณต้องการไฟล์ JSON บนเครื่องด้วย: เข้ารหัสด้วย age โดยเก็บ key ใน password manager, chmod 600, ไม่วางใน repo, scratchpad หรือ cloud sync folder, ลบที่ 30 วันและบันทึกวันลบ

## 5. Authorization Matrix v2 (เทียบกับ v1)

v2 เปลี่ยนจาก v1 เฉพาะแถวต่อไปนี้ ส่วนที่เหลือเหมือนหัวข้อ 3 ของ v1

| รายการ | v1 Proposed | v2 Proposed |
|---|---|---|
| dashboards create/update/delete (client) | Admin; Mod ◐ ผ่านกฎ | ✗ ทุกคน (server API) |
| folders create/update/delete (client) | Admin; Mod ◐ ผ่านกฎ | ✗ ทุกคน (server API) |
| dashboardSources | ✗ | ✗ |
| system/maintenance | — | อ่าน: active user · เขียน: ✗ |
| migrationRuns, migrationBackups, deletedDashboards | — | ✗ ทุกคน |
| API การเขียน dashboard/folder (ใหม่) | — | Admin ที่ active · Mod ที่ active ในขอบเขต (ตาราง 4.7) · ✗ อื่นๆ · 503 ขณะ freeze |
| POST /api/users/:uid/revoke-sessions (ใหม่) | — | Admin ที่ active |
| GET /api/embed/[token] | token + cookie | + ตรวจ isActive, สิทธิ์ และ isArchived ซ้ำ |
| POST /api/embed/request | ตรวจ active + สิทธิ์ | + ไม่ให้ non-admin เข้าถึงแดชบอร์ดที่ archive แล้ว |
| users delete (client) | Admin ที่ active | คงเดิม (#540 พักไว้) — ความเสี่ยงที่ทราบแล้ว |

## 6. Testing

| ชั้น | ครอบคลุม |
|---|---|
| Rules บน emulator (@firebase/rules-unit-testing, รันใน CI) | ทุก collection × {get, list, create, update, delete} × {Anon, ไม่มี profile, Disabled User, Disabled Mod, Disabled Admin, Deleted, User, Mod ในขอบเขต, Mod นอกขอบเขต, Admin} · PR-0a เริ่มด้วยการบันทึก R0 ตามที่เป็นจริง (รวมช่องที่หลวม) แล้ว PR-4 พลิกค่าที่คาดหวังเป็น R1 ให้เห็นในรีวิวว่าช่องไหนเปลี่ยน |
| ความสอดคล้องของการตรวจสิทธิ์ | fixture ชุดเดียว (tests/fixtures/accessMatrix.ts) ขับ: shared/utils/dashboardAccess (server และ client), route บน emulator และ rules test — ทุกจุดต้องได้ผลเดียวกัน · รวมกรณีสืบทอดจากโฟลเดอร์, restrictions ของโฟลเดอร์, revoke ของ admin และ archive |
| Server API | ทุก route ใหม่ × principal ทั้งหมด · field whitelist (ส่ง field ต้องห้ามได้ 400) · ข้อจำกัดของ Mod (public/company ได้ 403) · cycle, self, ย้ายเข้า descendant, ความลึก · freeze ได้ 503 · actor ถูกปิดระหว่าง request ได้ 403 |
| Migration บน emulator | concurrent write (ทดสอบว่า tx retry ทำงานและผลยังถูก) · หยุดกลางทาง (kill หลัง N เอกสาร) แล้ว resume · รันซ้ำแล้วไม่มีอะไรเปลี่ยน · CONFLICT หยุดทั้ง run · TYPE_MISMATCH · missing source · orphan source · restore-from-backup · นับจากข้อมูลจริงไม่ hardcode |
| Lifecycle | create, update, change type, move, archive, unarchive, delete, restore ต้องรักษา invariant ทุกครั้ง · ถ้า commit ล้ม ต้องไม่มีอะไรเปลี่ยน |
| Auth/Session (unit + manual) | network ช้า (profile ใช้เวลานานกว่า 5 วินาที) · refresh บนหน้า /invite/accept ก่อนกด accept · refresh ระหว่าง accept · ผู้ใช้ใหม่ไม่มีคำเชิญถูก signOut · ผู้ใช้ใหม่มีคำเชิญถูก auto-accept · email mismatch แล้ว signOut · ผู้ใช้ที่ถูกปิด reload · ถูก revoke ระหว่างใช้แล้วไป /login · หลายแท็บ · revoke ล้มเหลวแล้วกดลองใหม่ |
| Embed | token ออกแล้วถูกถอนสิทธิ์ภายใน 300 วินาทีได้ 403 · archived ได้ 403 สำหรับ non-admin |
| Regression | npm test (727), eslint 0, typecheck 4 ชุด, test:emulator, build |
| Rehearsal | ทั้ง runbook (freeze → R1 → release → migrate → verify → unfreeze) และ rollback drill ทุกแถวในหัวข้อ 4.10 บน emulator ที่ seed ข้อมูลสังเคราะห์ให้มีรูปร่างเหมือน prod (จำนวน ความลึก ชนิด) · การ clone prod ไปทดสอบต้องให้คุณอนุมัติ (D10) |
| Production verification (อ่านอย่างเดียว) | rules:verify, migrate status/verify, audit:sources, audit:orphans · เปิดแดชบอร์ดทั้ง 3 ชนิดด้วยบัญชีตัวเอง · ใน DevTools ไม่มี field URL ใน payload · ไม่ทดสอบการเข้าถึงโดยไม่ได้รับอนุญาตบน prod |

## 7. Implementation Plan

### 7.1 Draft PR

| PR | ขอบเขต | ขึ้นกับ | วัน* |
|---|---|---|---|
| 0a | rules emulator infra: devDep, harness, workflow rules-emulator.yml (Java + emulators:exec --project demo-*), ข้อยกเว้นแบบแคบใน workflows.test.ts, บันทึก baseline R0 | — | 3 |
| 0b | shared/utils/dashboardAccess.ts + fixture accessMatrix + ให้ server ใช้ shared module (ยังไม่เปลี่ยน client) | — | 2 |
| 0c | script อ่านอย่างเดียว: effective access ต่อแดชบอร์ด, ความลึก/cycle/ขนาด subtree ของโฟลเดอร์ (รันบน prod ต้องให้คุณอนุมัติ) | 0b | 1.5 |
| 1a | server hardening: requireActiveAdmin ที่ audit/health, audit/log ต้อง active, livez, ลบ thumbnail, ตรวจ archived ใน embed/request, ตรวจซ้ำใน [token] | 0b | 2.5 |
| 1b | revoke-sessions + failure handling + checkRevoked ที่ route สำคัญ | — | 2 |
| 1c | client auth: นโยบาย signOut, listener หลัง resolve, หน้า invite | — | 2.5 |
| 2a | maintenance flag (server assertWritable, client แถบแจ้งและปุ่ม) | — | 1.5 |
| 2b | API แดชบอร์ด: create/update/change-type/source/move/archive/unarchive + source-first fallback | 0b, 2a | 4 |
| 2c | API แดชบอร์ด: delete + tombstone + restore | 2b | 2 |
| 2d | API โฟลเดอร์: create/update/move (cycle, ความลึก)/delete guard | 0c (ความลึก), 2a | 3.5 |
| 2e | API สิทธิ์: บันทึก dashboard/folder access/restrictions + ข้อจำกัดของ Mod | 2b, 2d, D4 | 3 |
| 3a | client: ฟอร์มและ explorer ใช้ API | 2b–2d | 3 |
| 3b | client: PermissionsPage และ view page (archive) ใช้ API · client ใช้ shared access check | 2e, 0c | 3 |
| 4 | rules R1 (+ rules test พลิกเป็น R1) | 0a, 3a, 3b | 2 |
| 5 | migration script + emulator tests + audit:sources | 2b, 2c | 3 |
| 6 | S2: เลิก fallback (หลัง verify บน prod) | release A | 1 |
| B1–B4 | read API (list/:id, effective access, ตัด grant) · API โฟลเดอร์และผู้ใช้/กลุ่มตามขอบเขต · client เปลี่ยนวิธีอ่าน · rules R2 + ตรวจสิทธิ์ iframe ซ้ำ | A | 14 |

\* วันทำงานของงาน dev + test + docs ต่อ PR ยังไม่รวมเวลารอ review ของ Codex และการตัดสินใจของคุณ

ทุก PR: อัปเดต docs ที่เกี่ยวข้อง และต้องได้ docs:links/docs:lint = 0 · จบที่ Draft พร้อม head SHA และหลักฐานการทดสอบ

### 7.2 Merge order กับ Release order

Merge order เข้า develop: 0a → 0b → 0c → 1a → 1b → 1c → 2a → 2b → 2c → 2d → 2e → 3a → 3b → 4 → 5 → 6

โค้ดใหม่ทำงานเฉพาะเมื่อ system/maintenance และ system/config.sourceMode ถูกตั้งค่า ทำให้ develop ปล่อยไป main ได้โดยพฤติกรรมเดิมไม่เปลี่ยน:

ไม่มี flag ⇒ S1 อ่านแบบ fallback

C1 อยู่หลัง sourceMode: legacy ⇒ UI เดิม (เขียนตรง) · api ⇒ ใช้ API

Release order บน production (ทุกขั้นต้องได้ approval จากคุณ)

| Release | เนื้อหา | หมายเหตุ |
|---|---|---|
| Rel-1 | 0a–1c | hardening ที่ไม่ขึ้นกับ migration · ปล่อยได้ทันทีที่พร้อม |
| Rel-2 | 2a–3b (flag = legacy) | ไม่มีผลกับผู้ใช้ |
| Window | 1) ตั้ง freeze 2) deploy R1 + rules:verify 3) sourceMode = api 4) migrate plan แล้ว apply แล้ว verify 5) smoke test 6) ปลด freeze | ประมาณ 45–90 นาที |
| Rel-3 | PR-6 (เลิก fallback) | หลัง verify บน prod อย่างน้อย 7 วัน |
| Rel-B | B1–B4 | rules R2 deploy เป็นตัวสุดท้าย |

เงื่อนไขก่อน Window: PITR และ scheduled backup เปิดแล้วอย่างน้อย 1 รอบ (คุณทำ) · rehearsal และ rollback drill บน emulator ผ่าน · ทุก PR ของ A อยู่บน main แล้ว

### 7.4 Package ของ Cloud Function (RC-ART-01)

สถานะ: พัฒนาบน Draft PR เท่านั้น (29 ธ.ค. 2569)

- เดิม `npm install` ใน `.output/server` เลือก `firebase-functions` และ package ชั้นล่างในวัน deploy ตอนนี้ทุก package มาจาก `package-lock.json` ของ commit พร้อม SHA-512 และติดตั้งด้วย `npm ci`
- RC-ART-02: เดิมการตรวจดูแค่ไฟล์ package ถ้า `index.mjs` ถูกแก้หลัง `prepare` ก็ยังผ่าน ตอนนี้ `scripts/deployOutput.mjs` เทียบทุกไฟล์ที่จะอัปโหลดกับที่ build รอบเดียวกันเขียน และเทียบซ้ำเป็น step สุดท้ายก่อนใช้ credential ค่า hash นี้เป็นของเครื่องที่ build ไม่ได้พิสูจน์สิ่งที่ Google รับหรือ build ต่อ
- ไม่เปลี่ยน trigger, สิทธิ์, secret หรือเป้าหมายของ `deploy.yml` และ PR checks ยังไม่มี secret
- ไม่ได้ทำให้ build output เหมือนกันทุก byte และยังไม่ได้พิสูจน์บน Google จริง รายละเอียดและข้อจำกัดอยู่ใน [functions-package.md](../REFERENCE/functions-package.md)

## 8. Release และ Rollback Rehearsal

Seed emulator ด้วยข้อมูลสังเคราะห์: แดชบอร์ดทั้งสองชนิดตามจำนวนจริง ณ วันซ้อม (เอาจาก status), ความลึกของโฟลเดอร์ตาม PR-0c, บัญชีทุก principal

รัน runbook ตามหัวข้อ 7.2 ทั้งชุดด้วย script จริง

Drill ทุกแถวในหัวข้อ 4.10 และจดเวลาที่ใช้

ฉีด fault: ปิด emulator กลาง migration แล้ว resume · เขียนพร้อมกันระหว่าง freeze (ต้องถูกปฏิเสธ) · ให้ข้อมูลมี CONFLICT แล้วต้องหยุด

บันทึกผลเป็นหลักฐานใน PR-5 และใน deployment.md § P0-1 Runbook

## 9. Timeline ใหม่

นับจากวันที่ 5 ม.ค. 2570 คิดราว 4 วันทำงานต่อสัปดาห์ เผื่อเวลารอ review

| ช่วง | งาน | เสร็จประมาณ |
|---|---|---|
| Dev A (0a–5) | ประมาณ 37 วันทำงาน + review |  |
| Rel-1 | hardening | กลาง ม.ค. |
| Rel-2 + rehearsal + drill |  | ต้น–กลาง ก.พ. |
| Window (A บน prod) |  | ปลาย ก.พ. 2570 |
| Internal Technical Pilot |  | ปลาย ก.พ. – ต้น มี.ค. |
| Dev B (B1–B4) ประมาณ 14 วัน + review + TC |  | ปลาย มี.ค. 2570 |
| Real User Pilot ข้ามบริษัท | 2 สัปดาห์ | ต้น–กลาง เม.ย. |
| เปิด 150 คน (เป็น wave) |  | ปลาย เม.ย. – พ.ค. 2570 |

ตัวที่เร่งได้: review ของ Codex และการตัดสินใจของคุณภายใน 1–2 วันต่อ PR, One Data ส่งข้อมูลขนานไปกับ dev · ตัวที่เร่งไม่ได้: rehearsal, drill และ Pilot ทั้งสองรอบ

## 10. แผน Go-Live v2

Internal Technical Pilot (หลัง A)

ผู้ทดสอบ: เฉพาะคนที่คุณอนุมัติเป็นลายลักษณ์อักษรว่าเห็นได้ทุกอย่างที่ยังเปิดอยู่หลัง A ได้แก่ ชื่อและ grant ของทุกแดชบอร์ดและโฟลเดอร์, groups.members[], และถ้าเป็น Mod จะเห็นผู้ใช้และอีเมลทุกบริษัทด้วย · ข้อเสนอ: IT + ทีม One Data ที่ดูแล PIC อยู่แล้ว

เกณฑ์เข้า: A + verify ผ่าน · backup และ PITR · livez + alert · runbook rollback ซ้อมแล้ว · ตรวจ IAM และ SA key แล้ว (รายชื่อ Owner/Editor, key ของ firebase-adminsdk-fbsvc ทั้งจำนวน อายุ ที่เก็บ, หมุน key ที่อยู่บนเครื่อง dev, ลบ key ที่ไม่ใช้) · OAuth consent ตรวจใน Console แล้ว

ขอบเขต: เปิดเฉพาะแดชบอร์ดที่ effective access (PR-0c) ยืนยันแล้ว

Real User Pilot ข้ามบริษัท (หลัง B)

เกณฑ์เข้า: B + R2 · rules test และ consistency test แสดงว่าไม่มี principal ใดเห็นเกินสิทธิ์ · effective-access audit ตรงกับ PIC สำหรับทุก tool ที่จะเปิด

การตรวจเทียบ PIC: CSV วันที่ 20 ต.ค. 2569 เป็นข้อมูลเก่า ใช้เป็นเกณฑ์ไม่ได้ · ต้องทำรอบใหม่ทุก wave:

ตั้ง grant

ดาวน์โหลด "สิทธิ์ทุกแดชบอร์ด" (ต้องปรับให้ใช้ effective access ที่รวมการสืบทอดจากโฟลเดอร์ด้วย)

One Data refresh PIC และผูก tool → แดชบอร์ด

ต้องได้ "เปิดได้ แต่ PIC ไม่ได้กำหนด" = 0

เปิดเฉพาะ tool ที่ผ่าน tool อื่นคงเป็น private

เปิด 150 คน

เกณฑ์ Go/No-Go เดิม + Real User Pilot ไม่มี Sev-1/2 + bulk invite มี throttle (P0-4) + คู่มือและ support พร้อม + การตรวจเทียบ PIC รอบล่าสุดผ่าน

## 11. Risk Register v2

| # | ความเสี่ยง | ระดับ | การรับมือ |
|---|---|---|---|
| V1 | ขอบเขตเพิ่มขึ้นมาก (การเขียนทั้งหมดย้ายไป server) ทำให้ timeline เลื่อน | 🔴 | แบ่ง PR, release หลัง flag และ Rel-1 ปล่อยได้ก่อน |
| V2 | client เปลี่ยนไปใช้ shared access check แล้วผู้ใช้เห็นแดชบอร์ดผ่านสิทธิ์โฟลเดอร์เพิ่มขึ้น | 🟡 | PR-0c รันก่อน และคุณรีวิวรายการที่จะเปลี่ยน |
| V3 | กฎ R1 ปฏิเสธการอ่านที่ยังจำเป็น | 🟡 | rules test ครบทุกหน้าจอ + rehearsal |
| V4 | Migration CONFLICT ระหว่าง window | 🟡 | plan ก่อน, หยุดอัตโนมัติ, ขยาย window ได้ |
| V5 | ยังไม่มีข้อมูลที่นิยามขอบเขต grant ของ Mod | 🔴 ขวาง 2e | D4 |
| V6 | ข้อยกเว้นใน workflows.test.ts เปิดช่องให้ PR เรียก Firebase จริง | 🟡 | allow เฉพาะ emulators:exec --project demo-* และยังห้าม secrets., deploy และ hosting:channel |
| V7 | users delete ยังเป็น client และไม่มี audit (#540) | 🟡 | ใช้ deactivate แทนจนกว่า #540 จะเสร็จ (ทำได้หลัง A) |
| V8 | URL ต้นทางที่ผู้ใช้เคยเห็นยังใช้ได้ถาวร | 🟡 ยอมรับ | เป็นนโยบายที่ต้นทาง ส่วนชีตอ่อนไหวควรแชร์แบบระบุชื่อ |
| V9 | การเรียก checkRevoked เพิ่ม latency (function อยู่ us-central1) | 🟢 | จำกัดเฉพาะ route ที่สำคัญ |

## 12. รายการที่ต้องให้คุณตัดสินใจ

D1 ยอมรับหลักการ v2 ให้การเขียน dashboards/folders ทั้งหมดไปทำที่ server ตั้งแต่ขั้น A หรือไม่ (ขอบเขตใหญ่ขึ้น แต่ตอบโจทย์ข้อ 1, 2 และ 4 ครบ)

D2 ใช้ migration แบบ copy+ตรวจ+contract ต่อเอกสารใน transaction เดียว (ตามที่เสนอ) แทนการแยกเป็นเฟส

D3 ลบแบบ tombstone (deletedDashboards) พร้อม Restore สำหรับ Admin: ระยะเก็บกี่วัน (เสนอ 30) และ purge ด้วยมือหรือตั้งเวลา

D4 โมเดลขอบเขตการให้สิทธิ์ของ Mod ต้องตัดสินก่อนเริ่ม 2e:

(ก) ให้ได้เฉพาะ user ที่อยู่บริษัทเดียวกับ Mod และกลุ่มที่ admin ระบุ

(ข) เพิ่ม allowedCompanies[] บนโฟลเดอร์ root ที่ assign ให้ Mod โดย admin เป็นผู้ตั้ง

(ค) Mod ให้สิทธิ์ไม่ได้เลยในช่วงแรก มีแค่ admin เท่านั้น — ง่ายและปลอดภัยที่สุด

D5 Mod archive แดชบอร์ด และเปิด inheritPermissions ในขอบเขตตัวเองได้หรือไม่

D6 ใช้ checkRevoked เฉพาะ route ที่เสนอ หรือใช้ทุก route

D7 ความลึกสูงสุดของโฟลเดอร์: ตัดสินหลังเห็นผล PR-0c และอนุมัติให้รัน PR-0c (อ่านอย่างเดียว) บน prod — แยกแล้วเป็น D7-A0 (สร้าง SA), D7-A (รันหนึ่งครั้ง) และ D7-B (ตัดสินความลึก) ดู [PR-0c.1](#pr-0c1-as-built)

D8 อนุมัติข้อยกเว้นแบบแคบใน workflows.test.ts สำหรับ emulator ใน CI

D9 ลำดับใน window: deploy R1 ก่อน release C1 (ตามที่แนะนำ ทำให้ช่วงที่แท็บเก่าเขียนได้เป็นศูนย์) หรือหลัง

D10 Rehearsal ใช้ข้อมูลสังเคราะห์อย่างเดียว (ตามที่แนะนำ) หรืออนุญาตให้ clone prod ไปไว้ใน database แยกของ project เดียวกัน (ซึ่งเป็นการเข้าถึงข้อมูลจริง)

D11 Backup: ใช้ collection migrationBackups อย่างเดียว หรือต้องการไฟล์เข้ารหัสบนเครื่องด้วย และใครเป็นผู้ถือ key

D12 รายชื่อผู้ทดสอบ Internal Technical Pilot ที่อนุญาตให้เห็นข้อมูลทั้งหมดที่ยังเปิดอยู่

D13 ยอมรับ timeline ใหม่ (Real User Pilot ต้น–กลาง เม.ย. และเปิด 150 คน ปลาย เม.ย.–พ.ค. 2570) หรือต้องการตัดขอบเขต (ข้อเสนอที่ตัดได้: เลื่อน 2c Restore และการตรวจสิทธิ์ iframe ซ้ำไปหลัง Go-Live)

ยังไม่ได้แก้ไฟล์ใดๆ รอคุณรีวิวก่อนเริ่ม Implementation
