# Pi 宿主接口边界

开发与完整回归基线为原版 **Pi 1.10.0**。通知只通过现有公开消息与生命周期接口交接，不依赖核心补丁或新增宿主方法。工具 adapter 仍有下文列出的版本约束，升级需复核；验证范围见 [VALIDATION.md](VALIDATION.md)。

同名管理复用官方执行 helper，但不是仅靠公开 ExtensionAPI 实现的插件。

## 宿主接口与本扩展用法

| 接口 | 用途 |
|---|---|
| `pi.getAllTools()` / `AgentSession.getAllTools()` | 读取元数据；同步捕获 session 时经过被临时拦截的方法 |
| `session.getToolDefinition()` | 取得真实工具定义，而非从元数据接口虚构 execute |
| execute 传入的 `ctx` | 按属性描述符派生 job 上下文，不调用 runner 的 context factory |
| loader runtime `refreshTools()` | 同步包装：原生 refresh → reconcile 实际获胜定义 → 仅需重建复制的 schema 或 preparer 时再次原生 refresh |
| `pi-agent-core.runToolCall` | carrier 执行、原生错误转换及最终结果处理 |
| `ctx.executeTool()` / `ctx.tools` | job 上下文保留原生嵌套分派和可调用性 |
| `queue_update` / `registerShortcut` | 用户 steer 实际入队后才释放前台等待；快捷键请求 detach |
| `session.getSteeringMessages()` / `session.clearQueue()` | 读取宿主 pending steer 状态，并在清空队列时同步清除未消费的 custom steer 跟踪 |
| `session._beforeToolCall` | 进入原生权限链前按代次记录 validated args 的弱身份、raw 和 parent；不决定/不重跑权限 |
| `tool_execution_start/end` | start 记录手动 detach 父链；end 发布句柄、清理 primitive fallback；不再保存 raw |
| `ui_prompt_start/end` | 审批期间暂停 detach 和通知 |
| `session.sendCustomMessage()` / `session.subscribe()` / `ctx.isIdle()` | streaming 期间保留自有 outbox，公开边界 `triggerTurn:false` 暂存；普通 idle 完成主动 `triggerTurn:true` 唤起，未消费失败退避改 append-only，Stop 禁止自动唤起并取消 retry；用 `ctx.sessionManager.getEntries()` 核实新增通知后才确认 delivered |
| `pi.appendEntry()` / `pi.appendUsage()` | 保存任务索引；为已脱离的 CodeMode 根和晚到后代分开记账，按 `note` 在整棵会话树中去重 |
| `before_agent_start`、`turn_end`、`agent_settled`、`session.waitForIdle()` | 请求边界交接及受 Stop/失败暂停约束的恢复 |

通知不会访问或包装宿主私有队列，不新增拦截器或消息转换注册表。交接前按 observed/waiters 重筛；成功 wait 抑制尚未交接的结果，等待结束重新推进未读项。交给公开 sendCustomMessage 后由宿主调度，不承诺紧邻请求送达或绝对去重，不删除已展示历史。准备失败未必有公开 Stop 信号，因此未消费失败后一律关闭主动唤起，有限退避只 append-only；已消费后的晚拒绝不触发这项降级。

`registerTool` 仅添加 `model-only` 的 meantime 控制工具，不替代 Bash / PowerShell、不注册受管工具别名，也不注册 `codemode`。`manageTools` 按 `sourceInfo.path === "builtin:codemode"` 认领真实内置 definition，只包装其 execute，原 prepareLoadout、exposure、schema/grammar、renderers、来源、描述与对象身份保持原语义。builtin 被禁用或 SDK 未加载时不自动补一份，真实第三方同名替换 warning 不隐藏；SDK 需要整段托管时须以命名 `builtin:codemode` 的 InlineExtension（`{ name: "codemode", builtin: true, ... }`）加载，非命名的自定义 codemode 不当原生定义认领。tool_search 不替换。carrier/fence/scope 桥保留。保留 SDK 的实际 factory options（包括 `models:false`）。不存在 blockOriginalCalls 路由守卫、注册表轮询配置或旧代理兼容层。

## 非官方接缝

- 通过 `wrapRegisteredTool` 在 `_toolRegistry` 和模型侧工具副本中固定本次选中的 execute。这样审批期间同名替换不会绕开调度，也不会把授权转交给新版；撤回和 reload 均使旧授权失效。
- 原生 CodeMode 通过本代 loader runtime 的 `appendEntry` 提交 `codemode-store`。仅在该脚本的异步作用域检查取消和归属；子工具、进度回调和其他条目不受此检查。dispose 按归属还原。

