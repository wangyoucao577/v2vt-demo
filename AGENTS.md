# TingYi 会话入口

Codex 和 Claude Code 共用本页。默认 Codex 编码、Claude Code 独立验收，也可互换。
两个工具都可修改代码。权限边界按本次会话的角色和项目负责人的授权判断。

## 先读

- 私有资料根目录由 `TINGYI_PRIVATE_DIR` 指定，必须在仓库外。没有设置时先向项目负责人确认。
- 先读 `$TINGYI_PRIVATE_DIR/progress.md` 最后一条和 `git log -20`，再看 `git status`。
- 原始任务见 `$TINGYI_PRIVATE_DIR/brief.md`。若缺失，先找已有任务说明。找不到就记入进度并询问项目负责人。
- 第 1–4 节涵盖目标、资料、产品需求和界面。第 5–8 节涵盖约束、性能、诊断与恢复。
- 第 9 节规定阶段。第 10 节给出验收方法、逐项门槛和历史回归，通用要求同样生效。
- 第 11–12 节规定仓库、发布、权限及协作。第 13–15 节给出范围、完成条件和原始执行指令。
- 决策查 `docs/decisions/`（若存在），另见 `docs/architecture.md`、`docs/validation.md` 和 `docs/operations.md`。
- 看 `harness/features.json` 的条目和 `harness/evidence.md` 的等级与状态。验收会话另读 `harness/verifier.md`。

## 开始和结束

1. 运行 `scripts/session-start.sh`。失败先修复并重跑，再做本轮工作。
2. 只选一个尚未通过的条目。先按 `harness/progress-template.md` 在私有进度中写验证计划，再动代码。
3. 编码会话最多标 `READY FOR VERIFY`。仅独立验收会话能写 `PASS` 或 `FAIL`。
4. 结束时更新该条的 `status` 和 `evidence`，在私有 `progress.md` 追加完整交接记录。
5. 一个条目一个提交，经分支和 PR 提交。不要删除条目、降低门槛或覆盖他人的修改。

## 红线

- 不读、不写、不打印 Agora 凭据和完整 Token。真实调用只走已获授权的受保护服务。
- 每次启动真实 Agent 前先跑 `scripts/usage.sh --projected 预计分钟数`，检查 `scripts/agent-reaper`。
- 测试后主动停止并核实该 Agent 的权威终态，再按实际起止时间登记用量。残留未清先处理。
- 普通 CI 和启动检查不得调用真实 Agora。内部资料、原始数据和报告只放私有目录，公开清单只存脱敏引用。
- 不改系统配置。拿不准就停下，把问题写入私有进度的“待项目负责人确认”。
