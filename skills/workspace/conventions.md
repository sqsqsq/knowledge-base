# 从工作项提议技术约定

先按工作项的问题调查原文。首次独立通读使用 `kb.cmd resume <任务> --item <工作项> --independent`，沿用独立通读要求和可读范围。冻结首次结果后，再查阅技术约定候选、试查回执和既有约定。

## 在工作区取证和试查

先完成任务清点。将下例保存为 UTF-8 请求文件，替换实际任务与工作项编号。

```json
{"conventionWorkspaceV":1,"operation":"catalog","selection":{"task":"实际任务编号","item":"实际工作项编号"}}
```

在工作区根运行以下 PowerShell 命令。先单独设置当前会话的输出编码，再用一个管道向约定命令送入一份请求。若安装方通过 `KB_NODE_EXE` 指定获准的 Node.js，可用 `& $env:KB_NODE_EXE` 代替 `node`。每份请求保留 `"conventionWorkspaceV": 1`，按步骤修改操作和参数。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Get-Content -LiteralPath ..\convention-request.json -Raw -Encoding utf8 | node .\kit\cli\kb-conventions.mjs
```

1. 用 `catalog` 查看当前 `pin`、工作点 `sites`、依据 `evidence` 和待查范围 `limits`。翻页将 `next` 填入下一请求的 `after`。沿观察或依据的 `at` 取得来源、路径和行号，用 `kb.cmd read` 回到该任务的获准原文。也可用原工作项已有的 `--evidence` 编号重读。
2. 查清实际调用、登记和装配采用哪些条件。写明要复查的行为、原有正确路径和一个会改变结果的反例。根据证据把条件保留为一整行。多行表示可选的原组合。只有证据明确某维无关时才填 `{"kind":"irrelevant"}`。不清楚的值填 `{"kind":"unknown"}`。声明键、有效键和处理结果各提一项职责。
3. 已获授权留存提议时，用 `operation: "prepare"`。在 `selection` 填 `task`、`item` 和选定观察的 `site`（清单中的 `id`），在 `expected` 填清单的 `pin` 或其中的 `input` 与 `revision`，并填写 `draft`。依据引用使用当前清单的 `evidence` 编号。用 `operation: "review"` 和返回的 `revision` 读回本地提议。
4. 有识别规则时，用 `operation: "trial"` 和提议修订做旁路试查。试查同一任务的其他观察时，可在 `point` 填入该清单的 `item`、`site` 和 `expected`。用 `operation: "receipt"`、`kind: "trial"` 和回执修订读回结果。调查指引用独立复读检验。

试查回执供本地复核。继续保留原工作的清点、动态疑点和未匹配项。材料不足、过期或失权时，沿 `kb.cmd resume` 和 `kb.cmd read` 复核仍获准的原文，记录尚欠的配置、接线或其他证据。

## 提议格式

规则提议的 `draft` 包含 `kind: "rule"` 和 `input`。在 `input` 填 `conventionV: 1`、`question`、`before`、`rule`、`premises`、`expected`、`limits`、`preserved`、`counterexamples`、`evidence` 和 `recheck`。新增时 `before` 为 `null`，修改时使用受管前版修订。除问题、期望和前版外，`premises`、`limits`、`preserved`、`counterexamples`、`recheck` 都是字符串列表。`evidence` 的每项包含 `reference` 和用途 `support`、`counterexample` 或 `prior_path`。

`rule` 包含 `conventionV: 1`、`identity`、`scope` 和 `operation`。身份由受管 `family`、稳定 `role` 和 `output` 组成。有限操作支持 `copy` 取值、`tuple` 有序键、`select` 按序选择、`member` 成员比较、`alias` 别名和 `lookup` 有界关联。

独立指引的 `draft` 包含 `kind: "guidance"`、`evidence` 和 `proposed`。`proposed` 包含 `question`、`scope`、`materials`（建议取材列表）和 `counterexamples`。它可帮助另一路调查取材。

## 本地保存与受管安装

普通工作区调用依据本地获准资料调查，提议与试查回执留在原任务内。企业集成方通过 `kit/api/convention-workspace.mjs` 绑定当前身份和授权，用 `localProposal(revision)` 向既有评审流程交接获准披露的提议。正式使用由受管工作区按任务固定的安装和当前授权核对。共享资料、批准业务结论、启用约定和写入知识仓分别沿企业原有流程办理。
