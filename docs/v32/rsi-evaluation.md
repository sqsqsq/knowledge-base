# 开发侧复查与评价

[两层 RSI](rsi.md#第二层归因与自主改进) · [验收与现场证据](acceptance.md#自主改进和现场证据)

研发仓提供三个本地只读命令。使用 Node.js 24，从检出的源码直接运行。命令只读明确指定的 JSON，向标准输出返回 JSON。输入格式、命令行或身份绑定错误时退出码为 1。覆盖、差异和回归是正常分析结果，查看输出的状态。现有问题单、W、套件回执和发行流程继续保管原件与实际决定。

| 命令 | 什么时候用 | 得到什么 |
|---|---|---|
| `node scripts/rsi.mjs brief run.json` | 让维护者先看事发现场，自主定位和提出反证 | 原任务、实际版本、各阶段获准回执和缺证位置 |
| `node scripts/rsi.mjs locate run.json review.json` | 首次结果固定后，用独立原件复核一个具体结果 | 最后可证正确处、首个可证差异、区间和未观察的环节 |
| `node scripts/rsi.mjs compare study.json` | 对照真实交回，复验一次改动、撤回或升级 | 首答至交回的实际变化、新旧对照、留出与已用分母、波动、回归和投入 |

## 从实际入口记录

1. 在实际 W、宿主或专业套件完成正常任务。保留首次自认完整的实际答复、交回或实收结果、当时收到的材料和已固定原件。可从 `try-read` 的首答回执、实际读取返回、套件稿件或实收回执提取。宿主最后送入的内容要由实际送入端取证，CLI 返回只是前一环。记录无法取得的阶段。用原持有方可重开的精确引用。
2. 把当时有权材料整理为 `run.json`。运行 `brief`，把返回及相应只读取材能力给维护 Agent。给出原问题，由它自行查原文、调用现场、责任边界和不同解释，提出一个可被推翻的判断及可逆试改，或记录保持原样的根据。评价侧保存事后形成的修复、独立原件选取理由、判词及其他留出材料。隔离由原宿主负责。
3. 独立核对人另从原位原件观察所需条件、动作或效果。首次结果各自固定后，才按相同输入、版本与权限比较。先给能改变实际决定的反例。若检查只看共同的返回值，换一个能区分的动作、写入、实际送达或接收证据再判断。修改、试装、回退和业务决定依对应的有权流程。
4. 选择一个可比的发现与复验。固定任务、资料、实际权限、模型、宿主、工具、预算和判据，仅切换一个因子。准备受影响正例、原本正确的邻例和按来源或行为家族独立封存的任务。每组至少先收两个可比较的重复，实际投入随每次运行记录。真实模型使用原生工具和会话，评价文件由评价者持有。本地程序读文件并复算给定观察。

### 事发记录

`run` 使用 `kb.rsi.run/1`。所有回执引用使用 `{ref, revision}`。`ref` 指向对应运行实际产生的回执，`revision` 使用不可变版本标识或可核的文件摘要。局部片段可放在 `excerpt`，仅写入当时获准给诊断端的内容。所有条件用实际版本、组合标识或同一预算引用。条件无法验证时填 `null`，比较时会列为缺证。源前版或任务范围因新材料实质变化时，另开对应条件的运行。

```json
{
  "schema": "kb.rsi.run/1",
  "id": "kiosk-017",
  "case": "kiosk",
  "actor": "task-agent",
  "execution": "live",
  "task": {"question": "请核对本次取件交回的结果。", "commitments": ["出一份可执行的交接记录"]},
  "conditions": {
    "input": "work-order-3", "sources": "source-set-4", "kb": "kb-build-8",
    "method": "normal-read", "guidance": "on-demand", "model": "approved-model-2",
    "host": "host-6", "configuration": "config-5", "permissions": "scope-19",
    "tools": "read-tools-1", "budget": "same-limit"
  },
  "stages": [
    {"id": "reading-return", "artifact": {"ref": "reader-receipt-7", "revision": "r7"}},
    {"id": "visible-input", "artifact": null},
    {"id": "first-answer", "artifact": {"ref": "answer-1", "revision": "a1"}},
    {"id": "returned", "artifact": {"ref": "received-copy-2", "revision": "c2"}}
  ],
  "costs": {"elapsedMs": 1800, "toolCalls": 4}
}
```

阶段按真实传递顺序，可加 `source`、`authoring`、`compiled`、`exact-read`、`delivery`、`receipt` 或实际独立检查。总是登记 `first-answer`，以及它之后本次关注的实际 `returned`。无实际首答或实收时用 `artifact: null`。如要求核实收，`returned` 绑定实际接收副本，把中间发出的稿件另作一阶段。成本另支持 `modelTokens` 和 `humanActions`，缺测时省略。机械重放用 `replay`，合成演练用 `synthetic`。

### 独立核对记录

`review` 使用 `kb.rsi.review/1`，带 `run` 和独立核对人的 `reviewer`。评价者先核任务和版本，再在实际回执内查足以区分的结果。程序核回执对应及引用身份，业务等义、同条件、语义支持与实际适用资格由核对人用原件判断。

- `stages` 用于定位，一行含 `stage`、`status`、`artifact`、`witness`。状态为 `matches`、`differs` 或 `unclear`，分别表示相符、已有可区分的反例和仍存疑。观察中的 `artifact` 是该阶段实际被核副本，`witness` 是独立依据的引用。回执缺失、换版、独立依据缺失分别报告。`after` 与 `at` 分别指出最后可证正确和首个可证相异的位置。有可证正确的上游且已有链条在差异前无缺证时，`exact` 为 `true`。`after: null` 时从首个可证相异的位置向前取证。
- `checks` 用于比较，每项带判据 `id`，`first` 和 `returned` 分别给 `status`、`artifact`、`witness`。核对结果为 `correct`、`incorrect`、`reasonable-unknown` 或 `unjustified-unknown`。判据事先明确何时允许保留未知。首答或实收没看到就省略相应观察。
- `events` 可随一项检查提供，按已有证据的时间顺序登记 `{origin, witness}`，取首次发现至实际交回这一段。来源可为 `model`、`neutral-tool`、`tool-alert`、`external-hint`、`manual` 或 `unknown`。中性工具给原件后由模型解释属 `neutral-tool`，程序直接指认缺项属 `tool-alert`。后面直接给出答案也要记录。首个出处和后来介入分别保留。独立结果显示实际修好且发现可归到模型或中性工具时，才进入 `unassistedFixes`。
- 比较用的核对记录另带 `criteria: {ref, revision}` 与 `exposure`。核过实际输入隔离用 `unassisted`，见到答案提示或代填用 `assisted`，现场不足用 `unknown`。首答何时固定、核对人身份、引用有效性和实际输入隔离都由现场复核。

### 对照与收口

`study` 使用 `kb.rsi.study/1`，带 `id`、判据版本 `criteria`、唯一改变的 `axis`（`kb`、`method`、`model`、`guidance` 或 `configuration`）和 `cases`。每个案例登记 `{id, group, partition, checks}`，`partition` 为 `used` 或 `held-out`，检查登记 `{id, root, severity}`。同一根因的多个表现共用 `root`，重要误用标为 `serious`，其余为 `ordinary`。核对人可以另外记录事前判据外的新发现，输出单列。

`baseline` 和 `candidate` 各是一组重复，每次重复为一批 `[{run, review}, ...]`，其中路径相对本 study 文件，运行标识各自唯一。重复使用同一对首答和交回回执会报错，即使重新登记了运行号。内容同样的独立重复各自引用实际产生的回执。旧题、已公布答案以及原材料家族共同使用时，将整组放入 `used`。事前判据与额外检查记录的直接提示都会影响整组的留出资格。每个试次使用同一组案例并尽量做到完整。用 `conditionDifferences` 发现走错宿主、权限、模型或配置的试次，保留对照的证据缺口。正式启用后可另附 `deployment` 的实际安装或生效回执。

`holdoutChanges` 按根因汇总，`partialFixes` 表示同根因还有坏结果或缺证。`observedRegressions` 包含已用样本的回归，并单列严重回归。旧版全部重复通过、候选已有一次明确改坏时，仍报告回归，未取得的候选重复在覆盖中标为缺证。比较的质量结果要求留出有效、证据齐全、无已证回归及每侧至少两次重复。候选最差值与旧版本最好值的差还须超过两侧观测波动的较大值。这个规则只描述已跑样本内的分离度。相同可接受结果时，已观测的成本逐项给出范围。缺测维度继续未知。可根据实际故障换更有效的检查方式，固定新判据后用各自实际回执复算。

跨任务复用时，新任务应从自己的当时环境自然查到获准经验，重核前提，再在实物中读回是否采用。把仍适用、配置已变、撤回和无关情形当作明确检查项，同时查了哪版约定和交回的决定。检验旧引导是否必要时，仅切换 `guidance`，保留原文权限、工具、计算和核验，并比较质量及实际成本。沿[约定的启用与撤回](../next/technical-conventions.md#收益与撤回)执行决定。

下一项改进另用新 study。可以引用 `previous: {study, roots, groups, adoption}`，检查登记的根因和输入家族是否与前次重叠。前次已用的输入家族在新 study 中计为 `used`。`adoption` 指向前一次实际启用的回执。按原先版本和改进后版本对照新任务，把旧改进实际参与的查因、选择、验法或有据停止列进判据。实际参与和由此产生的效果仍需独立复核。公开演练中的模拟安装和两次结果只计机制验证。

## 合成复跑

从仓库根运行以下命令。将 `$env:TEMP` 指向获准的临时目录。第一步生成实际送出、收到和交回的合成副本。第二步独立读取副本与现场原件对照，再运行研发命令。

```powershell
$rsiDemo = Join-Path $env:TEMP ('kb-rsi-demo-' + [guid]::NewGuid())
node tests/fixtures/rsi-demo/replay.mjs $rsiDemo
node tests/fixtures/rsi-demo/review.mjs $rsiDemo
node scripts/rsi.mjs brief (Join-Path $rsiDemo 'transmission-kiosk-baseline-1-run.json')
node scripts/rsi.mjs locate (Join-Path $rsiDemo 'gap-run.json') (Join-Path $rsiDemo 'transmission-kiosk-baseline-1-review.json')
node scripts/rsi.mjs compare (Join-Path $rsiDemo 'transmission-study.json')
node scripts/rsi.mjs compare (Join-Path $rsiDemo 'guidance-study.json')
node scripts/rsi.mjs compare (Join-Path $rsiDemo 'next-task-study.json')
node --test tests/rsi.test.mjs
```

完整回执把问题定位在实际输入。去掉该回执后，区间从读口返回延伸到首答。新旧研发版本在两个不同用途中修好同一截断，归为一个根因，保留原来的正确预约用法。跨任务演练重新读当前约定，在适用、已变、撤回和无关四种输入中维持正确判断。旧默认引导每个案例多一次模拟读操作。另一项演练改查审核判据。模拟结果只计机制验证，真实自主归因、实际部署和递归仍待取证。
