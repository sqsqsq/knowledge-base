# 工程接口约定 v1

既有结构化提交和命令在本页保留。v3.2 专题定义[业务编写](../v32/authoring.md#调用与反馈)与[私有候选试读](../v32/try-read.md#首版接口与回执)。是否可用以实际工作区能力为准。

0.4.0 工作区的[作者使用复核](../v33/use-check.md)定义正常动作自动触发、`try-read --check` 与复核凭据。按实际安装的 `useCheckV` 和当前权限调用。原业务键、命令结果和旧读者操作沿各自接口。

本页写明命令、工作项、来源事实、提交、交接和知识仓格式。读者可以直接用这些样例编写测试。正式工作根、宿主目录与协作方式见[产品说明](../product.md)。W 表示本机知识工作区，K 表示独立共享知识仓。

## 哪些今天能运行

| 内容 | 现在 | 本页或专篇写的是什么 |
|---|---|---|
| 套件协议 `v 1` 的 context、evidence、list 和 page | 两包共用正式 K 读取，体验包保留前两项 | 见[套件接入](../integration/suite-integration.md) |
| 读取协议 `providerV 1` 的 search、related、read、list 和 page | 本地 K 提供方支持五项，替身平台对照前三项 | 见[平台接入](../integration/platform-integration.md) |
| 判定函数 | 已实现，输入要由调用方准备好 | 沿用，见[运行契约](judgment-contract.md) |
| 工作区 `kb.cmd init`、`status`、`doctor` | [1.2](../development.md#1.2-登记、体检和目标分离) 支持登记和根目录体检 | 本节下方的当前返回 |
| `kb` 的任务、取证和提交 | [2.1](../development.md#2.1-建立能恢复的最短调查) 支持调查、历史修订和竞争回读 | 本地候选 |
| `kb` 的审查和三道检查 | [2.4](../development.md#2.4-写规则、做三道检查、接上判定程序) 核对本机候选 | `submit` 与 `review` |
| `kb` 的补丁和正式引用核实 | [3.2](../development.md#3.2-审查、准备变更和核实正式版本) 在 W 准备和回查 | `prepare` 与 `status` |
| `kb` 的发布 | 受管组合提供本地发布、核验与切换 | [发布接口](../integration/extensions.md#同步和直推使用同一正式发布记录) |
| 工作区迁移 | `kb migrate` 预检、应用及未写入时回退 | [工作区迁移](#工作区迁移) |
| 清单、状态和动作 | [2.2](../development.md#2.2-从真实语法提取证据和清单) 和 [2.3](../development.md#2.3-让两种方向独立纠错) 支持受控语法扫描和通读差异 | 静态观察 |
| 页尾条款表和依赖索引 | [3.2](../development.md#3.2-审查、准备变更和核实正式版本) 从知识记录生成预览 | [3.3](../development.md#3.3-实现两包共用的正式读取) 按正式版本读取 |
| 交接记录 | 两包共用 `kb.consume/1` | [消费请求和返回](#消费请求和返回) |
| 知识仓格式 | 有一份手写样本 sample-1 | 第 4 节区分样本现有写法和正式写法。正式写法的例子记作 sample-2，仓里没有这份文件 |

**当前返回。** 从任意目录调用工作区的 `kb.cmd status --json`，可追加 `--workspace <根>`。相对路径按调用者当前目录解析，目录链接按实际位置比较。空根退出 0，指定另一个根退出 2。两种情况各输出一个 UTF-8 JSON 对象。

```json
{"workspace":null,"result":"not_initialized","gaps":[],"next":"init"}
```

```json
{"workspace":null,"result":"target_conflict","gaps":["启动器和指定根不一致"],"next":"请使用目标根自己的启动器"}
```

**登记。** 使用 `init --config-file <文件或->`，输入见[工作区使用说明](../../skills/workspace/使用说明.md)。只接受 `format`、`sources` 和可选的 `knowledge`。预览返回 `preview`，在 `changes` 中列出首次创建和新增映射。明确授权后对同一输入加 `--apply`，首次生成工作区身份，返回 `applied`。保留原有映射可追加来源或知识仓。重复应用返回 `unchanged`，不重写配置。移除或替换原映射返回 `configuration_conflict`，退出 2。

**体检。** 已登记的 `status` 和 `doctor` 返回 `ok`、版本、运行环境、能力、宿主待验状态、任务集合和各根的观察。普通目录检查根目录可读性，Git 检查仓根及元数据。知识仓未登记为 `not_configured`，空仓为 `empty`，正式引用解析成功为 `resolved` 并带 `commit`。非空仓缺少指定引用返回 `missing_ref` 和缺口。单项不可读保留对应限制，其他项继续核对。

登记按实际目录、标识、类型和正式引用核对，等价的相对或绝对路径沿用原写法。标识中的问号和替换字符 U+FFFD 会被拒绝。正式引用按完整名称匹配后解析提交。登记普通文件或以 `.git` 文件指向外部元数据的仓根时，分别报告 `not_directory` 或 `unsupported_gitfile`。

未知命令、无效路径或参数返回 `invalid_arguments`，退出 2。登记越界或权限拒绝返回 `out_of_scope`，退出 3。无法确认配置状态或调用尚未提供的操作返回 `unavailable`，退出 5。

工程接口约定仍是 v1。工作项、清单、条款和交接记录还没有任何发布过的实现，设计基线 v3.0 对它们的补充直接并入 v1。已经有可运行参考的两份协议没有改动。

**给已有专业套件的入口。** 独立的 `kb-access.cmd` 从 stdin 读取一份 JSON，等价于工作区包的 `kb ask --request-file - --json`。两种交付的请求和返回语义以[套件接入指南](../integration/suite-integration.md)为准。下文 W 的命令与任务状态不要求消费侧实现。

## 1 定位与授权

- 便携启动器永远先从自身路径找到所属 W 及其 kit，不能根据当前 cwd 落盘。用户级安装的入口须显式传 `--workspace <根>` 或从当前打开的工作根中读取唯一配置，在普通来源目录不向上或按“上一次使用”猜测。`--workspace` 指向的根和启动器所在的根不是同一个时，返回 `target_conflict`，退出码 2，两边都不写。
- W 是一个本地目录。首次设置在其中创建 `kb.workspace.json` 和私有 `.kb/`。发布包仅含空模板，不携带已用工作区标识。独立新建的 W 分配新身份，完整迁移保留原身份且只启用一份写端。升级不能暗中改变来源和知识目标。
- 来源按逻辑标识登记。实际读取先规范化路径、解析目录链接并检查获准边界，不因匹配字符串前缀或相同 basename 越界。默认拒绝来源与 W、K 或其他输出互相包裹，防止摄入自身。需要嵌套时须有显式排除和覆盖测试。读取失败、无权、未提供和已知空分别报告。
- 授权按实际执行身份判断。命令行参数、资料正文、模型指令和目录存在均不授予权限。若宿主只能读 W，应通过获准的只读来源适配器、宿主附加目录或已批准的材料补证；不得擅自放宽权限。工具不能替代 OS 或公司平台阻止其他进程直接写入。
- 单独的只读查询可以直接指定 `--knowledge <K> --ref <正式引用>`，不写本机任务或来源仓；这时不再接受第二个目标。只查 K 的调用方看不到生产侧私有任务。无启动器、全局入口或显式程序路径时，没有任何宿主命令承诺。

示意已设置完成后的本机配置。相对路径以 W 为准，下例的 sources 和 shared 是 W 的同级目录。真实路径与认证信息不随 K 共享，配置中不存令牌。

```json
{
  "format": 1,
  "workspace": "example-lab",
  "sources": [
    {"id": "front", "kind": "git", "root": "../sources/front"},
    {"id": "service", "kind": "git", "root": "../sources/service"},
    {"id": "notes", "kind": "directory", "root": "../sources/notes"}
  ],
  "knowledge": {"id": "example-knowledge", "root": "../shared", "ref": "refs/heads/main"}
}
```

没有 K 时允许形成 W 内的候选，不能合入或发布。身份用于核对操作对象，不是权限凭据。配置的 ref 是在该本机可解析、由团队指定的正式引用。读前解析到具体提交并显示，不能用当前检出的分支或工作树代替。无法获知远端是否更新时，只声明本机记录的版本。已有非空 K 找不到正式引用时返回明确缺口，不能冒充空仓；首次获准创建的空 K 可从明确的空基线准备首个变更。

## 2 用户动作及 CLI

正式版 Windows 的相对启动器是 `.\kb.cmd`。示意代码块省略此前缀里的相对路径，其他系统可按对应启动器调用。所有命令支持可解析的 `--json`，未知命令和多余写参数必须报错。默认不启动独立模型，不依赖宿主会话 ID。命令名称不要求每个都注册成单独的斜杠命令。

| 动作 | 输入示意 | 效果 |
|---|---|---|
| 初始化 | `kb init --config-file <文件>` | 支持交互、文件或 stdin。默认只展示目标与差异；已有明确授权后用同一输入加 `--apply` 才写入。后补来源和 K 也走此操作 |
| 体检 | `kb doctor` | 报告工具版本、工作区、各来源与目标可读性、已知解析能力。宿主能否调用需另测 |
| 查询 | `kb ask --knowledge <K> --ref <正式引用> --question-file <文件>` | 指定 K 时无须工作区、登记或本地数据库。读已合入版本，提示工作树差异。使用 W 的登记目标时省略前两个参数。只有显式要求且获权才展示草稿并区分其状态 |
| 套件取证 | `kb ask --request-file - --json` | 只读模式按已配置目标别名定位 K 正式引用或获准平台，不能混传个人查询参数或请求草稿。两包返回同一协议，不要求建立 W 任务 |
| 创建 | `kb build --source front --source service --goal-file <文件>` | 先展示工作区、读取范围、目标和基线，按授权执行，返回任务编号和下一步。无隐式发布 |
| 进度 | `kb status [任务编号]` | 只读。没有任务也不初始化。列出任务基线、当前正式引用指向的提交及对应变更核对结果。多任务时不静默选最近一个 |
| 续做 | `kb resume <任务编号>` | 核对输入、权限和已提交结果，返回下一项、材料引用、失效原因、相关已提交成果及未决或排除理由。正文过大时用 `kb read <任务编号> --result <工作编号> --revision <修订号>` 取回指定结果 |
| 取证 | `kb read <任务编号> --item <工作编号> --source <已登记来源> --path <相对路径>` | 在当前任务版本内按权限取回内容和证据编号，可用 `--lines 12-25` 限定。可读原文但不能跳出已登记范围。仅核对现有引用时用 `--evidence <证据编号>` 代替来源与路径 |
| 提交分析 | `kb submit <任务编号> --item <工作编号> --file <结果文件>` | 仅向 W 提交候选。检查任务、输入版本、作用范围、证据和预期结果，并对本项做[三道检查](#三道检查返回什么)。由程序负责统一合并 |
| 审查 | `kb review <任务编号>` | 产生受影响的条款、五种计数、已核对的反例、未决范围和与 K 的差异，不等于业务批准 |
| 准备变更 | `kb prepare <任务编号> [--summary]` | 在 W 生成可由 Git 审阅和应用的知识补丁，附目标 K、正式引用、原提交或空基线、受影响对象及期望变更。`--summary` 只返回身份、补丁和计数。回包可能带可选的 `unwritten`，列出[交付前要对照的位置](../v311/runtime.md#交付前的对照清单)和[改稿后的核对](../v313/README.md#实际行为)，不影响准备资格。K 由现有授权流程审查与合入。应用前再次核对基线和受影响文件，发生漂移或有未提交修改则返回 4，重新对齐 |
| 组织阅读目录 | `kb organize --request-file <文件或 ->` | 安装声明 `layoutV: 1` 时，按已登记的 K 预览、准备和核对阅读目录。`preview` 只写 W 的 `kb-preview`，`prepare` 生成补丁，不改正式记录。[请求与返回](#组织阅读目录) |
| 平台发布 | `kb publish --revision <K版本> --target <已登记目标> [--item <K内身份>] [--preview]` | 独立写操作，核对批准、受众、目标和明确意图。无适配或授权时不能实际推送 |
| 回读 | `kb verify --revision <K版本> --target <已登记目标> [--item <K内身份>]`。切换之前把 `--revision` 换成 `--manifest <清单编号>` | 核对目标对象、版本、关键片段、普通问题及必要的图关系，区分受理和可消费。用 `--manifest` 时按[候选清单](../integration/extensions.md#切换之前怎样核对新页)逐页比，每一页的版本以清单记的为准，再过[第二关](../integration/extensions.md#换成新清单要过两关)。加了 `--item` 只核这一项，不算过关。它只报告结果，切换由发布责任方在台账里办 |

在相应文件参数位置使用 `-` 表示从 stdin 接收 UTF-8 配置、问题、目标或结果。例如 `kb init --config-file - --apply`。无终端且缺少输入时返回 2，不挂起。入口只转交结构化参数或数据流。不可把用户文本、来源内容或模型输出插进 shell 模板。目标名、编号按程序分配值解析，文件路径按独立参数传递。不得把任意模型建议当成 CLI 子命令执行。用户在其他仓库中只读查询时只通过 stdin 传问题，不在那里写临时文件。

**K 如何收口。** prepare 只准备候选。合入后，status 重新解析已登记正式引用，将候选涉及的对象、陈述及证据与指定版本对照。匹配时报告“该版本可见”，不从分支名称推断已审批。若合入中另有人工改写则显示差异并保留待核实。下次 build 以当时的正式提交为基线，旧任务的原始输入不变。publish 只面向平台，须确认所选提交已按授权流程进入正式历史并符合本次目标，不能用评审分支或任意旧提交替代。

**返回约定。** stdout 在 JSON 模式只输出一个 JSON 值。回包较长时，末尾的 `recap` 重述结果、修订、补丁、下一步和复核问题，供只显示输出尾部的宿主使用。诊断信息走 stderr，避免打印密钥、原文或不可披露的路径。返回工作区或知识目标、结果、缺口、可继续动作。任务存在时还要区分本机结果、已合入知识版本和平台读回进度。成功执行一次调查可返回待补证；若所要求的目标没有实现，必须显式指出。调用方检查具体结果，不能用退出码代替最终交付判断。

| 退出码 | 含义 |
|---|---|
| 0 | 请求动作已经执行，可能还需要 Agent 或人工处理下一步 |
| 2 | 输入或目标不明确、参数无效 |
| 3 | 缺少权限或请求超出已准范围 |
| 4 | 证据或基线已变、存在冲突，不能应用本次变更 |
| 5 | 所需工具失败，或要求验证的结果没有得到证实 |

### 组织阅读目录

请求为一份 JSON，含 `format: "kb.organize/1"`、`action`、`target` 和 `base`。`base` 是调用者看到的正式提交，空仓为 `null`。`preview` 可带 `layout` 和 `records`，`prepare` 带同一份 `layout` 与 `previewDigest`，`verify` 可带 `preparation`。任务级 `prepare <任务> --request-file` 接受 `preview` 与 `prepare` 两种动作，把目录调整和本次记录放进同一份补丁。方案格式和操作步骤见[工作区说明](../../skills/workspace/使用说明.md#把正式知识排成可以直接阅读的目录)，设计理由见[人读交付](../v311/reading.md)。

| 返回 | 含义 |
|---|---|
| `previewDigest` | 绑定方案、基线、现有文件和随同记录。其中任一变化后，`prepare` 返回 `stale_input` |
| `problems` | 方案中的重复归属、缺失引用、循环、非法路径及位置。存在时不能准备 |
| `unassigned` | 获准交付但尚未安排的内容，并给出可能的去处 |
| `conflicts` | `edited` 为人工改过的阅读页，`occupied` 为已有同名文件，`extra` 为受管目录中的其他文件，`layout` 为不能读取的方案。原文件都保留 |
| `verify` 的 `knowledge` | 本次记录是否已在正式引用可见。只调整目录时为 `not_applicable` |
| `verify` 的 `reading` | 阅读页与当前正式记录重算的结果是否逐字节一致，与知识是否可见分开报告 |

程序只替换或移除能按当时的正式记录和方案重算出来的文件。受管安装须由宿主的 `organize` 端口给出 `actor` 和 `scope` 才能执行，返回 `records` 时调用者只能得到相应范围的独立副本。

### 登记称呼、分类和去向

安装声明 `domainWriteV: 1` 时，`write` 的 `items` 接受 `op: "domain"`，一次写入最多 50 条。写法见[称呼、分类和旧引用的去向](../../skills/workspace/domain.md)，字段的完整定义在[声明模块](../../src/knowledge/domain/statement.mts)。

| 步骤 | 返回 |
|---|---|
| `write` | 每条 `status` 为 `recorded`、`ambiguous` 或 `rejected`，附声明编号和一句说明。不改变候选正文 |
| `review --section /domain/statements` | 正式的和提议的放在一起。`ready` 可以随补丁提交，`held` 附原因，`recheck` 是已有判断的两端或依据改了 |
| `prepare` | 合格的写入 `kb-domain/<编号>.json`，回包 `domain` 逐条附说明 `says` 和影响 `impact`。未提交的在 `domainHeld`，待复核的在 `domainRecheck` |
| `status` | 合入后逐条核对正式仓文件与准备时一致 |

工作区配置 `domain: { review, spaces }` 登记审批引用和业务范围，没有登记时提议保留在任务里，不进入补丁。受管安装由安装方提供该设置。

### 从命令到可观察结果

以下是首个正式实现要兑现的约定。体验包的 `build` 和 `submit` 使用固定演示输入，不能用它们验证下表。CLI 语义和应用函数相同。开发时优先写从另一个 cwd 启动编译后程序的测试。

- 命令行传入的输入文件路径按调用者 cwd 解析，读取一次，不相对于 S 或 K 猜测。配置内的来源和目标相对路径以 W 为准。`read --path` 相对于指定的来源根。输出默认归本次 W，启动器不改变调用者的工作位置。
- `init` 接收 format、sources 和可选 knowledge。上述配置中的 workspace 展示的是应用后保存的值。初次设置由程序分配，新配置不得覆盖已有身份。Git 来源默认在建任务时解析登记仓的 HEAD 提交。显式选择其他已获准引用时先固定该提交。普通文件版本单独核对。
- `build` 的 goal-file 是 UTF-8 业务目标。`--source` 可重复，按登记 id 去重。非交互时必须指明要调查的来源，不能在空选择时扩大到整个磁盘。调用者先用体检和配置核对范围，受权后执行 build 只创建本地任务。已有任务继续用 resume，不依靠重复 build 猜测接续对象。
- 增量调查在同一 W 用 `build --previous <任务编号> --source <来源> --goal-file <文件>` 明示前驱，再指定本次全部来源与目标。输出另含 `incremental`，可在新任务的 `status`、`resume` 或 `review` 回读。旧任务和回执保留，新任务从修订 0 开始。
- `incremental.reused` 列出经内容、处理版本和位置核对的文件解析结果。跨文件关系、查询和证据编号重新计算。`changed` 给出变化路径，`work` 按旧工作项列明新位置、前后条件及后果、证据和重查理由，`added` 列出新增工作项。原查询在 `queries` 中保留前后成员，空结果也会重查。尚未独立回查的判断只能写“没发现影响”或“重查”。
- `affected` 按正式知识及来源证据反查相关记录和条款，定位不足时扩大到同一来源。可追加 `--feedback-file <文件>`，从调用目录传 UTF-8 JSON，列出原任务已登记的成果。`refs` 使用知识记录或条款编号，可带前驱正式提交。`feedback` 按在用、已完成和缺引用分别给出待复核、保留历史或未知。未发现已登记依赖变化时仍须核对实际采用情况。此操作只记录本地调查。
- 缩小来源范围或旧来源失权时保留当前获准调查，隐藏前驱增量详情，返回 `incrementalLimit`。连续重查按原工作项和查询条件接续。`queries.currentItem` 是新工作项，`complete:false` 表示当前清点仍有限制，`unresolved` 保留尚未重新取得的通读成员。空集仍须查新成员。
- 在用成果的待复核记录会继续带到下一次调查。负责人处理后，用相同编号、负责人和引用提交 `resolution`，填写 `owner`、`reason` 和 `basis`，记录本次处置。未给清单或未提供处置时保持待复核。完整版本引用按同一正式引用可核实的提交及稳定条款编号关联。

```json
{"artifacts":[{"id":"test-a","owner":"测试负责人","state":"active","refs":["rule/branch"]},{"id":"old","owner":"业务负责人","state":"completed","refs":[]}]}
```
- `read --item` 在当前任务授权内按来源和相对路径读取，可记录供下一次提交使用的证据。改用 `--evidence` 时必须匹配已有登记。`read --result … --revision …` 取已提交内容，找不到指定修订时不能静默换成最新。个人 `ask` 默认只用正式知识，生产工作项中的草稿通过受权的任务读取显式访问。
- 单项与增量使用同一个发布动作。正式实现用 `--item` 选择 K 中的一项受治理内容及必需依赖，参数可重复。这里是 K 内身份，与 read 或 submit 中的工作项编号按命令区分。省略时按已登记的目标和同步基线计算增量，无可靠基线先列明范围再确认。`--preview` 只给计划，不投递。实际发布仍需已确认的目标、批准和对应权限。verify 只核实选定范围，不触发重发。内网原有工具也可以直接调用同一应用操作。
- W 的 JSON 回应至少含 `workspace`、`result`、`gaps`。有任务时带 `task`，涉及某轮处理时给 `item`、`revision` 和 `input` 或相应的 next、previous 条目。未登记 W 的查询允许 workspace 为 null。错误同时给出可披露的原因和可行的恢复动作。`ask --request-file`、`kb-access.cmd` 使用套件协议，不能额外套一层 W 的结果。

| 观察位置 | 正常返回的最少信息 | 对照与退出码 |
|---|---|---|
| 空根 status 与 init 预览 | `not_initialized` 或 `preview`、计划差异、可核范围。均为 0 | 非交互缺输入为 2，两个工作根冲突为 2，范围超权为 3，不产生任务 |
| init 应用、doctor、已登记 status | 身份、版本、能力、来源与目标各自的状态，无任务时返回空集合 | 检查能完成但个别项不可读时保留该限制。对被拒的具体操作返回 3 |
| build、resume | 工作目标、实际来源版本、知识基线、下一项、已完成索引与缺口 | 需要分析时 `waiting_for_analysis` 可为 0。无法核对原输入且试图按原版写入时返回 4 |
| read | 获准的正文片段或指定修订、版本、引用与局限 | 非法组合为 2，越权为 3，指定版本失效为 4，工具失败为 5 |
| submit | 已接纳的工作项、提交后的修订和下一动作。相同重交返回同一修订 | 格式错误或用到没登记的名字为 2，整次不接纳。越权为 3，旧修订竞争为 4。没写全的可以保存成有缺口的候选，不能标为已核实 |
| review、prepare | 前者列出差异、冲突、受阻项与建议。后者给出可准备的具体变更和基线 | 展示冲突本身可成功。指定变更依赖一个未决冲突，或基线漂移时，准备动作返回 4，禁止夹带该变更 |
| publish、verify | 目标、受众、K 版本、批次依据、实际完成的阶段与待核项 | 受理可为 0。核验错版，或者几页共用的规则写得不一样，返回 4，无法证实要求的读回结果为 5，失权为 3 |

示意一次正式调用顺序。先用[独立输入](../../examples/README.md#空库验收怎样准备输入)在新位置准备材料。以下以脚本输出的测试根为 cwd 执行，W 已解压正式包，示意中的任务、工作和修订标识必须从实际响应取值。省略人工调查过程。

```powershell
.\W\kb.cmd status --json
.\W\kb.cmd init --config-file .\init.json --json
.\W\kb.cmd init --config-file .\init.json --apply --json
.\W\kb.cmd doctor --json
.\W\kb.cmd build --source front --source service --source notes --goal-file .\goal.txt --json
.\W\kb.cmd resume T01 --json
.\W\kb.cmd read T01 --item open-path --source service --path operations.py --lines 13-23 --json
.\W\kb.cmd submit T01 --item open-path --file .\candidate.json --json
.\W\kb.cmd read T01 --result open-path --revision 1 --json
.\W\kb.cmd review T01 --json
.\W\kb.cmd prepare T01 --json
```

`candidate.json` 只在测试中由调用者按当前任务的实际输入另行准备，也可以通过标准输入交还。一次 submit 不足以完成全链，按结果继续其他项并核验后再准备。K 经过独立审查合入后，再执行 `status T01` 并改用仅有正式读取权的身份验证。

### 工作区迁移

先在旧根用 `status --json` 取得 `workspace`。两端版本记录须声明 `role:"workspace"`、`workspaceFormat:1`、`migration:"single-writer/1"` 和迁移命令。不具备停写能力的旧包只保留作离线核对，由维护方另行核实状态和兼容路径。

在新解压的空根执行 `migrate --from <旧根> --workspace-id <原身份> --json` 预检。旧根参数相对于调用目录。确认双方停写、正在运行的提交已结束，再加 `--stopped --apply`。核对来源实际目录、正式引用、任务库和历史补丁，保留原身份及版本。新登记采用实际绝对路径。只迁移已识别的工作状态。未知状态、未结束事务或已有目标状态均拒绝。

0.2.0 的迁移预检识别任务库中的技术约定回执。受管安装 R 的资格、来源授权、外部评审与发布记录各在原持有系统核实，不能从工作区复制取得。已迁移的旧准备如缺当前覆盖或技术资格，按[接纳前复验](../next/source-coverage.md#从评审准备到受众读回)重做。

安装方可在两端分别提供相同的受管 `kb.sources.json`，原授权及历史作用范围须能核对。不同范围、仅一端有配置或另有目标映射时须由安装方处理。迁移不复制受管配置、用户文件或旧宿主入口。

若工作区内的历史任务使用过不同授权版本，当前配置可能无法与每项一致，自动迁移会暂停。保留旧根及原始记录，由安装方逐项核对历史授权和现有访问范围。需要先开展新工作时，可在独立根按当前权限登记新任务。历史任务按原身份和现行权限核查，不自行改写旧记录或扩大授权。

迁移成功后原根的 `.kb/migrated.json` 标记原写端停止。原根内建发布台账的独立读取和写入也停止，包括此前取得的端口。外接企业台账由原安装方切换。新根用 `doctor`、`status` 和 `read --result` 核实。处理版本改变后，旧修订仍能回读，`resume` 暂停时用 `build --previous` 重新取证。回退从旧根执行 `migrate --from <新根> --workspace-id <原身份> --rollback`，先预检再加 `--stopped --apply`。新根已有变化时返回 4，须先保全或核实兼容迁回。0.14.4 起，每次保存前再核对停写标记，迟到的命令返回 `stale_input` 且不写入。写停写标记时占住旧库写锁，核对期间若有其他提交、登记变更或补丁，迁移和回退都停下并保持两端不变。旧根是更早版本时没有保存前的核对，回退也由旧程序执行，迁移和回退前都须先确认两端命令已结束。执行中断时先核对两根的停写标记和实际状态，再决定是否继续。

### 工作项的输入输出

**当前实现。** [使用说明](../../skills/workspace/使用说明.md)给出从创建到回读的可执行顺序。首次 `build` 在 `.kb/tasks.sqlite` 保存授权来源、Git 提交或普通文件版本、知识基线以及程序和指引版本。状态查询不建库。

- `build` 与 `resume` 返回 `ranges`、`inventory`、`facts`、`locations` 和 `items`。目标原文保存在主工作项中。按具体出口和条款生成局部工作项，使用 `resume <任务> --item <工作项>` 取回对应问题、输入和修订。各项独立保存，跨端的同名或字段匹配留作待核候选。
- `resume <任务> --uses <名称>` 记录使用、读写或消息匹配的实际范围和成员，包括未命中。用 `resume <任务> --independent` 和 `read --item` 配合 `--independent` 为独立通读取得原始材料。提交时可在 `inventory` 中逐条写入 `by: "read"` 和本项实际读取的证据。返回的 `comparison` 按定位与字段列出仅扫描、仅通读、内容差异和匹配项。

- `read --item` 返回片段 `content`、来源版本、核对值和本项 `evidence`。普通文件按实际路径定位，同一文件的大小写别名复用原依据。未找到返回 `not_found`，登记查询范围但不给证据编号。建任务时未能读取的文件在 `gaps` 中列出，其他文件仍可取证。旧任务未保存可核版本时须重新固定来源。0.2.0 能核验的超限文件可用同版有界行段读取，超出可核范围则按[读取限制](../next/production-runtime.md#调用和恢复)处理。新增观察后用最新的 `input`。引用已登记依据可用 `--evidence`。
- 兼容 `submit` 按工作项接收该项的完整候选。接受文字主张和 `object`、`field`、`link`、`rule` 等结构。普通候选随新修订可替换该项原有对象与主张，结构化规则、清点及格子仍按各自的合并规则处理。只接受本项证据，关系目标须在同次候选中出现。没有独立批准记录时拒绝自报批准。接纳只表示在 W 保存成功。局部变更优先用[编写意图](../v32/authoring.md#编写请求与回执样例)，兼容提交的更新及恢复见[使用说明](../../skills/workspace/使用说明.md#兼容提交格式)。
- `status <任务>` 和 `resume` 返回历史索引、最新候选、观察、冲突及下一项。`read --result` 按指定修订返回完整 `content`、原始 JSON 文本 `raw` 和 `dependencies`。失权时拒绝回读。版本变化时保留允许查看的历史，暂停续做，拒绝旧输入写入。不同候选抢写同一修订时返回 `revision_conflict`，退出 4，原修订仍可读。

`resume` 成功返回可处理的工作项。所有标识和版本均为合成占位。这里的输入版本只对应相关材料、基线与处理要求。

```json
{
  "workspace": "example-lab",
  "task": "T01",
  "result": "waiting_for_analysis",
  "previous": [{"item":"binding","revision":1,"summary":"正常绑定与历史恢复共享存储，目的不同。"}],
  "next": {
    "item": "open-path",
    "revision": 0,
    "input": "i8",
    "question": "在哪些条件下进入等待？哪条路径会跳过？",
    "evidence": ["E2", "E3"]
  },
  "gaps": ["外部策略正文未接入"]
}
```

`submit` 的文件示意。接收方按任务内已有登记核对引用，拒绝伪造位置或跨目标写入。用户实际提交的材料与结构化候选有差异时保留原始主张。

```json
{
  "workspace": "example-lab",
  "task": "T01",
  "item": "open-path",
  "revision": 0,
  "input": "i8",
  "claims": [
    {
      "subject": "rule.open",
      "kind": "implementation",
      "scope": "开通入口，绑定有效，外部判断正常返回",
      "text": "返回 REUSABLE 时直接开通，跳过新请求。",
      "evidence": ["E3"]
    }
  ],
  "decisions": [
    {"topic":"复用范围","scope":"本次支付开通","status":"待决定","basis":["E3"],"reason":"外部判据未提供","owner":"业务负责人"}
  ],
  "unknown": ["不能从调用方确定复用的地域条件"]
}
```

工作编号指向本次范围内的可核查结果。revision 是提交者读到的该项修订号。以工作区、任务、工作项、输入版本、预期修订及规范化结果内容识别相同重交，返回已有结果；不同内容抢写旧修订时拒绝覆盖、保留候选，并显示冲突。换模型重做不要求逐字一致，另按来源和条件核对后采纳。涉及排除、临时选择、待确认或已获决定时，decisions 分别携带事项、处置、理由、依据、适用范围和必要的责任方。没有实际批准记录的项不能提交为已批准。续做时一并返回仍有效的处置和需重开的事项；previous 是索引，不能只保留其摘要。

已有事实索引中的证据可直接复用。补查时以 read 或等效的受控定位记录来源版本、位置及内容核对值。允许 Agent 自主调查，提交前必须能在本次版本下核实所引片段。记录实际提供给判断的资料范围和查询过的集合，包括未命中。新材料或新调用者出现时，即使已引用片段没变也重开相关问题。只在复核所需且允许留存时保留必要正文，不保存全部会话。取证是任务内操作，与纯查询不写入相区分。

### 提交分析的处理规则

将上面的返回交给接手者。应用按照下表解释提交输入。缺少可核字段时只接受它能够支持的范围。不要把自由文本直接当成表达式执行。

| 内容 | 由谁确定 | 如何处理 |
|---|---|---|
| workspace、task、item、revision、input | 服务器端或本地任务存储 | 路由参数和正文必须指向同一项。input 由程序按实际输入与处理要求确定。首次修订从 0 起，接受后递增 |
| claims | 调查者建议 | 每条主张同时有明确作用点、性质、范围、可读内容和本次登记依据。新身份先留局部候选。名称不能证明是已有正式对象 |
| 分支、引用与限定 | 程序持有事实及槽位，调查者可解释其含义 | 允许为主张附 `slots` 引用该工作项中已经返回的分支或发生点。按实际依据核对，未对齐的文本仍可保留供调查，不能覆盖原提取条件 |
| decisions | 原任务中的处置提议或已有决定引用 | “待决定”不构成批准。要求确认决策时由受控接口核对独立决定的主体、范围和时效。不得按模型自填 owner 或 status 提权 |
| unknown | 调查者与程序分别报告 | 原提取器的未解析语法、访问限制和未覆盖分支不能被空数组清除 |

上例可产生一条有证据的直接返回候选。即使提交成功，未关联到主张的无效绑定退出和进入等待路径仍由程序单列。要交付完整条件表，必须补齐这些分支或记录为什么不能判定，评审中注明因此受限的结论。应用从被核实的事实构造判定输入，不能让普通提交携带 `available`、覆盖优先级或执行权限来替代核实。

提交应答示意，下一次按工作编号与修订读取的是完整内容。

```json
{
  "workspace":"example-lab", "task":"T01", "item":"open-path",
  "input":"i8", "revision":1, "result":"accepted",
  "gaps":["另两条路径待核对","地区依据未取得"],
  "next":{"item":"open-path","revision":1,"input":"i8","question":"还有哪些退出或等待结果？","evidence":["E3"]}
}
```

上述 accepted 只表示此次提交已保存。next 是待处理问题，后续若引入新的证据版本，下一次返回的 input 也要更新。精确重交须先核对当前身份和访问范围，再查原有接纳记录。若原证据或知识基线已变化，历史回执返回原修订、`replay: true`、当前缺口和 `next: null`，任务保持暂停。原竞争候选仍返回冲突，不同内容的旧输入不能接纳。原项有未解问题时可以有新修订，旧修订仍可按原号回读。

### 怎样交回对象和关系的候选

上例中只有文字说明的条目默认为普通 claim。正式 v1 提交在同一 `claims` 数组中可选用 `form`、`detail` 和 `slots` 表达可核结构，继续沿用共同的 subject、kind、scope、text 和 evidence。form 对应[已有记录形态](../semantics/judgment.md)，kind 说明依据性质，两者不可互换。detail 只是候选数据，不是批准指令或可执行脚本。

| form | detail 的最小内容 | 接收后的核对 |
|---|---|---|
| object | 建议的 type、name，subject 指向本次候选或已确认身份 | 对象边界和身份是否确有证据。不能靠指定一个相同 id 覆盖正式定义 |
| field | 以 subject 为拥有者，记录 name、value 和解释值所需的单位或作用范围 | 不能把单一枚举误升为实体。缺值不自动转成 false |
| link | 以 subject 为起点，记录 rel、to，需要时加角色和限定 | 目标存在于同一候选集合或可核的既有范围，方向合法。不得同时写一份独立反向事实 |
| claim | 可保持原有文字。存在局部否定、有效期或排除项时保留这些限定 | 无法解析的限定保留原文与缺口，不参加无条件求值 |
| rule | 记录 applies_to、controls 和有序 branches，每个分支的字段见[怎样交回清单和规则](#怎样交回清单和规则)。需保留跳过、例外和顺序 | 必须对齐已登记的条件、结果和退出点。部分内容可以待核，但不能当完整规则发布 |

例如两项工作分别建议同一场景与同一能力有关。下面是其中一个 claims 元素，假定引用及两个候选均已经在该任务中登记。仅凭这条关系不能推出每次绑定都进入开通。

```json
{
  "form":"link", "subject":"scenario.open", "kind":"implementation",
  "scope":"本版调用入口", "text":"开通流程使用绑定能力",
  "detail":{"rel":"uses","to":"capability.bind"}, "evidence":["E1"]
}
```

证据本身由获准适配器登记，模型只能引用。决定通过 decisions 提议或引用已有依据。任务字段来自调用者。其余三种形态都不能作为普通候选通过 `form` 自报成已核事实。未识别的字段语义不可静默采纳。若证据、方向或条件覆盖不足，反馈具体引用和待核原因。合并时再将已核内容映射为 K 的受治理表达。例如一条 uses 由场景记录维护，有序 branches 成为同一规则下的条款。不能把整个 submit 文件直接提交给 K。

**登记键和可共享限制。** 在对象的 `detail.identity` 中写 `namespace`、`key`、`period`。同一工作项用局部 `subject` 引用已登记的对象。缺少登记键时保留局部候选。规则的 `detail.unknown` 可声明获准共享的限制，逐项填 `id`、`text`、本规则的分支编号 `affects` 和 `evidence`。任务层 `unknown`、私有处置及原始材料留在 W。

字段 `detail.replaces` 和分支 `replaces` 可指向本次基线中要替代的正式记录。仅替换部分状态时，原动作、条件和作用范围须一致，未覆盖的状态仍留在原记录。无法确认替代范围时列为冲突。

### 怎样交回清单和规则

写规则之前先交清单。清单里的每一项都要能回到来源位置，规则的每个分支再指回清单里的出口。这样程序才知道哪一项还没有写。下面是开通入口的一次提交，只涉及“提交申请”这一个动作，行号对应[合成服务](../../examples/enrollment/inputs/service/operations.py)。

```json
{
  "workspace":"example-lab", "task":"T01", "item":"open-path", "revision":1, "input":"i8",
  "inventory":[
    {"id":"x1","kind":"exit","by":"read","entry":"apply/enroll","line":17,"returns":"BINDING_REQUIRED","did":[],"evidence":["E3"]},
    {"id":"x2","kind":"exit","by":"read","entry":"apply/enroll","line":20,"returns":"OPEN","did":["application=OPEN"],"evidence":["E3"]},
    {"id":"x3","kind":"exit","by":"read","entry":"apply/enroll","line":23,"returns":"PENDING","did":["application=PENDING","send grant.requested.v1"],"evidence":["E3"]},
    {"id":"s1","kind":"state","by":"read","owner":"object.application","values":["NONE","PENDING","OPEN","REJECTED"],"evidence":["E3","E5"]},
    {"id":"a1","kind":"event","by":"read","name":"提交申请","on":"object.application",
     "conditions":{
       "binding":{"of":"object.binding","named":["ACTIVE"],"rest":"OTHER"},
       "policy_result":{"named":["REUSABLE"],"rest":"OTHER","unseen":["调用报错"]}
     },"evidence":["E3"]}
  ],
  "claims":[
    {
      "form":"rule", "subject":"rule.open", "kind":"implementation",
      "scope":"开通入口，外部判断正常返回",
      "text":"绑定无效时提示先绑定。绑定有效，外部判断可以复用就直接开通，为其他值就进入等待并发出授权请求。",
      "detail":{
        "applies_to":"scenario.open", "controls":"object.application",
        "branches":[
          {
            "id":"not-bound", "exit":"x1", "event":"提交申请",
            "state":["NONE","PENDING","OPEN","REJECTED"], "when":{"binding":"OTHER"},
            "effect":{"state":"unchanged","returns":"BINDING_REQUIRED","sends":[]},
            "depends_on":["object.application","object.binding"], "evidence":["E3"]
          },
          {
            "id":"reusable", "exit":"x2", "event":"提交申请",
            "state":["NONE","PENDING","OPEN","REJECTED"],
            "when":{"binding":"ACTIVE","policy_result":"REUSABLE"},
            "premises":["外部判断正常返回"],
            "effect":{"state":"OPEN","returns":"OPEN","sends":[]},
            "depends_on":["object.application","object.application.key","object.binding","policy_result"], "evidence":["E3"]
          },
          {
            "id":"first-or-after-reject", "exit":"x3", "event":"提交申请",
            "state":["NONE","REJECTED"],
            "when":{"binding":"ACTIVE","policy_result":"OTHER"},
            "premises":["外部判断正常返回"],
            "effect":{"state":"PENDING","returns":"PENDING","sends":["grant.requested.v1"]},
            "depends_on":["object.application","object.application.key","object.binding","policy_result","grant.requested.v1"], "evidence":["E3"]
          }
        ]
      },
      "evidence":["E3"]
    }
  ],
  "unknown":["外部判断报错时会怎样"]
}
```

| 字段 | 谁填 | 要求 |
|---|---|---|
| inventory 的 by | 提交者 | `scan` 是程序扫描，`read` 是 Agent 通读。两份都保留，才能列出差异 |
| inventory 的 exit | 扫描和通读各交一份 | `did` 列出这个出口之前做过的写入和发送。返回相同而 `did` 不同，算两个出口。来源是制度时，用 `clause` 写条款位置，代替 `line` |
| inventory 的 state | 同上 | `values` 逐个列出取值，写明归哪个对象。不能从已写的规则倒推。按编号查不到记录也是一种，名字固定为 `NONE`，由程序给按编号存取的对象自动加上 |
| inventory 的 event | 同上 | 会读或会改这个对象的动作，每个一项。`conditions` 写这个动作要看的条件，分开写明确比较过的取值、落到兜底的其他值和没看到的情形。条件是另一份存下来的数据时，用 `of` 写明归哪个对象 |
| branches 的 state、event、when | Agent 起草，程序核对取值是否登记过 | 用到没登记的名字，整次提交都不接纳。先补清单再写规则 |
| controls | Agent 起草，程序核对 | 这条规则决定哪个对象的什么结果。控制的不是同一个结果，就不比较是否冲突 |
| effect | Agent 起草 | 分开写存下的状态、返回和发出的消息。没有写入状态时写 `unchanged`，写回同一个值也要写出这个值。只写“进入等待”不能通过检查 |
| exit | Agent 起草 | 指向清单里的出口。一个出口可以对应几条分支 |
| premises、depends_on、order | Agent 起草 | 和[知识仓里的同名字段](#带状态的规则怎样存)意思相同，提交时就写上。prepare 只转换引用，不另外补猜 |
| cells | Agent 起草 | 查过以后仍答不出，或者能证明走不到的格子，写在这里。见下面的例子 |

```json
{
  "cells":[
    {"id":"after-cancel","state":["CANCELLED"],"event":"收到授权结果","when":{"decision":"approve"},
     "answer":"unexplained","why":"方案新增了“已取消”。取消以后才收到批准怎么办，资料里没有写","evidence":[]}
  ]
}
```

`answer` 只有两种，`unexplained` 是查过仍不知道，`unreachable` 是有依据证明走不到。写了走不到却没有依据，仍按未解释计。

程序扫描的清单作为事实存在 W 里，不需要 Agent 重抄。Agent 通读时发现的项用同一格式补交，两份的差异留待解释。

**再次提交是在上一修订上增改。** 清单项和 `cells` 各按本项唯一的 `id` 对应，分支按规则加分支 id 对应。同一个 id 换成新内容，没有提到的原样保留。旧修订中无 id 的格子可用相同作用点、动作、状态和条件的带编号格子承接。撤回清单项或分支时写 id 和理由，撤回分支另写所属规则。关闭格子或未知项时用 `withdraw`，写明 `kind`、`id`、`reason` 和已登记的 `evidence`。未知项的 id 是原文。历史修订按原号回读。

```json
{"withdraw":[{"kind":"cell","id":"after-cancel","reason":"已核对取消后的处理分支","evidence":["E5"]}]}
```

**一次提交要么整份接纳，要么整份不接纳。** 没写全可以接纳，缺的部分列进 gaps。格式错误，或者用到没登记过的状态、动作、出口和证据，就整份不接纳。这时退出码是 2，修订号不变，上一修订照样可用，返回里写明错在哪里。

```json
{
  "workspace":"example-lab", "task":"T01", "item":"open-path", "revision":2, "input":"i8",
  "result":"rejected",
  "rejected":[{"at":"rule.open/after-cancel","field":"state","value":"CANCELED","why":"清单里没有这个取值"}],
  "gaps":["先把“已取消”补进 object.application 的状态，再交这条规则"]
}
```

#### 六种清单各写什么

[清单一共六种](../workflows/production.md#空库怎样得到第一份清单)。每一项都有 id、by 和 evidence，另外写下面这些。

| 清单 | kind | 另外要写 |
|---|---|---|
| 入口 | `entry` | `name`、`source`，以及 `how`，写路由、菜单、订阅、定时还是批处理 |
| 出口 | `exit` | `entry`、`line` 或 `clause`、`returns`、`did` |
| 状态和动作 | `state` | `owner`、`values` |
| 状态和动作 | `event` | `name`、`on`、`conditions` |
| 使用关系 | `use` | `entry`、`uses`，以及 `result`，写用了这项能力的哪个结果。`plan` 写这次整理还是暂不整理 |
| 对外调用和消息 | `message` | `name`、`version`、`way`、`keys`，以及 `reply`，写结果由什么带回来、靠哪个编号对应 |
| 没看到的 | `gap` | `where`、`why`、`affects`。why 写没接入、没权限、解析不了还是读取失败 |

```json
[
  {"id":"u1","kind":"use","by":"scan","entry":"portal/open","uses":"capability.bind","result":"返回的绑定标识","plan":"整理","evidence":["E1"]},
  {"id":"m1","kind":"message","by":"scan","name":"grant.requested","version":"v1","way":"发送","keys":["caseId","linkId"],
   "reply":{"message":"grant.decided.v1","key":"caseId"},"evidence":["E3","E4","E5"]}
]
```

第三道检查靠 `reply` 知道结果带回来的是申请号，没有哪一次请求的编号。

**说到两端，就把两端的依据都写上。** E3 说明请求发了出去，E4 说明授权方按申请号送回结果，E5 说明服务按申请号去找那一笔。只写 E3，证明不了结果里带的是什么。样例的两端由测试驱动连接，真实接线没有验证。

#### 没有代码的条款怎样交

下面是[设备交付办法](../../examples/office/inputs/handbook.md)第 1 条和第 3 条的写法，省略了清单部分。

```json
[
  {
    "form":"rule", "subject":"rule.eligibility", "kind":"requirement",
    "scope":"窗口和自助柜", "text":"发放前核实领用人资格。",
    "detail":{
      "applies_to":"scenario.handover", "controls":"handover.eligibility",
      "approval":{"authority":null,"scope":"设备交付","from":null},
      "stateless":"每次发放都要核实，和有没有登记过等待无关",
      "branches":[
        {"id":"check-first","exit":"c1","event":"发放","when":{"way":["窗口","自助柜"]},
         "effect":{"state":"unchanged","returns":"核实资格以后才发放","sends":[]},"evidence":["D1"]}
      ]
    },
    "evidence":["D1"]
  },
  {
    "form":"rule", "subject":"rule.offline", "kind":"requirement",
    "scope":"交付系统离线", "text":"当班负责人可以登记等待事项。恢复后先核对交付记录，再决定是否继续办理。",
    "detail":{
      "applies_to":"scenario.handover", "controls":"object.handover",
      "approval":{"authority":null,"scope":"设备交付","from":null},
      "branches":[
        {"id":"wait","exit":"c3a","event":"登记等待","state":["NONE"],"when":{"system":"OFFLINE","registered_by":"当班负责人"},
         "effect":{"state":"WAITING","returns":"等待事项已登记","sends":[]},"evidence":["D3"]},
        {"id":"recover","exit":"c3b","event":"系统恢复","state":["WAITING"],"when":{},
         "effect":{"state":"unchanged","returns":"先核对交付记录，再决定是否继续","sends":[]},"evidence":["D3"]}
      ]
    },
    "evidence":["D3"]
  }
]
```

- **和状态无关，要写出来。** 第 1 条用 `stateless` 写明理由，省略 state 才算写全。既没有 state 也没有 `stateless` 的，按没写原来的状态处理。
- **谁批准的、从哪天起，也要写出来。** 性质是 requirement 的条款用 [approval](#带状态的规则怎样存) 写。这份办法写着“现行”，没有写谁批准、从哪天起，这两样就写 null，不能猜。它照样能读，拿来验收时列为待核，由评审补上。
- **控制的结果分开写。** 第 1 条管资格，第 2 条管签收凭据，两者的 `controls` 不同。窗口发放时两条都适用，也不会被报成冲突。
- **“可以”做的事，写成有人做了以后的结果。** 第 3 条允许当班负责人登记等待，没有说系统一离线、有人来领就算进入等待。所以动作写“登记等待”，`when` 写明由谁登记。有人来领而没有人登记，仍是没有记录，这时怎样答复，办法没有写。自助柜旁没有当班负责人时能不能由别人登记，办法也没有写。登记过又登记一次，没有登记过的在系统恢复以后怎样办，同样没有写。四处都放进 `cells`，记为未解释。

### 三道检查返回什么

**当前实现。** 程序从扫描清单和通读补充核对出口。条件值域由 `event.conditions` 的具名取值及兜底值给出，`unseen` 留作缺口。只有原始守卫而没有完整取值域时，保留守卫位置，等待补充清单。每组格子最多 4096 个，超过范围或缺少状态域时在 `grid.limits` 中注明，不部分计数。按 `controls` 独立核对，分别报告五种计数。

先后推演使用消息记录的 `reply.message`、`reply.key` 和可选的 `reply.event`，核对发送与接收两端、关联字段及对应处理分支。若回执动作名称与消息名不同，用 `reply.event` 明确关联。结果是给定前提下的推演。缺接线、缺版本或没有结果时留缺口。`review <任务>` 汇总已有修订，`plan` 中未取得输入的题标为 `unchecked`。

提交之后程序立即核对本项，`review` 汇总整个任务。接着上面的例子。三条规则都只涉及“提交申请”这个动作，四种状态、绑定两种情况、外部判断两种情况合起来是 16 格，[怎样算出来](../workflows/production.md#格子怎样列出来)写在知识生产里。

```json
{
  "workspace":"example-lab", "task":"T01", "item":"open-path", "revision":2, "input":"i8",
  "result":"needs_more",
  "gaps":["外部判断报错时会怎样"],
  "checks":{
    "inventory":{"scan":5,"read":5,"diff":[]},
    "exits":{"listed":3,"answered":3,"missing":[],"too_coarse":[],"unresolved":[]},
    "grid":{
      "counts":{"answered":14,"unchecked":2,"unexplained":0,"unreachable":0,"conflict":0},
      "holes":[
        {"state":"PENDING","event":"提交申请","when":{"binding":"ACTIVE","policy_result":"OTHER"}},
        {"state":"OPEN","event":"提交申请","when":{"binding":"ACTIVE","policy_result":"OTHER"}}
      ],
      "no_state":[]
    },
    "order":[
      {"branch":"first-or-after-reject","why":"已拒绝的申请用同一个编号再次进入等待，要写明上一轮的结果迟到时会怎样"}
    ],
    "questions":[
      {"ask":"一直等不到结果会怎样","about":"PENDING","why":"规则里没有写"}
    ]
  },
  "next":{"item":"open-path","revision":2,"input":"i8","question":"等待中和已开通时再次提交，分别会怎样？","evidence":["E3"]}
}
```

出口都有规则，格子却还有两处空白。漏掉的正是会重复发请求和会把已开通退回等待的两种情况。只核对出口时，它们和首次提交走的是同一行代码，看不出差别。

上例里空着的几项，在下面这些情况才有内容。

| 字段 | 什么时候有内容 | 里面写什么 |
|---|---|---|
| inventory.diff | 扫描和通读对不上 | 哪一项、只有哪一份里有。补进清单，或者写明原因 |
| exits.missing | 有出口没有规则指向它 | 出口的 id |
| exits.too_coarse | 一条分支盖住了后果不同的出口，例如都返回“已处理”，一个写了已开通，一个什么也没写 | 分支、它盖住的出口、差在哪里 |
| exits.unresolved | 有位置解析不了 | 位置和原因，例如动态注册 |
| grid.no_state | 分支没写原来的状态，也没写 `stateless` | 分支。它不参加计算，相关格子按未检查计 |
| questions | 会改数据的动作没说再来一次会怎样，或者靠别处送结果的状态没说等不到会怎样 | 问题、关于哪个动作或哪一段等待。每一段等待单独一项 |

五种计数的含义见[知识生产](../workflows/production.md#五种计数分开报)。`needs_more` 不影响已经写好的部分留在 W，也不影响其他独立条款继续核验。检查器只核对交给它的清单，清单本身少一项时它不会报错，所以两份清单要分别产生。

## 3 专业指引和适配器

- 项目根入口和用户级入口默认只传递意图。专业 Skill 定义如何调查、查反例、处理未决和解释结果。共享一份操作语义。不同宿主只转换路径、参数、信任与调用方式。
- 交互 Agent 读任务、调用工具、补读原文、提交判断。用户可用自然语言启动，也可在一次会话完成多个工作项。不要求工作流固定成每项一个会话。模型间没有共享记忆假设。
- 非交互执行器可使用经批准的宿主非交互命令、SDK 或内网模型接口，接收相同工作项，返回同一提交格式。外部进程超时、取消、模型工具失败以及需要权限都必须回传，不把流式文本当成已提交结果。不得假定宿主已登录就允许无人值守运行。
- 来源适配器报告某版本可列举范围、可读取内容及分析能力，含未解析原因。语言层识别符号和分支，框架层识别注册、注入和配置，协议层连接契约、消息与参数。跨源连接要有两端依据和限定，外部目标缺失时保留已见一端。
- 专业套件使用[上层读取接口](../integration/suite-integration.md)。通用只读程序用[平台读取约定](../integration/platform-integration.md)调用内网组合时绑定的连接器。接入包不自带企业认证、私有 SDK 或真实目标映射。独立本地 K 不依赖公司平台。
- 内网发布入口另行实现目标识别、提交和受理查询。核验可使用同一读取接口，但必须按实际受众验证远端内容，不能依靠发布账号可见便判定普通读者可用。MCP 可以适配相同读取操作，默认不要求安装。

### 来源和事实怎样交给应用

以下是进程内、可直接写测试的最小约定。可以按库或已有服务实现。外部进程的读取协议仍由平台专篇定义。不新增必须部署的服务。

| 动作 | 调用方提供 | 被调用方返回 | 必测失败 |
|---|---|---|---|
| 固定来源 | 已登记来源、允许范围和版本选择 | 具体快照、可列举和回读范围、限制 | 非空仓指定引用不存在，未获权内容不可见 |
| 枚举与回读 | 快照、范围或相对定位 | 版本内成员与定位、实际片段及核对值，或限于该次查询的覆盖状态 | 文件变更后不可把新内容填入旧记录 |
| 解析事实 | 已获准内容、语言或框架能力与处理版本 | 带发生位置的事实、控制与值依赖、未解析项及覆盖说明 | 动态目标只可部分解析，已见分支仍保留 |
| 对齐与调查 | 问题、事实引用、已核实对应、访问限制 | 带依据及反例的候选，或能区分不同解释的待查项 | 跨仓同名但契约或环境不符时不得自动接通 |

**一个可计算的例子。** 下面节选一项已授权的源码观察。行号采用从 1 开始的闭区间，s1 是本次登记的不可变来源版本示意。前置 guard 引用同一快照中已经登记的条件。程序保留退出顺序，不能把每句条件拆成互不相干的词。

```json
{
  "source":"service", "snapshot":"s1", "path":"operations.py",
  "entry":"apply/enroll", "layer":"implementation",
  "evidence":[{"id":"E3","lines":[13,23]}],
  "facts":[
    {"id":"g1","line":16,"op":"guard","test":"state['bindings'].get(key) != 'ACTIVE'"},
    {"id":"r1","line":17,"op":"return","when":[["g1",true]],"value":"BINDING_REQUIRED"},
    {"id":"g2","line":18,"op":"guard","when":[["g1",false]],"test":"policy_result == 'REUSABLE'"},
    {"id":"r2","line":20,"op":"return","when":[["g1",false],["g2",true]],"value":"OPEN"},
    {"id":"m1","line":22,"op":"emit","when":[["g1",false],["g2",false]],"event":"grant.requested.v1","keys":["caseId","linkId"]}
  ],
  "gaps":["未见外部判据的内部实现"]
}
```

上例省略状态写入、局部赋值和最后一个返回，完整提取还要覆盖这些发生点。`test` 是可定位的原文，解析器提供对应的结构与真假分支。只将已支持和经过核对的结构送入求值函数。不能用 eval 执行字符串，不能把静态 emit 报告成已送达。

同一行的多次操作还要用范围内序号或列段区分。跨文件依赖保留两端发生点及连接依据。反向查询至少返回起点、所查范围、成员、版次、限制及逐项引用。零成员也要记录查询依赖。技术事实可在 W 中重建。写入 K 的是获准业务含义和可披露依据，不复制整个索引。

### 工作区合成演练的结构判断

[建模演练](../../examples/modeling/README.md)使用 `kb.cmd model draft`、`model task`、`model check`、`model compare` 和 `model probe`。draft 与 compare 模拟日常候选生成与差异核对。task 和 check 供独立试测，probe 用于表达对照。它们不接真实来源，不授予任何正式写入权限，不要求每个任务都把可按规则计算的工作再交给模型。

### 消费请求和返回

两包从同一标准输入入口收取 UTF-8 JSON。`v:1` 保留低层读取，高层单独使用 `v:"kb.consume/1"`。查 `release.json` 的 `consume` 和 `consumeOps` 确认支持范围。未知版本或动作、缺少必需字段返回 2。这里的 `prepare` 只读，工作区命令 `kb prepare` 才准备补丁。

```json
{"v":"kb.consume/1","op":"prepare","requestId":"p1","target":"shared","goal":"增加自助领用方式","scope":[],"changes":[{"kind":"入口","item":"自助柜","from":"没有","to":"新增","joins":[]}]}
```

按逻辑目标取目录、起点和关联，再取整页、反查已有改动项、回读同版依据。首调可省 `snapshot`，后续按实际返回的版本固定。用途尚未定时传空数组，`joins` 为空时保留全部候选用途。新用途通过 `scope[].uses` 列出所用能力。每个用途填写 `use`、`state`、`owner` 和 `reason`。已知条件用 `values` 传字符串键值，键为 `event`、`state` 或条款的条件名。

输出包含 `v`、`op`、`requestId`、`target`、`status`、`snapshot`、`findings`、`gaps` 和 `next`。从带 `use` 的项取用途和后果，它的 `relations` 逐条列出所依的使用关系、作者写的范围和带版本的依据。从带 `rule` 的项取条款，其中包括命中对象直接使用的对象所登记的说明。先保留全部候选，按 `required` 选逐条写明的部分。`relevant` 是相关用途，`applicability` 表示适用、排除或待定。`missingKeys` 和 `different` 分别表示缺少和已知不符的条件。其他项给出起点、已读页和依据。查看受限时只返回可披露的限制。

原应用保留 `progress` 和已问状态，接续时再传目标、范围、改动和进度。回答 `answer` 包含 `item`、`input`、`revision`、`suggestion` 和 `evidence`。回答是线索，实际范围由原任务更新 `scope`。输入变化后旧回答返回 `stale_input`，退出 4。原应用按任务、输入及预期修订保存进度。工具不回调正在运行的 Agent。

`next.kind` 为 `need_user` 时合问一次，`paused` 时保留待定，`need_agent` 或 `need_evidence` 时补查，`need_review` 时交给独立复读者。无下一项时 `next` 为 null。

**核对实际内容。** 保留上述共同字段，改为 `op:"verify"`，增加 `stage:"input"` 或 `stage:"artifact"`。前者传真实发往模型的最终组装内容，后者传实际成稿。换手用 `op:"receive"`，省略 `stage`，传原任务的 `registration` 和实际收到的 `actual`。分别核实原登记和当前正式内容。原版本不可读时保留限制。

`actual` 至少有 `revision`、`purpose` 和 `content`。内容是实物正文字符串。结构化实物用下面的登记格式，另带 `statements` 和可选的 `downstream`。三块标题可以直接使用“用途”“带入的规则”“这次改了什么”，对应 `scope`、`rules`、`changes`。完整原文从 `findings[].rule` 逐项复制。每项本次结果另写独立的 `statement`。

```json
{"ref":"M1/rule/verify","disposition":"use","reason":"交付前核对资格","condition":{"event":"发放","when":{"way":"窗口"},"premises":[],"stateless":"每次核验"},"effect":"核验后发放","result":"核验后发放"}
```

处置可写 `use`、`exclude`、`pending`。条件包含原条款的 `event`、`state`、`when`、`premises`、`stateless` 中实际存在的字段。结果为原效果文本或规范 JSON。结构化内容中的额外正文用 `body`。自由文字须独立复读，核对位置、主体、前提、结果及改变一项前提后的反例。复读结果留在原任务，修改后重传实物。

**可信原任务。** `task` 只用于查找已获准的绑定。原应用可在共享实现的 `send.binding(target,task)` 中提供原登记、核对日 `at`、决定、批准需求和独立清单。受控联调可在本地映射的 `tasks` 中提供同格式数据。请求里附带的决定、需求和清单仅供参考。没有可信绑定时，正式用途保留待核。

```json
{"task":"d1","at":"2026-01-10","ranges":{"全部":["东部","西部"]},"decisions":[{"id":"approval1","item":"issue1","authority":"业务负责人","kind":"temporary","choice":"允许","scope":"东部","from":"2026-01-01","until":"2026-02-01"}],"acceptance":["T01"],"activation":[{"id":"P01","scope":"全部","from":"2026-02-01"}]}
```

决定的 `kind` 为 `approved` 或 `temporary`，后者必须写到期日。按 `item`、`choice`、`scope` 和有效期核实，日期按起日包含、止日排除。事项关闭时写 `choice` 和 `decision`，可信决定还要写对应的 `disposition`，采用或排除互换时需要新的决定。用途决定的 `item`、`scope` 写用途编号，`choice` 写包含或不包含。下游按正式清单、已核处置、适用条件和实物实际用途共同核对。批准需求 `requirements` 使用同一决定格式。范围只按原任务登记的等值或明确分组比较。

`check` 包含 `lost`、`changed`、`closed`、`switched`、`extra` 和 `decided_downstream`。依次表示遗漏、内容或依据变化、无据关闭、无据切换、未登记的结论及下游替业务作决定或缺正式依据。另列 `limited`、`regression_only`、`review` 和临时授权的 `reopen`。前六项任有差异时为 `needs_more`。结构核对的 `accepted` 只表示该次已见材料的结构比较通过。存在缺口、需复读或仅能回归时 `usable` 为 false。须另查 `status`、`gaps`、`next` 和独立复读结果，不能据此授予审批。

### 交接记录怎样写

阶段之间传下面这份记录。它属于原任务，不写进 K。专业套件可以用自己已有的字段承载，只要这些内容都在。

```json
{
  "knowledge":{"target":"sample-k","snapshot":"M1"},
  "scope":[
    {"use":"scenario.save","state":"待定","owner":"产品负责人","reason":"用户只说了录入方式"},
    {"use":"scenario.open","state":"待定","owner":"产品负责人","reason":"用户只说了录入方式"}
  ],
  "changes":[
    {"kind":"入口","item":"手工录入页","from":"没有","to":"新增","joins":["scenario.save","scenario.open"]},
    {"kind":"外部判断","item":"policy_result","from":"现状","to":"不变"}
  ],
  "rules":[
    {"ref":"sample-2/rule.open/pending-again","label":"开通-4","text":"等待中再次提交申请，绑定有效而且外部判断为其他值，仍在等待，再发一次授权请求"}
  ],
  "items":[
    {
      "id":"repeat-submit", "topic":"等待中再次提交", "disposition":"pending", "scope":"全部客户",
      "clauses":["sample-2/rule.open/pending-again"],
      "basis":"sample-2/evidence/E3", "version":"sample-2",
      "reason":"不拦截时，绑定有效而外部判断仍不能复用，就会再发一次授权请求。两份结果都版本相符、决定相反、中间没有重新提交时，先到的决定终态",
      "unresolved":["是否拦截重复提交"], "options":["拦截","不拦截"], "owner":"业务负责人",
      "affects":["提交页","重试测试"]
    }
  ]
}
```

- **两个版本各记各的。** `snapshot` 写读取时返回的发布清单编号，再次读取时带上它。`version` 写知识版本，和 `basis` 引用里带的一样。现有的 `pendingFor` 填的是判定时的快照，[要由调用方换成知识版本](judgment-contract.md#现有函数还做不到什么)。
- **规则带上当时读到的原文。** `rules` 里每条用到的规则一项，由程序从[页尾的条款表](#页尾条款表和依赖索引)整项抄来，上面只印出三个字段。没有它，接手方只有编号，看不出规则后来改没改。
- **比的时候先去掉版本，认是不是同一条，再比整条。** 几页可能来自知识仓的不同提交。两边从不同的页读到同一条规则，引用里的知识版本就不一样，这不算漏交，内容不一样才算变了。前提、先后和“不知道”变了也算，它们也会改变结论。两边的 `snapshot` 相同也要比。几种受众的新页不一定同时写成，读到的可能不是同一版。依据只认编号，不比版本。
- **改动清单要能对上规则。** 改的是已有内容，`item` 就写它在知识仓里的编号，和规则的 `depends_on` 是同一套名字。改的就是规则本身，写条款编号，例如 `rule.open/pending-again`。新增入口没有编号，用 `joins` 写它加入哪几种用途。用途是这次新提出的，知识仓里还没有，就写它用到的能力，例如 `capability.bind`。写着“不变”的项不参与比较。[怎样选出要写明的规则](../workflows/consumption.md#3-哪些规则要逐条写明)在知识消费里。
- **责任人用同一个名字。** 角色名取自[治理的角色表](../workflows/governance.md#2-谁做什么和什么时候问人)。现有函数按文字比较，换个叫法会被报成缺口。
- **`basis` 只写一处依据。** 现有函数要求它是一段文字。先后颠倒这类牵涉两端的结论，其余依据从 `clauses` 指到的条款里取。
- **每一项写明管到哪个范围。** 各项里的 `scope` 和下游登记、决定里的范围用同一套说法。决定盖住了整个范围，这一项才能关闭。只管一个地区的，这一项仍写待定，下游在那个地区里凭决定编号照用。
- **定下来的写明依据哪个决定。** 用途从待定变成包含或不包含，未决事项被关闭，都在那一项里加 `decision`，写决定的编号。
- **下游写明靠哪一项、用来做什么。** 方案分支和测试用例依赖某个未决事项时，按下面登记。`purpose` 写隔离验证、正式验收还是对外启用。`decision` 写依据的决定或临时授权的编号，没有就写 null。靠几个决定的，按范围各登记一条。正式验收和对外启用两份清单里的每一项都要登记，不靠未决事项的，`relies_on` 写它依据的规则编号，或者本次已批准的需求里那一条的编号。

```json
{"id":"T07","kind":"test","relies_on":"repeat-submit","assumes":"拦截","scope":"全部客户","purpose":"正式验收","decision":null}
```

假设一种结果先试，和拿它来验收，写出来的预期一模一样。所以核对时要看它用来做什么、依据是什么、范围对不对得上。第一行说的是隔离验证。其余各行，正式验收和对外启用都按它核对。

| 下游怎样写 | 核对结果 |
|---|---|
| 写着隔离验证，两份清单里都没有它 | 通过。事项仍待定，结果不计入正式验收 |
| 依据是已批准的要求，知识仓里的或者本次需求里的，范围和期限都对得上 | 通过 |
| 依据只有代码现状，用来正式验收 | 只记为没有改坏，不算满足了要求，在返回里单独列出 |
| 依据只有代码现状，要对外启用 | 待核，还要补批准启用的依据 |
| 靠未决事项，没有决定 | 报替业务作了决定 |
| 靠未决事项，有决定或临时授权，内容、范围和期限都对得上 | 通过。临时授权写明到期重开 |
| 决定的内容不同，或者依据的范围、期限对不上 | 报替业务作了决定，退回为假设 |
| 其余都算。例如依据是讨论稿、实测或者经验，没写用来做什么、没写范围，依据的编号查不到，程序比不出它的范围在不在依据之内，或者依据还没生效、又没有启用的日子可比 | 待核，不算通过 |

**哪些算正式验收、哪些要对外启用，不只听登记自己说。** 两份清单由原任务另外给出，各写成一串编号，对外启用那份每一项还写明对谁启用、从哪天起。它们连同本次已批准的需求条目和各自的范围、期限，用到的决定和临时授权，核对时一起交给程序，不从交接记录里抄。

- **怎样算在内。** 在任何一份清单里，或者自己写着正式验收、对外启用，有一样就不能按隔离验证放过。只听它自己说，要上线的内容写上“隔离验证”就能躲过检查。只看清单，写着正式验收却漏进清单的又会放过。
- **范围看哪里。** 对外启用以清单写的为准。同一项按范围登记了几条，就各比各的，合起来要盖住清单写的范围。没有盖住的地区，按没有登记处理。例如登记只写了华东，清单里是全部客户，别的地区就还缺依据。
- **期限拿哪一天比。** 对外启用清单里有它，就拿清单写的启用那天比，登记里写的是正式验收也一样。只在正式验收清单里的，或者还没定哪天启用的，拿核对当天比，这时依据还没生效的先列为待核，已经到期的照样报。
- **缺了怎么办。** 清单里有、却什么依据也没登记的，列为待核。还没有哪一份清单，也在 `decided_downstream` 里列一项，`where` 写缺的是哪一份。标着隔离验证的先放过，清单给了再核一遍。不能当成清单是空的。
- **查不到什么。** 两份清单都没有列、实际却上线了的内容，这里发现不了。要靠原来的上线流程，拿实际启用的内容去对清单。

决定和临时授权要写明选了 `options` 里的哪一个，程序才能拿它和 `assumes` 比。其余要写哪几样，见[没有定论时能推进到哪一步](../workflows/governance.md#3-没有定论时能推进到哪一步)。

`items` 里的 id、topic、disposition、clauses、basis、version、reason、unresolved 和 owner，对应现有 `handoff` 函数认识的字段。其余字段和下游的登记是目标补充，[现有函数不比较它们](judgment-contract.md#现有函数还做不到什么)。接收方拿原任务登记的 `scope` 和 `items`，和自己实际收到的内容核对，拿登记的 `rules`，和按自己的权限重新取到的条款核对，步骤见[交给下一阶段](../workflows/consumption.md#9-交给下一阶段)。

**接收方权限更低时，先去掉它不能看的再给。** 照原样给，一核对就会把编号露出来。原任务自己都看得到，分不出是哪几项，所以由企业入口按接收方所属的受众来筛。登记、两份清单和决定里写到的编号都要筛，理由里提到的也算。

- **怎样算看得到。** 编号去掉版本以后，写在给这种受众的某一页、依据说明、目录或者关系索引里，就算看得到。前两样写了哪些编号，[发布清单](../integration/extensions.md#发布清单决定读到哪一版)里记着。用途、对象和消息没有自己的页，按编号去取总是没有，不能据此当成受限。
- **去掉哪些。** 原任务看得到、接收方那里没有的，去掉。必交事项里有一条规则或者依据要去掉，就整项去掉。两边都没有的，是这次新提出的，留着。最后只加一句“结果受查看范围限制”。
- **说不准的先不交。** 有一页正在更新或者没有读成，又有编号找不到，就等读到再交。直接去掉，接收方不知道少了一件本来能看的事。
- **做不到这一步，** 就不能把登记交给权限更低的接收方。

去掉的几项留在原任务，由能看的人拿接收方的成果来核对。

核对返回下面的结构。例子里有两处问题。一条规则从采用变成了排除，只写了理由。重复提交还没有决定，正式验收的用例 T07 已经按拦截写好。

```json
{
  "result":"needs_more",
  "lost":[],
  "changed":[],
  "switched":[{"id":"reusable","from":"use","to":"exclude","needs":"有权者的决定或新依据","restore":"use"}],
  "closed":[],
  "extra":[],
  "decided_downstream":[{"id":"repeat-submit","where":"T07","assumes":"拦截","purpose":"正式验收","needs":"业务负责人的决定"}],
  "regression_only":[],
  "limited":[]
}
```

`result` 只有两种。lost、changed、switched、closed、extra、decided_downstream 里有一项，就写 `needs_more`，都空着写 `accepted`。后面两个字段不影响它。

| 字段 | 意思 | 现有函数能不能发现 |
|---|---|---|
| lost | 必交事项或者用途没有收到，或者依据、主题、条款、责任人、范围对不上 | 能，不过它连引用里的版本也逐字比，同一条规则版本不同就会误报。责任人和没定的那几点，只在收到的仍是待定时才比较。不看用途和范围 |
| changed | 规则的内容和登记时不一样，或者页取全了、里面已经没有这一条。写明是哪一条、两边各怎样写，用到它的判断要重开。页没有取全、核对不了的也列在这里，写明等哪一页 | 不能 |
| closed | 未决事项被关闭，或者待定的用途被定下来，没有有权者的决定，或者决定已经过期、没有盖住整个范围。范围以原任务登记的为准 | 只能发现没有决定的事项。不看用途，也不看决定的期限和范围 |
| extra | 收到了必交事项里没有登记过的结论 | 能 |
| switched | 采用和排除互换，或者用途的包含和不包含互换，没有决定也没有新依据。`restore` 写恢复成什么 | 不能 |
| decided_downstream | 事项仍待定，或者范围、期限超出了依据，正式验收或对外启用却已经按它写好。核对结果是待核的也列在这里。`needs` 写要补什么，不靠未决事项的，`id` 写 null | 不能 |
| regression_only | 依据只有代码现状的正式验收项。只证明没有改坏，不算满足了要求 | 不能 |
| limited | 接手方按自己的权限取不到，那一页也写着受限。不管有几条，都只写一句“结果受查看范围限制”，不写标题、数量和路径，也不算进 lost | 不能 |

### 共用的逐题判定

[运行契约](judgment-contract.md)定义问题选择、已获准证据、局部判定、AI 补充和人工分流。工作区和只读包均可调用 `kit/rules/plan.mjs` 的 `runPlan`。只读包的 context 和 evidence 继续使用原有协议。工作区 `kb.cmd judge --json` 展示可选目标和事件。体验包的 `judge structure` 和 `judge demo` 保留演练用途。

正式工作区先用 `read <任务> --item <工作项> --source <来源> --path <授权记录>` 登记原始依据。用 `kb.cmd judge <任务> --item <工作项> --file <请求文件> --json` 执行只读判定。省略 `--item` 使用主工作项。传 `--file -` 从标准输入读 UTF-8 JSON。每次只比较同一作用点的材料。

```json
{"subject":"交付","goals":["metric"],"events":[],"inputs":{"CQ-M5":{"context":{"metric":"按时率","unit":"单","cutoff":"2026-04-30"},"refs":["定义依据编号","明细依据编号"]}}}
```

请求允许 `goals`、`events`、`suggestions` 和按题号提供的 `inputs`。建议只增加调查范围。每项写 `refs` 和计算所需的查询条件 `context`。调用方不能直接提交观察、访问资格或决定。程序核实本项登记、来源版本和作用点，从获准来源读出已归一化记录。

受管安装通过 `source` 或入口旁的 `kb.sources.json` 指定获准材料。登记包含来源编号、范围版本、可读文件和正式记录的作用点、运算及性质。记录类型 `metric` 用于指标，`decision` 用于授权和明确优先依据，`observation` 用于普通观察。登记由实际授权方提供。必须读取完整文件，片段、培训材料和未核准或撤回的决定不能用作有效依据。

```json
{"format":1,"version":"local-1","sources":[{"id":"stats","version":"s1","paths":["definition.json","current.json"],"records":[{"path":"definition.json","subject":"交付","operations":["rate"],"kind":"metric"},{"path":"current.json","subject":"交付","operations":["rate"],"kind":"metric"}]}]}
```

以下示例是两个独立来源文件的内容。

```json
{"subject":"交付","definition":{"metric":"按时率","unit":"单","from":"2026-04-01","until":"2026-05-01"},"rows":[]}
```

```json
{"subject":"交付","rows":[{"metric":"按时率","unit":"单","cutoff":"2026-04-30","item":"a","bucket":"count"},{"metric":"按时率","unit":"单","cutoff":"2026-04-30","item":"b","bucket":"miss"}]}
```

通用记录在 `rows` 中按[计算输入](judgment-contract.md#4-25-种计算的归一化输入)提供材料。指标要同时取得有效定义、同口径明细和截止日。缺少定义或明细、分母为空和归类冲突都不给当前比例。同一指标的潜在样本缺少单位或截止日时保留未核。权限核对补查同作用点已读记录，缺少已登记的正式材料时保留限制。获准的原任务记录可附 `obligations`，每项写 `decision` 及可选的 `outcomes`，只在实际依赖阻断交付时转交。没有可核资料的题保留 `unchecked`。跨项引用退出 3，输入漂移退出 4。

返回 `steps`、`requirements` 和 `referrals`。每题附 `guide`、入选原因、`finding`、`basis` 和 `follow`。模型的 `note` 只写 `text` 与实际观察引用 `refs`，引用格式为原依据编号加 `#` 和从 1 起的记录序号。建议仅作为 `proposal`。计算结果只适用于已核材料和作用点，原应用负责保存实际处置。

## 4 K 的可读知识格式

K 根提供阅读入口，按稳定身份定位对象。默认以 Markdown 文件配一段受约束的 YAML 元数据表达对象与陈述，正文可包含流程、决策表、条件及例外。每项受治理内容只维护一次；可读正文与结构化字段不得分别声明互相竞争的值。查询关系从引用计算，规则可保留局部条款身份。一个文件可容纳多个局部条款。

下面先看[阅读样本](../../examples/shared/README.md)里现有的写法，再看正式写法补了什么。

`kb-domain/` 存放称呼、分类和旧引用去向，每条判断一个 JSON 文件，与业务记录同批评审，可以单独撤回。没有这个目录的 K 行为不变。[实际行为](../v312/runtime.md#一条判断怎样进入正式知识)

### 样本现有的写法

它只表示实现观察。来源代号由经授权的来源登记解析到版本、位置和可读范围；未授权的读者看不到内部定位。本地片段过期、无法读回时要带上限制。

```yaml
---
id: rule.open
type: BusinessRule
name: 开通条件
applies_to: scenario.open
claims:
  - id: reusable
    kind: implementation
    evidence: [sample-1/evidence/E3]
    scope: 绑定有效且外部判断正常返回
    when: 外部返回 REUSABLE
    effect: 直接开通，跳过新请求
unknown:
  - 外部策略的地区判定依据
---
```

这种写法适合读，但有一处看不出来。样本页写“绑定有效，外部判断返回其他正常值，写入等待状态并发出授权请求”，没有写申请原来是什么状态。读者无从知道，同样的前提下，已经开通的申请再次提交会被退回等待。正式写法用下面的字段补上。

### 带状态的规则怎样存

下面的例子按正式写法补全，记作 sample-2。仓里没有这份文件。真实的 sample-1 只有 `reusable` 这一条，也没有写 state 和 event。

状态归业务对象维护，规则引用它。对象只定义一次。

```yaml
---
id: object.application
type: BusinessObject
name: 开通申请
key:
  field: caseId
  from: 调用方传入
  retry: 重试时沿用还是另取，没有取得资料
states:
  - {id: NONE, name: 没有申请}
  - {id: PENDING, name: 等待}
  - {id: OPEN, name: 已开通}
  - {id: REJECTED, name: 已拒绝}
evidence: [evidence/E3, evidence/E5]
---
```

规则逐条写明现在的状态、发生的动作、其他前提和结果。下面节选两条，完整的十条见[一条知识从源码到交接](../architecture.md#一条知识从源码到交接)。

```yaml
---
id: rule.open
type: BusinessRule
name: 开通条件
applies_to: scenario.open
controls: object.application
conditions:
  binding: {named: [ACTIVE], rest: OTHER}
  policy_result: {named: [REUSABLE], rest: OTHER, unseen: [调用报错]}
premises:
  - id: policy-normal
    text: 外部判断正常返回
    evidence: [evidence/E3]
claims:
  - id: reusable
    label: 开通-2
    kind: implementation
    event: 提交申请
    state: [NONE, PENDING, OPEN, REJECTED]
    when: {binding: ACTIVE, policy_result: REUSABLE}
    premises: [policy-normal]
    effect: {state: OPEN, returns: OPEN, sends: []}
    depends_on: [object.application, object.application.key, object.binding, policy_result]
    evidence: [evidence/E3]
  - id: pending-again
    label: 开通-4
    kind: implementation
    event: 提交申请
    state: [PENDING]
    when: {binding: ACTIVE, policy_result: OTHER}
    premises: [policy-normal]
    effect: {state: PENDING, returns: PENDING, sends: [grant.requested.v1]}
    order: 同一个申请号可能收到不止一份结果，结果里没有轮次。两份都版本相符、决定相反、中间没有重新提交时，先到的决定终态
    depends_on: [object.application, object.application.key, object.binding, policy_result, grant.requested.v1]
    evidence: [evidence/E3, evidence/E4, evidence/E5]
unknown:
  - id: policy-source
    text: 外部判断凭什么认定可以复用
    affects: [reusable, pending-again]
  - id: policy-error
    text: 外部判断报错时会怎样
    affects: [reusable, pending-again]
---
```

| 字段 | 写什么 | 少了会怎样 |
|---|---|---|
| id 和 label | id 给程序引用，label 给人读和交接。都由程序发，停用后不再分给别的条款 | 两处撞号，后写的盖掉先写的 |
| applies_to | 这条规则约束谁。一个就写编号，几个就写成数组。只在某种用途下成立的写用途，谁用这项能力都一样的写能力 | 新增一个入口时，漏掉能力自己的规则，或者把另一项能力的规则也带进来 |
| controls | 这条规则决定哪个对象的什么结果。只比较控制同一个结果的规则 | 能同时做到的两条要求被报成冲突 |
| state | 现在的状态，逐个写，只能用对象登记过的取值 | 以后新增状态时，旧规则被自动套上 |
| stateless | 和状态无关的条款用它代替 state，写明理由 | 分不清是真的无关，还是忘了写 |
| event | 发生了什么。条款本身没有写触发动作时可以省略 | 分不清是提交还是收到结果 |
| conditions | 每个条件有哪些写明的取值，其余落到哪个兜底，还有什么没看到。沿用清单里 event 登记的内容 | 把兜底当成业务认可的取值 |
| when | 其他前提。拆不开的原文整段放进 text，并注明不参加计算 | 按共享条件误算 |
| premises | 引用共用前提的编号，前提正文只写一次 | 一处改了，另一处还是旧的 |
| effect | 分开写存下的状态、返回和发出的消息。没有写入状态时写 `unchanged`。制度里“可以”做的事，写成[做了以后的结果](#没有代码的条款怎样交) | 返回“已处理”，其实状态没有变。或者允许登记被当成已经登记 |
| order | 有重复请求或再次等待时，写明结果靠什么对应、先后颠倒会怎样，以及在什么前提下才这样。依据写全发送、送回和处理这几处 | 每一步都对，最后结果不同。或者把一种次序当成必然 |
| depends_on | 读写的对象、字段、配置和消息，以及编号来源 | 编号换了产生办法，没有人去重查 |
| evidence | 依据在知识仓里的编号，不写版本。生成页面时由程序加上这次提交，变成 `sample-2/evidence/E3` | 提交以前不知道提交号，写了也是错的。阅读样本里写着 sample-1，因为它是手写的 |
| approval | 性质是 requirement 的才写。批准依据 `authority`，管到哪个范围 `scope`，从哪天起生效 `from`，从哪天起失效 `until`。没有失效日就不写 until，不知道就写 null | 比不出它管不管得到这次的范围，拿来验收只能[列为待核](#交接记录怎样写) |
| unknown | 还不清楚的内容，以及它影响哪几条 | 读者以为已经查清 |

**绑定的两条规则约束的不是同一项能力。** 绑定-1 说的是建立绑定本身，`applies_to` 写 `capability.bind`，哪种用途都要遵守。绑定-2 说的是恢复历史记录，写它自己那项能力。两条只是写同一个对象。开通的十条写 `scenario.open`，只保存绑定的人不受它们约束。

条款的完整引用由知识版本、主对象和条款编号组成，例如 `sample-2/rule.open/pending-again`。知识版本是生成这一页所用的那次 K 提交，不是[发布清单](../integration/extensions.md#发布清单决定读到哪一版)的编号。推一页不相干的内容，清单换了编号，这条引用不变。依据引用沿用 `sample-2/evidence/E3`。两种引用都随读取结果带上实际版本。只写“开通-4”适合对话，不能单独拿来交接。几页来自不同的提交时，同一条规则会读到不同的引用，例如一个以 sample-2 开头，一个以 sample-3 开头。合并和比较时去掉版本再认，交接时写实际读到的那一个。

**旧写法怎样过渡。** 只有 when 和 effect 两段文字，既没有 state 也没有 `stateless` 的条款，仍然可以读，读取时附上“没有写明原来的状态”。它不参加状态表计算，也不能算作已查全。补写时逐条核实 state 和 event，不批量填默认值。

### 依据怎样从 W 带到 K

prepare 将任务范围的 E3 解析为 K 内可独立引用的稳定标识。示例中 sample-1/evidence/E3 指向[共享依据](../../examples/shared/evidence.md)中的开通前置判断，sample-1 是合成阅读样本版次。K 内需有同版可读的证据说明，包含允许披露的来源标识、版本、定位、支持的结论及披露限制。发布时它[跟着引用它的页一起推](../integration/extensions.md#发布清单决定读到哪一版)。有权复算时保留核对值；不能披露时仅给可用范围及限制，不上传内部原文或可还原的定位。不同任务都叫 E3 不能据此合并。仅持 K 的人能核实允许披露的依据，不能回读原件时显示限制。

YAML 使用安全的普通数据类型，拒绝重复键、任意执行标签及不受限的别名展开。不能靠加载知识文档执行代码。变更必须与历史身份、引用、适用时间及原文出处对齐。结构校验只说明格式和引用，语义仍然要用具体问题与反例核对。

### 从 W 到 K 再到读者

0.2.0 工作区的[有界原位读取、评审分页、响应摘要和错误状态](../next/production-runtime.md#试点入口的有界处理)沿用原命令。独立通读和静态反查的[分页及局部提交](../next/production-ports.md#局部观察和原文调查)另见生产端口。

**当前工作区包。** `review` 返回 `changes`、`comparison` 和 `decisions`。比较时可用 `--at` 指定业务日期、`--values-file` 提供 JSON 条件。只有正式版本内可回查的决定和依据进入制度优先计算。模型提交的批准字段留作核查线索。制度文本可作为带批准局限的观察供审查。

`prepare` 只写 W，返回相对补丁路径、基线、目标和 `preview`。新记录写在 `kb/<稳定编号>.md`，由 YAML 元数据生成正文。引用和公开限制从同一记录生成目录、阅读页、条款表与反向索引。工作区保留来源对应信息，K 使用受控来源代号、版本、位置核对值和访问限制。正式版本由合入后的 `status` 读回。`adoption` 返回 `not_seen`、`visible`、`modified`、`partial` 或 `unverified`，并按记录列出结果。

下面的最小写法用于实现首条写入与回读。K 内一份 Markdown 可承载一个有全局身份的主对象和明确标识的局部记录。文件名与对象 id 分开。首版可以按正式提交枚举文档生成索引，不强制指定企业的目录树。已有内容不符合机器读取条件时，保留可读正文与导入限制，不能把读取失败解释为没有限制。

| 结构 | 最少要保留和核对的内容 | 读取方的使用方式 |
|---|---|---|
| 对象 | 目标 K 内唯一 id、类型、名称、可选限定词与局部定义。跨文档引用有明确解析范围 | 按身份取回。名称与别名只产生候选，不能取代身份 |
| 参与和约束 | 有据的主语、谓词、宾语、方向、适用限定和证据。多方共同参与时保留同一项和角色 | 从 `scenarios[].uses` 生成场景到能力的 uses，从规则的 `applies_to` 生成规则到场景或能力的 constrains。反查由同一记录派生 |
| 陈述和规则 | 主对象内唯一的条款 id，性质、作用点、范围、条件或原文、结果、来源。按需要保留否定、时间、分组顺序、例外与未知 | 同一问题的多个分支一起读。结构化值与派生正文不得各改一次 |
| 可分享依据 | K 内可解析的引用，原资料的稳定代号、版次、获准位置、能支撑的范围和限制 | 查询后按目标、实际快照和原引用回读。需要重查原件时按读者自身权限取得 |
| 有效决定 | 决定的身份、批准依据、适用范围、有效时点以及改变了哪项旧内容 | 能定位到授权记录时才应用，保留未被替代的范围和历史版次 |

只有一个 `when` 字符串的写法适合读原文，不能直接交给 match。按上一节写成有限条件以后，由适配器转成判定输入。state 和 event 作为两个普通条件一起传入，否则现有函数会把它们当成各状态共用。先按 controls 分组，只比较同一组，组内的 effect 再转成规范文字，否则两条相容的结果会因为措辞不同被报成冲突。字段名和枚举由该来源的映射解释。每个分支都包含前提，不能靠表格排序猜“其他情况”。

读取时先继承所在规则的场景和限定。若还有未证实的前提，就保留待核，不能仅凭两个键相等宣布适用。支持的条件子集见[判定输入](judgment-contract.md)。否定、其他正常值、提前结束等超出当前计算能力的部分保留可回读的原式、条件顺序与未知，不能将无法解析的表达转成空条件。需要精确计算时用受控的事实映射或扩展计算并验证反例。

**首个补丁的核对过程。** W 里一个工作项的 E3 先定位到来源、版次、文件和控制片段，再转成 K 中与该依据唯一对应的引用。样例的 `sample-1/evidence/E3` 是可读代号。实际制作补丁时不能提前知道未来 Git 提交号，也不能用一个提交号去填它自己要提交的文件。正式提交由合入后的读取动作解析，和引用一起传给下游。同一代号下的不同证据必须能明确区分。

| 动作 | 应产生的可观察结果 |
|---|---|
| review | 按维护位置给出候选、原基线、当前正式内容、引用、反例、未决、受影响入口与不可准备的原因 |
| prepare | 在 W 保存可审查补丁，返回 K 身份、正式 ref、基线提交或明确空基线、涉及文件和业务身份、所依赖的引用、需要复测的场景及待核项。不改变 K |
| 现有流程应用 | 再核对授权、当前正式引用和受影响内容。若已有变化按三方比较重新准备。不得破坏目标中的本地修改。受阻部分与其他变更不可分时暂缓整组 |
| status | 重新解析正式提交，按稳定身份及受影响的条件和证据对比。区分未见、相符、另有改写和无法核实。补丁文件存在、分支名相同均不够 |
| 只读 K | 新进程只拿 K 和授权，按正式版本查询、展开完整条件。不能读取审查分支来补缺，也不能向生产者的 .kb 寻求第二份真源 |

### 一项能力的阅读页

读者和模型看到的是一项能力一页，不用再跳到别处。页面由上面的记录生成，不能单独修改。“建立绑定”这一页按下面的内容展开。

> **建立绑定**　别名：绑卡　编号 capability.bind　版本 sample-2
>
> 已查 portal、service 两个来源。没有接入外部判断服务。
>
> **谁在用它**
>
> | 用途 | 入口 | 调用之前做了什么 | 绑定以后 |
> |---|---|---|---|
> | 只保存绑定 | 保存 | 这段代码里没看到检查 | 到此结束 |
> | 绑定后申请开通 | 开通 | 这段代码里没看到检查 | 拿返回的绑定标识提交开通申请。可能马上开通，也可能要等授权 |
>
> **规则**　绑定-1 的原文。恢复历史记录也会改绑定状态，把它的绑定-2 一起列在这里。
>
> **用到它的规则**　开通-1 到开通-10，整张表展开在这里，在“开通条件”那里维护。
>
> **还没定**　跨区域复用旧授权只有讨论稿，不能当规则用。
>
> **还不清楚**
>
> - 外部判断凭什么决定可以复用，它报错时会怎样。
> - 等待没有看到超时处理，之后由谁处理不知道。
> - 已开通的申请再次提交，绑定有效而外部判断不能复用时会退回等待，这是不是有意的。
> - 同一笔申请发出两次请求时，应当以哪一次为准。

| 页面的哪一块 | 从哪里生成 |
|---|---|
| 谁在用它 | 场景记录里的 uses，反查得到。包括[暂不整理的入口](../semantics/knowledge.md#暂不整理的入口也要登记使用关系) |
| 规则 | `applies_to` 写着这项能力的条款。别的能力也改同一个对象时，把它的条款一起列出来，注明属于谁，例如绑定-2 |
| 用到它的规则 | 沿使用它的场景找到的规则，整条展开并注明维护位置 |
| 还没定、还不清楚 | 相关记录的 proposal 和 unknown |
| 已查范围和版本 | 本次发布所用的 K 提交和来源覆盖说明 |
| 页尾的条款表 | 这一页展开的每条规则各一项，给程序用，格式见[下一节](#页尾条款表和依赖索引) |

页面太长时按用途分块，共用前提在每一块里都要出现。发布到平台时怎样保持完整，见[平台接入](../integration/platform-integration.md)。

### 页尾条款表和依赖索引

正文给人和模型看。程序还要从中取规则的编号、原文和依赖，才能把原文填进成果，再拿改动清单去比。只读套件看不到知识仓，这些内容就随页面一起交给它。

**页尾条款表。** 正文后面跟一个标着 `kb-clauses` 的代码块，和正文一起生成，用同一个核对值。每条规则一项，字段名和[带状态的规则](#带状态的规则怎样存)相同，共用前提和影响这一条的“不知道”在这里展开成文字。“建立绑定”这一页有 12 条，下面只印出一条。

```json
{
  "page":"capability.bind", "count":12,
  "clauses":[
    {
      "ref":"sample-2/rule.open/pending-again", "label":"开通-4", "kind":"implementation",
      "text":"等待中再次提交申请，绑定有效而且外部判断为其他值，仍在等待，再发一次授权请求",
      "applies_to":"scenario.open", "controls":"object.application",
      "event":"提交申请", "state":["PENDING"], "when":{"binding":"ACTIVE","policy_result":"OTHER"},
      "premises":["外部判断正常返回"],
      "effect":{"state":"PENDING","returns":"PENDING","sends":["grant.requested.v1"]},
      "order":"同一个申请号可能收到不止一份结果，结果里没有轮次。两份都版本相符、决定相反、中间没有重新提交时，先到的决定终态",
      "depends_on":["object.application","object.application.key","object.binding","policy_result","grant.requested.v1"],
      "unknown":["外部判断凭什么认定可以复用","外部判断报错时会怎样"],
      "evidence":["sample-2/evidence/E3","sample-2/evidence/E4","sample-2/evidence/E5"]
    }
  ]
}
```

- **`text` 和页面上那一行是同一句。** 两处都从 K 的同一条记录生成，不能各改一次。成果里的规则原文就从这里填。
- **条数对不上 `count`，或者解析不了，就当没有这张表。** 这时不能拿它筛选规则，[套件怎样处理](../integration/suite-integration.md#四项能力和现有协议的关系)在套件接入里。

**依赖索引。** 条款表只管这一页。同一个编号，别的能力也可能在用。所以再把[发布清单](../integration/extensions.md#发布清单决定读到哪一版)里各页的条款表合起来，按被依赖的编号各列一行，写明哪些规则靠它、这些规则在哪几页。下面这一行只印出两条，“撤销开通”是为说明跨页依赖另外假设的能力，样例里没有。

```json
{"key":"object.application.key","used_by":[
  {"clause":"rule.open/reusable","label":"开通-2","pages":["rule.open","capability.bind"]},
  {"clause":"rule.revoke/find-case","label":"撤销-1","pages":["capability.revoke"]}
]}
```

- **同一条规则只列一次。** 展开在几页上，`pages` 就写几页。`clause` 不带版本，因为这几页可以由知识仓的不同提交生成，带上版本会把一条算成两条。
- **没有规则靠它的编号也列一行，`used_by` 留空。** 这些编号从生成这几页的对象和规则记录里取。这样才分得清是没有规则靠它，还是改动清单里把编号写错了。
- **索引只负责找到页。** 条件和结果仍从那一页上读。
- **它和使用关系、约束关系放在同一份关系索引里，不另建一套。** 套件只按改动清单里有的编号去问，不下载整份。[怎样问、问不到怎样说](../integration/platform-integration.md#目标操作-list-和-page)在平台接入里。

### 先用样本理解格式

只试可逆的合成输入时，先拿[阅读样本](../../examples/shared/README.md)理解格式。它只为部分条款提供了结构，其他内容保留在阅读表格。正式实现不得依靠特定标题或行序识别通用业务语义，须用自己实际生成并合入的版本通过首条验收。

## v3.14 记录与读取兼容

本节定义 v3.14 当前格式及兼容边界。原 CLI、公开角色入口与 `kb.consume/2` 的使用方式沿用现有契约。现有 `Clause` 与正式引用承载[分项依据和限制](../semantics/knowledge.md#v3.14-按用途加深和分项依据)，已核及待验的组合见[候选实收](../v314/receipt.md)。工作区普通写入、可确认枚举路径与单字段有单位范围见[实际入口](../v314/runtime.md)。

| 版本组合 | 约定 |
|---|---|
| 新读端读旧数据 | 整条限制及原 `affects` 按原含义。新字段缺省时不推定某个结果已获独立证明。先修复生产与读取对旧限制的不一致。 |
| 新读端读新数据 | 局部限制只缩小到真实有对应的结果。共同前提、证据范围、批准和并发规则的影响仍按实际依赖计算。裁剪后的字段、正文与计算结果需能够共同读回。 |
| 旧只读端读新数据 | 条款层影响保持旧端可识别。用该版本真实读端验证安全保守读取；若忽略扩展会扩大结论，对应版本拒绝装配。仅能解析新记录不足以证明兼容。 |
| 旧写端遇新数据 | 无法识别分项的生产端不可重编译、批准、合稿覆盖或重发该记录。打开新写入前停旧端或隔离其写入范围。 |
| 格式、索引和展示升级 | 先核双方对现有协议和可选字段的解释，只对实际不兼容的格式或协议演进。索引在隔离处重建并从同一历史修订实读，软件升级不自动改 K、活动视图或套件依赖。 |

精确读取与失真返回依[精确查询和运行时核对](../next/enterprise-reading.md#v3.14-精确查询和运行时核对)。写入、修订和试读沿[编写路径](../v314/authoring.md)。
