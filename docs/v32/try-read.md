# 候选试读与独立来源核对

[v3.2 架构](README.md) · [试读接入](try-read-interface.md) · [业务编写](authoring.md) · [独立原件](exploration.md) · [评价与反例](acceptance.md)

首个有用候选可以在 W 完成一次实际使用。读者只从原始任务和候选读取出发，交一份可检查的成果，例如回归范围、条件表、接手说明或变更建议。独立取证方从同范围原件还原效果。比较后，作者取得具体见证，可以补证、纠正、反驳，再从新候选重读。已登记的空 K 足以开始，候选尚不完整时限于有据部分。试读独立于准备、K 合入、M 启用和专业签收。

## 投影和读取边界

1. **复核任务绑定。** 新编写和试读命令显式接入[受管工作区](../../src/api/managed-workspace.mts)，每次发起、追查、留答、恢复及回读均核原角色授权、W、任务、来源成员及固定版、处理和语义版、实际 R、K 前版、当前身份与披露范围。约定复核及评审授权不依赖可选来源解释器是否安装。空 K 是已登记的空基线。来源漂移、正在清点、K 换线、未授权或旧修订不可用时按现有结果显式限制。读者授权由可信宿主提供，在作者可披露范围内按记录、实际依据、条款各部分与依赖裁剪。无法证实披露资格时只允许有权的作者自查，标为自查。读者选择文字不能放宽权限。
2. **复用生产组合。** 从[评审和覆盖](../../src/app/production/coverage.mts)共用 `mergeProductionCandidates` 的有效差异、未决、冲突和受影响记录身份。用正式 ID 叠加固定基线，按现有登记应用新增、修改、撤销及状态。未映射的分支、竞争提交和相反候选应限制相应条款、字段及其依赖。不以合并先后保留任意答案。缺稳定身份或归属时诊断面可单看作者草稿，读者只接收真实组合的候选记录与获准限制。披露限制不得泄露隐藏成员、数量和定位。
3. **复用渲染及投影。** 用[记录编解码](../../src/adapters/records/read/codec.mts)与[同一投影](../../src/adapters/publication/enterprise-projection.mts)处理正式前版的自定义正文、拟变更的结构条件、证据、作用点和有向关系。正文与结构冲突应可核。按[投影查询](../../src/shared/projection-query.mts)做精确读取，首版优先同批内存复用，超过当次预算时报告可用范围和续读。完整性由实际可核成员与限制给出。没有机构身份或不能投影任何内容时，生产诊断区分没有候选记录与正式基线空。
4. **用 W 装配私有读口。** 由工作区公开装配层提供受限的 [ReadV2](../../src/ports/reading.mts)，复用读取计算以及[正常消费准备和取材](../../src/app/consumption/reading.mts)、[作用点核算](../../src/app/consumption/assessment.mts)。应用继续平级。把[索引读取](../../src/access/enterprise-index.mts)中依赖投影元数据、获准范围与查询的部分用于候选。正式 [enterpriseReading](../../src/adapters/providers/enterprise.mts) 仍验证目标、受众、启用及撤回。候选不伪造 verified、M 或 Git 提交。内容修订摘要用于内部精确引用，外部带 W 私有目标与受试修订标记。候选引用只能在该次私有视图内解引用，不能用来证明正式采用。
5. **约束可用动作。** 支持 `open`、`resolve`、`search`、`neighbors`、`rulesFor`、`fetch`，首版用于说明和调查。候选缺 `stage` 时可直接读条款，指出作用阶段未登记，并保留当前检查无法覆盖的部分。未登记作用阶段、候选未决、权限受限和未命中分别呈现，禁止用默认阶段填平差异。模型可以在同版关系上分析影响。跨版 diff、正式影响和历史业务版查询、正式 `verify` 或 `receive` 仍用各自的公开产品路径。候选视图按需重建，无独立持久知识库、发布台账、正式索引或可编辑文件。原 `ask` 只查正式目标，`kb-access` 不装配试读。

## 首版接口与回执

