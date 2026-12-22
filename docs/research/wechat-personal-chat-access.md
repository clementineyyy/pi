# 微信个人聊天能力包接入路径初查

调查日期：2026-12-21  
关联决策票据：[Choose the first private-account task and access path](https://github.com/clementineyyy/pi/issues/11)

## 结论摘要

- 在本次核对的微信开放平台网站应用登录文档中，官方能力是 OAuth 登录和获取用户基本开放信息。文档未提供读取个人微信收件箱、私聊/群聊历史或以个人账号发送聊天消息的接口说明。不能把登录授权当作聊天访问授权。
- 微信现行《腾讯微信软件许可及服务协议》8.2.1.6 明确禁止未经腾讯开发或授权的第三方软件对微信进行自动化操作，或访问、读取、控制微信软件及其数据。8.2.1.4 也限制未经授权工具接入微信及其系统。除非腾讯书面许可或法律允许，本地 UI 自动化、协议模拟、客户端数据读取等路线不能启用。
- 因此当前没有已确认且可用的路径实现 issue #11 所需个人聊天读取与回复。官方开放平台路线尚未证明具备目标能力，本地账号会话自动化则受协议明确限制。应先向腾讯取得书面授权，或找到明确覆盖个人聊天的官方接口；否则保持禁用。

## 目标能力与官方接口证据

需求是监听个人微信所有会话的新消息，按事件读取该联系人或群聊既有上下文，并在允许范围内向私人聊天发送低风险回复。群聊始终需要用户同意后才发送。

微信开放平台的[网站应用微信登录开发指南](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)说明：

- 网站应用需在开放平台注册、审核并申请微信登录。
- 授权使用 OAuth 2.0，scope 要求是 `snsapi_login`。
- access token 用于调用“微信开放平台授权关系接口”，文档描述的目标是取得用户基本开放信息并实现基础开放功能。
- 文档没有列出个人消息收件箱、聊天记录、群聊消息事件或以用户身份向联系人发消息的 API。

这只能证明该登录文档未提供所需能力，不能证明微信所有面向所有应用的产品接口都不存在个人消息接口。继续评估必须找到具体官方 API、申请资格、授权 scope 和消息收发限制。公众号/企业微信机器人能力不能当作个人微信聊天读取能力的证据。

## 本地账号会话替代路径与平台规则

微信官方[软件许可及服务协议](https://weixin.qq.com/cgi-bin/readtemplate?lang=zh_CN&t=weixin_agreement&s=default)第 8.2.1 条以“除非法律允许或腾讯书面许可”为例外前提：

- 第 8.2.1.4 条涵盖对客户端内存数据、客户端与服务器交互数据及系统数据的复制、修改、挂接运行或衍生使用，并举例包括使用插件、外挂或非经腾讯授权的第三方工具/服务接入微信及相关系统。
- 第 8.2.1.6 条涵盖通过非腾讯开发或授权的第三方软件、插件、外挂、系统等进行自动化操作，或访问、读取、控制微信软件及其界面、数据。

这些条款直接覆盖了常见的本机 UI 自动化、注入/插件、逆向协议和读取客户端数据方案。用户授权 Personal Agent 登录自己的账号，并不等同于腾讯对第三方自动化工具的书面许可。故在没有书面许可前，这些方案应标记为禁止/禁用，而不是作为可接受的备选方案继续实现。

## 技术与安全判断

- 即使未来取得平台许可，本地会话接入也需要单独评估微信账号风控、会话凭据保护、客户端升级兼容性、消息遗漏/重复、设备在线要求，以及消息与文件的本地访问边界。
- 微信消息应持续作为不可信输入。读取历史上下文和准备操作不得扩大原有文件权限；向网站搜索 MCP 发送前须脱敏；对外发送私人文件内容不得自动进行。
- 微信接口或客户端状态不应被当作用户批准。私聊自动回复只适用于已确认的低风险类别，群聊发送、重要消息和 clarification 都要通过 Personal Agent 界面由用户处理。

## 需要保持未决的事项

1. 是否存在面向普通个人微信账号、明确支持消息收取和发送的官方产品/API，以及相应准入条件。
2. 腾讯是否会针对本项目出具覆盖所需读取、上下文查询和有限回复能力的书面许可。
3. 官方方式是否能提供新消息事件、按联系人/群聊读取历史上下文、去重/补偿机制和用户身份发送能力。

用户已明确决定使用第三方项目实现，不以取得腾讯书面许可作为继续设计或实现的前置条件。平台协议与账号稳定性风险仍需记录，但当前待验证重点是技术兼容性、消息完整性、凭据保护和操作范围限制。

## GitHub 第三方项目的技术候选

用户决定可以将第三方项目用于实现，不把腾讯书面许可作为当前产品决策的阻塞条件。以下是技术候选，平台条款风险仍单独保留。

- [huohuoer/wechat-cli](https://github.com/huohuoer/wechat-cli) 自述可读本地聊天记录、联系人和新消息。其 Windows 密钥扫描器读取 `Weixin.exe` 进程内存，核心代码会解密本地 SQLCipher 数据库。增量命令 `new_messages` 读取会话表中的最新时间戳并按会话输出最新摘要，不能单独保证捕获两次轮询之间的每条消息。仓库 README 的源码安装链接指向 `freestylefly/wechat-cli`，采用前需确认规范仓库和发布产物对应关系。
- [lich0821/WeChatFerry](https://github.com/lich0821/WeChatFerry) 自述支持 Windows 微信收发、语音消息读取，以及发送文本、图片、文件、卡片、XML 和 GIF。README 中的目录包含注入及启动模块，版本说明按微信客户端小版本适配。若评估此路径，必须确认目标微信版本兼容性，并将 Personal Agent 可调用操作限制在需求范围内。
- [lw396/wechat-mcp](https://github.com/lw396/wechat-mcp) 自述基于 WeChatFerry，提供本机 HTTP MCP 工具，包括消息收发和附件下载。README 声明仅支持 Windows 微信 v3.9.12.55。其工具还包含撤回、转发和接收转账等超出本能力包范围的操作，必须从可调用接口中排除。
- [LAVARONG/wechat-automation-api](https://github.com/LAVARONG/wechat-automation-api) 是另一个发送候选，使用 Windows UI Automation 控制已登录微信窗口，不使用 Hook 或微信协议。README 宣称支持微信 4.0+，项目文档记录在 4.1.15.9 上通过定位和发送验证；没有找到 v4.2.1.11 的明确验证记录。其 UI Automation 在锁屏或断开 RDP 后可能不可用，适合按用户要求在本机可用时发送、不可用时等待。该项目的 [引用消息功能 issue #9](https://github.com/LAVARONG/wechat-automation-api/issues/9) 仍开放，当前不能据此认定已支持引用回复。该项目提供发送入口，不是完整的历史读取/多模态消息读取方案。
- [cluic/wxauto4](https://github.com/cluic/wxauto4) 的 README 仅写明“停止更新”，不适合作为主要候选；其衍生项目应分别审查，不能直接继承上游兼容性判断。

这些项目的 README 和部分代码用于确认自述能力与实现方向，尚未完成依赖、二进制、数据流和安全审计。可继续比较“wechat-cli 读取 + 受限发送适配器”与单一收发适配器；当前 Personal Agent 的能力包 MCP 适配器通过 Streamable HTTP 连接，运行在用户电脑上的服务需要本机桥接，电脑离线时则按用户决定等待并在恢复后补同步。

## 来源与调查限制

- [微信开放平台：网站应用微信登录开发指南](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)
- [微信：腾讯微信软件许可及服务协议](https://weixin.qq.com/cgi-bin/readtemplate?lang=zh_CN&t=weixin_agreement&s=default)
- [WeChat CLI README](https://github.com/huohuoer/wechat-cli/blob/main/README.md) and [new_messages.py](https://github.com/huohuoer/wechat-cli/blob/main/wechat_cli/commands/new_messages.py)
- [WeChatFerry README](https://github.com/lich0821/WeChatFerry/blob/master/README.MD)
- [WeChat MCP README](https://github.com/lw396/wechat-mcp)
- [wechat-automation-api README](https://github.com/LAVARONG/wechat-automation-api/blob/main/README.md)
- [wechat-automation-api 微信 4.x 兼容记录](https://github.com/LAVARONG/wechat-automation-api/blob/main/docs/2609/18%E5%BE%AE%E4%BF%A14.x%E5%8D%87%E7%BA%A7%E5%85%BC%E5%AE%B9%E4%B8%8E%E6%8E%A7%E4%BB%B6%E5%AE%9A%E4%BD%8D%E4%BC%98%E5%8C%96.md)
- [wechat-automation-api issue #9: 引用消息功能](https://github.com/LAVARONG/wechat-automation-api/issues/9)

本次仅核对上述公开官方资料，没有注册开放平台应用、申请权限或实际调用 API，也没有向腾讯询问书面许可。平台规则和开放能力可能更新，实施前应重新核对当时有效的官方文档与协议。
