[![dsh-plugin](https://img.shields.io/badge/dsh--plugin-blue?logo=github)](https://github.com/topics/dsh-plugin) [![npm](https://img.shields.io/npm/v/dsh-claude-code)](https://www.npmjs.com/package/dsh-claude-code) [![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

# dsh-claude-code

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 工具插件：把**自包含的编码子任务**委派给本机的 **Claude Code**（通过官方 [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) 驱动 `claude` CLI）执行，结果回传给 DSH。DSH 是 leader，Claude Code 是 worker。

> **兼容性**
> - **声明范围**：`engines.dsh: ^0.3.0-rc.4`，即 DSH **0.3 系列**（按 DSH 的 includePrerelease 判定约为 `>=0.3.0-rc.4 <0.4.0`）；不承诺 DSH 0.4+。
> - **实际验证**：仅在 **DSH 0.3.0-rc.4** 上验证。
> - **旧版本**：DSH 0.1.x 请使用 **0.6.0**（最后一个适配 0.1.x 的版本）；DSH 0.2.x 目前**没有**受支持或已验证的本插件版本（0.8.0 的 `engines.dsh` 不接受 0.2.x，0.6.0 面向 0.1.x 编写且未针对 0.2.x 适配）。

- 走官方 Claude Agent SDK 启动本机 `claude` CLI；本插件**不直接读取或提取 OAuth token**（不打开 `~/.claude/.credentials.json`），也不直连 Anthropic API。
- **认证、模型与计费取决于你本机的 Claude Code / Agent SDK 配置**：可以是 Claude 订阅，也可以是 Anthropic API key，或你通过环境变量 / Claude 设置接入的 Anthropic 兼容端点。第三方端点可能把 `haiku` / `sonnet` / `opus` 等别名映射到自己的模型（例如某些兼容端点把 `haiku` / `sonnet` 映射为 Flash、`opus` 映射为 Pro），具体以该 provider 的文档为准。**不要提交任何 API key、token 或密钥到仓库或插件配置。**
- **适配 DSH 0.3**：已迁移到 0.3 的 jobs seam、客户端 jobs 名册、React 19 Web shell 与 `ValueSchemaSpec` 工具 schema，并补充覆盖前台/后台委派、可执行文件探测和插件配置界面的离线测试。
- **Claude Code 可执行文件可自动探测，也可手动选择**：不设路径时按「VS Code 系扩展内置二进制 → Claude Agent SDK 自带平台二进制 → PATH 上的 `claude`」探测；也可在 DSH Web 的「插件 → dsh-claude-code」详情页填写或清空 `pathToClaudeCodeExecutable`，保存后热更新、无需重启。还支持单次调用覆盖以及 `~`、`%VAR%`、`${VAR}` 展开。
- 内置 **claude-code-delegation skill**（Leader-Worker 委派 SOP），装好即出现在技能目录。
- 支持 **resume** 跨轮记忆：把上次返回的 `sessionId` 传回，Claude Code 会记住之前的上下文，适合多轮迭代。
- 支持 **后台异步任务**：`run_in_background: true` 立即返回 `jobId`，用 DSH 自带的 `job_output` 流式读取实时输出。
- 内置 **Claude Code 监控面板**：会话头「对话 / 轨迹」右边多一个 **Claude Code** 标签页（只显示通过 `run_in_background: true` 启动的**后台委派**），含紧凑单行额度栏 + 横向滚动的任务 tab 条 + 原生风格实时输出 + 一键取消（Web 端）。前台 `claude_code` 调用不进入该面板。
- 内置 **claude_code_usage 工具**：读取本机 Claude 订阅的额度缓存（`~/.claude.json` 的 `cachedUsageUtilization` + `claude auth status --json`），派活前先看一眼；使用第三方 API/token 或没有该缓存时可能返回 `unknown` / 空数据。
- 支持 **结构化输出**（`outputSchema`）、**成本上限**（`maxBudgetUsd`，基于 SDK 的估算费用）、**追加系统提示**（`appendSystemPrompt`）与**自定义 subagents**。

## 安装（用户侧）

需要 DSH 0.3 系列（本版本在 0.3.0-rc.4 上验证；`dsh --version` 可查）。

```bash
# 方式一（最简单，自动接线）：通过 dsh 插件命令安装
dsh plugin --profile web add dsh-claude-code

# 本地开发/从仓库安装：直接指向仓库目录（pnpm link）
dsh plugin --profile web add /path/to/dsh-claude-code

# 方式二：手动装进 profile
cd ~/.dsh/profiles/<你的profile>
pnpm add dsh-claude-code
# 然后在同一目录的 cordis.patch.yml 里加上：
# - insert:
#     - id: claude-code
#       name: 'dsh-claude-code'
```

插件自带 `cordis.patch.yml`（`dsh.bundle` manifest），`dsh plugin add` 会用它自动接线；默认配置是保守的：`permissionMode: acceptEdits`、不开启 `bypassPermissions`、不设置代理、不固定可执行文件路径。

装完后如果 DSH 界面没有出现新的标签页 / 设置项，请重启一次 `dsh`（DSH 0.3 的 client HMR 会跟踪已加载插件 bundle 的重建，但安装、重装或修改 `package.json` 的 `dsh.client` 声明后，包元数据需要条目重启或 Host 重启才会重新读取）。

接线示例（带配置）：

```yaml
- insert:
    - id: claude-code
      name: 'dsh-claude-code'
      config:
        model: sonnet                # sonnet | opus | haiku | 完整 id
        permissionMode: acceptEdits  # default | acceptEdits | bypassPermissions | plan | dontAsk | auto
        maxTurns: 100
        timeoutMs: 7200000            # 硬超时 2h（默认值；warnTimeoutMs=1h 会先发面板告警）
        # 可选：claude 可执行文件路径。不设时自动探测：VS Code 系扩展内置二进制 → SDK 内置二进制 → PATH 上的 claude
        # （~、%VAR%、${VAR} 会被展开；Windows 上请指到原生 .exe/.com，比如 VS Code 扩展的 claude.exe；
        #   显式指到 .cmd/.bat/.ps1 壳会被拒绝）
        # 也可以在 DSH Web 的「插件 → dsh-claude-code」详情页里直接填写，保存即时生效
        # pathToClaudeCodeExecutable: C:/Users/you/.vscode/extensions/anthropic.claude-code-2.1.358-win32-x64/resources/native-binary/claude.exe  # 版本号仅为示例
        # 可选：成本上限（按 SDK 的估算费用计算）与追加指令
        # maxBudgetUsd: 2
        # appendSystemPrompt: 始终用中文写提交信息；不要碰 lib/ 目录。
        # 可选：出网 IP 是数据中心 IP 时走本地代理（Anthropic 返回 403 时的解法）
        # proxy: http://127.0.0.1:7890
        # 可选：自定义 subagents（Claude Code 内可被 Agent 工具调用）
        # subagents:
        #   reviewer:
        #     description: 复核刚写完的补丁，找出 bug 与风格问题
        #     prompt: 你是严格的代码复核者，只报真实问题，按严重度排序。
        #     tools: [Read, Grep, Glob]
        #     model: sonnet
```

## 配置项

| 字段 | 默认 | 说明 |
|---|---|---|
| `model` | `sonnet` | 兜底 Claude 模型别名或完整 id（`followMainModel` 开且主会话是 Claude 模型时由主会话模型映射） |
| `followMainModel` | `true` | 委派模型默认跟随调用方主会话当前模型（fable→opus、opus→sonnet、sonnet→sonnet）；显式 `model` 参数始终优先 |
| `followMainEffort` | `true` | 委派思考强度默认跟随调用方主会话的档位；显式 `effort` 参数始终优先 |
| `permissionMode` | `acceptEdits` | Claude Code 权限模式。`acceptEdits` 自动放行文件编辑；`auto` 由分类器自动批/拒；`bypassPermissions` 完全免确认（需信任，且要开下面的开关） |
| `maxTurns` | `100` | 每次任务 Claude Code 最多跑多少轮 |
| `timeoutMs` | `7200000` | 单次调用的硬超时（ms，2h；后台任务同样受它约束，到点中止并以 `failed` 收尾） |
| `warnTimeoutMs` | `3600000` | 运行超过这么久（ms，1h）后在面板事件流发一次告警，**不中止**；0 关闭 |
| `warnIntervalMs` | `1800000` | 超过 `warnTimeoutMs` 后每隔这么久（ms，30min）重复告警；0 关闭重复 |
| `cwd` | 调用方会话工作目录 | Claude Code 工作目录。优先级：显式参数 > 本配置 > 调用方会话当前工作目录（DSH 0.3 `ctx.workingDirectory.get(session)`）> `process.cwd()` |
| `allowedTools` | 未设 | 允许的 Claude Code 内置工具名列表 |
| `pathToClaudeCodeExecutable` | 自动探测 | claude 可执行文件路径（显式指定优先）。不设时的探测顺序：VS Code 系扩展内置 native binary（`anthropic.claude-code-<版本>-<平台>/resources/native-binary/claude[.exe]`，装了多个版本取最高版本；覆盖 VS Code / Insiders / VSCodium / Cursor / Windsurf / vscode-server 的扩展目录）→ Claude Agent SDK 自带平台二进制 → PATH 上的 `claude`。支持 `~`、`%VAR%`、`${VAR}` 展开和去掉外层引号。Windows 上 PATH 探测接受原生 `.exe`/`.com`；显式配置 `.cmd`/`.bat`/`.ps1` 壳会被拒绝并给出明确报错（SDK 无法直接 spawn 壳）。**可在 DSH Web 的「插件 → dsh-claude-code」详情页的「Claude Code 可执行文件」输入框直接填写或恢复自动探测**：该字段是 volatile 配置，保存后热更新到运行中的插件，下一次 `claude_code` 工具调用立即使用新值（`claude_code_usage` 工具每次现读；面板额度栏受 host 约 10 秒短缓存影响，最多延迟约 10 秒），无需重启。持久化由 DSH 配置编辑器负责：通常写到当前 profile 的 `cordis.patch.yml`；若已有 home 层（`~/.dsh/cordis.patch.yml`）overrides 该条目则写到 home；被更高优先级层覆盖时写入可能被拒绝并报错 |
| `effort` | `high` | 兜底思考强度：`low`/`medium`/`high`/`xhigh`/`max`（`followMainEffort` 开且主会话档位有效时由主会话档位决定） |
| `maxThinkingTokens` | 未设 | 思考 token 预算上限（旧参数，建议改用 `thinkingMode`） |
| `thinkingMode` | 未设 | 思考模式：`adaptive`（Claude 自己决定思考量）或 `disabled`（关闭扩展思考）；不设即用 SDK 默认 |
| `maxBudgetUsd` | 未设 | 单次任务的美元预算上限（按 SDK 的估算费用计算，达到即停；不等于订阅实扣或第三方实际账单） |
| `appendSystemPrompt` | 未设 | 追加到 Claude Code 默认系统提示后面的额外指令 |
| `allowDangerouslySkipPermissions` | `false` | 有意的安全开关；不开时 `permissionMode: bypassPermissions` 会被直接拒绝 |
| `proxy` | 未设 | 给 claude 子进程设置的 HTTP 代理（如 `http://127.0.0.1:7890`），写入其 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`（`NO_PROXY` 保留 localhost 直连）；出网 IP 是数据中心 IP、Anthropic 返回 403 时用它 |
| `subagents` | 未设 | 自定义 subagent 表：名称 → `{ description, prompt, tools?, disallowedTools?, model?, maxTurns?, initialPrompt?, background? }`，注册到 Claude Code 的 Agent 工具 |

### claude 可执行文件从哪来

插件不硬编码任何机器路径，按下面的顺序选一个可执行文件（每次 `claude_code` 调用时重新判定，扩展升级后无需重启）：

1. 显式 `pathToClaudeCodeExecutable`（插件配置或本次 `claude_code` 调用参数）——写了就用它，找不到文件或不是可执行文件会直接报错；Windows 上显式指到 `.cmd`/`.bat`/`.ps1` 壳会被明确拒绝；
2. 已安装的 VS Code 系 Claude Code 扩展自带的 native binary：`~/.vscode/extensions/anthropic.claude-code-<版本>-<平台>/resources/native-binary/claude.exe`（macOS/Linux 为 `claude`；Insiders / VSCodium / Cursor / Windsurf / vscode-server 的扩展目录也会查，多版本取最高版本）；
3. `@anthropic-ai/claude-agent-sdk` 自带的平台二进制（例如 Windows 的 `@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe`）；
4. PATH 上的 `claude`。Windows 上优先原生 `.exe`/`.com`；如果 PATH 上只有 `.cmd`/`.bat` 等脚本壳，**不会**把该壳传给 SDK（SDK 无法直接 spawn 壳），而是让 SDK 使用自己的默认行为——若 SDK 自带的平台二进制也不可用，调用会以可执行文件缺失类错误失败，并不会自动改走那个壳。`claude_code_usage` 的 `claude auth status --json` 探测仍可以通过 shell 执行该壳。

想手动指定（例如固定某个版本）**推荐在 DSH Web 界面里改**：左侧「插件」→ 打开 `dsh-claude-code` 详情页 →「Claude Code 可执行文件」区块，在输入框里填路径后点「保存」；区块标题会从「当前：自动探测」变成「当前指定：…」。点「恢复自动探测」或清空输入框保存即回到自动探测。保存后立即生效（无需重启），持久化位置由 DSH 配置编辑器决定（见上表 `pathToClaudeCodeExecutable` 行）。

也可以在 profile 的 `cordis.patch.yml` 里直接写 profile override，但请注意：**DSH 的 patch 对 `config` 是整体替换，不会与随包 `cordis.patch.yml` 的 config 深合并**。只写一个字段会把随包配置里其他字段全部丢掉并回退到 schema 默认值（UI 的 settings 保存是保留完整 raw config 后只改一个字段，因此两者不等价）。要用手写 override，就写出你想保留的全部字段：

```yaml
# 注意：这一行会整体取代随包 cordis.patch.yml 里的 config；没写的字段回到 schema 默认值。
- id: claude-code
  name: dsh-claude-code
  config:
    model: sonnet
    permissionMode: acceptEdits
    maxTurns: 100
    timeoutMs: 7200000
    pathToClaudeCodeExecutable: C:/Users/you/.vscode/extensions/anthropic.claude-code-2.1.358-win32-x64/resources/native-binary/claude.exe  # 版本号仅为示例
    # 也支持 ~ 和 %USERPROFILE% / ${USERPROFILE}
    # pathToClaudeCodeExecutable: ~/.vscode/extensions/anthropic.claude-code-2.1.358-win32-x64/resources/native-binary/claude.exe
```

一次性的单次覆盖仍可用 `claude_code` 的 `pathToClaudeCodeExecutable` 参数（只影响那一次调用）。

## 工具一览（模型可见）

| 工具 | 说明 |
|---|---|
| `claude_code` | 把一个自包含编码任务委派给本机 Claude Code（通过官方 Claude Agent SDK）；前台返回最终文本，`run_in_background: true` 返回 `jobId` |
| `claude_code_usage` | 读取本机 Claude 订阅的额度缓存（5 小时 / 7 天窗口百分比、重置时间、各 limit 严重度、订阅档位）；纯本地读取、不发起模型请求；第三方 provider 或没有缓存时可能返回 `unknown` / 空数据 |

### `claude_code` 参数

| 参数 | 说明 |
|---|---|
| `task`（必填） | 自包含任务描述（目标、文件、约束、验收） |
| `cwd` / `model` / `permissionMode` / `maxTurns` / `allowedTools` / `effort` / `maxThinkingTokens` | 覆盖插件配置 |
| `pathToClaudeCodeExecutable` | 本次调用的 claude 可执行文件路径（覆盖插件配置；同样支持 `~`、`%VAR%`、`${VAR}` 展开与去引号） |
| `resume` | 传上次返回的 `sessionId`，续接那个 Claude Code 会话（记住之前的上下文） |
| `run_in_background` | `true` = 转成 DSH 后台任务，立即返回 `{ kind: "background", jobId }` |
| `thinkingMode` | 本次调用的思考模式：`adaptive` / `disabled` |
| `maxBudgetUsd` | 本次调用的美元预算上限（按 SDK 估算费用） |
| `appendSystemPrompt` | 本次调用追加到默认系统提示的额外指令 |
| `outputSchema` | JSON Schema 对象；给了就让 Claude Code 产出结构化结果，回到 `structuredOutput` |
| `proxy` | 本次调用用的 HTTP 代理（覆盖插件配置的 `proxy`） |
| `timeoutMs` / `warnTimeoutMs` / `warnIntervalMs` | 本次调用的超时与告警覆盖（见配置项） |

返回：最终结果文本 + `sessionId` + token 用量 + `costUsd`（**SDK 返回的估算费用** `total_cost_usd`，不等于订阅实扣或第三方实际账单）+ 用到的工具 + `durationMs` / `numTurns`（有 `outputSchema` 时还有 `structuredOutput`）。

### `claude_code_usage` 参数

| 参数 | 说明 |
|---|---|
| `staleAfterMinutes` | 缓存超过多少分钟就标记 `maybeStale`，默认 30 |
| `forceRefresh` | 占位参数：主动刷新不在本插件中实现，传了只会多一条 warning |

返回：`ok` / `loggedIn` / `subscription`（`type`、`rateLimitTier`、`billingType`）/ `fiveHour` / `sevenDay` / `limits[]` / `spend` / `extraUsage` / `cache`（`fetchedAt`、`ageMinutes`、`maybeStale`）/ `advice`（`normal` / `caution` / `blocked` / `unknown`）/ `warnings[]`。

数据源是 `claude` CLI 自己写在 `~/.claude.json` 的 `cachedUsageUtilization` 缓存 + `claude auth status --json` 的登录态。**不读 `~/.claude/.credentials.json`，不直连 API，输出里不含邮箱 / 账号 uuid / token 等任何账号标识**。它是 CLI 的缓存，不是实时配额：以 Claude 订阅方式运行时，CLI 通常会在会话后更新它，但本插件不主动刷新，是否更新 / 是否有数据取决于所用 CLI 和 provider——使用第三方 API/token 或兼容端点时可能没有这个缓存或字段为空，此时 `advice` 为 `unknown` 并给出 warning；超过 `staleAfterMinutes` 会如实标注"N 分钟前的缓存"。CLI 升级改结构时字段会降级成 `null` 并给 warning，不会报错。

## 用法示例

```json
// 第一轮
{ "task": "修复 src/parser.ts 里 parse() 对空输入的崩溃，并加一个单元测试", "cwd": "/path/to/repo" }
// → { "ok": true, "output": "…", "sessionId": "abc-123" }

// 第二轮（迭代同一任务，带记忆）
{ "task": "上一步的修复里你漏了边界情况 X，补上并重跑测试", "resume": "abc-123" }
```

## 后台异步任务

长任务不必阻塞当前这轮对话：传 `run_in_background: true`，工具立刻返回 `jobId`，任务在 DSH 的后台任务系统里跑。

```json
// 1) 派后台任务
{ "task": "把 src/ 全量迁移到新的 logger API，跑通 npm run build", "run_in_background": true }
// → { "kind": "background", "jobId": "claude-code-3f2a9c1b7d4e5f60" }（DSH 0.3 的 jobId 为 `claude-code-<16位十六进制>`）

// 2) 增量读实时输出（每次只返回上次之后的新内容；注意工具参数是 snake_case 的 job_id）
job_output { "job_id": "claude-code-3f2a9c1b7d4e5f60" }

// 3) 看在跑的任务 / 取消
job_list {}
job_kill { "job_id": "claude-code-3f2a9c1b7d4e5f60" }
```

- 任务注册在 DSH 0.3 的 jobs 服务上（`kind: 'claude-code'`，`owner` 为发起会话，附带 `toolCall` 调用信息）；实时输出由 producer 通过 `JobHandle.append` 写入 jobs registry 的输出环，供模型侧的 `job_output` 与完成通知读取（`claude_code` 返回字段仍是 camelCase 的 `jobId`，但 `dsh-tool-jobs` 的 `job_output` / `job_kill` 参数名是 `job_id`）。监控面板不读 registry 输出环，而是读插件自己的 tracker 镜像（`claudeCode/readOutput` / `readEvents`，绝对 offset），所以不会占用模型的 `job_output` 游标。
- 实时输出来自 SDK 的 `includePartialMessages`，包含 Claude Code 的增量文本和 `[tool] Name` 调用标记；有文本增量时终态不再重复携带 `result`，仅在没有增量（如纯结构化输出）时由 `JobOutcome.result` 交付最终文本。
- 任务结束时 DSH 自动推送完成通知，不用轮询；结束状态为 `completed` / `failed` / `killed`。
- 后台任务同样受 `timeoutMs` 约束，超时自动中止并以 `failed` 收尾（已产生的实时输出会保留）。
- `job_output` / `job_list` / `job_kill` 与完成通知由 DSH 的 `dsh-tool-jobs` 提供；没装它时后台模式会直接报 `background jobs unavailable: load @deepseek-ai/dsh-tool-jobs`。

## Claude Code 监控面板（Web 端）

装好并启用插件后（若页面未更新请重启 DSH），会话顶部「对话 / 轨迹」右边会多一个 **Claude Code** 标签页，点开整个会话体变成监控面板。

> **范围说明**：面板只显示通过 `claude_code` 且 `run_in_background: true` 启动的**后台委派**（它们注册在 DSH 后台任务系统里，有 `jobId`、状态和可取消的生命周期）。前台 `claude_code` 调用是同步返回的，**不会**出现在面板里——请在会话的工具卡片中查看其结果，必要时查看 Claude Code 自己的会话记录（`~/.claude/projects/`）。DSH 内部 subagent 也不属于 Claude Code 面板。

- **顶部额度栏（紧凑单行）**：默认只占一行 —— 订阅档位（如 `Claude Max · 20x`）+ `5h 2% · 7d 3%` 百分比 + 正常 / 注意 / 已阻塞状态徽标 + 刷新按钮；点这一行展开，才显示 5 小时 / 7 天两条进度条（重置时间，≥50% 转黄、≥80% 转红）、模型专项徽标（如 `Fable 0%`）和缓存年龄。数据来自 claude CLI 自己的本地缓存（和 `claude_code_usage` 工具同源）；刷新只是重新向 host 读取缓存与 `claude auth status`，不会发起模型请求，不会消耗模型额度。挂载时读一次，之后每 5 分钟一次；host 侧对额度读取有约 10 秒的短缓存，所以切换 `pathToClaudeCodeExecutable` 后面板额度栏最多可能有约 10 秒延迟（`claude_code_usage` 工具直调则每次现读）。使用第三方 provider 或没有订阅缓存时，额度栏会降级显示无数据 / `unknown`。
- **上方任务 tab 条**：本会话的**后台** `claude-code` 委派（`run_in_background: true`），一个任务一个 tab（状态色点 —— 运行中蓝色呼吸、已完成绿、已失败红、已取消灰 —— 加单行截断标题）；运行中在前（按开始时间），已结束按新到旧；任务多到放不下时 tab 条横向滚动。状态由 DSH 0.3 的客户端任务名册 `ctx.jobs`（`@deepseek-ai/dsh-api-job-controller` 的 `watchRows` 订阅 + `state` 快照）驱动，不轮询。
- **任务详情弹框**：每个 tab 上的 `ⓘ` 打开弹框（ESC / 点遮罩 / 关闭按钮都能关），里面是完整任务全文、模型、状态、开始 / 结束时间、耗时、费用（SDK 估算）、轮数、Claude 会话 id（可复制）和失败原因；缺省字段显示 `-`。点 `ⓘ` 不会切换选中的任务。
- **下方 Claude Code 窗口**：统计条（jobId / 状态 / 轮数 / 费用 / 耗时）+ **原生风格输出**——助手文本**直接按 Markdown 预览**（标题 / 粗体斜体 / 行内代码 / 代码块 / 有序无序列表 / 引用 / 分隔线 / 链接，每块右下角可切「原文 / 预览」；零依赖手写渲染器，全部走 React 文本节点、不用 `innerHTML`，链接只放行 `http(s):` 且 `target=_blank rel=noopener noreferrer`），思考块默认折叠成一行 `💭`（点开看全文），每次工具调用是一张卡片（工具名徽标按名字着色 + 参数 JSON 单行、点开展开为格式化全文），工具结果缩进挂在这张卡片下面（长结果截断 + 展开），任务结束是一条 `✅ 完成 · $0.13 · 12 turns · 3m20s` 摘要（费用为 SDK 估算值）；贴底自动滚动、上滚即暂停并给「↓ 回到底部」。没有结构化事件的任务（例如首个块之前就失败）回落到等宽文本流。
- **操作**：取消（二次确认）、复制输出、复制 Claude 会话 id（可直接当 `resume` 用）。
- 实时输出只在「面板打开 + 选中任务还在跑」时每秒拉一次增量（结构化事件与文本流各自一个绝对游标），任务进终态后补拉一次收尾。前台委派不经过这个链路，也没有 jobId 可取消；它的取消跟随 DSH 对当前工具调用的中断。
- 面板的读取走**绝对 offset**，和模型侧 `job_output` 的游标完全独立——你在面板里看输出不会偷走模型的字节。面板取消走插件自己的中止通道，任务照常以 `killed` 结算，**模型仍然会收到完成通知**。
- 后台任务记录只存在于当前 DSH 进程内（每会话保留最近 20 条已结束任务），重启后列表为空；历史结果看对话里的工具卡片。
- 标签页在 tab 条里的位置由 `conversation.view` 列表槽的 `order` 决定（DSH 0.3 按 priority 再按 `order` 排序；内置 chat=0、trajectory=10，本插件 `order: 100`），所以排在「轨迹」右边；只有 `order` 相同时才按注册顺序。
- 给已装好的插件补上 / 重建 Web 半边：DSH 0.3 的 client HMR 会跟踪 `lib/client.js` 的重建并更新模块图；如果修改了 `package.json` 的 `dsh.client` 声明、重装插件后页面仍未出现该标签页，请重启 DSH（或停用再启用该插件）。

## 错误诊断

调用前会做一次同步预检，常见问题给的是可直接照做的提示：

| 现象 | 处理 |
|---|---|
| `claude executable not found` | 自动探测（VS Code 扩展 → SDK 内置 → PATH）没找到可执行文件：把 `pathToClaudeCodeExecutable`（插件配置或本次参数）指到正确的 `claude.exe` / `claude`，或 `npm install -g @anthropic-ai/claude-code` |
| `pathToClaudeCodeExecutable points to a script` | Windows 上显式指到了 `.cmd` / `.bat` / `.ps1` 壳：SDK 无法直接 spawn 壳，改指原生 `claude.exe`/`claude.com`（如 VS Code 扩展的 `resources/native-binary/claude.exe`） |
| `cwd does not exist or is not a directory` | `cwd` 写错或目录不存在，改成存在的绝对路径 |
| 认证失败 | 按你的 Claude Code 配置检查登录或凭据：订阅用户在终端手动跑一次 `claude` 完成登录；使用 API key / 第三方端点的用户检查对应环境变量或 Claude 设置 |
| 计费错误 | 检查你所用 provider（Claude 订阅 / API / 第三方端点）的计费状态与额度 |
| 限流 / 过载 | 稍后重试；必要时降 `effort` 或拆小任务 |
| 403（出网 IP 是数据中心 IP） | 在插件配置里设 `proxy`（如 `http://127.0.0.1:7890`，指向本地代理），或给 **DSH 进程**设置 `HTTPS_PROXY` / `HTTP_PROXY` 后重启 dsh 再调用 |
| `bypassPermissions` 被拒 | 这是有意的安全开关：在插件配置里显式设 `allowDangerouslySkipPermissions: true`，或改用 `acceptEdits` / `auto` |
| 达到 `maxBudgetUsd` | 调高预算或缩小任务范围（按 SDK 估算费用计算） |
| `resume` 的会话已被清理 | 去掉 `resume` 重新发起一次 |

## 认证、计费与合规

- 本插件通过官方 Claude Agent SDK 启动本机 `claude` CLI，不绕过 Claude Code 的认证流程；不直接读取 `~/.claude/.credentials.json`，不提取或转发 OAuth token，也不直连 Anthropic API。
- 认证方式、可用模型、实际计费由你本机的 Claude Code / Agent SDK 配置和所用 provider 决定（Claude 订阅、Anthropic API key，或第三方 Anthropic 兼容端点）。请遵守所使用 provider 的条款；本插件不对账号状态、合规性或任何具体计费结果作保证。
- 本插件不是「把 Claude 当 DSH 的裸模型适配器」的方案，也不提供任何绕过 provider 计费或认证的机制。
- 不要把 API key、token 或账号凭据写进仓库、issue、插件配置或日志。

## 开发

```bash
npm install --legacy-peer-deps
npm run build       # node 半边 tsc → lib/，client 半边 esbuild → lib/client.js，再断言产物齐全
npm run typecheck   # 两个 tsconfig 都查（node + client）
npm test            # 离线测试：委派默认值断言 + 运行时 smoke（mock SDK / 真 LocalJobRegistry / client bundle）
```

离线运行时测试（`scripts/test-runtime.mjs`，23 个用例）需要 Node 的 `--experimental-test-module-mocks`（`npm test` 已带），并先 `npm run build` 出 `lib/`。

两个半边：

| 半边 | 入口 | 产物 | 构建 |
|---|---|---|---|
| node（Host） | `src/index.ts`（+ `tracker.ts` / `remote.ts` / `usage.ts` / `executable.ts`） | `lib/*.js` + `lib/types/**` | `tsc -p tsconfig.json` |
| client（Web） | `src/client/index.ts` | `lib/client.js`（单文件 CJS，外层包 `window.__ModuleLoader__.load({ id: "dsh-claude-code", … })`） | `tsc -p tsconfig.client.json`（只出 d.ts）+ `scripts/build-client.mjs`（esbuild） |

client bundle 只允许 `require` DSH 0.3 浏览器模块表能同步解析的模块（静态平台模块 `@deepseek-ai/cordis`、`zod`、`@deepseek-ai/dsh-client-store`，以及 `@deepseek-ai/dsh-client-ui-react` 提供的 React 19：`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@tanstack/react-virtual`）；当前 bundle 实际只 `require` `react` 与 `react/jsx-runtime`。构建脚本会断言这一点，其余依赖必须打进 bundle。

## 发布

```bash
npm login
npm publish         # publishConfig.access 已设 public
```

GitHub 仓库：<https://github.com/pIayer01/dsh-claude-code-next>。建议给仓库打 **dsh-plugin** topic，即可出现在 github.com/topics/dsh-plugin。

## 注意

- 每次委派的耗时与延迟主要取决于任务规模和所用 provider；小任务通常也要数秒到十几秒起步，只适合"完整子任务"。
- `costUsd` / 面板里的费用是 Claude Agent SDK 的**估算值**，不等于 Claude 订阅实扣，也不等于第三方 provider（例如把 Claude 别名映射到自家模型的兼容端点）的实际账单。
- Claude Code 自己执行工具，DSH 的沙箱/权限不套在它的工具调用上——请把 `cwd` 与 `permissionMode` 收敛到信任范围。

## 鸣谢

- 感谢 [@zhangjunjesse](https://github.com/zhangjunjesse) 创建并维护原项目 [dsh-claude-code](https://github.com/zhangjunjesse/dsh-claude-code)。本项目的 DSH 0.3 适配，以及 Claude Code 可执行文件的自动探测与手动选择功能，都是在原项目基础上完成的。

## 许可证与归属

- 本仓库自身代码以 **MIT License** 发布，见 [LICENSE](LICENSE)。
- 本项目是基于 [zhangjunjesse/dsh-claude-code](https://github.com/zhangjunjesse/dsh-claude-code) 的社区衍生修改版，主要更新为 DSH 0.3 适配以及 Claude Code 可执行文件的自动探测与手动选择。上游项目及其贡献者的 MIT 版权与许可声明继续适用；上游与本修改版之间没有隶属、合作或背书关系。
- **Claude Agent SDK**（`@anthropic-ai/claude-agent-sdk`）与 **Claude Code CLI** 不是本仓库的资产，也不受本仓库 MIT 许可授权；它们是独立的第三方软件，安装时由包管理器单独获取，使用须遵守 Anthropic 自己的许可与条款。
- 本项目是**非官方第三方插件**，与 DeepSeek、Anthropic 没有隶属、合作或背书关系。DeepSeek Harness、Claude、Claude Code 及相关名称/商标归各自权利人所有。
- 本仓库不包含对 DeepSeek 相关包源码或提示词的大段逐字摘录；如需了解 DSH 内部实现，请查阅对应包的发行版与许可。
