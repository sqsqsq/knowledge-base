# 3B 合成领用示例

本例的写端从两次正式 K 更新生成受众清单。早先的领用规则可以与后来更新的独立说明进入同一个 M。每组切换前先从候选 M 生成隔离的精确视图并读回。刻意拿掉精确读回时，旧 M 继续供读。启用后从台账绑定读者。再改领用规则时，示例从前一份投影及增量复算下一版。生产数据、凭证和内网服务均由企业安装方另行绑定。

## 用已解包的两个发行件运行

假定 `$workspaceKit` 指向工作区 ZIP 的 `kit`，`$accessKit` 指向只读 ZIP 的 `kit`。指定一个尚未创建的临时目录 `$demo`。从本说明目录运行。

```powershell
node prepare.mjs $workspaceKit $demo
$staff = Join-Path $demo 'audience/staff.json'
$request = @{ providerV = 2; op = 'open'; requestId = 'open'; target = 'equipment'; purpose = 'impact' }
$request | ConvertTo-Json -Compress | node --no-experimental-sqlite serve.mjs $accessKit $staff
```

将响应的 `snapshot` 纳入后续请求。例如以 `controls='cap.pick'`、`event='申领'`、`stage='核验'` 调用 `rulesFor`，按返回的精确引用调用 `fetch`。该读取端只需 `audience` 下选定的投影和绑定文件、`serve.mjs` 以及只读包。可将这些文件另复制到隔离目录复验。受管身份由启动配置选定，不能从请求更换。把绑定文件换作同一目录的 `guest.json` 可验证受众隔离。

工程回归运行 `node --test --test-reporter=tap tests/enterprise-reading.test.mjs`。它从锁文件构建两包，用同一份投影事件写入 SQLite，对照业务条款、证据、前提及混版读取结果。在写端和 K 移出后，用禁用 SQLite 的 Node 启动独立读端，调用公开 v2 及实际 P3 调查入口。试验同时核对撤回、游标失效、错版、缺片及两个固定版本的影响路径。发布反例涵盖前提和未知的独立依据、未登记的反查起点、精确引用的历史及缺片的两版比较。另用超过 64 MiB 的合成 K 核实分区发布，目标的三个获准成员含跨页依据。正式装配及权限约定见[3B 企业精确读取](../../docs/next/enterprise-reading.md)。
