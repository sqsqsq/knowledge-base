# 判定程序契约与证据边界

本页对照真实代码，说明参考程序怎样调用、返回什么、哪些事仍要调用方来做。它是 Node.js 24 本地模块，无外部依赖，随 v2.0 交付。设计升到 v3.0 以后，题目登记、25 种运算和返回格式都没有变。正式实现按[开发说明书](../development.md)使用严格类型和受控适配器。

什么时候选哪些题见[判定体系](../semantics/judgment.md#2-这些问题在什么时候用到)。目标行为与现有函数的差距集中写在[现有函数还做不到什么](#现有函数还做不到什么)，其他段落说的都是今天能运行的行为。

## 1 正式依据和程序入口

| 内容 | 唯一维护位置 |
|---|---|
| 原始问题、判据、编号与跨行业任务 | [能力问题基线](../competency-questions.md) |
| 每个编号所需的记录、证据、主计算、AI 职责、缺口、转交条件、反例 | [问题登记表](../../rules/catalog.json) |
| 任务目标、事件、去重与执行 | [plan、guide、runPlan](../../rules/plan.mjs) |
| 八种记录形态、结构候选映射和对照复核 | [requirements、fromDraft、diagnose](../../rules/modeling.mjs) |
| 证据范围检查、模型建议与分流 | [evaluate、attachNote、next、groupReferrals](../../rules/index.mjs) |
| 具体计算 | [关系和证据](../../rules/links.mjs)、[条件和判断](../../rules/conditions.mjs)、[比较和交接](../../rules/comparison.mjs) |

登记项的 `forms` 是所需的持久或任务结构，`record` 指明要表达的内容，`inputs` 说明应收集的证据。`check.op` 和 `args` 选择并配置一个已注册的计算函数。`compute` 是完整产品应做的判定，`assist` 限定模型的调查职责，`missing` 指向缺证时的下一步，`review` 限定可能发生的责任决定。`contrast` 仅供研发验收，生成运行包时移除。

**执行边界。** 能力问题不直接变成查询语言。描述性文字不作为可执行表达式，程序从固定函数表选择实际计算。每题的主计算证明其中一个关键区别。完整答案可能还要其他题、条件归一、人工决定或真实查询。不得将 `observed` 解读为整题已经回答正确。

## 2 怎样从 90 题选择这一次要做的事

- 任务类型来自原套件或已核准的工作流程。`plan` 合并已知的任务目标、执行中发生的事件以及模型建议扩大调查的目标。去重后保留每个入选原因。只有目标与已观察事件都未选出题目时，才缺省选 T1、T6，之后再合并建议。已有其他事件不自动添加这两项。不能让意图模型直接删掉流程明确要求的题。
- `events` 中的范围改变、交接、来源变化、更正、受众变化、发现丢失等事件来自实际任务。用户改口后按受影响的子问题运行，不重新解释无关决定。
- `requirements` 按记录形态聚合题号，每个问题都需要证据。`guide` 给出这一题的调查约束。普通 Agent 无需将整张登记表塞入上下文。组合范围过大时按场景或结果分块，保留跨块引用和完整的反例核查。
- `runPlan(frame, inputs, task)` 接收同一范围、作用点和比较快照。inputs 按问题编号绑定已获准的上下文与证据。未提供的计划项保留 unchecked。每个结果有 finding、follow 和可选的 noteRequest。返回的 referrals 只是一组需处理的事项，不会发送消息、执行审批或改写知识库。
- 参考程序按已归一的输入独立执行计算，调用者根据实际前后依赖传递数据。题号次序不是工作流执行顺序。完整调度器将前一计算的有据输出变成下一次的输入，保留选用路径与原证据，不由模型拼接新的“事实”。

例如改变交付方式，同时需要跨阶段交接。工作区执行 `kb.cmd judge plan applicability changed_scope transfer`。D2 既由任务类型触发，也由范围事件触发，只登记一次。T2 追踪前提变化，T3、T4 核查交接。供给 D2 的一条独立最小输入如下。

```json
{
  "scope": "demo-reader",
  "snapshot": "sample-7",
  "subject": "return-policy",
  "context": {"values":{"method":"self"}},
  "observations": [
    {"status":"available","scope":"demo-reader","snapshot":"sample-7","ref":"f1","locator":"手册第 1 条","data":{"id":"eligible","when":{},"effect":"核验资格"}},
    {"status":"available","scope":"demo-reader","snapshot":"sample-7","ref":"f2","locator":"手册第 2 条","data":{"id":"pickup","when":{"method":"door"},"effect":"核对取件码"}},
    {"status":"available","scope":"demo-reader","snapshot":"sample-7","ref":"f3","locator":"运费第 1 条","data":{"id":"fee","when":{"payer":"customer"},"effect":"自付运费"}}
  ]
}
```

用 `evaluate("CQ-D2", packet)` 计算。eligible 匹配，pickup 因 method 不同排除，fee 缺 payer。输出为 partial 和 conditions_missing，同时保留三种结果和各自依据。该例证明只有完整的排除条件才能删去专属步骤。输入不含用户实际订单、支付信息或公司配置。

## 3 证据的信任边界

调用程序在实际授权边界内选源。归一化之前保留来源身份、版本和必要原文，将引用绑定到可回读的位置。批次 snapshot 表示本次比较使用的固定输入组合，允许显式比较两版材料。历史版号仍在原始定位和 evidence 数据中。scope 是已经批准的目标与受众范围代号，实际部署同时核对主体和用途。subject 是该题的具体作用点，不能用宽泛的领域名称代替。

- 每条 available 观察有范围、比较快照、唯一 ref、locator 和 data。程序检查同范围、同快照、引用不重复和定位存在。实际适配器仍承担来源真伪、权限、类型解析、前后版本绑定和字段含义。JSON 里自己填 available 不能获权。
- 受限记录只由可信工具提供允许披露的状态。结果不回传受限值或定位。该次已有可见依据时，允许返回限定的局部计算。权限、采纳、唯一结果、比率或正式条款重建缺少必要输入时停止该结论。没有可见材料时保留 denied、failed、stale、unverified、missing 或 unchecked 的区别。
- basis 列出本计算实际见到的证据和定位，不表示每一项都支持同一个结论。路径有逐跳引用，比较和条件按记录标识区分。不同题的局部编号必须连同题、范围、快照及来源标识回读。
- `attachNote` 接受本题的 question、subject、scope、snapshot、refs、text。拒绝未登记引用、额外批准字段及所列判定字段错配。任务和工作项的对应由调用者检查。自然语言说明仅为 proposal。任何可能影响正式业务结论的新主张，都要由可信输入独立核对。程序不能单凭字符串判断一段文字的真实含义。

## 4 25 种计算的归一化输入

下表列出一次计算所需的最小字段。编排时还要带上前述身份、版本、可见性及引用。数据是一组已明确范围的观察，id 是该组的稳定局部标识。比较值用规范化的非空标量，布尔 false 和数字 0 是有效输入。涉及多语言、计量、日期和语义别名时先由相应适配器转换，不允许按显示值猜单位或身份。

登记项可以要求特定的最小输入。required 要求实际查询提供的维度。bound 要求适用条款明确覆盖的维度。dated 要求可核的有效期。observe 要求同一对象、同一业务日的明确观测，不能用调用者自行给出的状态填补。演练将 H2 的环境开关和 O2 的个案状态分别绑定到 runtime_value 和 case_state 资料。实际部署按业务时效缩短观察窗口。

### 身份、关系与证据

| 操作 | context 和 data | 计算与限制 |
|---|---|---|
| identify | 两条 space、key，可带已确认 canonical 与有效期 | 同来源的稳定键和跨来源对应分开。不同来源没有对应就待对齐。相同键的竞争对应产生冲突 |
| choose | 按 args 指定的维度筛选。每条有 id、value 和限定 | 返回已知候选、缺限制项及不同释义。用户未给的维度允许多个候选。只有影响结果的歧义才需要澄清 |
| path | start 与 from、rel、to 边。args 指定方向和长度 | 前缀 - 表示反查，末尾 + 表示沿同类边继续找可达项。固定步数保留通往同一终点的不同证据路径。递归时每个顶点只展开一次，给出见证，不能宣称列全所有路径 |
| impact | changed 为变化的依赖键。输入有 input 和 dependent | 反查传递依赖，保留每个新影响者的见证。集合本身也可以作为依赖键。未到达对象仅限本批已知范围 |
| lineage | citations 指向 id、parents、event | 回溯原始事件，按事件去重。显式空父集加原始事件才算根。断点和循环不计为独立来源 |
| coverage | kind 为 expect、found 或 exclude，逐条有 item。expect 有独立 inventory，exclude 有 reason | 对照独立清单、实查和排除项。缺清单不声明完整。超出清单项也要解释 |
| stages | expected 为共同目标或分阶段参考值。每一阶段有 stage 和 value | 按 args 的实际观察顺序找第一个不同值。较早环节不可见时只报告未知，不将其推断为错误。阶段值是经核实的条款标识、版次或可比较的口径 |
| cite | 指定 claim，可限定 edition。各条提供 claim、edition、form、excerpt | passage、table_row、observation 可以定位到内容。标题和预览不足以核实完整条款，仍需审查证据与结论的语义对应 |

### 条件、时间和责任

| 操作 | context 和 data | 计算与限制 |
|---|---|---|
| match | values 是已知输入。各条有 id、when、effect，可带有效期 | 键之间同时成立，单键数组为允许值集合。显式不匹配可以排除，缺键保留未知，空条件只在已限定范围内表示共享。旧授权复用还需明确主体、对象、用途与时效 |
| resolve | 同 match，另可提供 over、under、authority、when 和有效期 | 只有双方命中且有可用的独立覆盖依据时才应用优先关系。循环、相反结果、无覆盖组合与缺条件分开。不得由时间或具体程度自行猜优先 |
| matrix | points 为独立枚举的可达输入，条款同 resolve | 对每个点重放，输出冲突见证、空白或已测点覆盖。未提供完整输入域时不能承诺全部覆盖 |
| collide | 输入为带 subject、from、until 的条件行，可带覆盖记录 | 对同作用点、相反结果求时间和枚举条件交集，输出满足两者的范围。局部覆盖不能消去整个交集。未知优先范围留待核实 |
| timeline | at、可选 knownAt。每条有记录日期 recorded 及 approved、proposal 或 observation 类别 | 区分有效、未来、过期、计划、观察和当时尚未知的记录。只用日历日，起日包含、止日不包含。生产接入须保留时区和原时间精度 |
| adopt | subject、version、unit、at。记录含同一组身份、kind 和有效期 | 仅核对 adopt 和 withdraw 记录。其他材料仅为参考，同期相反决定保留冲突 |
| permit | actor、action、item、purpose、audience、at。受控资料提供角色任职、allow、deny、有效期和例外次数 | 核对记录中的范围和剩余次数。适用的显式禁止优先，缺依据不放行。它不代替实际鉴权，不消耗批准次数，不返回秘密内容 |

### 对照、度量与交接

| 操作 | context 和 data | 计算与限制 |
|---|---|---|
| compare | 两条或以上记录带 id 和按 args 指定的维度 | 按维度列出相同、差异及缺值。没有差异不自动代表完全等价或可以复用 |
| delta | 每项有 side、id、value。side 为 before 或 after | 以稳定项比对新增、移除、变动和保持。两个范围必须可比较，移除不说明已获准删除 |
| verify | expect 有 id、test、version、expected，run 有 case、test、version、actual | 分开没有测试、未执行、版本不符、实际失败、已观察一致。仅对声明检查点负责 |
| threshold | goal 和 measure 按 target、metric、unit、window 对齐，带 comparator 与数值 | 支持小于、大于和含等号的比较。无同口径实测不能宣称达标 |
| experiment | 指定 factor，观察行有 id、before、after、resultBefore、resultAfter | 变更前后只能有指定变量变化，要求改变和不变的对照。只证实该实验差异，不能由此认定因果 |
| rate | metric、unit、cutoff 对齐授权快照，按 item 去重。bucket 为 count、miss 或 outside | 计算样本分子、分母及比例。同一实体计数归属相反时停止。空分母和没有当前数据不能报 0 |
| rank | limit 指定可处理数量，输入有 issue、decision、link | 去重后先比较 blocks 的决定数，再比较受影响的独立决定数。并列按标识稳定显示。不是风险分数 |
| patch | 依次提供 sequence、clause、version、action、value，可带生效日。更新和撤回须有 replaces | 从 base 回放 add、replace 或 retire 的明确事件。旧条款不因新材料没提到就失效。错版和竞争写保持冲突 |
| overlay | sequence 选择方案，数据以 plan、id、value 表达覆盖，base 保存共同基线 | 每次自基线应用一个方案。未取得方案时报告，独立结果不写回原材料 |
| handoff | 按事项 id 对照 required、received 和独立 decision。保留 basis、version、disposition、reason。待决带 owner，已登记的 topic 与 unresolved 也要交接 | 决定为 use、exclude 或 pending。缺引用、改版、遗漏、越权关闭和多出的无来源结论分别列出。restore 仅返回需要带回的待核内容，不签发新决定 |

### 现有函数还做不到什么

下表每一行都对照过源码。写正式实现时，“由谁补”一列指向相应的开发步骤，不能把它当成函数已有的能力。

| 函数 | 实际做到 | 做不到 | 由谁补 |
|---|---|---|---|
| plan | 按目标和事件选题并记下原因。一个都没选中时才默认选 T1、T6。建议只会增加题目 | 不看材料，不知道有哪些入口和状态，也不判断某题是否已经回答 | 按清单建立工作项，步骤 2.1 和 2.3 |
| runPlan | 在同一个范围、作用点和快照内逐题各算各的，没有输入的保留 unchecked | 不把前一题的结果传给后一题，不设 mode，不从 D1 的路径推出 D2 的范围 | 调用方按实际前后依赖传数据，步骤 2.4 |
| pendingFor | 当前范围内缺条件的 D2 结果，对上已登记的事项和责任人，转成待定记录 | 冲突、权限受限和其他题目都不转换。没登记的事项不会出现。`version` 照抄判定时的快照，正式接入以后那是发布清单的编号，不是知识版本 | 原任务另行保存，步骤 3.1 和 3.4。`version` 由调用方换成 `basis` 引用里带的知识版本，清单编号[另外记](interfaces.md#交接记录怎样写) |
| handoff | 查出漏掉的事项，依据、版本、主题或条款次序不一致，未决被无决定关闭，以及多出来的结论。收到的仍是待定时，再比责任人和未决维度 | 原来采用、后来改成排除，或者反过来，只要写了理由就算保留。关闭未决时只看有没有内容相同的决定，不看它的期限和范围。用途有没有被定下来，规则的原文后来改没改，它都不比。也不看下游正文和测试有没有替业务作决定，分不出隔离验证、正式验收和对外启用。引用逐字比，两边从不同的页读到同一条规则，版本不同就误报 | 交接核对先[去掉版本认是不是同一条](interfaces.md#交接记录怎样写)，再补比较前后处置，核对决定的期限和范围，看下游写明的用途和依据，步骤 3.4 |
| coverage | 对照另外给的清单，列出缺项、多项和排除项 | 不产生清单。清单和规则同源时，两边会一起漏 | 来源适配和独立通读，步骤 2.2 和 2.3 |
| impact | 沿登记过的依赖一路反查 | 漏登记的依赖查不到。返回 `no_known_dependent` 只说明没有登记过。只看传进去的那几行，没打开的页不在里面，编号写错了也是同样的返回。几个编号一起传，只要一个碰到规则就返回 `recheck`，不指出哪一个没有查到 | 一次只传一个编号，再按[依赖索引](interfaces.md#页尾条款表和依赖索引)取别的页，步骤 3.2 到 3.4。从结果往回查，步骤 4.1 |
| matrix | 在给定的每个点上试每条规则，报告空白和相反结果 | 不列状态和动作。规则没写某个维度时，按该维度各取值共用处理 | 状态和动作清单，加上逐个写明状态，步骤 2.2 到 2.4 |
| resolve、collide | 判断同一输入或交集里有没有相反结果，应用有依据的优先关系 | 按结果文字是否相同判断。两条可以同时做到的要求，措辞不同也会报冲突 | 先按规则的 `controls` 分组，控制同一个结果的才比较，步骤 2.4 |
| timeline | 区分有效、未来、过期、计划和观察 | 只认 approved、proposal、observation 三类，其余归入时间不明 | 适配器按批准记录转换，步骤 2.2 |
| attachNote | 核对题号、作用点、范围、版本和引用 | 没有任务号，也不判断文字写得对不对 | 调用方绑定工作项，正文由独立核对负责，步骤 2.4 和 3.5 |
| next | 给出补查、保留、澄清或转交的建议 | 不执行，不发消息，不批准 | 任务执行器和原有审批 |

### 三道检查怎样借用现有计算

下面这段能独立运行。在研发仓根作为 ES 模块交给 `node --input-type=module` 的标准输入。它用开通样例的三条规则，字段和取值与[正式提交格式](interfaces.md#怎样交回清单和规则)一致，依次演示第二道检查找出两处空白、不写状态时同样的遗漏变得看不见、出口清单本身少一项时查不出来，以及交接时采用被改成排除而没有提示。

```js
import assert from 'node:assert/strict'
import {evaluate} from './rules/index.mjs'

const frame = {scope:'demo-reader', snapshot:'sample-2', subject:'object.application'}
const seen = (id, data) => ({
  ref:id, locator:'sample-2/rule.open/'+id, status:'available',
  scope:frame.scope, snapshot:frame.snapshot, data
})
const row = (id, when, effect) => seen(id, {id, when, effect})
const ask = (question, observations, context={}) => evaluate(question, {...frame, observations, context})

// 状态、动作和条件的取值另外列出，不从规则倒推。这里只算“提交申请”这一个动作
const event = '提交申请'
const states = ['NONE','PENDING','OPEN','REJECTED']
const points = states.flatMap(state => ['ACTIVE','OTHER'].flatMap(binding =>
  ['REUSABLE','OTHER'].map(policy_result => ({event, state, binding, policy_result}))))
const first = {event, state:['NONE','REJECTED'], binding:'ACTIVE', policy_result:'OTHER'}
const rows = when => [
  row('not-bound', {event, state:states, binding:'OTHER'}, '申请不变，提示先绑定'),
  row('reusable', {event, state:states, binding:'ACTIVE', policy_result:'REUSABLE'}, '已开通，不发请求'),
  row('first', when, '进入等待，发出请求')
]

// 第二道检查：缺的两格是等待中和已开通时再次提交
const strict = ask('CQ-L2', rows(first), {points})
assert.equal(strict.signal, 'matrix_hole')
assert.deepEqual(strict.detail.tests.filter(t => t.signal === 'uncovered').map(t => t.values.state), ['PENDING','OPEN'])

// 不写现在的状态，程序按四种状态共用处理，同样的遗漏就看不见了
const {state, ...noState} = first
assert.equal(ask('CQ-L2', rows(noState), {points}).signal, 'listed_points_covered')

// 第一道检查：清单里没有的出口，coverage 不会替你发现
const exits = (listed, written) => [
  ...listed.map(item => seen('list-'+item, {kind:'expect', inventory:'扫描清单', item})),
  ...written.map(item => seen('rule-'+item, {kind:'found', item}))
]
assert.deepEqual(ask('CQ-L1', exits(['x1','x2','x3'], ['x1','x2'])).detail.absent, ['x3'])
assert.equal(ask('CQ-L1', exits(['x1','x2'], ['x1','x2'])).signal, 'listed_scope_covered')

// 交接：把采用悄悄改成排除，只要写了理由，现有函数就算保留
const passed = (kind, disposition) => seen(kind, {kind, id:'reusable', basis:'sample-2/evidence/E3',
  version:'sample-2', disposition, reason:'本期不涉及'})
assert.equal(ask('T3', [passed('required','use'), passed('received','exclude')]).signal, 'handoff_preserved')
console.log('ok')
```

后三段都是**现有函数的限制**，写出来是为了让正式实现有明确的反例。第三道检查没有对应的函数。要从规则里找出“等待时又发一次请求”和“同一个编号再次进入等待”的行，再推演两份结果的先后，见[结果回来时分得清是哪一次](../workflows/production.md#第三道-结果回来时分得清是哪一次)。

列目录、取整页、取依据和核对成果是套件需要的四项能力，它们与这些函数的关系见[四项能力和现有协议的关系](../integration/suite-integration.md#四项能力和现有协议的关系)。核对成果会读设计正文，默认在获准的任务环境内执行。

### 当前输入和假设输入不能通用

`pendingFor` 对 D2 的当前范围结果执行一次关联。只有 mode 为 current、题号和实际作用点一致、范围和快照匹配且原任务明确登记该事项与责任方，才把仍然缺少前提的条件转为带依据的 pending。假设输入用 hypothesis，没有进入这条写入路径的资格。函数只返回原套件可接收的记录，不访问任务库。原事项里的 topic 是对关键任务的受控描述，unresolved 是缺少的条件维度。已登记的有序条件行通过 clauses 保留同版引用。只传编号、丢主题、缺前提、漏行或无依据关闭时，T3、T4 给出恢复建议。对同版依据重新取证，正文对读者不可见时仍保留限制。程序检查结构交接，不能只凭保留了字段就断言最后一段文字表达正确。最终采用或排除仍依据真实任务与相应授权。

### 调用片段

```js
import {runPlan} from './rules/plan.mjs'

// 在调用者中将本页首次出现的 JSON 作为 packet，再运行以下片段
const {scope,snapshot,subject}=packet
const batch=runPlan(
  {scope,snapshot,subject,events:['changed_scope']},
  {'CQ-D2':packet},
  {sourcesByQuestion:{'CQ-D2':['费用制度@7']}}
)
const affected=batch.steps.map(s => [s.id,s.finding.signal,s.follow.kind])
```

T2 因没有前提依赖记录而未检查，D2 列出混合结果并选择已有的新来源补查。参考程序不会自发访问该来源。宿主确认该引用在允许列表内后执行读取，成功或失败都记录实际尝试。正常补查时将 action.attempt 原样交给下一次调用的 task.attempted，新记录或来源版本可以触发下一次。

### 从一次查询到可交接的判定

**取得查询结果后还有一次装配。** v1 的 `via` 是一串可追溯的对象定位，不能直接拆成有谓词的事实。`content` 可以是阅读页，不能自动视作真实业务执行记录。只有经获准的 K 关系、原文以及适配器核实了字段和含义，才产生对应的观察。

| 步骤 | 谁提供输入 | 必须留下什么 |
|---|---|---|
| 认定起点 | 原任务声明实际目标、发生的事件和用户没有确认的前提 | 新一轮调查需要核对前提时明确传 `new_investigation`，避免误用缺省选择 |
| 查关系 | 调用者从实际快照取得含方向、角色、限定和原引用的边 | 以能力作起点查参与场景和约束。若只有页面间的导航路径，保留线索，不能造出 uses、constrains |
| 查适用 | 以规则为新作用点建立独立判定输入，保留原路径及证据 | 依据当前任务已确认的维度做 D2。录入方式、业务用途和外部判断必须能够独立缺失 |
| 补查或转交 | 执行器记录实际尝试，任务声明需要哪些决定 | `runPlan` 从 `sourcesByQuestion` 选择该题资料。直接调用 `next` 时使用 `sources`。补查返回新观察后再计算 |
| 形成交接 | 原套件声明哪些事项必须交给下一阶段，读回同版有序条款 | 以 `pendingFor` 转换适合的当前 D2 缺参项。另行保存不属于该转换的其他冲突、权限限制和未知 |

`runPlan` 使用 frame 的 scope、subject、snapshot，按题取输入中的 context 与 observations。入口应先核实原问题、作用点、比较版本和目标一致，再构造 frame。不能只把两份材料的 snapshot 字符串改成一样。跨两个作用点应分开执行。它不会自动从 D1 的路径生成 D2 的范围，也不会自动把找到的内容变成强制交付事项。

**可独立运行的调用对照。** 在研发仓根把下一段作为 ES 模块交给 `node --input-type=module` 的标准输入。示例假定受控读取已经完成，给出有限观察。`mode` 由持有当前任务的程序标记，判定函数不会推测该字段。这里用一条运输条件展示同一观察为何会产生不同交接资格。

```js
import assert from 'node:assert/strict'
import {plan, runPlan, pendingFor} from './rules/plan.mjs'

const selected = events => plan({events}).map(x => x.id)
assert.deepEqual(selected([]), ['T1','T6'])
assert.deepEqual(selected(['changed_scope']), ['T2','CQ-D2'])

const frame = {
  scope:'returns-reader', snapshot:'return-7',
  subject:'freight', events:['changed_scope']
}
const fact = {
  ref:'f3', locator:'return-7/clause/3', status:'available',
  scope:frame.scope, snapshot:frame.snapshot,
  data:{id:'fee', when:{payer:'customer'}, effect:'check freight'}
}
const inputs = {'CQ-D2':{context:{values:{method:'self'}}, observations:[fact]}}
const batch = runPlan(frame, inputs)
const finding = batch.steps.find(s => s.id === 'CQ-D2').finding
assert.equal(finding.signal, 'conditions_missing')
assert.equal(batch.steps.find(s => s.id === 'T2').finding.signal, 'unchecked')
const required = [{
  question:'CQ-D2', subject:frame.subject, scope:frame.scope,
  snapshot:frame.snapshot, decision:'fee', owner:'policy',
  clauses:['return-7/clause/3']
}]
assert.equal(pendingFor(finding, required).length, 0)
assert.equal(pendingFor({...finding,mode:'hypothesis'}, required).length, 0)
const [item] = pendingFor({...finding,mode:'current'}, required)
assert.deepEqual(item.unresolved, ['payer'])
assert.equal(item.basis, fact.locator)
console.log(item.disposition, item.unresolved)
```

应输出 pending 和 payer。故意删掉 `required` 中的责任者，或把 decision 写成题号，便不能建立这个交接项。decision 在此等于未匹配条件行的 id，owner 是该事项的实际责任角色。未生成交接项可能是缺少登记，不能据此推出无须处理。跨进程应读取原任务的交接数据，再核对 T3、T4 和同版正文。

模型建议是另一条路径。`attachNote` 核对题号、作用点、范围、版次和引用，**没有任务号字段**。调用者必须用当前任务和工作项定位允许附注的那一次判定，不能仅凭引用同名跨任务接收。引用核对成功仍不等于语义或授权核实。

## 5 如何读程序返回

- state 描述计算状态。observed 只说明得到可复核观察。partial 表示仅有局部结果，unknown 表示条件不具备，conflict 和 ambiguous 分开表达相反结论和多个解释。denied、stale、failed 分别代表权限、快照、执行失效。
- signal 给出可测试的细分结果。detail 存放匹配项、排除依据、见证、未决项或恢复建议。limitations 记录访问状态。basis 为已使用的来源范围，不能脱离 subject、scope、snapshot 和 question 复用。遇到不支持的输入格式时，失败或 invalid_input 均不可拿来证明业务不存在。
- follow 按当前可见性、输入版次、尚未尝试的可用来源和对交付的实际影响分流。restrict 保持受限，refresh 重新取版，investigate 指向补查，retain 保持未知或未决，use_observation 可复用有界观察。clarify 和 refer 仅产生请求建议。任何状态都不会自动执行有副作用的动作。
- 现有读取协议仍用 context、evidence 和 providerV 1。计算状态不可塞回其退出码或把 partial 解释成查无结果。适配器只将可核实的字段变成判定输入。路径上未提供的边类型不可由模型猜测。样例中的解释使用了已知测试映射。

## 6 人介入需要满足什么

`task.dependencies` 来自原工作计划。每项绑定 question、scope、snapshot、subject 和 decision。匹配不到实际依赖时停留在调查结果。仅查询已有决定时 intent 不使用 request_authorization。参考程序按以下次序处理。

1. 已拒绝的请求不能换身份重试。过期输入先重新核对。无效资料不得直接进入人工业务决定。
2. 还有未检查的同范围合法来源就优先提出补查。程序不会因为模型自报“已经努力过”而认定资料已穷尽。attempted 来自实际运行记录。
3. intent 为 deliver，且登记允许澄清、同一决定的 outcomes 明确列出至少两个不同交付后果，还要观察到多个候选、分支缺参、前提差异或范围重判，才建议问用户。单纯没有找到任何路径时保留调查缺口。不同措辞的同一结果应使用相同后果标识。
4. intent 为 deliver，且登记允许裁决，计算确认为冲突、原交付确实需要该结论时，建议转给登记角色。仅有采访材料不一致或交接不完整不能直接升级，需先以 E3、D4、L3 等重核原冲突。原业务责任方和权限仍由企业系统决定。
5. 只有原授权流程确实提出 request_authorization、该问题允许触发授权且存在匹配依赖时才建议转交。实际授权检查永远在原执行系统完成。没有登记新人工步骤的题不会自动触发该题的业务审批。
6. 按同一作用点、范围、快照、问题、原因与责任角色聚合，保留所有依赖决定。一个作用点必须足够具体，不能将不同例外都写成同一业务域。跨权限边界分别处理。

## 7 规则变更和验收

- 扩充已有规则时修改唯一登记项、证据适配说明和对照。新增一种计算必须有无法由现有操作区分的正反样本、缺证处理和输出解释。改动字段语义时明确是否需要升级接口。
- 参考形式的 `diagnose` 接收独立参考答案、事实层结果、各可用表达的语义特征 meaning 和求值 replay、可选的消费结果。纯任务问题回到工作流。其余问题先看输入、再看编码、求值和下游。存在能恢复两个答案的现有表达就复用。未尝试的先补试。仅当受测表达都丢失区别才生成待复核的表达缺口，结论范围为 tested_encodings_only。
- 试验程序只覆盖枚举条件、标量比较、已定义的路径及日期等有限语法。复杂表达、精确金额、跨区时钟、全文语义、权限系统、真实审核、运行采集与持久队列须由对应的正式实现验证。扩展语法不得改变未知、限制与授权语义。不得把未支持的操作解释为“通过”。
- [合成对照](../../examples/judgment/README.md)包含 90 组题目、分流和 12 个跨行业任务的复算入口。完整业务验收仍按[验收](../acceptance.md)执行。

## v3.14 共用可用结果

本节定义 v3.14 当前的生产与消费约定。适用的输入包含条款及其修订、已核上下文、来源和证据范围、用途、作用点、时段、批准及可能竞争的条款。从现有 [policy](../../src/knowledge/policy.mts)、[条款投影](../../src/knowledge/projection/clauses.mts)与[消费复算](../../src/app/consumption/assessment.mts)使用共用转换，沿用 [decide](../../src/knowledge/judgment/decide.mts)的求值和优先逻辑。生产评审、候选试读、正式消费及企业组合的各个入口以同一判断重算，入口保有本次授权和已见范围。同一输入下各入口的可用结果应相同。范围缩小后，受影响的结论只能维持或收紧。

1. **候选匹配。** 用作用点、用途、时点、状态及条件选择条款。缺少输入时保留条件未明及来由。实现观察和未获批准的材料仍可解释、复算或用于偏差核对。
2. **批准与证明。** 命中、获得批准、有足够依据采用分别核对。批准按当前适用时段、用途、条件和结果范围生效。批准空白或过期不得靠实现观察补足。已见依赖与未决经共用语义归一，保留实际限制范围。
3. **竞争与例外。** 已批准且可能改变当前结果的规则，即使条件未核，也继续参与冲突、例外和优先级判定。不能通过先丢掉待核规则而让默认结论胜出。若可能影响只落在一个结果，其他已核独立结果仍可用。若共同前提待核，限制覆盖所有依赖项。已证明同一结论的另一组充分依据也需核竞争和权限。
4. **交回结果。** 生产 `outcomes` 和准备 `values` 中作为可采用的项须通过上述判定。原件观察、候选值、冲突和待核问题各按既有发现与交接信息返回，写清已知条件和需要补取的输入。截止、缺页、查不全或裁剪可能隐藏有影响的适用例外时保留受限事实并暂停相关定案。

原条款与已有 `unknown.affects` 的整条、分支或条件影响共用归一化，旧格式仍走同一判定。可选的分项依据和局部限制有[正式知识语义](../semantics/knowledge.md#v3.14-按用途加深和分项依据)。新字段先验证读侧和合稿，最后才开启正式写入。验收以[同一未决和竞争反例](../v314/acceptance.md#p0-最小反例)为准。