普通 ExtensionAPI 没有“当前 AgentSession”或围绕原生 producer 的 middleware。因此 adapter 同步临时替换导出的 `AgentSession.prototype.getAllTools`，调用 `pi.getAllTools()`，在 finally 按归属立即恢复；随后按代次包装私有 `_beforeToolCall`（权限链前标记，不决定/不重跑权限），并保留每 session 常驻 `_afterToolCall` fence；dispose 按归属恢复 before descriptor/原型 lookup。包装公开 loader runtime `refreshTools()`、修改真实 ToolDefinition 和挂接私有回调均是 monkeypatch，**不是官方支持的扩展协议**。refresh 包装先让宿主选择获胜定义，再装饰，必要时第二次原生刷新；动作全程同步，无注册表轮询、不修改 runner 方法、不解析私有工具优先级。

所有修改只在属性仍为本扩展所有时恢复。TypeScript 入口通过 Pi 的扩展模块映射加载宿主及内部模块，并将宿主 AgentSession 传给 captureSession，避免原生 ESM 取得本地开发 SDK 副本。before 按代次安装；不再订阅 `tool_call`，也不维护 start 表或 host.start 关联。挂起审批在 reload 后仍带旧 token，execute/after 不接受旧代次，旧 frame 不向新代次捐赠 admission。对象/数组 frame 以 `context.args` 为 WeakMap 键，值为 token/raw/parent；execute 用最终 validated args 取回，不保留完整 ToolCall。未执行的对象 frame 随 validated args 回收；primitive-root 用 ID fallback，after / `tool_execution_end` 清理；最终 shutdown 后 host 已撤掉的晚到 no-after 标记可留到 session GC，不加常驻订阅。primitive fallback 不支持相同 ID 的重叠复用；对象 fence 不依赖 ID 隔离。before 在 dispose 复用现有 override 归属检查恢复原 descriptor/原型 lookup；after fence 常驻，对无标记及当前代次调用透传原 after。旧执行中子调用仍受 fence 保护；runner / loader runtime 身份及代次检查隔离旧 finalizer、嵌套调用。内部 session 连接端口仅用于确定性测试，不增加用户配置。

## 一次准备，一次执行，一次最终处理

控制字段在原参数 preparer 前移除；preparer 重新生成顶层保留键时在校验前拒绝；原生准备、校验和完整权限链各一次。`_beforeToolCall` 在权限链前读取 `context.toolCall.arguments` 作为 raw（含可由原 preparer 修复的 JSON 字符串），以 `context.args` 弱键关联 token/parent；权限仍由原 hook 完整执行，不决定/不重跑。execute 入口本身证明完整权限链通过，使用最终 validated / mutated args，才读取 raw mode（primitive 默认为 auto，native Codemode 固定 auto）。

官方 runToolCall 使用未注册的同名空参数 carrier，无 before hook / repair。carrier 调用保存的原 execute 和捕获的真实 session after 管线各一次，保留原 name / call ID / parentId；结果完全 finalized 后才交 runtime 保存。成功 admission 时仅跳过外层重复 after；失败 admission、拒绝及无效调用保留外层原生处理。原工具钩子不处理后台句柄。

最终 `Outcome.result` 原样交 runtime 保存，`Outcome.isError` 独立保留为权威裁决，即使它不同于 payload 的 isError 也不改写保留结果。前台外部返回由 `foregroundOrHandle` 投影权威错误位；wait 回执、状态与 completion 索引采用该独立裁决。partial updates 不是最终结果钩子脱敏后的输出；finish 清除暂存 progress，结束任务预览与通知尾部只取最终结果。carrier 使用类型完整的最小 assistant/context stub，不保留原 transcript；这依赖 Pi 1.10 `_afterToolCall` 只读取 toolCall 的 ID/name、args、result/isError，升级须重审。job 上下文从 execute 的 ctx 派生，保留不可枚举属性及 guarded getters；覆写 ctx.signal，并向原 executeTool 显式传 `options.signal ?? jobSignal`，避免原闭包默认 signal 仍属于旧前台。

## 兼容性边界

- 顺序执行、hidden / model-only exposure、不支持的输入 Schema 和保留字段冲突不改变原语义。托管不改写原工具的 `outputSchema`（脚本中显式对无 `outputSchema` 工具传 `__meantime__: "background"` 时收到含任务 ID 的文本回执）。
- 晚到嵌套记录及 usage 不保证补齐已完成父消息或全局统计；不生成额外晚到 transcript 结果。
- 原工具 timeout、MCP cancellation / elicitation 仍受宿主和远端约束；后台化不是 MCP Tasks 服务。
- 树导航取消时由 idle waiter 恢复投递，不依赖导航成功事件。真实终端、远端交互和协作取消的验证边界见 [VALIDATION.md](VALIDATION.md)。

参考：[Extensions](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md)、[SDK](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/sdk.md)、[AgentSession](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/agent-session.ts)、[runner](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/extensions/runner.ts)。以安装版本声明和实现为准。
