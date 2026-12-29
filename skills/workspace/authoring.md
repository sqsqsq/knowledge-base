# 编写和订正

按实际用途写下会改变结果的条件、例外、取值来源和后果，带能回读的依据。能准确表达的规则可以直接提交。若原式或适用前提暂时无法编译，可以按现有身份和证据写有范围的说明，并保留未接纳的意图及缺口。写后看回执和实际可见内容。

预演或应用优先用 `write <任务> --request-file - --summary --json`。即使只有一个来源，原件或候选密集时也先取摘要。看有限的 `items`、`itemCounts`、`gapCount` 和本次附带的 `useCheck`。应用回执可用 `write <任务> --recover <请求号> --summary --json` 查回。确需前后正文、处置原因或待核项时再查[回执明细](#摘要与回执明细)。

同一判断影响多个动作时，可按作用对象写明条件不满足时的各自后果。原式与实际去向已能说明时，可以直接写入。[清点与交叉核对](guide.md#清点与交叉核对)

维护已有知识时，若当前安装支持用正式读口的精确引用定位目标，可在本次 `write` 预演中使用它。引用失效或有歧义时，用当前评审返回的可写引用再核所指成员。写入的依据仍取本次有效 `read` 证据或当前评审可用的依据引用。

## 直接写正文

安装的 `kit/version.json` 有 `proseV: 1` 时，首选这种写法。一份稿件写一个对象，每个标题写一条判断，末尾标出原件位置。读者会分开办理或分开提问的事各写一份。几件事都要经过、有自己的条件和例外的，单独写一份并标明谁用到它。只讲一件事的材料写一份就够。程序会按固定来源取件、登记依据并保存，事先读过或没读过都可以引用。

```powershell
@'
format: kb.prose/1
at: <修订>
type: BusinessObject
name: 凭证类型
kind: document

## 窗口借出
窗口生成纸质凭证。凭证类型仅由领取方式决定。
依据 loan.md#L2-L3

## 借用柜借出
借用柜生成电子凭证。
依据 loan.md#L3-L3
用于 工具借用
'@ | Set-Content -Encoding utf8 .\稿.txt
.\kb.cmd write <任务> --request-file .\稿.txt --summary --json
```

- 稿件也可以由编辑工具直接写成 UTF-8 文件，`--request-file` 后写它的路径。用 `-` 时从标准输入读取。
- `at` 用上次写入回执的 `revision`，首次用 `review <任务> --summary --json` 的 `writeRevision`。
- 续写已有对象时用 `target: <对象引用>` 代替 `type` 和 `name`。订正一条已存判断时用 `replace: <判断引用>` 和 `reason: <原因>`，稿件里只留这一条的完整新正文。
- 原件说明本对象办理时要用到另一对象时，在该段依据之后加一行 `用到 <对象名称或引用>`。反过来由对方使用时写 `用于 <对象名称或引用>`。一行只写一个对象，多个就写多行。写在依据之前的行一律算正文。上例中「工具借用」已先登记。它以本段依据登记使用关系，之后只问一端的读者也能取到另一端的条件。关系的范围取该段标题，头部写了 `scope` 时取 `scope`。同一对象在不同情形下要求不同时，各写一段并用标题写明情形，两条都会保留。只在同一处提到、名字相近或仅为推测时不写。回执的 `reason` 写明只问一端的读者会因此多得到对方的哪一条，据此判断是不是真的要用到。对方尚未登记时正文照常保存，这一行返回 `needs_evidence`，写完对方后在那份稿里用另一个方向补上，标题沿用原来的情形。同一条关系只需从一端写。只补关系时，段落里可以没有正文。登记错了按回执中这一行的引用 `withdraw`。
- 写 `用到` 之前先问：只看本段，能不能把这件事办对。本段已经把需要的那一点写全，或对方只是执行部门、上级主题时，不写 `用到`。这些情形，以及对照旧版、说明不适用、划清边界，值得保留时写 `参照 <对象名称或引用>`。读者仍能按名称查到它，它的条件不会随本对象一起交出去。只在某种情形下才用到的，仍写 `用到`，并用标题写明情形。已写成 `用到` 的，用表单 `replace` 指向回执里这一行的引用，写 `relation: references`、`basis` 和 `reason`。
- 引用多处时可用顿号隔开，或分行写。多个来源时在头部写 `source: <来源>`，单条可写成 `source(<来源>)/路径#L起-L止`。
- 对象名称在所引原件里逐字出现时会直接登记身份，多处出现时以稿件里最先引用的一处为准。没有出现时先存为局部对象，可以继续写。需要登记时，在头部用 `target` 指向它，用 `anchor` 逐字写原件里的稳定称呼。补上以后，补丁里原有条款的小标题仍是旧的局部编号，读取按对象编号归属，不用处理。原有判断随对象沿用，无需重写。
- 默认直接保存。只想先看结果时在头部写 `mode: preview`。
- 有未查清、会影响后续判断的问题时，另起一段，标题以“待核”开头，可以不写依据。它随任务保留，不进入知识正文。
- 回包有 `reviewHint` 时，错误输出还会给出一行“待核”，指出一处原式和对应稿句，换稿时还可能给出被换掉的旧句。按原件判断是补写、改写，还是保持原稿。新通知只管过渡或某一类人时，另写一段，不要用它换掉别处仍有效的限制。

### 核对写入回执的来源路径

普通正文回执中的 `sourceContrast` 按原件列出引文所在出口、相近的其他出口和各自的原式方向。两条路径即使返回同一个值，仍分别显示实际写入和调用。用 `read` 取 `at` 指向的原文。摘要先显示一组对照，更多路径沿 `write <任务> --recover <请求号> --section /sourceContrast --json` 读取。`remaining` 表示这组还有原件路径。续写过的任务用 `write <任务> --draft --section /sourceContrast --json` 取当前稿件的对照，再用 `--section /sourceContrast/<组下标>/paths` 和返回的 `nextCursor` 逐页读取。需要确认路径时，用草稿回包当前的 `at` 和短号。已有使用复核的 `/sourceBasis` 仍可取该次调查中的前提和原位。

先分清路径所属动作、使用场景和控制对象。按原件保留或订正正文。直接写正文或用 `replace` 订正时，可用 `依据 <path 短号>` 带入该条已显示路径的可复读原位。只有文档时可用对照的 `basis` 短号引用该段。每条短号独占一行。预演中的新引文要在保存后才能用短号接续。预演阶段可直接给出原件行段。仅在文档中出现、动态绑定、需要上下游才能解释、初态未知或尚未看清的部分，可写明范围或留下待核。原件有静态调用或写入时，送达及实际运行效果仍需相应材料。其他路径超出当前对照时，可把所需出口另作引文再查。

有 `enumerable` 的路径可以按现有表单确认。它显示实际可计算的参数枚举和返回。用 `write <任务> --draft --json` 核当前的 `at`、短号及范围。依旧需要已登记的控制对象、用途和归属依据。表单示例

```
request: confirm-outcome
at: <当前编写修订>
mode: preview
## selected select
target: <已显示的 path 短号>
at: <同一编写修订>
controls: <控制对象引用>
use: <适用场景引用>
name: <规则名称>
scope: <适用范围>
basis: <核对归属的原件行段>
```

需在同一组确认多条时，为每个选定路径写一节并设置相同的 `group`。按回执核对每节的作用条件和结果，然后以相同意图改为 `apply`。范围和取值按当前清点检查，未列取值仍保留待核。遇到过期提示，重取当前草稿再选。保存的条款是实现判断。同一作用点需要订正原实现条款时，加 `prior: <旧条款引用>` 和 `reason: <原因>`。旧条款的人工说明需要改写时加 `text` 明确给出新内容。正式条款已有批准、有效期、修订号或前提依赖时，按原正式订正入口核定并保留适用约束。送审、合入、复读继续走原有入口。原来的正文由作者用 `replace` 或 `withdraw` 明确维护。

### 留下待核的问题

`version.json` 有 `workingV: 1` 时，`review <任务> --section /working --json` 列出本任务及前序任务留下的问题，以及订正过的句子和原因。中断后接续时先看它。状态为 `recheck` 的问题，所指判断已被改写，或来自前序任务，须按当前原件重新核对。

只在答案会影响后续判断、又无法从原件或稿件看出时才留。需要指明所指判断或接续旧问题时用表单：

```
request: open-1
at: <修订>
mode: apply
## deposit carry
target: <判断引用>
text: 押金在两次领取之间是否重新计算
basis: loan.md#L3-L3
```

接续时加 `prior: <change>`，值取自 `/working`。只留问题时回执为 `recorded`，稿件和修订不变。

其他关系、独立清点和可编译的规则继续用下面的表单，两种写法可以在同一任务里混用。表单的 `basis` 也接受 `路径#L起-L止`。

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
- 独立清点 `inventory` 的 `entry` 可选 `action`、`state`、`exit` 或 `message`。状态值用 `values`，相关的出口和规则用 `state`。规则可以逐行填写多个 `when` 和 `effect`。枚举条件写 `字段 = 值` 或 `字段 != 值`。单个数值字段的条件可按下文写有单位的边界。`stage` 带 `stage-basis`，分支说明可写 `text`。

CLI 表单的清点 `axis` 和结果 `effect` 用 `=`。带单位的阈值比较写在出口和规则的 `when` 中。原位尚无法支持条件时，可用 `note` 保存原话。

`basis`、`stage-basis` 每行只放一个回读编号，多条就重复字段。清点提示部分值未核时，按回执里的来源、路径和行段回读，沿用可核的原值。若出口的词分别出现但未能关联，补同一分支的守卫与后果，或提交把输入和结果放在同次记录里的独立观察。业务转述可以先写成有依据的 `claim`，仍待查的原话用 `note` 保存。

记录逐次发生的分支时，保留或补取同次原行的准确 `basis`，订正后用已保存的引用核对能否定位原行。共同范围可共用依据。只定位到整段时保留该原位，并说明逐行仍待核。

回执点名未识别的结果字段时，沿用原文的结果名称。回执指出自然原文里的结果状态未登记时，按该原位补 `inventory` 的状态清点，再核对出口。

### 条件值按原件类型写

短表单用 `axis` 清点值域，用 `when` 指定分支。原生类型取自逐行 JSON 对象的同名字段。JSON 数组和普通源码仍按原材料核对，不能用来自动确定原生条件类型。数字按 JSON 解析后的值填写。原件的数字 `1.0` 解析为 `1`，没有同形歧义时可写 `1`，也可显式写 `json:1.0`。文本 `"01"` 保留前导零，不能转换为数字 `1`。旧的纯文字材料依旧按文本核对。`scope` 只说明适用范围，需要参与判断的条件写入 `when`。

同一字段有 `true` 与 `"true"` 两种有据值时，回执会提示选择类型。短表单写 `axis: 复核值 = json:true, json:"true", json:false`，需要布尔分支时写 `when: 复核值 = json:true`。文本分支写 `when: 复核值 = json:"true"`。数字 `12` 用 `json:12`，文本编号 `"0012"` 用 `json:"0012"`。`json:` 可用于 `axis`、`when` 和草稿的 `where`，后面接一个布尔、有限数字或非空 JSON 字符串。数组、对象和 `null` 不支持。`!=` 只展开到独立清点已支持的其余取值，仍有未核范围时先补证。精读和试读时保留实际 JSON 输入类型。省略的条件输入保持待核，同形异型不会替代原值。[试读操作](try-read.md)

数量条件先用 `axis: elapsed = number day [0,30] | receipt | unrounded` 登记，依据须写明单位、范围、起算口径及不舍入约定。`[0,30]` 两端都属于值域。出口和规则可写 `when: elapsed < 7 day`，也支持 `<=`、`>` 和 `>=`。同一字段的上下界各写一行 `when`。引用应核实同一出口的条件与结果。缺依据时先保留说明。草稿用带单位的 `where` 筛选整个已登记出口。读回判断用 `{ "value": 6.5, "unit": "day" }` 表达实值。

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

`rename`、`replace`、`withdraw` 都要带精确 `target` 和原位 `basis`。撤回正式内容后发现仍成立，照常再写一次即可恢复。复查旧字段的引用时，按实际登记的键查反向关系。新增引用优先用同版读口返回的稳定 ID `owner/fields/id`。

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
