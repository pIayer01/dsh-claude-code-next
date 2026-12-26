# 项目状态与路线图

> 面向用户的公开状态页；逐版本改动见 [CHANGELOG.md](CHANGELOG.md)。

## 当前版本

- **0.8.0**：适配 DSH 0.3 系列（`engines.dsh: ^0.3.0-rc.4`，实际在 **DSH 0.3.0-rc.4** 上验证）。
- DSH 0.1.x 请使用 0.6.0；DSH 0.2.x 目前没有受支持/已验证的版本组合。
- 随包 `cordis.patch.yml` 的默认配置是保守的：`permissionMode: acceptEdits`、不启用 `bypassPermissions`、不预设代理。
- `pathToClaudeCodeExecutable` 可以在 DSH Web 的「插件 → dsh-claude-code」详情页里直接填写或恢复自动探测（volatile 配置，保存后热更新，无需重启；持久化由 DSH 配置编辑器负责）。

## 已知限制

- **Claude Code 监控面板只列出后台委派**（`claude_code` 且 `run_in_background: true`）。前台 `claude_code` 调用直接返回结果，不出现在面板中（可在会话的工具卡片里查看）；DSH 自带的 subagent 也不属于该面板。
- **`claude_code_usage` 与面板额度栏依赖 Claude 订阅的本地缓存**（`~/.claude.json` 的 `cachedUsageUtilization` + `claude auth status --json`）。使用第三方 API/token 或兼容端点时，该缓存可能不存在或不更新，结果会降级为 `unknown` / 空数据；本插件不主动刷新缓存。
- **`costUsd` 是 Claude Agent SDK 返回的估算值**（`total_cost_usd`），不等于 Claude 订阅实扣，也不等于第三方 provider 的实际账单。
- 前台委派不进入后台任务系统，也没有 `jobId`；它的取消跟随 DSH 对当前工具调用的中断，不经过监控面板。后台任务可通过面板或 `job_kill` 取消。
- 任务记录只存在于当前 DSH 进程内（每会话保留最近 20 条后台任务），重启后列表为空。

## 路线图（未承诺）

- 前台委派纳入监控面板（需要先设计无 `jobId` 的任务生命周期、状态与取消语义）。
- 在第三方 Anthropic 兼容 provider 下提供更明确的用量/额度降级提示。
- 更多可测试的离线用例与文档示例。
