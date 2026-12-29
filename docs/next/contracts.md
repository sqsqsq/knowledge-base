# 公开入口、扩展与兼容契约

[总览](README.md) · [模块](modules.md) · [交付](delivery.md)

本文登记 0.2.0 及既有兼容入口。v3.2 的新增装配以[工作区编写](../v32/authoring.md#调用与反馈)、[候选试读](../v32/try-read.md#首版接口与回执)和[自然实物](consume-port.md#自然实物的独立核验)为准。实现后在实际能力声明和包的类型入口核可用性。公共正式读取保留原协议。

0.4.0 的[作者复核接口](../v33/use-check.md#作者复核接口)由公布 `useCheckV: 1` 的工作区 CLI 和 SDK 装配提供。受管独立读者仍用原试读协议，专业套件仍用正式读取与交接端口。

## 先区分现行与目标

下表记录通用包的公开入口及兼容行为。受管替换件和文件演练可以在本机复验，真实企业身份、部署和上线按[现场证据](acceptance.md#当前可复验的范围)各自确认。软件版本、API 版本、数据格式和传输协议分别识别。发行元数据的 `targetFormat: 1` 描述旧 `kb.targets.json`，本机定向读取另由 `kb.reading.json` 的 `format: 2` 装配。

| 接入面 | 当前调用和兼容方式 |
|---|---|
| `kb.cmd` | 按指定工作根运行工作区命令。`ask --request-file -` 接收一份 JSON，按相同读侧分派处理已绑定的协议 |
| `kb-access.cmd` | 独立接受一份 UTF-8 JSON 并输出一份 JSON。读者使用受管目标或连接器 |
| `kit/api/workspace.mjs` | 通过 `assemble(root, ports)` 固定工作根及受管能力。旧 `kit/app/installation.mjs` 的 `assemble` 转接到同一实现 |
| `kit/api/access.mjs` | 用 `capabilities`、`negotiate` 和 `assemble(send, sendV2)` 选择并绑定读侧能力；单次标准流用 `serve(send, sendV2)`。旧 `kit/access/` 相关导入保留原调用 |
| `v: 1`、`providerV: 1` | `v: 1` 是调用方的 context、evidence、list、page。`providerV: 1` 是提供方的 search、related、read、list、page。沿用[原读取协议](../integration/platform-integration.md#3-平台读取约定-providerv-1) |
| `providerV: 2` | 本机封存读取由 `installationV2(root)` 装配，企业定向读取由 `enterpriseReading({ bind, query, cursorKey, search? })` 装配。按 `open` 与实际覆盖核验版本、目标及操作。[受管替换示例](enterprise-reading.md) |
| `domainV: 1` | 按业务称呼、分类和旧引用查找，与 `providerV: 2` 使用同一快照。本机封存索引由 `installationDomain(root)` 装配，受管宿主通过 `OpenDomain` 提供。返回的引用回到 `providerV: 2` 读取正文。[读法](../../skills/access/接入说明.md#按业务称呼、分类和旧引用查找) |
| `kb.consume/1`、`kb.consume/2` | 保留 prepare、verify、receive。旧请求沿用原字段与真实任务绑定。v2 通过已装配的定向读取，并使用原任务提供的可信登记与回执 |
| 索引构建和共用投影 | 工作区包的 `kit/cli/kb-index.cmd` 构建与封存本地索引。`kit/api/index.mjs` 提供[存储中性的正式投影](projection-port.md) |
| K、W 和发布状态 | 按各自格式、权限和兼容条件处理。[受管发布和台账](publication.md#本地装配与迁移) · [工作区迁移](../contracts/interfaces.md#工作区迁移) |

公开 API 的类型声明随包交付。以[命令表](../development.md#今天可以执行)和[发布件核对](../development.md#4.4-发行、迁移和持续执行)确认实际部署组合。旧响应的退出码继续适用。0 可表示 ok、partial 或 no_match，2 为无效参数，3 为拒绝，4 为版本或输入失效，5 为不可用或不支持。外层应核对响应状态、覆盖和缺口。

装配时由受管安装选择角色，协商能力版本、数据格式、读写范围、支持操作、语义版本、必要的授权机制和降级范围。没有声明就按实际可证的最窄能力使用。进程内可使用受控函数，跨进程只传可验证的数据、标识和实际回执。不能要求企业远端执行任意回调、接收数据库连接或从普通调用方接受身份与批准。

### 工作区自然问题怎样选读口

`ask --question-file <文件>` 按[工作区分派](../../src/api/workspace.mts)和[自然问题转换](../../src/app/ask.mts)选择请求。`--target <获准别名>` 或受管装配给出的 `queryTarget` 走 `kb.consume/2` 的 `prepare`，用途为 `explain`，`goal` 来自问题文件，`scope` 和 `changes` 为空。显式目标不可用、未装配定向读取或当前无权时，按该请求给出失败或限制，保持目标和协议。

没有显式目标或受管查询目标时，登记 K，即 `kb.workspace.json` 中的 `knowledge`，或已绑定的旧提供方走 `v:1` 的 `context`。这条路径按名称、别名等查找，同一知识修订下可能 `no_match`。没有这两种默认读口时，本机仅有一个定向目标可以直接选用。发现多个时要求显式选择。仅绑定受管定向提供方时也需要查询目标。另给 `--knowledge <K> --ref <正式引用>` 走显式 Git 读取的 `context`，与 `--target` 和标准输入请求分别使用。

定向解释在获准范围内可取得实际正文，状态仍可为 `partial`。核对 `snapshot`、正文、证据及 `gaps`。工作区 `ask --request-file -` 与独立 `kb-access.cmd` 接收同一显式读请求，按原装配分派。两版的对照在同一协议、授权、快照和请求下响应逐字节一致。比较默认自然问答与显式定向问答时，应一并记录所走协议及所读范围。[工作区调用示例](../../skills/workspace/使用说明.md#只读查询正式知识)

## 新版逻辑契约

0.2.0 在原入口上增添下列能力。模块路径从解压后的工作区或只读安装根起算，接口声明随包交付。先核实际装配、各自的协议版本与权限。工作区 `apiVersion: 1`、`workspaceFormat: 1`、`migration: single-writer/1` 继续使用，`providerV: 2`、`kb.consume/2`、`kb.projection/1` 和旧 v1 口径各自不变。软件版本只能识别发行组合。

| 接缝 | 输入输出与兼容定义 |
|---|---|
| 生产清点、评审与来源 | [有界读取与评审](production-runtime.md#试点入口的有界处理) · [局部观察与旧 facts](production-ports.md#局部观察和原文调查) |
| 规则和协作 | 工作区的 `kit/api/conventions.mjs`、`convention-workspace.mjs`、`convention-collaboration.mjs`。[实参、结果及错误](technical-conventions.md#从本地提议到受管协作) |
| 企业受管安装和工作区 | 工作区的 `kit/api/convention-installation.mjs` 和 `managed-workspace.mjs`。[安装、原任务及复验](convention-installation.md) |
| 来源覆盖和影响 | 工作区的 `kit/api/source-coverage.mjs`。[独立对照、准备回执及影响复算](source-coverage.md) |
| M 与精确读端 | [现行 QueryProjection 及读回](enterprise-reading.md#图后端的第一条接入路径) · [新版覆盖、启用与撤回](enterprise-reading.md#覆盖与启用的联合契约) · [续查](reading-port.md#同版索引切换与续查) |
| 原套件 | 只读包和工作区共用 `kit/api/access.mjs`。[装配、版本、实物和退出码](consume-port.md) · [公开复验及现场边界](v31-acceptance.md#可调用入口与待验范围) |

## 八类企业扩展

一项能力可由多个既有程序共同提供。生产侧的固定版本、授权范围和装配见[受管生产端口](production-ports.md)及[工作区类型](../../src/ports/workspace.mts)。索引、发布和企业读侧复用[存储中性投影](projection-port.md)。

| 职责 | 输入与最小返回 | 核心负责什么 | 替换验收 |
|---|---|---|---|
| source 来源 | 已核来源与范围 → 固定修订、分页成员、差异、定位与原位读取，附未覆盖原因 | 绑定版本、覆盖、证据身份与当前可见性 | 改名、空集、拒绝、缺历史，不能用同名代替 |
| facts 事实 | 已固定材料段及必要上下文 → 发生点、读写、条件方向、顺序、端点与未解析区域 | 校验定位和覆盖，区分程序事实、静态匹配与现场观察 | 私有框架换写法语义不变，提前返回或新增下游能改变结果 |
| mapping 映射 | 已核事实与术语版本 → 对应候选、适用条件、证据及反例 | 统一身份、值域、信息损失与替代依据 | 不同域同名不合并，冲突候选并列 |
| guidance 调查指引 | 目标、领域与角色 → 建议的问题、材料和反例 | 可增加调查，不能删去必核项或授予审批 | 错误建议、未编号反例、共因提问 |
| projection 阅读投影 | 正式内容、受众、模板与限制 → 阅读块、传输定位、必要成员和核对值 | 保证条款适用域、效力、例外与依据保持，适配只能进一步限制 | 拆片、重排、不完整、只改共同前提 |
| publish 发布 | 受管意图、组、预期台账修订 → 授权判定、批次、状态、回执、查询与读回 | 依赖组、更新意图、切换、未知结果和恢复下限 | 直推与同步相遇、晚到、原地覆盖和撤回 |
| provider 读取 | 固定目标、当前受众、M 和查询 → 记录、边、版本、证据、范围及缺口 | 统一结果语义、完整性、版本与按需核对 | 缺页保留独立项，换人重核，不跨库静默查 |
| suite 套件 | 原任务、版本、实物及已核决定 → 独立登记、实际回执、真实接收、授权清单与复读 | 通用调查、证据及使用判定。原专业方拥有实际动作 | 未主动查、恢复旧稿、改稿、换版及接收缺项 |

企业本体词表属于受控语义输入，执行器属于宿主能力。私有字段名、同义词和指引不能自带代码执行权。模型提议不许改目标、放宽权限、生成审批、改变发布状态。企业模型或独立会话仅接收获准输入、工作项版本、所需输出与取消状态。没有执行器时返回待办即可。

## providerV 2 定向读取

读取端口使用统一信封。每次携带 `providerV, requestId, target, op`，open 以外携带固定 `snapshot`。跨版比较另给每一侧的明确参照。主体和真实读者从受管绑定取得。响应回显版本、请求号、目标、操作、实际快照，含 `status, items, coverage, gaps`。有下一页时带 `nextCursor`。当前本机提供方通过这个信封提供下列操作，校验见[读取契约类型](../../src/ports/reading.mts)。完整效果以计划使用的绑定与快照为准，接法见[定向读取接缝](reading-port.md)。

| 操作 | 请求的特有参数 | 成功结果及必须保留的限制 |
|---|---|---|
| open | `requestedSnapshot?, purpose, knownAt?, eventAt?` | 固定 M、语义版本、可用能力、可读范围与保留时段。目标、时点与历史不匹配时不自动换最新 |
| resolve | `refs[]` 或 `names[]` 及已知用途 | 正式成员、精确修订、候选和对应理由。同名多项不得只选首项 |
| search | `question`、授权范围内的过滤条件 | 正文候选、来源类别、可否对应本版。无版本线索不伪装成正式成员。可选 `candidateState` 为 `hits`、`empty` 或 `limited`，与 `coverage` 分开。[含义与后续行动](../v311/reading-feedback.md) |
| neighbors | `roots[], relation, direction, pageSize, cursor?` | 邻接边、目标与限定、可查证据及分页位置。读取方向不授权语义逆转 |
| rulesFor | `controls, event, stage, uses?, knownInputs?, cursor?` | 可能影响的全组条款、前提、例外、决定和必要依据引用。缺条件时保留可能分支 |
| fetch | `refs[], projection` | 同一成员的作用域、正文或结构、各自来源 K 修订、核对值和缺项。不得按近似 ID 替换修订 |
| history | `subject, range, releaseHint?` | 候选版本、正式线、发生边界、可读范围及版本对应依据 |
| diff | `left, right, subject, question, inputs, knownAt?, eventAt?` | 对象、范围、条款、证据及同一输入结果的变化。锚点 `snapshot` 等于 `right`。两侧权限分别核实 |
| impact | `before, after, changes, resultSlots?, depth?, pageSize?, cursor?` | 锚点 `snapshot` 等于 `after`。分别查询前后图并返回候选关系和路径，深度外、未遍历或受限范围留待核实 |

示例为新接口的合成请求及第一页，实际操作由读取适配器执行。

```json
{
  "providerV": 2,
  "requestId": "q1",
  "target": "demo",
  "snapshot": "M3",
  "op": "neighbors",
  "roots": ["capability.bind"],
  "direction": "in",
  "relation": "uses",
  "pageSize": 1
}
```

```json
{
  "providerV": 2,
  "requestId": "q1",
  "target": "demo",
  "snapshot": "M3",
  "op": "neighbors",
  "status": "ok",
  "items": [
    {"from": "scenario.save", "relation": "uses", "to": "capability.bind",
     "ref": "K2/scenario.save/use-bind", "evidence": ["K2/evidence/E1"]}
  ],
  "coverage": {"scope": "registered-users-of-bind", "state": "more"},
  "nextCursor": "page2-for-q1",
  "gaps": []
}
```

同 M 续取第二页，得到 `scenario.open` 后该关系范围才能标 complete。M3 有 K2 的未变成员是合法组合。完整性限指定范围。对业务例外尚需另查。游标由实现产生，示例不指定真实编码。换 M、换范围、失权后拒绝原位续读或重新固定。

- `ok` 只表示本操作返回有效结果。覆盖状态为 `more` 时尚需续查，`complete` 才表示该查询范围已取齐，`limited` 或 `unknown` 不允许全称结论。`no_match` 只用于已核查询范围为空。搜索没有结果仅说明本次搜索无命中。
- `partial` 保留独立已核内容。缺片、未读、能力不足与未解决条件各有不同的下一步。无权内容不能进入结果、标题、数量或原因。需要整体拒绝的受众用 `denied`，不泄露成员存在性。
- `version_mismatch` 不自动重定向到新清单。`unsupported` 表示缺少能力，`unavailable` 表示当前不可用，`invalid_request` 表示无效请求。受权方按同一参照重试。来源切换重新绑定并显式说明依据。
- 管理者不能通过构造缺失字段把陈述变成已批准。读取完成但没有足够业务决定时，读取状态可为成功，业务用途仍然受限。

## kb.consume/2 专业消费

两包已有定向消费入口。选择 `v: "kb.consume/2"`，并绑定已核的 v2 读取。无任务的 `prepare` 可用 `purpose: "explain"` 解释或以 `"learn"` 取学习材料。程序按当前版本、可读范围和用途返回依据及缺口。专业应用管理目标、范围及真实实物，消费程序返回调查与核对结果。宿主装配、请求字段和逐项声明见[消费接入](consume-port.md)及[实际类型](../../src/app/consumption/contract.mts)。下表概括逻辑内容，与 v1 同名项保留原用途。

| 调用 | 输入与可信绑定 | 输出 |
|---|---|---|
| prepare | `v, requestId, target, goal, scope, changes`，可选 `task`、已固定的 `snapshot`、结构化输入与进度。指定任务后须由受管端取得可信绑定 | 用途候选、每项必核理由、精确引用、条件分区、证据覆盖、裁决、限制、建议动作、可保存的登记 |
| prepare 的 `domainStarts` | 可选，最多 16 项领域查询条件 | 读端在同一快照重新查询，仍成立的入口参与准备，响应的 `domain` 逐项说明。[行为](../v312/runtime.md#读取) |
| verify input | 固定登记和本次实际发送版本，含最后可观察的材料及位置 | 哪项进了输入、遗漏或被改写、尚未观测及是否需要补证 |
| verify artifact | 实物修订、实际内容与用途、逐项声明及依据，可信端提供确认的要求、批准、正式清单和独立复读 | 逐项结果、失误位置、当前允许的用途、需要重开项。结构与正式效力分别返回 |
| receive | 接收方当前身份、原任务的可信登记、实收副本和当前读取范围 | 原登记与实收差异，旧依据是否可回读，新版影响及未决交接。无原登记只能报告本次能核实的部分 |

**进度**沿用 `item, input, revision`，外加本轮动作的稳定引用和已执行回执。调用者的请求号仅用于通信。改动应核对象、批准或材料会改变输入。展示、答复、采纳、批准由宿主分别带回，不能从 `asked` 或一句建议反推。只有可信应用可以确认业务选择。原输入已经变化时返回 `stale_input`，给出获准的新基线或待重新获取项，不能让旧答复改掉新结果。

**逐项声明**应能回查 `where, purpose, conditions, results, basis, disposition`。对每项结果记录所依赖的条款与决定。程序按[消费用途](consumption.md)判别依据充分、仅回归、仅建议、缺证、冲突、与有效要求相反或受限。把匿名说明改写成规范性承诺时也要核实。独立复读绑定实物版本、内容核对值与具体位置。

**兼容返回**保留原有 `lost, changed, closed, switched, extra, decided_downstream, limited, regression_only, review, reopen` 的含义。结构通过不代表可用。新增业务冲突和缺失优先关系在旧读者无法表达时返回受限结果，不把受影响的正式用途标为 `usable=true`。允许原应用携带未决事项形成待核稿。不得把“被有效决定覆盖”伪装为“不适用”。旧接入端不能无损表达的正式范围不可放行。

**同一项同时用于验收和将来启用。** 现有 v1 继续按[交接约定](../contracts/interfaces.md#交接记录怎样写)采用给定启用时点的旧口径，不改字段原意。v2 对验收日和启用日分别计算并分别返回，同一个决定可以支持将来启用而不支持今天验收。若调用方只接受旧版单项结论，必须限制为它实际核实的用途。

## 版本转换与装配失败

| 数据或接口 | 允许的兼容行为 | 无法证明时 |
|---|---|---|
| K 元数据 | 原页只在证据支持共同范围时为各条展开。目标记录显式带 `format: kb.record/2` 和受管类型、身份、名称、依据。旧读者仅见无损降级的拆分投影 | 旧页已压平配对关系时重新取证。v1 程序可能忽略未知字段，不能直接向它投送新页或把它与新 K 根混装 |
| 状态与消息 | 旧状态、返回、发送列表在有据的作用边界内转换。空列表只有能证明路径无相应动作时才转明确否定 | 不足部分保留原文与未定义项，不给业务放行 |
| 引用和身份 | 旧页和条款保留别名、原位及承接。按已核的一对一对应重读 | 多候选、拆分或错版列差异，不把历史 ID 重发给其他实体 |
| v1 提供方 | 小库可按原能力取整页与反查，搜索可以只提供线索。新查询必须声明实际覆盖 | 无历史、无可靠版本、无法按身份取回时不能生成精确结论。不能在普通读者未知时自动回到 W |
| 旧进度与交接 | 原应用按仍可信的版本、事项和答复接续 | 不能证明已展示、原范围或实收时只重开受影响部分，避免冒充原用户决定 |
| W 与发布状态 | 先只读识别，备份并验证转换，按单写端迁移，旧位置停写 | 不可逆转换前保留可恢复的旧状态。不自动解除暂停、恢复已撤内容或丢弃未知投递 |

只读调用不接受自报的受众、决定、可信证据或发布动作。企业配置只能在受管位置选择预先批准的实现，不从当前业务仓自动发现插件。接入时先在合成目标上核相同协议的正例、拒绝、超时、迟到、撤回和旧客户端。真实平台是否具备替换资格由[联合验收](acceptance.md)另证。
