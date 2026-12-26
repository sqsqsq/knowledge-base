# P4 定向读取接缝

[读取设计](reading.md) · [提供方协议](contracts.md#providerv-2-定向读取) · [TS 契约](../../src/ports/reading.mts)

P3 通过 `kit/api/access.mjs` 的 `readerV2(send)` 获得 `ReadV2`。本机受管装配通过同一模块的 `installationV2(root)` 取得 `SendV2`。企业程序可以绑定自己的同步提供方。每次绑定由宿主核实当前读者与目标授权。普通请求不传身份、目录、批准、快照文件或数据库连接。消费应用的装配接缝为 `dispatch(input, sendV1, readV2?)`。公开入口将已绑定并核对响应的 `ReadV2` 作为第三个参数交给消费应用，旧安装和旧程序调用可以省略。独立 CLI 接受 `providerV: 2` 信封，旧读取和消费请求沿用既有入口。

1. 调用 `open` 固定 `snapshot`，读 `items[0].capabilities`。需要原版时传 `requestedSnapshot`。状态返回 `version_mismatch` 时由应用重新核权或请用户选择。
2. 有稳定 ID 或原精确引用时用 `resolve({ refs })`。有名称时用 `resolve({ names })`，保留同名候选。已登记字段名例如 `object.application.limit` 同样可通过 `refs` 查询，若有多个字段则逐一返回各自稳定 ID。只有问题时用 `search` 获得候选，再回到已固定的同版成员。`MemberV2.id` 是稳定成员 ID，`ref` 是本次可见的精确引用，`revision` 是来源 K 修订。
3. 用 `neighbors` 定向查用途和依赖。查场景使用能力时传 `relation: "uses", direction: "in"`。每条边各带 `from, to, ref, evidence`，保留独立到达理由。通过 `depends_on` 反查精确依赖键，例如 `object.application.key`，也可按所属对象反查。没有独立成员的配置、消息等已登记依赖按原键反查。无法核实起点时保留缺口，错版的精确引用返回版本错误。
4. 用 `rulesFor({ controls, event, stage, uses?, knownInputs? })` 取得可能影响的条款。点位不全的旧条款保守出现并带限制。结果的 `clause` 保留原登记，`rule` 和 `priorities` 可直接传给 P2 裁决，`evidence` 带同版可核精确引用。本机提供方同时返回 `context`，含与条款相关的条件值域、前提正文、未知和已登记的无状态说明。P3 可用 `context` 展示原依据，用 `rule.limitations` 传递会影响适用判断的限制。业务取舍、时间和适用判定仍由 P2/P3 负责。
5. 用 `fetch({ refs, projection })` 批读所需的 `record`、`clause`、`evidence` 、`content`、`field` 或 `premise`，字段和前提用准确成员引用。条款读取同样携带可用的 `context`。已知但暂不可完整读的成员不影响独立已核成员。按每项 `member.ref` 核对回执和依赖。
6. `coverage.state` 为 `more` 时必须用 `nextCursor` 续同一查询，直到取得最终覆盖。本机签名游标保留前页缺口，末页据此返回累计覆盖。对于可替换提供方，调用方也应保留跨页缺口。传输请求号可变。换范围、换受众、权限变化或换版本后重查。`limited` 和 `unknown` 保留已取材料和未决范围，任何流程均不能据此声称无其他用途或规则。

本机提供方仅返回「仅覆盖本次授权的读取范围」时，已授权集合仍可完整核对。消费应用保留这条范围提示，并在相同授权下继续比较可见条款与用途。另有读取缺片、作用点或依据未核实时，维持未完整状态。条款明示的业务未知保留于 `context` 与 `rule.limitations`，已完整取得的条款仍有完整读取覆盖。旧封存索引可重建以应用这项覆盖区分。

入口协商 `negotiate({ providerV: 2 })` 说明软件可处理定向协议。实际装配用 `open` 核对目标能力和当前授权。未装配定向提供方时返回 `unsupported`，原 `v: 1` 和 `kb.consume/1` 按原入口执行。需要旧读法时由原应用显式选择已核授权的旧目标，并以旧接口能证明的覆盖为限。拒绝和错版优先处理，切换读取路径需要新的绑定。

P4 提供 `open`、`resolve`、`search`、`neighbors`、`rulesFor`、`fetch`。P5 的本地索引提供登记快照的 `history`、`diff` 和直接反查 `impact`。`diff` 和 `impact` 的 `snapshot` 分别为已固定的右侧和后版。只通过 `open` 的实际能力选用操作。P3 的 `kb.consume/2`、推进状态与任务绑定继续由消费应用维护。

## 权限等价标识

新提供方通过 `coverage.restricted` 传递授权裁剪。该字段与 `coverage.state` 独立。已有受众提示仍受支持。见[3B 精确读取](enterprise-reading.md)。

`open.items[0].readableScope` 由受管安装或企业提供方签发，是供程序比较的不透明标识。它对应真实目标、受众、已核读者与租户、当前可见和撤回范围及语义口径。仅换同一正式线的 M 而这些条件等价时，标识保持一致。P3 可据此比较问题展示上下文，仍需独立核对问题本身和相关后果。游标另外绑定实际快照和查询范围。

本地安装可在受控目标配置写入 `principal: {"tenant":"租户标识","reader":"读者标识"}`，标识使用安装方已核身份。这项配置不承担身份认证。省略 `principal` 时只证明同一离线单读者安装和范围等价，用户之间的身份等价需要可信宿主提供。保留安装密钥可跨进程和同范围换版核对；轮换密钥后需重新比较。普通请求不承载这些身份字段。企业提供方可以使用自己的权限等价值，权限实际变化时须更换该值。


## 从问题找到作用点

本机词项索引也可以执行 `search`。例如只有“新增一种绑卡方式”时，先将搜索候选固定为绑卡能力，经 `neighbors({ relation: "uses", direction: "in" })` 分页取得各场景。再对有关场景反查 `applies_to`，按返回规则页或条款的稳定 ID 调用 `resolve`，从 `point` 取得已有的 `controls, event, stage`。还可对共用能力反查 `applies_to`，找到登记在能力范围上的规则。给定作用点后查 `rulesFor`。索引使用 P2 的同一套用途展开，按本版授权的直接使用关系计算适用范围、批准和优先。多个用途和同一用途的不同关系分别保留。缺少已登记的关系或作用点时保留缺口，交由调查补证。

本地 `rulesFor` 保守返回该作用点的候选，包含事件或阶段未定的旧条款，也会带回在该事件和阶段欠缺控制对象的正式规则及其条款引用。普通观察仍可逐条读取。调用方使用 P2 的共同裁决按用途和输入判断适用、限制及优先。搜索结果始终有限，方向分页只对已固定的可读关系范围负责。

`history` 仅查看安装方已登记且仍可读的快照。`diff` 逐成员比较，并在两侧能固定到可核的规则组时分别提供给定输入的 P2 裁决。可传 `knownAt` 约束知识截止点，传 `eventAt` 指定业务时点。缺范围、历史、用途或实际决定时保留限制。`impact` 分别反查旧、新图的使用者，默认返回直接关系。经 `depth` 扩展时返回各版本独立可核的代表路径，并保留深度、预算和权限造成的覆盖限制。实际采用及失去授权时的不可见内容仍由调用方另行核实。业务规则中已登记的未知保留在 `context` 与条款的限制里。成员与依据都已成功读回时，该未知不改变读取覆盖。


历史查询从同一只读入口发出。以下请求以已固定的 `snapshot` 为读取锚点，按稳定成员标识查看一段可读历史。

```json
{"providerV":2,"requestId":"history-1","target":"shared","op":"history","snapshot":"M3","subject":"rule.open/submit","range":{"from":"2026-01-01","until":"2026-07-01"},"pageSize":20}
```

比较用 `diff`，其中 `snapshot` 和 `right` 取后版，`left` 取前版，`inputs` 保留实际的作用点、时间口径和判断值。成员在有权读取但缺证时仍会显示已核内容差异，业务含义及该侧结果保留未知。明示 Git 修订的依据仍按原修订核对。可附 `knownAt` 约束可知日期，并以 `eventAt` 表达实际业务日期。沿变更追查用 `impact`，`snapshot` 取 `after`，`changes` 填稳定对象或字段标识，`depth` 可在 1 到 8 之间选择。字段影响会收集两版仍获准的名称，再分别查询两图。改名或删除后仍指向旧名的边作为候选保留，名称对应留待核实。游标只对同一请求范围和权限有效。
