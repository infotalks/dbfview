## Claude Code -> Codex Handoff Protocol

Claude Code is the entry point and controller. It owns requirement analysis, design, task decomposition, review, QA, and retro.

Codex is the controlled implementation agent. It only implements code, fixes bugs, and adds tests according to a task file.

Before handing work to Codex:

1. If the request is a PRD, new module, multi-step feature, or cross-repo change, run `at-plan` first and approve the task graph in `.ai-dev/plans/<plan_id>/`.
2. Generate a task id: `T-YYYYMMDD-<slug>`.
3. For HEAVY tasks or STANDARD tasks touching APIs, data models, database, transactions, consistency, permissions, security, or cross-repo boundaries, run `at-design` first and reuse the same `task_id`.
4. Create `.claude/tmp/codex-task.md` from `codex-task-template.md`.
5. Put `task_id:` at the top of the task file.
6. Fill in `Goal`, `Context`, `Approved architecture decisions`, `Allowed files`, `Forbidden files`, `Acceptance criteria`, `Tests to run`, and `Stop conditions`.
7. Ensure `Allowed files` matches the repository `.codexallow`.
8. Run Codex only through:

```bash
codex-guard -f .claude/tmp/codex-task.md
```

Do not call `codex exec` directly for project work.

Run `codex-guard` only inside a concrete git worktree. If the project root is a non-git monorepo wrapper with multiple child repositories, do not use `--skip-git-repo-check`; split the work into one task per child git repository and run `codex-guard` from each child repository directory.

`codex-guard` calls Codex with `--sandbox workspace-write` by default, so Codex can edit files inside the current git worktree but cannot write outside it. Override only when there is a clear reason:

```bash
CODEX_GUARD_SANDBOX=read-only codex-guard -f .claude/tmp/codex-task.md
```

Codex must report back with:

```md
task_id: <same task id>

## Changed files
## Behavior changed
## Tests run
## Tests not run
## Risks
## Follow-up needed
```

Human approval is required for:

- database schema changes
- permission model changes
- security-sensitive logic
- payment logic
- production release
- data deletion
- broad refactors
- API contract changes
- PRD/module task decomposition boundaries, dependencies, repo placement, and acceptance criteria

Approved architecture decisions live in `.ai-dev/decisions/D-*.md`. Run `at-decisions-sync` to regenerate the managed `AT-DECISIONS` block below and `.ai-dev/decisions/index.json`. Do not hand-edit the managed decisions block.

Approved module plans live in `.ai-dev/plans/<plan_id>/`. Use `at-plan-ledger summary <plan_id>` and `at-plan-ledger ready <plan_id>` to resume a plan after a session interruption.

If implementation conflicts with requirements, design, or acceptance criteria, Codex must stop and report back instead of editing those documents.

<!-- AT-DECISIONS:START -->
## 已批准的架构决策(所有 Agent 不可违反)

> 本段由 at-decisions-sync 自动生成，请勿手改。改决策请编辑 .ai-dev/decisions/。

- [D-0001] 破坏性删除的键盘触发必须经二次确认（范围：前端所有破坏性操作的键盘快捷键（当前：删表）；机检：kbd-delete-goes-through-confirm）
- [D-0002] 全局删除键监听必须带焦点与弹窗护栏（范围：前端全局键盘监听中的破坏性快捷键（当前：删表的 Delete/Backspace）；机检：kbd-delete-has-focus-guard）
<!-- AT-DECISIONS:END -->