0.3.0 的工作区 [命令登记](../../src/api/workspace-request.mts)和 [capabilities](../../src/api/workspace.mts)声明 `try-read`。作者在 `kb.cmd try-read <任务> --request-file - --json` 或工作区的进程内入口自查，返回 `independence: "author_check"`。受管宿主以 [当前授权绑定](try-read-interface.md#宿主怎样隔离)只给读者可用的调用和题面，标明 `host_bound`。独立性还取决于宿主实际隔离。`review` 的 `trial` 返回作者侧可读情况。可在初次形成有用候选、关系或限定改变时发起试读，普通查询沿用正式入口。未提供新能力的安装可继续已有生产操作。

宿主可把随包 `.agents/kb/try-read.md` 的[受管读者接口速查](../../skills/workspace/try-read.md#受管读者接口速查)与原题面、绑定工具一并给读者。若已在该读者绑定下发起首问，提供当前 `revision` 及此题获准的结果。工具返回保留题级状态、实际引用、覆盖与缺口、续页和回执，供读者按需追查。

| 动作 | 调用与受限材料 | 实际返回及存储 |
|---|---|---|
| 首问 `ask` | 生产侧确定原任务、公开题面、岗位、输入和所需成果。支持批量题共享一个固定视图，首次可省略受试修订 | 从各题的 `materials`、`findings`、`gaps`、`next` 读取实际材料、引用和限制。以各题的 `status` 判断成功、未命中、部分、拒绝、错版或不可用。批次成功仅表示请求已处理 |
| 追查 `read` | 带原题及精确修订，用同视图定向查对象、关系、作用点或证据引用 | 同版材料及已查范围。引用只给候选内可读依据，不提供跳到 S 或作者材料的入口。旧游标与失权显式返回 |
| 留答 `answer` | 当前题的最小成果、具体依据、条件和未决 | 在现有 W 任务库按题、受试修订和调用身份保存首答或准确受权引用。保留读取与宿主实际送达的差别，未观察的中间值仍标未观测。读者只取自己的回执 |
| 核对 | 两边首次记录已固定后，由有权的原评审核同题、条件、输入、修订和证据 | 在生产侧保留差异及可复核依据。写入由原 `submit`、`review` 及来源覆盖链承担，核对结果不能改写首次记录 |
| 再读 | 用原题及新受试修订发起，可加新的相反输入 | 当前权限下实际重读，原答对照由生产侧看。区分修好、回归、仍未知和过期。再试的读者只得本轮正常题面和候选 |

首问按本次题数分配回包预算。超过题级预算时，该题为 `partial`，`materials` 和 `findings` 为空，原题号和修订仍可用于追查。空结果只表示这次回包未带出材料。同一读者可在原绑定和同一修订下用新请求号提交获准原题的较小子批次。单题仍超限时，可沿用原题和修订分段取材，操作见[受管读者接口速查](../../skills/workspace/try-read.md#受管读者接口速查)。

候选内容修订包括实际叠加、候选语义和生效的未决及冲突。用它和实际任务、K 前版、S、R、当次可读范围绑定读视图，读时独立重核当前身份与授权。复用[现有评审输入和任务修订](../../src/app/production/tasks.mts)及[任务存储](../../src/adapters/workspace/tasks.mts)。评审输入修订包含原文观察，与这里的内容修订作用不同。只多读一段原件且候选及限制未变时，候选内容仍属同版。批内保持同版，内容、题面、可见性或范围实质改变则按新输入恢复。首答持久化使用现有任务附属记录和事务，核其引用来自当题同版实际读取，语义支持留给独立比对。按精确请求幂等去重，通过授权才读回历史。临时浏览可不记全文。声明独立首答时保留原件或不可变引用。试读回执不进入来源观察、主张或约定，不保存全量会话。独立取证读取已固定源或单独观察上下文，阅读本身不能改变受试候选。需新增来源证据时保留现场，再生成新的输入修订。

### 最小请求与回执样例

以下用领用工作区自查举例，将 `$task` 设为实际任务号，在 Windows PowerShell 5.1 使用 UTF-8 标准输入。完整字段见[试读接入](try-read-interface.md#请求与结果)。`read`、`answer` 使用本轮首问返回的修订和题号。新一轮自查应使用新的请求号。

```powershell
$first = @'
{"op":"ask","requestId":"trial-1","questions":[{"id":"q1","question":"自助领用交付时应保留什么记录？","role":"交付人员","purpose":"explain"}]}
'@ | .\W\kb.cmd try-read $task --request-file - --json | ConvertFrom-Json
```

下方是实跑形状的节选，任务号和精确引用缩写用于阅读。`materials[].member.ref` 指向实际返回的投影成员。要用 `projection: "clause"` 精读规则，取该题 `findings[].rule.ref` 或已经返回的条款成员 `member.ref`。已登记对象本身的引用用于对象读取。

```json
{
  "op": "ask",
  "requestId": "trial-1",
  "task": "T01",
  "mode": "candidate",
  "independence": "author_check",
  "revision": "trial-r1",
  "status": "ok",
  "results": [
    {
      "questionId": "q1",
      "status": "partial",
      "materials": [
        {
          "projection": "record",
          "member": {"ref": "trial-r1/object.delivery", "kind": "record", "name": "设备交付"},
          "record": {"name": "设备交付"}
        }
      ],
      "findings": [
        {
          "rule": {
            "ref": "trial-r1/rule.delivery/clause.self-service",
            "text": "自助交付记录",
            "event": "发放设备",
            "stage": "交付",
            "when": {"方式": "自助柜"},
            "effect": {"交付记录": "电子"}
          }
        }
      ],
      "gaps": ["部分结果的前提或有效依据待核实"]
    }
  ]
}
```

这次批次 `ok`，自助领用一题 `partial`，已取得电子交付记录条款，另有待核前提或有效依据。追查成功只说明该条款可精确读取，首问仍保留该题的缺口。选取本题实际读回的条款后再留答。正常独立作答时，读者自行选择相关结果。

```powershell
$question = $first.results | Where-Object questionId -eq 'q1'
$rule = $question.findings | ForEach-Object { $_.rule } |
  Where-Object { $_.ref -and $_.when.方式 -eq '自助柜' -and $_.effect.交付记录 -eq '电子' } |
  Select-Object -First 1
if (-not $rule.ref) { throw '本题未取得自助交付条款，请先按现有缺口追查。' }
$lookup = @{
  op = 'read'; requestId = 'trial-2'; questionId = 'q1'; revision = $first.revision
  query = @{ op = 'fetch'; refs = @($rule.ref); projection = 'clause' }
} | ConvertTo-Json -Depth 8 -Compress
$read = $lookup | .\W\kb.cmd try-read $task --request-file - --json | ConvertFrom-Json
$clause = $read.results[0].items | Where-Object { $_.member.ref -eq $rule.ref } | Select-Object -First 1
if (-not $clause) { throw '当前视图未读回该条款。' }
$answer = @{
  op = 'answer'; requestId = 'trial-3'; questionId = 'q1'; revision = $first.revision
  answer = '当前候选记载自助柜生成电子交付记录。'; refs = @($clause.member.ref)
  unresolved = @($question.gaps)
} | ConvertTo-Json -Depth 8 -Compress
$answer | .\W\kb.cmd try-read $task --request-file - --json
```

`read` 回 `op, requestId, task, mode, revision, results`，题级元素含 `questionId, status, items, coverage, gaps`，有续页时带 `nextCursor`。`answer` 只返回该题保存回执及引用核对情况。例如：

```json
{"op":"answer","requestId":"trial-3","task":"T01","mode":"candidate","independence":"author_check","revision":"trial-r1","status":"ok","results":[{"questionId":"q1","status":"ok","receipt":"answer-1","result":"saved","references":"returned_for_question","delivery":"unobserved","gaps":[]}]}
```

`references` 只证明该题实际取到引用，`delivery` 如实反映最终送达能否观察。程序不由此给语义签收。实质差异或原始证据通过生产侧工作项提交并复核。再读用新的 `requestId`、同一题面和当前 `revision`，真实回执独立保存。指定旧视图已不可用时返回 `version_mismatch`。已重开的 W 输入用 `stale_input` 标明，权限收回返回 `denied` 或带可披露限制的 `partial`。本人的精确重复 `answer` 在当前核权后复用原回执。答复内容或身份改变不得复用原请求号。

## 从首答到再读

| 逻辑动作 | 允许的输入和各自应留的结果 |
|---|---|
| 选题 | Agent 从真实原任务、仅可见的契约表面、候选之外的原始位置或历史任务的当时题面选用法。优先看能改变哪个工作决策及可否区分。记录是自然题、给出线索的调查题或已指出缺陷的诊断题。按角色给一个或几个实际工作结果，允许用户任务含糊 |
| 作答 | 隔离的读者只见指定题、同版候选和合法可见警告。先留实际首答、引用、已经取到的材料、未决与适用前提。隔离需限制实际工具，禁止原始 S、完整 W 终端、作者会话和共享记忆、题源和标准答案。多题共享上下文时不重复记独立首答，提示题与自然题分开 |
| 独立取材 | 指定范围、同题所需条件、同版 S 和独立的原始见证，获取原位条件、效果、反证和限制。首答对照前隐藏候选、答卷、出题理由、评价及后来的修复。已独立固定且仍有效的真实观察可复用。实际配置、静态可成立和运行实证的结论等级不同 |
| 比较 | 首次结果各自保存后才互通。先核岗位责任、版本、时点、条件、装配和可见范围。用可区分后果核具体位置，允许模型挑战旧结论或核法。检查仅看返回而无法区分动作时改查写入、载荷、实际接收或其他可见原件 |
| 反馈、订正和复验 | 把改变工作结果的最小差异连同原位依据交回有权方，可纠正、补查、反驳、修题或留未知。保存原判断、首次差异和实际修订。重读原题与原本正确的相邻场景，必要时用同版相反输入、新自然起点及未见任务检查。旧题复读只证明回归 |

普通探索允许同一 Agent 连做，独立声明看真实隔离。取证所用原材料可与生产同源，但取得位置、采用的参照和首次结果不由候选决定。正常消费者获准的警告、别名和条款应保留，直接暴露漏项时将发现记在对应提示类别。题号、标题、路径、推荐种子或诊断原话泄露预期时按有提示报告。原任务和真实必核要求不能因改题消失。

精确引用核验放在自然首答留存之后。按**原始使用与作者判断 → 编译记录 → 投影精确读 → 自然搜索与展开 → 实际输入 → 实际答案或成果 → 核验**顺序对照。缺维护处是编译问题，按键可读但自然起点找不到是发现问题，结果正确但宿主裁剪是交付问题。实际输入未见时仅报最后可证正确处和首个可证差异之间的范围。猜中无引用支持只作线索。对照移除唯一依据后，任何有据答案都需给出另一条充分路径。真实同向证据只支持当次可比输入。材料不够、冲突或不可见时保留未知或合理限用。新证据可以扩展发现，却不能回改原验收分母。[第一层 RSI 的原始观察与停止](rsi.md#第一层单次任务)

## 试读与真实准备

- 未试读、同一作者自查或单次无据答错，保留其证明范围。准备按原条件执行。如任务明确要求独立试读，该要求由真实隔离和实际结果覆盖。
- 原件证明可比范围有冲突时，按[来源覆盖](../next/source-coverage.md#从评审准备到受众读回)留置受影响变化及其依赖。旧 K 的错误单独提议修订与限用。查不到实际用法先区分缺内容、检索、输入和当前权限。不把查找失败改写成知识事实。
- `prepare` 过滤任何影响已试题的变化时，用实际拟采用组合重读。若来源、K、R、权限或前版变化，重新绑定和核验，旧回执不能代签。合入后读真实 K，受众启用后读实际 M，再核原套件输入、实物和实收。W 内试读不据以推断企业搜索、排名或业务采用。
