# Personal Agent 项目交接

更新日期：2026-11-29

## 下一会话目标

继续通过 Wayfinder / Grill 收敛 personal agent 的产品与架构决策。用户希望先充分讨论，再形成可执行 spec 和实现 tickets；每张实现票据都应交付一个可观察、可验证的前后端窄路径。不要把后续 Grill 变成未经讨论的实现工作。

## 产品目标

基于 pi agent 构建个人使用的 personal agent。首发 PC 端，未来可能扩展 iOS。云端服务需要在用户电脑和手机关机时继续运行、接收外部输入并推进已接受的任务；PC 是首发交互界面，客户端不应拥有任务进度或会话状态。

用户希望 agent 对输入足够主动：输入可以来自用户消息、外部应用通知、邮件/日历连接器、定时任务或持续监控任务。任务完成后，agent 应主动告知结果。输出消息的授权需要结合具体功能和场景决定；在功能尚未具体化时，不要制定模糊的全局自动发送规则。敏感或重要的外发动作需要在对应功能的 Grill 中讨论。

基本对话、agent loop、会话/任务管理和通用 harness 属于核心能力。购物比价、信息搜索、数据分析等业务功能优先通过可安装的 capability package、工具、插件或 MCP 扩展。用户希望安装后按需使用，避免把每项业务功能都塞入核心。

## 已形成的关键方向

- 云端是 agent 状态与任务进度的权威位置；客户端断线不应停止云端任务，客户端重连后应补齐更新。
- 首版可从单实例自动恢复起步，不承诺零停机或数值 SLA；已经确认接收的任务应持久化并在进程重启后恢复。多实例与高可用留待后续。
- 本机文件或本机应用等设备专属能力，在对应设备离线时应等待设备重新授权上线，而不是假设云端能够访问本机资源。
- 外部来源可行性已研究，首个端到端场景走公开网页信息；私有账号接入必须按具体应用和任务评估可用授权路径与平台限制。
- Windows 可由已授权且正在运行的本地应用读取系统通知；已查阅的公开 iOS API 未证明应用可以读取其他应用的通知。首个 OS 通知输入路径仍待决策。
- 插件/能力包的目录与生命周期已形成单独决策：首版聚焦维护者选定的 GitHub market 和兼容的 GitHub repo；安装、更新需用户确认；包检查只运行声明的安装/验证步骤，不执行任务功能。详见下方 issue
- 本地部署在http://127.0.0.1:4317/，使用阿里云ECS云服务器部署在https://personalagent.dpdns.org/

## Wayfinder 入口与当前决策状态

主地图：[Wayfinder: Personal agent product spec and implementation route](https://github.com/clementineyyy/pi/issues/1)

地图已关闭的关键决策：

- [Research access paths for Chinese services and device notifications](https://github.com/clementineyyy/pi/issues/5)：外部服务接入可行性研究。
- [Choose the inbound source strategy and account-access boundary](https://github.com/clementineyyy/pi/issues/4)：首个场景使用公开网页信息；后续逐应用、逐功能评估来源授权边界。
- [Set the boundary between agent core and installable capabilities](https://github.com/clementineyyy/pi/issues/7)，详见规格 [Personal agent core and extensible capability packages](https://github.com/clementineyyy/pi/issues/14)。
- [Define third-party capability catalog and package lifecycle](https://github.com/clementineyyy/pi/issues/13)，详见规格 [Capability catalog and package lifecycle](https://github.com/clementineyyy/pi/issues/15)。

仍开放的主要决策：

- [Define the lifecycle and reliability expectations for proactive tasks](https://github.com/clementineyyy/pi/issues/2)：超时、重试、重复事件/通知、暂停与取消、通知疲劳等；当前依赖云端运行边界。
- [Choose the cloud runtime and state boundary for an always-on personal agent](https://github.com/clementineyyy/pi/issues/3)：已写成详细方案并标为 `ready-for-agent`，当前仍 open 且分配给用户；后续票据依赖它。先检查 issue 最新状态，不要重复 Grill。
- [Choose the first end-to-end agent-loop scenario and its acceptance criteria](https://github.com/clementineyyy/pi/issues/6)：定义 UI → 云端 agent loop → 工具调用 → 持久状态 → 完成结果可见的验收路径；当前依赖 #3。
- [Choose persistence boundaries for agent state and connected-source data](https://github.com/clementineyyy/pi/issues/9)：保留记录、记忆、临时文件、导出/删除与来源数据边界；当前依赖 #3。
- [Choose the first operating-system notification input path](https://github.com/clementineyyy/pi/issues/10)：系统通知的范围、设备授权、PC 到云端传递方式；当前依赖 #3。
- [Choose the first private-account task and access path](https://github.com/clementineyyy/pi/issues/11)：具体选一个私有账号场景，并评估官方 API 或用户授权的会话方式、权限和风险；当前无 blocker。

按地图目前已知依赖，#11 是开放且未认领的可讨论票据；#3 已分配给用户但未关闭，#2、#6、#9、#10 仍被 #3 阻塞。开始下一张票前请重新查询地图和 blockers，避免状态变化后按旧顺序推进。

## 当前代码与工作区状态

截至本交接，`apps/personal-agent` 已有 PC 浏览器 UI、任务 API、pi agent / durable 接入、MCP 公网搜索，以及 MySQL 持久化和 Alibaba Cloud SWAS 部署文件。README 记录的目标运行方式是云端单实例、MySQL 私网、Caddy HTTPS 与 Basic Auth；以 README 和代码为准核实实际状态，不要将其当作经独立验证的线上状态。

工作区目前有多处未提交修改和新增文件，包括 `apps/personal-agent` 的 server、UI、依赖、MySQL/durable storage 和 deploy 文件，以及根目录 `.gitignore`、`.dockerignore`、`package-lock.json` 等。它们可能属于并行中的实现工作：不要 checkout、reset、清理、覆盖或提交这些改动；开始改文件前先查看 `git status` 和相关 diff，并只处理明确属于当前任务的路径。

本地存在 `apps/personal-agent/.env` 与运行数据目录。不要读取、复制或把其中的凭据/个人数据写入 handoff、issue、日志或提交。服务密钥应只由用户在准备运行真实模型验收时提供并通过本地或部署 secret 配置。

本次 handoff 只补充本文件，没有检查或运行测试，也没有修改其他文件。

## 下一会话建议

先读取 Wayfinder map 和准备处理的 ticket 最新内容、标签、评论、assignee 与 blockers。若继续决策讨论，一次只解决一张票；Grill 时把用户实际场景问清楚，避免替用户做决定。方案确定后再由用户决定是否进入实现。

## Suggested skills

- `wayfinder`：从地图选票、遵循依赖关系，并把决策记录回 issue。
- `grilling`：对开放的产品/架构问题按轮次提问，等用户决定后再展开下游问题。
- `domain-modeling`：澄清 personal agent、task、capability/package、connected source 等词汇，并记录已稳定的领域概念。
- `research`：需要外部平台 API、通知 API 或接入限制事实时，查高可信一手来源并附引用。
- `codebase-design`：只有当决策进入模块接口或实现边界讨论时再使用。
