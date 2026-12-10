# Contribution Workflow

How to contribute code to StreamHub using **Git Flow**.

## Git Flow Overview

StreamHub uses Git Flow branching model:

```text
main (production)
  └── merge PRs from develop (release cycles)
  
develop (staging)
  └── merge PRs from feat/* (feature development)
  
feat/feature-name (development)
  └── create from develop
  └── merge back to develop via PR
```

---

## Roles and handoffs

| Role | Responsibility |
| --- | --- |
| PM / Tester / Release Owner (human) | Defines scope and acceptance criteria, runs account-dependent acceptance tests, and authorizes the merge and production release separately. |
| Dev (Claude) | Implements the issue on a branch from `develop`, runs checks, and opens a Draft PR targeting `develop` when publishing is authorized. Addresses reviewer findings and reports the updated SHA. |
| Reviewer (Codex) | Independently reviews the diff at a named SHA, runs relevant checks, and reports findings and merge readiness. Sends fixes back to Dev unless the owner assigns implementation explicitly. |

### Review, merge and release

1. **PM → Dev.** Record the intended outcome, scope, acceptance criteria and test environment in the issue or task. For Rules changes, identify existing workflows that need to keep working.
2. **Dev → Reviewer.** Send the Draft PR link and head SHA, summary, actual checks and results (local and CI separately), unverified behavior, and release impact. Keep this evidence in the PR. Keep the PR in Draft until the owner decides it is ready.
3. **Reviewer → PM and Dev.** Review the named SHA for correctness, access control, existing data, concurrent writes and rollout risks as relevant. Report actionable findings with file references, checks run, and a verdict of ready for `develop` or changes required. Review any subsequent changes before giving a verdict for the new SHA. A review in chat does not fulfill GitHub's required approval.
4. **PM → `develop`.** After blockers are resolved and required checks and reviews pass, the owner decides whether to mark Ready and squash merge by PR. Use bypass only as an explicit exception with the reason recorded in the PR.
5. **Release Owner → `main`.** Approve release separately after reviewing all changes between `main` and `develop`. If a change requires the new app before tighter Firestore Rules, deploy server and frontend first, verify the new flow, then deploy Rules and verify the live ruleset. Follow the [deployment runbook](../OPERATIONS/deployment.md).
6. **Tester → acceptance record.** Record the result and environment of each check. Use staging or the Emulator where available, and approved test accounts and data for production checks. Close a test case after the required checks are verified. Distinguish a preview build from a browser test and a Rules source check from an Emulator test.

### Repository controls to configure

- Make `npm test` a required PR check. Add lint and typechecks as the relevant jobs are available, and consider Emulator coverage for Rules changes. Verify which checks are actually required before relying on them.
- Match required reviews on `develop` to reviewer availability. Keep a separate human release decision for `main`. Where available, give agent credentials branch and PR access without bypass or production deploy authority.
- Use squash for focused feature and revert PRs. For recurring releases from `develop` to `main`, consider a merge commit if branch rules permit it and preserving shared ancestry matters.

### Session prompts

**Dev (Claude)**

> Read `docs/CONTRIBUTING/workflow.md` and follow the Dev role. Implement [issue or task] using the given acceptance criteria. Work on a branch from `develop`. Run relevant checks and, if publication is authorized, open a Draft PR targeting `develop`. Share the PR and SHA, changes, results, unverified behavior, and release impact. Route reviewer feedback back through the PR and report the new SHA after fixes. Stop at Draft pending the owner's merge decision. Production release requires separate authorization.

**Reviewer (Codex)**

> Read `docs/CONTRIBUTING/workflow.md` and review [PR link] at [head SHA] against [issue and acceptance criteria]. Inspect the diff and relevant callers, run the checks needed to verify your findings, and report issues with file references. List checks run, gaps, and whether the SHA is ready for `develop`. Send findings to Dev for fixes. The owner handles merge and release decisions.

---

## Step 1: Clone Repository

```bash
git clone https://github.com/nnoikaeo/streamhub.git
cd streamhub
npm install
```

---

## Step 2: Start from Develop

Always start new features from the `develop` branch:

```bash
git checkout develop
git pull origin develop
```

---

## Step 3: Create Feature Branch

Create a feature branch from `develop`:

```bash
git checkout -b feat/your-feature-name
```

**Branch naming conventions:**

- `feat/feature-name` - New feature
- `fix/bug-name` - Bug fix
- `docs/topic` - Documentation
- `refactor/area` - Code refactoring
- `perf/optimization` - Performance improvement

---

## Step 4: Make Changes

Edit files and test locally:

```bash
npm run dev

# In another terminal
npm test                                         # report the actual result
npx eslint .                                      # baseline 0 — any problem is yours
npx vue-tsc --noEmit -p .nuxt/tsconfig.app.json   # must be 0; NOT -p tsconfig.json (checks nothing)
npx vue-tsc --noEmit -p tests/tsconfig.json       # must be 0; no .nuxt project covers tests/
npx vue-tsc --noEmit -p scripts/tsconfig.json     # must be 0; same gap, .ts only
```

---

## Step 5: Commit with Conventional Commits Format

Use meaningful commit messages following Conventional Commits:

```bash
git add .
git commit -m "feat(dashboard): add analytics page"
```

**Format:**

```text
<type>(<scope>): <subject>
```

**Types:**

- `feat:` New feature
- `fix:` Bug fix
- `docs:` Documentation
- `style:` Code formatting
- `refactor:` Code restructuring
- `perf:` Performance improvement
- `test:` Tests
- `chore:` Dependencies/build

**Examples:**

```bash
git commit -m "feat(dashboard): add analytics page"
git commit -m "fix(auth): handle OAuth timeout correctly"
git commit -m "docs: update installation guide"
git commit -m "refactor(components): simplify header logic"
```

---

## Step 6: Push Feature Branch

Push your feature branch to GitHub:

```bash
git push -u origin feat/your-feature-name
```

The `-u` flag sets up tracking (first time only).

---

## Step 7: Create Pull Request

1. Go to [StreamHub Repository](https://github.com/nnoikaeo/streamhub)
2. GitHub shows prompt: **"Compare & pull request"** - click it
3. **Verify PR settings:**
   - **Base:** `develop` (NOT main!)
   - **Compare:** `feat/your-feature-name`
4. Fill PR title and description:

```markdown
## Description
Brief description of what this PR does.

## Changes
- Added analytics page component
- Updated navigation to include analytics link
- Added documentation

## Type of Change
- [x] New feature
- [ ] Bug fix
- [ ] Documentation update

## Testing
Tested locally with `npm run dev`

## Checklist
- [x] Code follows style guide
- [x] Changes are focused and minimal
- [x] Documentation updated
- [ ] Tests added (if applicable)
```

1. Select **Create draft pull request** and send it for review with the head SHA.

---

## Step 8: Code Review & Approval

Follow the review handoff above. Resolve blocking findings and satisfy the branch's required checks and reviews before the owner marks the PR ready and merges it.

---

## Step 9: Merge to Develop

The owner uses **Squash and merge** in the PR for focused changes, including feature and revert PRs. A release from `develop` to `main` is a separate decision.

---

## Step 10: Cleanup

After merge, delete the feature branch:

```bash
# Delete locally
git branch -d feat/your-feature-name

# Delete on GitHub
git push origin --delete feat/your-feature-name

# Switch back to develop
git checkout develop
git pull origin develop
```

---

## Complete Workflow Example

Here's a complete example creating a Users page:

```bash
# 1. Start from develop
git checkout develop
git pull origin develop

# 2. Create feature branch
git checkout -b feat/users-page

# 3. Create component
touch app/pages/dashboard/users.vue
# Edit file with Users page logic

# 4. Test locally
npm run dev
# Visit http://localhost:3000/dashboard/users

# 5. Commit
git add .
git commit -m "feat(users): add users management page"

# 6. Push
git push -u origin feat/users-page

# 7. Create Draft PR on GitHub
# - Base: develop
# - Compare: feat/users-page
# - Add description

# 8. Review the head SHA and pass required checks and reviews

# 9. The owner marks Ready and squash-merges via the PR

# 10. Cleanup
git branch -d feat/users-page
git push origin --delete feat/users-page
```

---

## Tips for Success

✅ **DO:**

- Always start from `develop` branch
- Keep changes focused & small
- Write clear commit messages
- Test locally before pushing
- Update documentation if needed
- Be responsive to review feedback
- Use meaningful branch names

❌ **DON'T:**

- Push directly to `develop` (PRs required!)
- Mix multiple features in one PR
- Ignore linting errors
- Commit secrets (API keys, passwords)
- Force-push without good reason
- Leave feature branches hanging

---

## Common Workflows

### Adding a Feature

```bash
git checkout develop
git pull origin develop
git checkout -b feat/new-feature
# Make changes...
git add .
git commit -m "feat(scope): description"
git push -u origin feat/new-feature
# Create PR, get approval, merge, cleanup
```

### Fixing a Bug

```bash
git checkout develop
git pull origin develop
git checkout -b fix/bug-name
# Fix the bug...
git add .
git commit -m "fix(scope): description"
git push -u origin fix/bug-name
# Create PR, get approval, merge, cleanup
```

### Updating Documentation

```bash
git checkout develop
git pull origin develop
git checkout -b docs/topic
# Edit docs...
git add .
git commit -m "docs: description"
git push -u origin docs/topic
# Create PR, get approval, merge, cleanup
```

---

## Syncing With Develop

If `develop` has been updated while you're working:

```bash
# Fetch latest from GitHub
git fetch origin

# Rebase your branch on latest develop
git rebase origin/develop

# Force push your branch (safe, uses --force-with-lease)
git push origin feat/your-feature --force-with-lease
```

---

## Reverting a Commit

If you need to undo a commit:If you need to undo:

```bash
# Undo last commit (keep changes)
git reset --soft HEAD~1

# Undo last commit (discard changes)
git reset --hard HEAD~1

# Undo pushed commit (safe for public repos)
git revert <commit-hash>
git push origin feat/your-feature
```

---

## Questions?

- Ask in team Slack
- Comment on PR
- Create an issue

---

## See Also

- [Coding Standards](coding-standards.md)
- [Code Review](code-review.md)
