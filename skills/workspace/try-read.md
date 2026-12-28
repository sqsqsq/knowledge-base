# 在评审前试读候选

完成有依据的提交后，可用读者原先要解决的问题试读。先从评审摘要确认当前候选。工作区命令是作者自查入口。

## 作者使用复核

工作区安装声明 `useCheckV: 1` 时，正常操作可返回 `useCheck`。先看主体是基线、候选还是准备件，再看原回执和实际观察。读回项的 `after.level` 区分取得正文 `content`、只有入口或引用 `location`、暂未取得材料 `unobserved`。有正文时看 `after.fragments` 和裁剪标志。精读或换用途取得的材料按各自的回包使用。

普通取件或成功保存后，若回包附带 `useCheck`，可按需单独展开 `useCheck.items` 和 `useCheck.next`，看会改变本次判断的原句。正常 `write` 可优先取 `--summary` 回包。有 `after.excerpts` 时可直接看片段，只有定位时按同版明细或普通 `read` 回原文。线索若涉及多个取值或后果，核清哪些来自同一次动作，以及各自的作用对象。需登记依据时用 `read` 回包的 `evidence`。已有依据足够时可以直接交付。

若写前反馈提示旧依据值得重看，先看关联的是哪一句、当前有无同版材料、原位是否已实际复读。版本差异是补查线索。依当前获准原文决定保留、补充或订正。

当前普通工作区支持 `--check --evidence` 时，可用 `kb.cmd try-read <任务> --check --evidence <引用> --json` 从同一任务刚取到的原件段继续查。若 `read` 在具体线索旁给出了精确续查方式，可用同一次取证的引用加 `--probe <局部线索号>`，接着查那条线索。简写使用当前默认复核主体，与请求正文、续算游标和明细分页分别调用。已有可用原式时直接使用即可，也可自行补读获准原文。

若 `next[].locate[]` 给出 `section` 与 `cursor`，可用 `try-read <任务> --check --section <分段> --cursor <定位游标> --request-file - --json` 直达该条。请求正文用同一回包的 `at`，准备件同时带原 `subject`，省略页长。明细的 `review.records` 按对象字段返回，从 `key` 为 `id` 的记录核对目标编号。定位失效时重取摘要。

续做当前候选用 `kb.cmd try-read <任务> --check --json`。新登记的同版原件也可在未改稿时参与无旧游标的复核。查当前主体的明细用 `kb.cmd try-read <任务> --check --section /items --page-size 20 --json`。回包为 `baseline` 时也省略 `subject`。沿旧计算游标续做时，若 `useCheck.newMaterial: true`，完成原队列后再无正文调用，按当前材料重选受影响的工作。

确需补充题目或已有依据时，用 `--check --request-file -` 送完整 UTF-8 JSON。执行正文填本次 `requestId` 和同一主体的 `useCheck.at`，可附 `questions`。`sources` 填本任务 `read` 回包的 `evidence` 引用。当前入口支持精确选择时，可在只传一个 `sources` 引用的请求中加 `probe`，填该次取证给出的局部线索号。`uses` 填安装方通过受管 `useFeedback` 接入且当前获准的用法引用，普通工作区省略。换题或换内容用新请求号，换版或失权时先重查。可用 `KB_USE_CHECK_SUGGESTIONS=0` 收起 Agent 和提问建议，实际观察、主动复核及续算仍可用。

### 续算准备件与只读明细

在有权准备的任务里，保留实际 `prepare` 回包。取顶层 `key` 作为 `subject.key`，取 `useCheck.at` 作为复核位置。下例把 `T01` 换成实际任务号并保存本次回包。已有回包时直接使用该回包，确认 `result` 为 `prepared`、`useCheck.subject` 为 `prepared`，并有 `useCheck.at` 再继续。

```powershell
$task = 'T01'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding
$prepared = .\kb.cmd prepare $task --json | ConvertFrom-Json
$subject = @{ kind = 'prepared'; key = $prepared.key }
$check = $prepared.useCheck
```

把 `useCheck.nextCursor` 放入执行正文的 `cursor`，续算后用新回包的 `useCheck` 接续。没有 `nextCursor` 时可直接读已存明细。若需发起一次同主体复核，省略 `cursor`。带计算游标时，正文只含 `requestId`、`at`、`subject` 和 `cursor`。

```powershell
$request = @{ requestId = 'prepare-check-' + [guid]::NewGuid().ToString('N'); at = $check.at; subject = $subject }
if ($check.nextCursor) { $request.cursor = $check.nextCursor }
$continued = $request | ConvertTo-Json -Depth 5 -Compress |
  .\kb.cmd try-read $task --check --request-file - --json | ConvertFrom-Json
$check = $continued.useCheck
$check
```

