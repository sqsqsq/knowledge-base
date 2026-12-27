# 生产角色的受管扩展

[扩展职责](contracts.md#八类企业扩展) · [生产接手](production-runtime.md) · [独立合成替换件](../../tests/fixtures/production-source.mjs)

## 用现有工作区装配

安装方用工作区制品的 `kit/api/workspace.mjs` 中的 `assemble(root, ports)` 绑定生产扩展。它继续使用该根的任务库、登记、依据与提交检查。返回的调用函数接受原有命令参数和 UTF-8 输入字符串。这里的进程内回调是同步的，授权、对外取数及远端身份由原安装实现提供。

```js
const run = assemble(workspaceRoot, {
  version: 'production-installation/1',
  sourceProvider, facts, mapping, guidance,
});
run(['init', '--config-file', '-', '--apply'], JSON.stringify({
  format: 1,
  sources: [{ id: 'catalog', kind: 'managed' }],
}));
run(['build', '--source', 'catalog', '--goal-file', '-'], '核对领取展品的条件');
```

`managed` 只登记业务来源编号，不携带目录、连接地址或插件路径。由已绑定的来源端口判断该编号是否获准。未装配时返回不可用，失权时拒绝，固定修订不再可核时要求重查。普通材料、候选和工作区登记都不能加载可执行适配。

旧式 `source({ id, kind, commit })` 仍可收窄已经登记的本机 Git 或目录路径。原 `kb.sources.json` 中的 `format: 1`、`sources[].paths` 和判定记录无需改写。旧登记能在同一 W 增加新的 `managed` 编号，原编号、任务和回执保留。当前本机自动迁移只核实本机来源及其授权登记，含受管版本来源的工作区会停在预检。新安装需由原安装方独立绑定授权并核对旧记录。

## 固定来源端口

`sourceProvider.sourceV: 1` 与工作区格式、Git 引用、只读提供方和消费协议各自版本化。实现提供非空 `version`。本机处理输入含装配版本、源码及规则资源、语义映射和指引，也含来源端口版本。事实转换、映射或指引的意义改变时更新安装版本。程序不从可执行函数的名字猜测它的版本。

四种调用的可用回复都带 `status: "ok"` 或 `status: "partial"`。后者带可披露的 `limits`。拒绝、缺少历史、版本不符和暂不可用分别用 `denied`、`missing_history`、`version_mismatch`、`unavailable`。无法实现的能力可用 `unsupported`。失败与部分结果均不能视作已核空集。

| 调用 | 实际约定 |
|---|---|
| `open({ id, revision? })` | 初次返回安装方获准的 `pin: { revision, scope }`，有修订时核对该固定版本及当前授权。两者都是不透明标识，由后续回复回显。当前授权可以明确撤回旧版本。 |
| `list({ id, pin, cursor?, limit })` | 返回 `pin, members, next?`。每个成员有唯一相对 `path`、原位 `locator`、UTF-8 内容的 `sha256` 和 `bytes`。有续页须有本页成员，续页位置随批次工序持久化。缺成员或覆盖不足时保留限制。只有完整末页的空列表才是可核空集。 |
| `read({ id, pin, member })` | 回显该 `pin` 和原位 `member`，返回原始 UTF-8 `text`。原位、内容校验值或实际长度变化时拒绝使用。行段由工作区按原文截取和定位。 |
| `diff({ id, pin, previous, cursor?, limit })` | 回显两边的固定版本，分页返回 `changes`。新增有 `after`，删除有 `before`，变更与改名有两侧成员。工作区与各自已取得的成员核对，不从同名猜历史接续。缺历史或完成不了的对比单列限制。 |

定位符用于原位复读，范围标识不替代审批。重新打开任务或接续批次会核固定版本与当前范围。失权先阻断依据输出。已经发生的可读改名保留两端定位；来源端无法核实的对应，不自动用同名制品补齐。引擎仍用现有清点、独立通读、三道检查及增量重开。

## 事实、映射与额外提示

`facts` 接收获准且已核版本的文档位置、文本及处理版本。私有框架解析器返回带原始位置的 `Program`，并把动态目标或未解析段列进 `gaps`。对于未接管的文件可返回 `undefined` 使用原解析器。位置需能对到原文；无效回复留下缺口。静态引用可以帮调查找到另一端，仍需单独验证现场是否接线。

`mapping` 和 `guidance` 得到的是当前工作项的清点与依据副本。映射产生可审核的候选，指引可以补问题、材料或反例。普通提交检查仍验证证据、归属和规则；回调无权删掉原应核项、改变任务身份、替用户批准或提交。任一回调失败有单独限制，保留另一回调已核结果和原清点。

`api/production-runtime.mts` 装配本机工作区存取、原位读取、默认语法及正式知识适配。`app/production` 使用这些实际操作接口推进任务。下层端口不接受 SQLite 连接、文件系统句柄或随材料传入的回调。准备补丁与受管发布使用从登记取得的真实 K 根及固定引用。发布、回读和切换依旧按[发布契约](publication.md)分别核对。

跨进程接续、空与部分、失权、缺历史、改名、私有框架和旧路径筛选的完整组合见 [实际工作区包用例](../../tests/production-ports.test.mjs)。该用例使用独立合成材料和静态装配。

## 局部观察和原文调查

0.2.0 在现有 `assemble(root, ports)` 上新增由安装方绑定的 `Ports.localObservations`。未启用时保留原路径，包括 `facts` 返回有效 `Program` 时接管整份文件，返回 `undefined` 时走默认解析。局部能力可补充 Program、默认结构清点或直接通读结果。局部观察不擦除既有分支、出口或其他取材留下的事实。新版通读提交使用同一观察表示，以便复算键、字段方向和条件。旧格式继续接收，无法无损转换的旧描述仍按文本观察处理。

| 操作 | 最少输入 | 输出及校验 |
|---|---|---|
| 枚举原始范围 | 来源授权、固定修订、运行单元、分区和成员登记 | 记录每个算入范围的文件、文档或声明，以及未列举的边界。区分已解析、原文可读、未识别或动态未解、生成物、编码受限、超限、失权、历史缺失、读取失败和已核空集。自动解析的选择不能收窄获准原文清单 |
| 补充结构和局部事实 | 当前分区、固定材料或获准位置、处理器版本、能力和已有原位引用 | 返回发生点及可回读定位、观察种类、原始值、前提、可见范围、观察方法、出处链和未解限制。支持类和方法、注解与配置、注册声明及其读写、局部条件与效果、符号及字段传递、消息生产和消费。允许多个原位引用，无需伪造完整语法树 |
| 复查字段、键与条件 | 各段已核观察、源和目的角色、方向、版本及分支 | 保存调用值、声明键、有效键、接收值和结果各自的证据。字段关系至少保留原输入、转换或缺省、输出、未达及有损分支。消息保留方向、版本、关联字段和回执条件。缺少有据前驱时可返回局部事实和候选，禁止唯一逆推 |
| 生成与提交独立通读 | 原始分区及明确调查问题。允许从零出口文件、未解析类、未匹配端或效果选取 | 提交局部观察、引用和限制。检验定位、版本、处理与授权边界。首次独立通读由宿主隔离候选、旧指引与命中片段。第二轮可提供差异。分别记录已给材料、实际已读位置和解释 |

本机 Git、目录和受管来源都遵守同一可读边界。`sourceV: 1` 继续有效，受管 `read` 仍返回固定成员的完整 UTF-8 文本，W 根据已核成员分段。字面查找报告查询、实际文件与命中集合，选择和忽略范围须可核。日志、注释、测试、生成物的观察标明角色。原生语法、受管符号索引、协议和配置元数据按实际能力提供线索，先复用已有输入。多种工具若共用一份筛选结果或生成链，保留相关性。禁止从材料指定可执行扩展或执行来源项目。

局部观察在生产侧与原调查和证据版本一起保存。[来源核对要求](production.md#来源核对要求)使用实际观察和查询范围，不接受回调自报完整、审批或发布资格。遇到未知的关键观察类型，保留可用原文和限制，停止依赖该类型的推断。实现接缝见[工作区端口](../../src/ports/workspace.mts)、[扫描编排](../../src/app/production/scan.mts)和[通读提交](../../src/app/production/item.mts)。

### 装配和提交的字段

- 安装方在 `Ports.localObservations` 设置 `observationV: 1`、非空 `version` 和同步 `observe(input)`。输入同 `facts`，有 `source, snapshot, path, text, processing`。返回 `{observationV: 1, observations, limits?}` 或 `undefined`。从随包 `kit/ports/workspace.d.mts` 核对 `LocalObservationBatch`。装配处理方法改变时更新其版本，已有任务重查受影响的处理证据。
- 每项 `observations` 含 `at: {source, path, snapshot, line, end, column}` 和 `fact`。行、列从 1 起。可附 `premises, limits, material, basis`。额外定位用 `basis: [{role, at}]`，每处也须在实际获准材料内。种类为 `symbol`（类、方法、注解）、`registration`（声明、查找和配置）、`field`（传递、变换、缺省、未达或未知）、`message`、`use`、`effect`。原生与各路观察保留出处。
- 直接通读先用 `resume <任务> --item <项> --independent`。只发原始问题、范围和版本。大范围以 `--section /material/partitions` 和 `review.nextCursor` 续取。按其成员用 `read <任务> --item <项> --source <编号> --path <路径> --independent` 读取原文，可加行段和字面定位。将批次填入现有 `submit` 候选文件的 `localObservations`，沿用 `workspace, task, item, input, revision`。每处须由本工作项已读行段支持。错版须重读，超界拒绝，无法表示的事实保留限制。旧 `inventory` 提交方式继续有效。复核 `localComparison`、评审 `sourceChecks`。
- 已获准的反查用 `resume <任务> [--item <项>] --uses <操作或符号>`。响应的 `query` 有 `coverage`、命中、范围和未解。`complete` 且为空表示本次已核静态范围无命中。`limited` 时 `result` 为 `needs_more`，即使没有命中也保留未查清范围。大结果从 `query.sections` 选 `/query/members`、`/query/scope`、`/query/unresolved` 或其他提供的段，保持任务、项、查询和页大小，用 `review.nextCursor` 接续。反查作为该项的观察进入原任务，换版后由增量查询重核。[静态反查专项](../../tests/call-use-coverage.test.mjs)核调用被识别为消息时仍保留原调用点，成员调用的短名尚未获证时视为受限，未求值的参数默认表达式单列。可以证明范围已查空的旧任务在发现这些变化后要重开。

合成输入及典型响应见[正式工作区使用说明](../../skills/workspace/使用说明.md)和[受管生产测试](../../tests/production-ports.test.mjs)。零出口、陌生文本和部分来源先查[独立范围用例](../../tests/source-survey-workspace.test.mjs)。
