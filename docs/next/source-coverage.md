# 来源覆盖及影响接入

**0.2.0 工作区程序接口。** [来源核对要求](production.md#来源核对要求) · [3B 读回](enterprise-reading.md#覆盖与启用的联合契约) · [F 的验收范围](v31-acceptance.md#可调用入口与待验范围)

## 从 W 比到候选与正式 K

受管生产或评审宿主从工作区制品的 `kit/api/source-coverage.mjs` 导入 `sourceCoverage(root, task, host, ports?)`。传实际 W 根、任务编号、原受管 `Ports` 及 `SourceCoverageHost`。宿主声明 `sourceCoverageV: 1`。该接口按实际任务、来源授权和登记的 K 读取并比较，从现有调查取事实和前版。普通消费方不用访问 W。

1. 宿主用 `authorize(pin)` 核 W、任务、处理版本、固定来源分区与基线。入口对不可用的工作区和未授权操作抛出 `out_of_scope`。清点未完成抛出 `stale_input`。
2. 可选的 `interpret(frame)` 独立读原始锚点。输入含当前可核快照、候选之外的原位事实，以及只能读已登记原证且现行授权的 `read(evidence)`。原文工作项在 `anchor.raw` 返回 `fullText`、已知未读行段和处理限制。可选 `closeRaw(frame)` 交回已经实际独立复读整个文本的原文锚点 ID。区段未读全时仍待核，整份文本复读的回执只关闭原文范围问题。每个 `SourceAssertion` 的 `anchor, reason, evidence` 指明具体发生点及独立理由，可提供 `meaning`、有单独依据的 `exclusion` 或 `unresolved`。关系含方向、职责和限定，规则含作用点、用途、条件及效果。没有独立解释时保留未解释的锚点。只凭名称或模型给的选项不能填满应核集合。
3. 结果含 `pin, restricted, processing, baselineState, formal, candidateRevision, candidateConflicts, items, queries, retained`。对每项比较候选和当下正式 K，保留各自状态、精确成员、差异和 `firstDifference`。比较状态有 `traced`、`missing`、`description_only`、`mismatch`、`unsupported`、`unobserved`、`conflict`。K 的目标或正式线不一致时不能用别库或最新版填补。历史处理版和授权变化单列。权限收窄的部分不沿用旧完整性。
4. 若独立观察带 `question: {root,relation,direction}`，调用返回的 `gaps((question, checkId) => ownerOrUndefined)`，对当前正式 K 已有且可见的起点汇集仍缺的答复。由目标的受管发布方只为该受众回传有权披露的归属。再按[投影装配](enterprise-reading.md#覆盖与启用的联合契约)接入 M，原位调查记录留在有权环境。读取 `complete` 仍按查询范围解释。

[源覆盖端口](../../src/ports/source-coverage.mts)与[合成用例](../../tests/source-coverage.test.mjs)给出字段和独立判据。可依照用例在相同 S 上只删除候选或合入后的关系，保留两端和规则，分别观察在 candidate 或 formal 的首次差异。再错换关系方向、遗失条件或效果，检查只剩字段描述时的处置。真实业务路径移除需要独立材料，撤权和读不到不能当作正式删除。

## 批量复查已留下的用法

同一模块的 `observedCoverageQueries(report)`、`observedCoverageChecks(report)` 与 `observedConventionUses(result)` 从实际调查或识别结果投影本地待核信息：如原始作用点、范围、选中或排除、未匹配、空集或受限、当前依赖和 K 定位。跨工作区由企业原有受管回执保存获准投影，附适用范围、稳定定位、指纹及可核的独立依据。没有原 W 也可重新枚举，前提是受管侧保留了这些回执。

`await reviewCoverageImpact(port, change)` 由受管方传入 `change.cause`（changed、withdrawn、removed）、受影响分区和变化的原依赖修订。宿主的 `uses(change)` 读取当前有权的原使用回执，含未产生 K 或关系的观察，`replay(use)` 对照当前实际 R、配置、授权和固定查询。返回每条的 `action`（preserve、recheck、limit、retire）及理由。回放未可用或范围无法对应时，保留待重查或限用。只有获准范围等价、结果等价且已查全才可借实际回放复用。对无法细分的旧记录按分区扩大重查。有真实移除的可核见证才退休。

宿主也可把 `impact: port` 装入 `Ports.sourceCoverage`，调用受管工作区的 `await coverageImpact(change)`。未装原使用回执端口时抛出 `unavailable`。精确依赖命中时，即使在别的分区也须核影响。各 `basis` 分支须独立足以支持原结论。空集、未匹配的独立分支必须含已核查询依据。旧回执只证明当时观察，现行披露、材料和装配由原宿主回放。

## 从评审准备到受众读回

企业生产宿主把同一个 `SourceCoverageHost` 绑定在 `Ports.sourceCoverage`。从 `kit/api/workspace.mjs` 的 `assemble(root, ports)`，或[受管工作区](convention-installation.md#正式-w-的受管调用)的 `run` 调用原命令。引入或改变解释方式时由安装方固定版本，填写 `sourceCoverage.version` 可纳入任务处理指纹。原材料、候选或普通请求不能自带插件、授权或独立判据。

| 操作 | 返回与接续 |
|---|---|
| `review <任务>` | `sourceCoverage` 返回获准的逐项来源核对、候选及正式库比较，不含供发布端使用的公开缺口函数。可用 `--section /sourceCoverage/items` 等段查看。证据、候选或需复核的问题状态变化后重开同一评审范围 |
| `prepare <任务>` | 在原准备回执中记录 `coverage.fingerprint, checks, queries, pending, recheck, held, restricted`，精确绑定准备 `key`。候选中无据的新冲突记录及其依赖可留置，已核的不相干变更仍可准备。未查清的事项随回执保存。无可准备项或基线、规则检查等原门槛冲突时按工作区原状态退回 |
| `await beforeMerge(task, key)` | 受管评审方重读准备回执、当前 K 前版、任务输入、技术约定资格和来源覆盖。旧准备缺现行所需覆盖、指纹或前版变化时抛 `stale_input`。当前未授权时抛 `out_of_scope`。回执验证成功后由原评审过程实际应用补丁，并由有权写端确认前版 |
| `status <任务>` | `adoption.coverage` 在当前正式 K 上复算，含 `preparation, formal, restricted, retained, checks`。各核对项分别看准备时的候选、当前正式读回、首个偏差及后来是否恢复。技术约定资格失效时可返回 `adoption.result=recheck`。合入回执、正式读回和专业使用分别取证 |
| `coverageGaps(report, formal, disclose)` | 作用于按 `sourceCoverage` 读回的报告。必须指定同一 `{target,ref,revision}`，错版抛 `stale_input`。发布方以目标、M 和受众限定 `disclose(question, checkId)`，返回获准 `owner` 或不披露。经 `PublicationTarget.coverageGaps(request)` 进入该受众的 `prepareReadback` 和 `projectPublished`。见[3B 接入生产覆盖回执](enterprise-reading.md#接入生产覆盖回执) |

`retained(pin)` 由宿主提供既有评审或采用回执中当前获准披露的待核项，按原稳定 ID、分区、问题及有记录的语义核对。新任务、换顾问或复读原文时，未闭合的独立关系仍需承接。旧证据不可读时维持待核边界。准备键绑定实际内容而非执行次数，准备状态复归时可恢复原键，接纳时总是重核当前实物。普通生产无需此插件，旧准备一旦进入要求覆盖的组合须重新核对。普通读取方只取得该 M 有权可见的缺口与可核成员。

`investigate(selection, expected)` 在安装了覆盖端口时返回 `coverageUses`。受管接纳方可从通过的 `beforeMerge` 结果取得 `checkedConventionUses`，按当前可披露范围随原评审回执保存。缺口送入读端后，专业应用用 [relationLimits 与原套件回执](consume-port.md#缺口与实际交接追踪)追查用途与实物。例见[来源覆盖回归](../../tests/source-coverage.test.mjs)的准备变更再恢复、当前权限撤回、发布读回和跨分区复算。