续算后确认 `useCheck.subject` 仍为 `prepared`。读取刚完成的一批时用新的 `$check.at`。若只读原 `prepare` 回包对应的明细，跳过续算即可。明细选择器只含 `at` 和 `subject`，`review.records` 是当页内容。翻页沿用同一个选择器、分段和页长，把 `review.nextCursor` 给命令行的 `--cursor`。

```powershell
$selector = @{ at = $check.at; subject = $subject } | ConvertTo-Json -Depth 5 -Compress
$detail = $selector | .\kb.cmd try-read $task --check --section /items --page-size 20 --request-file - --json |
  ConvertFrom-Json
$detail.review.records
if ($detail.review.nextCursor) {
  $selector | .\kb.cmd try-read $task --check --section /items --page-size 20 --cursor $detail.review.nextCursor --request-file - --json
}
```

作者复核的程序观察与原 `ask/read/answer` 分开。普通试读的首答仍从真正的本题读取和实际答复形成。受管读者使用下面的原协议，只有当前授权下的获准材料。

## 受管读者接口速查

使用宿主给你的试读工具和原题面。如果宿主还没替你首问，用 `ask` 提交已绑定的原题。下例的占位值替换成原题的 `id`、`question` 和 `role`，`purpose` 沿用原题的 `explain` 或 `impact`。原题带有 `inputs` 时一并传入。

```json
{"op":"ask","requestId":"ask-1","questions":[{"id":"<原题号>","question":"<原题原文>","role":"<原岗位>","purpose":"explain"}]}
```

从首问外层取 `revision`，按 `results[].questionId` 取本题的 `status`、`materials`、`findings` 和 `gaps`。批次 `status: "ok"` 表示已处理，实际取材以题级结果为准。

若 `gaps` 提示首问材料超过响应预算，该题为 `partial`，空材料只表示这次回包未带出材料。多题可在同一绑定下把原题拆成小批，每批用新的 `requestId` 和首问的 `revision` 重问。单题仍超限时，可按题用 `read` 分段查询，例如用原题 `search` 或用已知名称、别名 `resolve`，按返回的引用 `fetch`。有游标时可同版续页。

追查用同一绑定、原题号和首问修订。外层 `op` 是 `read`，在 `query.op` 写具体查询。以下占位值换成实际内容。目标和授权由宿主绑定。

```json
{"op":"read","requestId":"read-1","questionId":"<原题号>","revision":"<首问返回的修订>","query":{"op":"open","purpose":"explain"}}
```

按所需材料任选查询。下表给的是 `query` 的最小 JSON。字符串数组即使只有一项也用方括号。

| 查询 | `query` | 返回与参数说明 |
|---|---|---|
| `open` | `{"op":"open","purpose":"explain"}` | 查看同版能力和可读范围。 `purpose` 是用途文本，例如 `explain` 或 `impact` |
| `resolve` | `{"op":"resolve","refs":["<引用或标识>"]}` 或 `{"op":"resolve","names":["<名称或别名>"]}` | 按已知引用、名称或别名定位成员。两种数组可同时传入，至少提供一种 |
| `search` | `{"op":"search","question":"<要查的自然语言>"}` | 返回搜索命中的成员及其引用，供进一步取材 |
| `neighbors` | `{"op":"neighbors","roots":["<成员引用或标识>"],"relation":"<关系名>","direction":"out"}` | 返回有向关系的 `from`、`to` 和依据。 `out` 从起点查向外的边，`in` 从终点查指向它的边。用实际关系名 |
| `rulesFor` | `{"op":"rulesFor","controls":"<控制对象引用或标识>","event":"<动作>","stage":"<阶段>"}` | 按实际登记的控制对象、动作和阶段取条款。阶段未登记时，可用已有的条款引用精读并保留该缺口 |
| `fetch` | `{"op":"fetch","refs":["<精确引用>"],"projection":"clause"}` | 取指定形态的内容。 `projection` 可为 `record`、`clause`、`evidence`、`content`、`field` 或 `premise`，按引用所指的成员选择 |

受管读者只取得获准的候选投影，原文由获准的取证方查阅，合法的 `content` 查询也可能返回 `partial` 和空 `items`，查看候选记录或条款时分别用 `record` 或 `clause`。

追查的本题结果在 `results[]`，请看 `items`、`status`、`coverage` 和 `gaps`。`resolve`、`search`、`neighbors` 和 `rulesFor` 可在 `query` 加 `pageSize`（1 到 100 的整数）。若本题结果带 `nextCursor`，用新的 `requestId` 把它原样填入 `query.cursor`，保持同一题、修订、查询参数和页大小。`fetch` 可分批传引用。

