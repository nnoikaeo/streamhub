# Code Review Process

How we review pull requests **and** keep documentation up-to-date.

## For Authors

### Before Submitting PR

- [ ] Tests pass: `npm test` (baseline 427) + build succeeds: `npm run build`
- [ ] Lint is clean: `npx eslint .` (baseline 0). Every violation is yours — fix it
- [ ] Typecheck is clean: `npx vue-tsc --noEmit -p .nuxt/tsconfig.app.json` (baseline is 0 — any error is yours)
- [ ] Tests typecheck too: `npx vue-tsc --noEmit -p tests/tsconfig.json` (baseline 0 — no `.nuxt/tsconfig.*` project covers `tests/`)
- [ ] Scripts typecheck too: `npx vue-tsc --noEmit -p scripts/tsconfig.json` (baseline 0 — `.ts` only; the `.mjs` scripts are deliberately out)
- [ ] No new `any`: caught values use the `shared/utils/errors.ts` helpers, data-layer generics get their type argument, and nothing is "fixed" with `as any` / `@ts-ignore` — see [Coding Standards § Avoiding `any`](coding-standards.md#avoiding-any)
- [ ] No console errors/warnings
- [ ] Commit messages are clear
- [ ] PR description explains changes
- [ ] Code follows [Coding Standards](coding-standards.md)
- [ ] **Doc Check:** ถ้าเพิ่ม/แก้ component → อัปเดต [COMPONENT_ARCHITECTURE.md](../DESIGN/COMPONENT_ARCHITECTURE.md)
- [ ] **Doc Check:** ถ้าเปลี่ยน design token/CSS → อัปเดต [DESIGN_SYSTEM.md](../DESIGN/DESIGN_SYSTEM.md)
- [ ] **Doc Check:** ถ้าเพิ่ม API endpoint → อัปเดต [roadmap.md](../OPERATIONS/roadmap.md)

### During Review

- Be open to feedback
- Respond to comments promptly
- Ask questions if unclear
- Update code based on feedback

### If Rejected

- Don't take it personally
- Read feedback carefully
- Ask for clarification
- Make requested changes
- Re-request review

---

## For Reviewers

### What to Check

1. **Code Quality**
   - Follows coding standards
   - No obvious bugs
   - Good variable names
   - Proper error handling

2. **Testing**
   - Changes tested locally
   - No breaking changes
   - Edge cases considered

3. **Documentation**
   - Comments where needed
   - PR description clear
   - Docs updated if needed

4. **Performance**
   - No unnecessary re-renders
   - Efficient queries
   - No memory leaks

5. **Security**
   - No secrets exposed
   - Input validated
   - Firebase rules respected

### Review Process

1. Dev sends the Draft PR, head SHA and check results.
2. Reviewer independently checks the diff and reports findings, validation gaps and merge readiness for that SHA.
3. Dev addresses findings and sends the updated SHA for review.
4. The owner authorizes merge to `develop` after the required checks and reviews pass. Production release is authorized separately.

See the [contribution workflow](workflow.md#roles-and-handoffs) for the role boundaries and handoff prompts.

### Providing Feedback

```text
✅ GOOD FEEDBACK
"This query could be optimized by adding 
an index on the email field. See 
Firestore docs for details."

❌ BAD FEEDBACK
"This is inefficient"
```

---

## Review Checklist

- [ ] Code follows project conventions
- [ ] No console.log() left behind
- [ ] No console errors
- [ ] Tests pass
- [ ] Documentation updated
- [ ] No security concerns
- [ ] Performance acceptable
- [ ] Commit messages clear

---

## 📄 Design Doc Review (Doc Drift Prevention)

Design docs ต้อง review เป็นรอบๆ เพื่อป้องกัน **doc drift** — เอกสารล้าสมัยไม่ตรงกับโค้ดจริง

### เมื่อไหร่ต้อง Review

| Trigger | ไฟล์ที่ต้องตรวจ |
|---------|----------------|
| **จบ Phase / Sprint** | ทุกไฟล์ (COMPONENT_ARCHITECTURE, DESIGN_SYSTEM, roadmap) |
| **เพิ่ม/ลบ Component** | [COMPONENT_ARCHITECTURE.md](../DESIGN/COMPONENT_ARCHITECTURE.md) |
| **เปลี่ยน CSS/Theme** | [DESIGN_SYSTEM.md](../DESIGN/DESIGN_SYSTEM.md) |
| **เพิ่ม API / Page** | [roadmap.md](../OPERATIONS/roadmap.md) |
| **ก่อน Release (develop→main)** | ทุกไฟล์ |

### Review Prompt (ใช้กับ Copilot)

```text
Review docs/DESIGN/COMPONENT_ARCHITECTURE.md ให้ตรงกับโค้ดจริงใน app/components/:
- Component ใหม่ที่ยังไม่มีในเอกสาร?
- Component ที่ถูกลบหรือเปลี่ยนชื่อ?
- Props/slots ที่เพิ่มใหม่?
- รัน `npm run docs:links` ก่อนเปิด PR (เอกสารไม่มีช่อง version/Last Updated แล้ว — git log คือวันที่จริง)
```

```text
Review docs/DESIGN/DESIGN_SYSTEM.md ให้ตรงกับ assets/css/:
- CSS variables ที่เพิ่ม/เปลี่ยน?
- utility class ใหม่ใน theme.css ที่ยังไม่ document?
- สีหรือ design token ใหม่?
```

### Phase Wrap-up Checklist

ทุกครั้งที่จบ Phase ให้ทำ:

- [ ] Review + อัปเดต COMPONENT_ARCHITECTURE.md (version bump)
- [ ] Review + อัปเดต DESIGN_SYSTEM.md (version bump)
- [ ] อัปเดต roadmap.md (mark phase completed)
- [ ] Archive completed plan docs → `docs/OPERATIONS/archive/`

---

## Approval & Merge

**Required:** 1 approval from maintainer

**Merging:**

```bash
# Maintainer merges (usually)
# Ensures clean history with rebase-and-merge
```

---

## Common Review Comments

### "Please rebase"

```bash
git fetch origin
git rebase origin/main
git push origin branch-name --force-with-lease
```

### "Add unit tests"

Create test file following pattern in guides.

### "Update docs"

Update relevant files in `docs/` folder.

---

## Disagreeing with Feedback

- Ask clarifying questions
- Provide reasoning
- Discuss in comments
- Maintainer makes final call

---

## Turnaround Time

- **Simple fixes:** 24 hours
- **Features:** 2-3 days
- **Large changes:** 1 week

---

## See Also

- [Workflow Guide](workflow.md)
- [Coding Standards](coding-standards.md)
