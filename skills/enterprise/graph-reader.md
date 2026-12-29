# 图读取安装

从[图读取样例](graph-reader.example.json)复制出 `kb.graph-reading.json`，存到安装方控制的独立绝对目录。将该目录登记为 `KB_ENTERPRISE_READING_ROOT`。同一目录只选一种读取模式，`kb.graph-reading.json` 与 SQLite 的 `kb.reading.json` 同时存在时安装失败。定向请求继续从 `kb-access.cmd` 或工作区的 `kb.cmd ask --request-file -` 进入。

1. 隔离联调使用 `isolated-trial`。填入获准的测试服务 HTTP 或 HTTPS 根地址，以及该次授权的目标、受众和审批引用。先由受信宿主用 `createGraphReader().health()` 确认可达，再读已获准的合成快照。隔离配置应由试验岗位下发，不含生产或通用服务凭据。
2. 用安装方分发的实际受信绑定替换 `bindings` 样例。绑定要携带真实读者、租户、获准目标和受众、当前版本及仍可读的历史版本。每个可读取视图使用已核回执中的真实视图头和快照，保留撤回及允许范围。普通读取请求只选择恢复或读取哪一个获准版本。
3. 用 32 字节安装密钥填 `cursorKey`，写成 64 位十六进制。把 `expiresAt` 更换为真实授权的到期时刻。样例已到期且没有密钥和可用快照。绑定、凭据和密钥由安装方保管，分发更新后按当前授权读取，过期或撤回立即停止相应读取。
4. 正式网关模式把 `connection.mode` 改为 `managed-gateway`，设 HTTPS 根地址、删除 `trial`，在 `credentialEnv` 填受管环境变量的名字。变量值由安装方提供完整 Authorization 头。网关须独立核身份、受众、只读权限和撤回，并能证明快照不可变。读取所需的实际投影摘要须与已核启用回执匹配。向量候选不随这份安装启用。

请求示例：

```json
{"providerV":2,"op":"open","requestId":"read-view","target":"approved-trial-target","purpose":"核对获准快照"}
```

如需定位通道故障，由安装方将 `diagnostics` 设为 `true`。标准错误流输出脱敏的 JSON 行，含 HTTP 请求编号、原读请求编号的摘要、状态、原因和耗时。标准输出继续返回原读取信封。传输记录不含地址、凭据和业务载荷。