- `no_match` 或空 `items` 只说明本次查询在当前可见范围内未取到对应材料。`partial` 即使带结果也有局限。结合覆盖、缺口和续页保留未核范围，业务结论仍按实际依据判断。
- `invalid_request` 时核对外层字段、`query` 必填项、数组与枚举，再用新请求号重发。不同请求使用不同的 `requestId`。
- `version_mismatch` 时，同版的旧游标可从第一页重新查询。修订有变化时，重新首问并使用新修订和其中的引用。遇到 `denied`、`stale_input` 或持续 `unavailable`，把状态和缺口交给宿主核对题目绑定、授权或当前任务输入。

留答用 `{"op":"answer","requestId":"answer-1","questionId":"<原题号>","revision":"<同一修订>","answer":"<实际答复>","refs":[],"unresolved":[]}`。在 `refs` 填本题同版实际取得并使用的**完整引用**，例如首问的 `findings[].rule.ref`、`materials[].member.ref`，或精读返回的 `items[].member.ref`。没有有据引用时保留空数组，在 `unresolved` 写出待核项。题级 `receipt` 表示首答已保存。`references: "returned_for_question"` 只确认本题取得了引用，引用能支持什么仍需判断。`delivery: "unobserved"` 表示尚未观察实际送达。同一绑定、同题、同修订只保存一份首答，未见回执时在当前授权下原样重发，首答保存后换号重交会返回 `invalid_request`。

## 提问

把 `T01` 换成实际任务号，在工作区根目录用同一个 PowerShell 窗口执行下面三段。第一段设置当前窗口的输入和输出编码，Windows PowerShell 5.1 也能发送和显示中文。

```powershell
$task = 'T01'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding
.\kb.cmd review $task --summary --json

$question = '{"op":"ask","requestId":"first","questions":[{"id":"q1","question":"预约确认需要哪些材料？","role":"经办人","purpose":"explain"}]}'
$first = $question | .\kb.cmd try-read $task --request-file - --json | ConvertFrom-Json
$first | ConvertTo-Json -Depth 20
```

看本题的 `results[0].status` 和 `gaps`。题级为 `partial` 时，仍可依据已经返回的材料继续追查，把缺少的条件或依据记为待核。

核条件时，题目的 `inputs` 用实际 JSON 值，例如 `{"复核值":true}`。字符串 `{"复核值":"true"}` 是另一个输入，单独用新题号测试。受管读者须使用宿主为本轮获准绑定的题面。同一作用点内，已给的值类型不同可能导致 `excluded`，缺少输入则保留待核。`rulesFor` 返回该点位候选。看 `findings` 里的作用点裁决（`judgment`）确认哪些已表达条件实际命中。候选命中可用于解释现状，正式采用和批准继续核原任务的有权证据。

## 精读条款

从本题 `findings` 中找到要核对的规则，复制它的 `rule.ref` 完整值。把下面的占位文字换成该值，保留原题号和首问返回的 `revision`。如果要精读的是 `materials` 中的一份记录，复制那一项的 `member.ref`，并把 `projection` 改为 `record`。

```powershell
$reference = '替换为本题返回的完整引用'
$readRequest = @{
  op = 'read'
  requestId = 'read-1'
  questionId = 'q1'
  revision = $first.revision
  query = @{
    op = 'fetch'
    refs = @($reference)
    projection = 'clause'
  }
}
$detail = $readRequest | ConvertTo-Json -Depth 6 -Compress |
  .\kb.cmd try-read $task --request-file - --json | ConvertFrom-Json
$detail | ConvertTo-Json -Depth 20
```

用 `results[0].items` 查看实际条款或记录，从支持你回答的结果中取 `member.ref`。如果精读仍是 `partial`，只使用已返回的内容，保留相关缺口。

## 保存首答

以下示例只精读了一项。把答复和待核项换成自己的实际判断，`refs` 填本题真正取得并用到的完整引用。若没有取得可用引用，用 `refs = @()` 并注明待核项。没有待核项时可用 `unresolved = @()`。

```powershell
$answerRequest = @{
  op = 'answer'
  requestId = 'answer-1'
  questionId = 'q1'
  revision = $first.revision
  answer = '预约确认时保留申请单和确认记录。'
  refs = @($detail.results[0].items[0].member.ref)
  unresolved = @('临时取消的记录要求待核。')
}
$answerRequest | ConvertTo-Json -Depth 6 -Compress |
  .\kb.cmd try-read $task --request-file - --json
```

看到题级 `receipt` 表示首答已保存。继续追查时换用新的请求号。遇到修订变化或权限收窄时，按当前权限重新提问，使用新结果中的修订和引用。

独立试读由受管宿主授权并提供读口。让另一会话先从原件单独固定观察，再比较两份结果。发现影响工作的差异后，把原件和具体结果交给原评审。有新候选时换请求号，沿用原题复验。
