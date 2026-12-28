# 编写和订正

按实际用途写下会改变结果的条件、例外、取值来源和后果，带能回读的依据。能准确表达的规则可以直接提交。若原式或适用前提暂时无法编译，可以按现有身份和证据写有范围的说明，并保留未接纳的意图及缺口。写后看回执和实际可见内容。

预演或应用优先用 `write <任务> --request-file - --summary --json`。即使只有一个来源，原件或候选密集时也先取摘要。看有限的 `items`、`itemCounts`、`gapCount` 和本次附带的 `useCheck`。应用回执可用 `write <任务> --recover <请求号> --summary --json` 查回。确需前后正文、处置原因或待核项时再查[回执明细](#摘要与回执明细)。

同一判断影响多个动作时，可按作用对象写明条件不满足时的各自后果。原式与实际去向已能说明时，可以直接写入。[清点与交叉核对](guide.md#清点与交叉核对)

维护已有知识时，若当前安装支持用正式读口的精确引用定位目标，可在本次 `write` 预演中使用它。引用失效或有歧义时，用当前评审返回的可写引用再核所指成员。写入的依据仍取本次有效 `read` 证据或当前评审可用的依据引用。

## 从原件到第一条规则

在已登记的来源 `desk` 中用一份练习材料 `loan.md`。沿工作区使用说明登记独立来源和空 K。需要在 K 建立新对象时，由工作区管理者安装适用的身份登记策略。

```text
# 工具借用登记
现行条款 1　工具借出有窗口和借用柜两种领取方式。
现行条款 2　窗口生成纸质凭证，借用柜生成电子凭证。借出登记时，凭证类型仅由领取方式决定。
```

在 Windows PowerShell 5.1 中，先设置当前会话的 UTF-8 管道编码。后续示例都沿用此设置。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
'核对工具借出时的凭证' | .\kb.cmd build --source desk --goal-file - --json
.\kb.cmd resume <任务> --json
.\kb.cmd read <任务> --item <工作项> --source desk --path loan.md --lines 2-2 --json
.\kb.cmd read <任务> --item <工作项> --source desk --path loan.md --lines 3-3 --json
.\kb.cmd review <任务> --summary --json
```

用 `build` 返回的任务号和 `resume` 中的工作项运行两次 `read`，保存各自的 `evidence`。读取后再取 `review.writeRevision`。将下面的 `<任务>`、`<修订>`、`<依据1>` 和 `<依据2>` 换成实际值。组 `loan` 一起核对和保存，`@id` 指同组前面的意图。首轮用 `preview`，确认后用 `apply`。此小样保留完整回包，便于直接查看后文的 `items` 与 `gaps`。

```powershell
@'
request: loan-1
at: <修订>
mode: preview
## receipt object
group: loan
type: Capability
name: 借出凭证
basis: <依据2>
## loan object
group: loan
type: Scenario
name: 工具借用
basis: <依据1>
## use link
group: loan
target: @loan
relation: uses
to: @receipt
basis: <依据2>
## seen claim
group: loan
target: @receipt
kind: observation
scope: 借用柜凭证
text: 借用柜生成电子凭证。
basis: <依据2>
## action inventory
group: loan
entry: action
target: @receipt
event: 工具借出
scope: 借出登记
axis: 方式 = 窗口, 借用柜
basis: <依据1>
## initial inventory
group: loan
entry: state
target: @receipt
event: 工具借出
scope: 借出登记
state: stateless
reason: 凭证类型仅由领取方式决定
basis: <依据2>
## paper inventory
group: loan
entry: exit
target: @receipt
event: 工具借出
scope: 借出登记
when: 方式 = 窗口
effect: 凭证 = 纸质
basis: <依据2>
## electronic inventory
group: loan
entry: exit
target: @receipt
event: 工具借出
scope: 借出登记
when: 方式 = 借用柜
effect: 凭证 = 电子
basis: <依据2>
## cabinet rule
group: loan
target: @receipt
use: @loan
name: 借出凭证的生成
kind: observation
scope: 借出登记
event: 工具借出
exit: @electronic
state: stateless
when: 方式 = 借用柜
effect: 凭证 = 电子
stage: 借出登记
stage-basis: <依据2>
basis: <依据2>
'@ | .\kb.cmd write <任务> --request-file - --json
```

`items` 给每项结果，`gaps` 会列仍缺规则的窗口。保存后从回执或当前 `writeReferences` 取对象、场景和纸质出口的 `ref`。再写同名规则，`target`、`use`、`exit` 使用这三个实际引用，换为 `when: 方式 = 窗口` 和 `effect: 凭证 = 纸质`，其余有据字段沿用。用 `review` 核两个出口和兄弟分支，再按工作区指引准备。

### 常用表单字段

- `object` 用 `type`、`name`、`basis`。常用类型有 `BusinessObject`、`Capability`、`Scenario` 和 `Message`。可以用 `target` 复用已有登记。`claim` 用 `target`、`kind`、`scope`、`text` 和 `basis`。常用性质是 `observation`、`implementation`、`document`、`requirement` 和 `proposal`。材料和代码分别记录各自能证明的事实，批准走正式入口。
- `link` 用 `target`、`relation`、`to` 和 `basis`，可附 `scope` 和 `premise`。`field` 用 `target`、`name`、`value` 和 `basis`，可附 `unit`。`note` 用 `text` 保存原话，取得原位后可附 `basis`。
- 独立清点 `inventory` 的 `entry` 可选 `action`、`state`、`exit` 或 `message`。状态值用 `values`，相关的出口和规则用 `state`。规则可以逐行填写多个 `when` 和 `effect`。`when` 写有据的 `字段 = 值` 或 `字段 != 值`，`stage` 带 `stage-basis`，分支说明可写 `text`。

CLI 表单的清点 `axis` 和结果 `effect` 用 `=`。`<`、`<=`、`>`、`>=` 等阈值比较返回 `unsupported`。可用 `note` 保存原话，或按独立原位已经证实的离散取值登记。阈值划分也需要原位依据。

`basis`、`stage-basis` 每行只放一个回读编号，多条就重复字段。清点提示部分值未核时，按回执里的来源、路径和行段回读，沿用可核的原值。若出口的词分别出现但未能关联，补同一分支的守卫与后果，或提交把输入和结果放在同次记录里的独立观察。业务转述可以先写成有依据的 `claim`，仍待查的原话用 `note` 保存。

记录逐次发生的分支时，保留或补取同次原行的准确 `basis`，订正后用已保存的引用核对能否定位原行。共同范围可共用依据。只定位到整段时保留该原位，并说明逐行仍待核。

回执点名未识别的结果字段时，沿用原文的结果名称。回执指出自然原文里的结果状态未登记时，按该原位补 `inventory` 的状态清点，再核对出口。

### 条件值按原件类型写

短表单用 `axis` 清点值域，用 `when` 指定分支。原生类型取自逐行 JSON 对象的同名字段。JSON 数组和普通源码仍按原材料核对，不能用来自动确定原生条件类型。数字按 JSON 解析后的值填写。原件的数字 `1.0` 解析为 `1`，没有同形歧义时可写 `1`，也可显式写 `json:1.0`。文本 `"01"` 保留前导零，不能转换为数字 `1`。旧的纯文字材料依旧按文本核对。`scope` 只说明适用范围，需要参与判断的条件写入 `when`。

同一字段有 `true` 与 `"true"` 两种有据值时，回执会提示选择类型。短表单写 `axis: 复核值 = json:true, json:"true", json:false`，需要布尔分支时写 `when: 复核值 = json:true`。文本分支写 `when: 复核值 = json:"true"`。数字 `12` 用 `json:12`，文本编号 `"0012"` 用 `json:"0012"`。`json:` 可用于 `axis`、`when` 和草稿的 `where`，后面接一个布尔、有限数字或非空 JSON 字符串。数组、对象和 `null` 不支持。`!=` 只展开到独立清点已支持的其余取值，仍有未核范围时先补证。精读和试读时保留实际 JSON 输入类型。省略的条件输入保持待核，同形异型不会替代原值。[试读操作](try-read.md)

回执指出条件类型不符时，回读同次原件，核对该字段的实际值及后果。按当前评审版重登有据值域和出口，再用 `replace` 指向受影响条款，给新 `exit`、`when` 及现行依据。其他有据的文本分支继续保留。缺少可计算依据时，先保留有据陈述及待核项。旧 W 的历史修订原样保留，旧准备补丁应先按原件复查再重备。已合入的错误条件由原责任方按精确引用和原评审处理，升级不会替作者改写条件。

### 为已保存的局部对象补锚

对象回执会说明缺什么。**没有可用身份登记策略**时，局部对象、陈述和关系仍在 W。由工作区管理者核对已登记的 K 与适用策略，启用后重新取 `review` 的编写修订。**已装身份登记策略但缺原文锚点**时，用 `read` 回读原对象所据的同版原位，也可读一段覆盖它的上下文。选能持续指向概念定义或职责的原话。普通段落例如“签领档案长期记录工具借出和归还”，可以逐字用 `记录工具借出和归还`。单次领用号只作当次依据。

新对象可以直接在 `object` 段写 `anchor` 和该原位的 `basis`。对象已经在 W 时，从 `review.writeReferences` 选择它在维护工作项里的确切短号。补锚沿用已有名称、类型和适用范围。以下表单保留现有对象上的陈述、用途和关系，同组有其他待登记端点时为它们各加一段 `object`。

```powershell
@'
request: bind-archive-1
at: <当前修订>
mode: preview
## bind object
group: bind-uses
target: <签领档案的局部对象短号>
anchor: 记录工具借出和归还
basis: <定义原文的实际依据短号>
'@ | .\kb.cmd write <任务> --request-file - --summary --json
```

回执列出同组仍需补锚的端点或需核对的既有登记。补齐同组后预览，确认引用保留并用 `apply` 保存。之后仍按原评审与准备过程处理。

## 精确订正与求证

```powershell
@'
request: revise-1
at: 当前编写修订
mode: preview
## fix replace
target: 所指陈述短号
text: 订正后有原位依据的陈述
basis: 原位依据短号
'@ | .\kb.cmd write 任务号 --request-file - --summary --json
```

用 `rename` 与 `name` 改对象显示名。维护已有字段时，用它的精确 `target` 加 `replace`、原位 `basis`，并给出实际订正的 `text`、`value` 或 `unit`。例如旧格式仍有效、新合同适用另一套列时，保留旧字段和旧列值，用 `text` 说明何时沿用，另写新格式的字段和适用条件。字段仍有在用引用时，先按实际情况处理依赖，再用 `withdraw` 和 `reason` 撤回。已批准内容沿正式决定入口办理。

`rename`、`replace`、`withdraw` 都要带精确 `target` 和原位 `basis`。复查旧字段的引用时，按实际登记的键查反向关系。新增引用优先用同版读口返回的稳定 ID `owner/fields/id`。

`ambiguous` 时从回执选具体指向，`stale_input` 时重取 `review`，`needs_evidence` 时用 `read` 回原位验证条件或结果。发现相反原件时，可用 `challenge` 带原判断 `target`、相反依据与 `text` 提交待核。`revision` 是回执所涉编写视图，历史候选仍可按工作项修订读回。

### 摘要与回执明细

摘要里的 `saved` 和 `continuable` 说明保存与接续状态。用 `writeDetails.revision` 作为明细的 `--at`，按 `writeDetails.sections` 选择需读范围。前后变化可看 `/delta`，逐项处置看 `/items`，待核问题看 `/gaps` 或 `/changes/pending`。回执和计数用于定位，正文以实际读到的材料为准。附带 `useCheck` 时，按其观察或限制决定是否补查。[作者复核与接续](try-read.md#作者使用复核)

应用后用恢复入口读明细，例如 `write <任务> --recover <请求号> --section /gaps --at <明细版> --json`。预演明细重送同一 `preview` 表单，使用同样的分段选项。编写前版变化后重新预演。续页沿用同段和页长，将 `writeDetails.nextCursor` 传给 `--cursor`。应用请求中断时可用原请求号恢复，确需重试时重送同一内容，换内容用新请求号。省去摘要和分段选项可取原有完整回执。

`write <任务> --draft --json` 按需查看当前原件。可用 `--item` 或 `--event` 收窄。草稿列实际变体、分母和未核边界。用 `select` 带选项短号及当时的 `at`，用 `where` 指定确实适用的成员。首轮需要选择具体使用场景。批量全选只有全部对象、条件与效果可核时才能成立。

```text
request: loan-draft-1
at: <当前修订>
mode: preview
## choose select
target: <选项短号>
at: <草稿修订>
where: 方式 = 借用柜
```

从清点直接起草时，再给 `use` 为实际使用场景的短号，可附 `name` 和有依据的阶段。草稿可随时关闭，继续用同一业务表单直接编写。
