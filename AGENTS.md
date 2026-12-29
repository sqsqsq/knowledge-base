# 在本仓开发 Knowledge Base

你在通用 KB 的研发仓。目标是让企业用已有 Agent 从多个来源建立有据、可修订的知识，帮助人查询和学习，让专业套件能独立读到适用条件并交接未决事项。任何一次实现都应能由只持有本仓的人接续。

**当前研发及交付候选为 [v3.14 / 0.15.0](docs/v314/README.md)。** 从[实际入口](docs/v314/runtime.md)、[候选实收](docs/v314/receipt.md)和[四个 P0 反例](docs/v314/acceptance.md#p0-最小反例)接手。改动分项依据或结果时依[读写兼容](docs/contracts/interfaces.md#v3.14-记录与读取兼容)验证原版与新版。企业按[同仓计划](docs/enterprise/plan.md)核四件、跨网接收及各模式。

**前版 0.14.4 在 [v3.13 改稿后的核对与合稿对照](docs/v313/README.md)上修复[专业准备把字面相近的命中当成必带](docs/v313/README.md#0.14.1-消费端修复)和[生产侧漏掉未查的实现与对应行](docs/v313/README.md#0.14.2-生产侧取材修复)，[认出带名字的取值](docs/v313/README.md#0.14.3-带名字的取值)，并[堵住停写后的迟到写入和变成问号的输入](docs/v313/README.md#0.14.4-停写与输入修复)。** 从[实际行为](docs/v313/README.md#实际行为)、[改动位置](docs/v313/README.md#改动位置)和[验收与实收](docs/v313/acceptance.md)接手。前版 0.13.0 加入 [v3.12 企业领域模型与知识演进](docs/v312/README.md)，见其[实际行为](docs/v312/runtime.md)和[实收记录](docs/v312/acceptance.md#0.13.0-实收)。0.12.0 包含 [v3.10 人可读知识仓](docs/v310/README.md)与 [v3.11 持续重建和写作复核](docs/v311/README.md)，见其[实际行为](docs/v311/runtime.md)和[实收记录](docs/v311/acceptance.md#0.12.0-实收)。

更早的基线为设计 v3.9 的 0.10.1 生产者引导补丁，原始批次实收已封存。见[补丁范围](docs/v39/README.md#0.10.1-生产者引导补丁)、[补丁验收](docs/v39/acceptance.md#0.10.1-生产者引导补丁验收)和[独立实收](docs/v39/acceptance.md#0.10.1-原始批次实收)。

[0.10.0 正式归档](docs/v39/acceptance.md#0.10.0-正式归档已验证)已验收，[运行契约](docs/v39/runtime.md)及[代码落点](docs/v39/README.md#工作包与代码落点)沿用。[0.9.0](docs/v38/acceptance.md#0.9.0-正式归档已验证)、[0.8.0](docs/v37/acceptance.md#0.8.0-正式归档已验证)、[0.7.0](docs/v36/acceptance.md#0.7.0-正式归档已验证)、[0.6.0](docs/v35/acceptance.md#0.6.0-本地归档已验证)、[0.5.0](docs/v34/acceptance.md#0.5.0-本地归档已验证)、[0.4.0](docs/v33/acceptance.md#0.4.0-本地已验证范围)、[0.3.0](docs/v32/acceptance.md#当前联调已观察的范围)与 [0.2.0](docs/next/v31-acceptance.md#可调用入口与待验范围)按各自入口复查。两包按[发行检查](docs/development.md#4.4-发行、迁移和持续执行)从锁文件构建并核当次归档。实际模型、宿主及企业现场分别留证。

## 新会话怎样开始

[v3.14 实施依赖与代码落点](docs/v314/plan.md) · [0.14.4 接续位置](docs/v313/README.md#改动位置) · [前版接续位置](docs/v312/README.md#改动位置) · [架构](docs/architecture.md) · [0.3.0 公开纵向复验](docs/v32/walkthrough.md)

1. **先看手上有什么。** 读 [README](README.md) 和[开发说明书的接手说明](docs/development.md#第一次接手)。检查已有改动与实际命令，保留他人工作。没有 Git 元数据的设计包也能阅读、核对和跑本地样例。不要在研发仓初始化生产工作区，不改用户级宿主配置。
2. **定位要改的行为。** 人可读仓从[0.10.1 现状](docs/v310/plan.md#先复现读者的问题)复现。线索续查按[0.9.0 归档验收](docs/v38/acceptance.md#0.9.0-正式归档已验证)和[v3.9 最小反例](docs/v39/acceptance.md#先在前版复现选择失去作用点)复现，再用[开发和验证](docs/development.md#新版怎样开工和接续)定位改动及所需证据。
3. **选一个场景和一个反例。** 选一个用户能观察的结果和一个能推翻错误实现的反例，对应到[场景](docs/architecture.md#场景与验收索引)、[验收和子项](docs/acceptance.md#子项和反例)及相关 [CQ 或 T](docs/competency-questions.md)。先写或定位能失败的对照，再补上从真实输入到实际使用处缺失的部分。绑卡例子做通以后，换一份[没有代码的材料](docs/architecture.md#换一个行业还能否成立)再走一遍。
4. **分清三样东西。** 参考计算、已运行的本地产品路径、实际宿主和企业现场证据。没有 package.json 时不运行 npm 安装。没有真实权限、模型或平台时，推进可独立核对的通用部分，写明未验证边界。

## 按改动找定义

| 任务 | 必看内容 | 直接检查 |
|---|---|---|
| v3.14 共同判定、企业正式读取和角色包 | [判定](docs/contracts/judgment-contract.md#v3.14-共用可用结果) · [读回](docs/next/enterprise-reading.md#v3.14-精确查询和运行时核对) · [构建](docs/enterprise/release.md) | [首批反例](docs/v314/acceptance.md#p0-最小反例)分别检查整条未决、控制对象三态、已核视图漂移及构建角色。按原格式取到实际 K 和独立 SQLite，再验证新写法 |
| 工作根、命令、SQLite、并发与恢复 | [产品入口](docs/product.md) · [工程接口](docs/contracts/interfaces.md) · [任务提交](docs/workflows/production.md#提交中断与竞争) | 在仓外启动，核对写入范围。用新的进程恢复完整修订 |
| 清点、写规则和三道检查 | [知识生产](docs/workflows/production.md#3-写规则和三道检查) · [检查返回什么](docs/contracts/interfaces.md#三道检查返回什么) · [参考函数的限制](docs/contracts/judgment-contract.md#现有函数还做不到什么) | 删掉一行规则，要指出缺的正是那一格。加一种状态，要多出空格。清单不能从已写的规则反推 |
| 提取、对象、规则归属和合并 | [双向重建](docs/architecture.md#两条线如何汇合) · [建模](docs/semantics/modeling.md) · [差异](docs/semantics/knowledge.md#一次合并怎样形成差异) | [独立输入](examples/README.md#空库验收怎样准备输入)，错假设、另一入口、早退、缺失端与资料迟到 |
| 90 题、计算与人工分流 | [判定体系](docs/semantics/judgment.md) · [运行契约](docs/contracts/judgment-contract.md) · [唯一登记](rules/catalog.json) | 按影响验证逐题、选题、错误建议和交接。保留原编号与独立反例 |
| 用途、改动清单、逐条写明和交接 | [知识消费](docs/workflows/consumption.md) · [交接记录](docs/contracts/interfaces.md#交接记录怎样写) · [治理](docs/workflows/governance.md) | 只留直接命中、采用被改成排除、测试替业务作了决定，都要能发现 |
| 知识学习、带练与续学 | [知识学习](docs/workflows/learning.md) · [学习验收](docs/acceptance.md#知识学习怎样验收) | 同题不同目标，换情形独立判断，换版或失权后重查 |
| 读取、企业连接和交付 | [公开契约](docs/next/contracts.md#先区分现行与目标) · [定向读取](docs/next/reading-port.md) · [扩展与发布](docs/integration/extensions.md) | 两包独立调用、授权范围、错版、过滤及旧版回读。受理、读回和采用分开 |
| 新版关系覆盖和技术约定 | [来源核对要求](docs/next/production.md#来源核对要求) · [技术约定](docs/next/technical-conventions.md) · [安装接入](docs/next/convention-installation.md) · [来源覆盖及采用](docs/next/source-coverage.md#从评审准备到受众读回) · [专业实物追踪](docs/next/consume-port.md#缺口与实际交接追踪) · [新版验收](docs/next/v31-acceptance.md) | 独立清点、当前适用资格、K 与 M 实际读回、实物及首个差异分别核 |
| v3.2 编写、试读与改进 | [原件](docs/v32/exploration.md) · [编写](docs/v32/authoring.md) · [恢复](docs/v32/write-recovery.md) · [试读](docs/v32/try-read-interface.md) · [两层 RSI](docs/v32/rsi.md) · [自然实物](docs/next/consume-port.md#自然实物的独立核验) | 无草稿建议也能直接编写。用同版独立原件、实际候选和真实接收验证首个差异。分别核单次、跨任务和开发侧递归 |
| v3.3 单会话使用复核 | [触发与恢复](docs/v33/use-check.md) · [反馈](docs/v33/feedback.md) · [L1 验收](docs/v33/acceptance.md#l1-验收矩阵) | 不加复查委托、无第二模型时，普通写入和仅维护前版均可出现复核结果或实际限制。首答、原回执及只读进度继续各守原义 |
| v3.4 空库发现与知识保真 | [发现及转向](docs/v34/discovery.md) · [续算与可见反馈](docs/v34/use-check.md) · [编写和实收](docs/v34/delivery.md) · [验收](docs/v34/acceptance.md) | 去掉候选和同项清点仍能问到原件区别。跨批引用逐项可追。一处条件从原件到实收按实际视图核对，同一作者自查与独立评价各据实取证 |
| v3.5 从已见行为追到另一处 | [来源选择](docs/v35/discovery.md) · [回包与恢复](docs/v35/runtime.md) · [验收](docs/v35/acceptance.md) | 首次普通写入在可行时给出可复读的决定性原位。新取证后可从实际实现查不同后果。用多批登记、重名、受限阅览和真实准备组合做对照 |
| v3.6 沿已读原件续查 | [起点、回包与续算](docs/v36/runtime.md) · [验收](docs/v36/acceptance.md) | 加入用途无关的相似材料后，显式续查和首次写入仍能解释当前行动。再核同组写入的筛选与回退、被推翻的解释及实际读回。 |
| v3.7 首批材料与并列取值 | [取值、取材与读回](docs/v37/runtime.md) · [验收](docs/v37/acceptance.md) | 覆写一项取值后须按真实使用收窄。默认首批在原预算有余量时可见不同角度，已选原件仍能推进。保存与当前可读范围按实际回执核对。 |
| v3.8 写前复核旧知识 | [取材、前驱与维护目标](docs/v38/runtime.md) · [验收](docs/v38/acceptance.md) | 缺同一行段与缺文件内容版分别核。只能按当前授权复读前驱原位，正式引用可定位当前可维护成员时，仍核写入依据及版本。 |
| v3.10 知识组织与人可读仓 | [设计](docs/v310/README.md) · [实际行为](docs/v311/runtime.md#阅读目录) · [反例](docs/v310/plan.md#必验场景与反例) | 从同一正式记录进入多个阅读视角。只改分类时身份和依据不变，改条件时人读和只读结果一起核。 |
| v3.9 沿选中的线索续查 | [普通读、选择与恢复](docs/v39/runtime.md) · [验收](docs/v39/acceptance.md) | 同一行多操作仍按真实作用区分。精确续查保持选中的起点，按段和默认取材沿原优先级。 |
| v3.11 写作复核、简稿与读取反馈 | [实际行为](docs/v311/runtime.md) · [验收口径](docs/v311/acceptance.md) | 同一原件的三处条件逐一可达，改写不重复提问。未取材对端按名称找到。只提到名称的两个对象，补上使用关系后只读包能从一端取到另一端的条件。合并关系读取丢失适用范围时不得显示可用 |
| 0.14.4 停写与输入 | [实际行为](docs/v313/README.md#0.14.4-停写与输入修复) · [验收](docs/v313/acceptance.md#0.14.4-停写与输入修复验收) | 命令先启动、迁移后保存，须回 `stale_input` 且旧根不变。迁移核对期间旧根又有提交时，迁移停下，两边都不变 |
| 0.14.3 带名字的取值 | [实际行为](docs/v313/README.md#0.14.3-带名字的取值) · [验收](docs/v313/acceptance.md#0.14.3-带名字的取值验收) | 把直接写的数换成变量，仍给出同一行。换成参数或计算结果就不提示。现稿写错的数不能替自己作证 |
| 0.14.2 未查的实现与表里的对应行 | [生产侧取材修复](docs/v313/README.md#0.14.2-生产侧取材修复) · [验收](docs/v313/acceptance.md#0.14.2-生产侧取材修复验收) | 四个动作一起写，只有一个没查实现，仍要给出那一处的条件和返回。调换表行后给出的还是两个值都相符的那一行 |
| 0.14.1 专业准备的必带范围 | [消费端修复](docs/v313/README.md#0.14.1-消费端修复) · [验收](docs/v313/acceptance.md#0.14.1-消费端修复验收) | 同一对象换几种问法，两个消费口径的必带集合不变。点名本次对象的例外仍然带入，只共享常用词的对象只列为候选 |
| v3.13 改稿后的核对与合稿对照 | [实际行为与改动位置](docs/v313/README.md) · [验收](docs/v313/acceptance.md) | 用词不变只对调两种结果，须在写入和准备时各提示一次，改回后读到改正的句子。只差一条使用关系的两份稿不得显示为没有差别 |
| v3.12 称呼、分类与旧引用去向 | [设计与改动位置](docs/v312/README.md) · [实际行为](docs/v312/runtime.md) · [验收](docs/v312/acceptance.md) | 从空库登记到只持只读包的读者按本部门叫法查到。撤回一条分类时对象和其他判断不变。原件的反证能指回那条判断。旧引用按用途给出备选，条件未知时不替读者选 |
| 变更、迁移和发行 | [工作包 4](docs/development.md#工作包-4-更新发布和维护) · [治理](docs/workflows/governance.md) · [设计决策](docs/decisions.md) | 对照干净重建，企业安装、知识修订和索引恢复分别核对 |

## 不得改变的边界

- 研发仓维护一套共用实现。通用和企业发行各交付工作区与独立只读包，四包共享读取与判定。图联调、真实部署和权限分别按[企业设计](docs/enterprise/README.md)验证。正式工作区由[产品模板](skills/workspace/AGENTS.md)生成自己的 `AGENTS.md` 和[共享指引](skills/workspace/guide.md)，体验包使用[体验模板](examples/workspace/agent-entry.md)。专业套件继续使用自己的指令。禁止把本文件复制给使用者。只读包不注册宿主入口、不装生产任务库、不含写命令。
- W 保存本机配置、证据、候选和任务。S 是获准来源，默认只读，不执行其脚本。K 是独立共享知识仓，按登记的正式引用读，经原有评审合入。平台受理、读回和实际采用分别核实。专业套件拥有自己的决策与成果。
- 不把查询、模型建议、资料内容或能访问目录等同于写入或批准。不能从待分析项目选择可执行插件。真实适配、内部资料、权限和凭证留在企业环境。外网只用公开或独立合成材料。未获授权不写外部目标、不提交、推送或发布。
- `reports/`、`temp/` 和已有 `dist/` 不作为实现、构建、测试或验收的前置条件。不要把真实源码、内部配置、身份、日志、会话、原始提示、机器路径或可还原的内部细节带入仓库和制品。
- 模型用宿主原生能力自主调查、解释、反驳和编写业务意图。程序核可见事实、版本、身份、覆盖与权限，负责编译、复算与一致存储。有权方保有业务与发布决定。草稿、排序和推荐按需使用，不要求模型抄候选 JSON。提前返回、未解析、未匹配集合、原始条件和可读范围进入证据链。[职责边界](docs/v32/rsi.md#模型程序与权责系统)
- 候选试读走共用正常消费，受限于 W 的题面、视图和权限。独立首答与原件观察分别留存，所作判断须有实际材料支持。知识批准、发布资格和实际专业采用各走原入口。反馈只在原受权范围内重开或提议订正。[试读与正式准备](docs/v32/try-read.md#试读与真实准备)
- 作者复核在正常授权内记录确定性观察和待核线索。同一会话的自动复核保持作者自查等级。不得因摘要、重放或只读查询改写任务结果。保留原始权限和证据，Agent 自定调查路径。[运行边界](docs/v34/use-check.md)
- 对象与条款的身份独立于文件。一个维护位置，多处引用。地图按需生成。已知关系可反查，路径可达与当前适用分开。保留当前、假设、未知、冲突、拒绝和失效的区别。日常提取不自行创建本体类型、授予审批或把猜测写成制度。
- 参考程序和手写样本用于对照。禁止固定行业词、样例对象、预期路径或按题号返回答案。开发者可看题解，被测会话只能看允许的输入。只证明了计算或演练时，不把它计入真实提取、平台或模型验收。

## 怎样结束一次改动

- 从 `node scripts/check-baseline.mjs` 和[实际可用的命令表](docs/development.md#今天可以执行)选检查。普通文档核对链接和相关差异，可执行示例实跑。一项约定只在一篇文档里写完整，其他地方用链接，改的时候改那一处。生产逻辑、类型和配置变更做类型检查与目标测试。首次跨面交付和正式发行执行相应完整回归。
- 改动建模判断运行 `python -B scripts/check-modeling.py`。改动规则按影响运行 `check-judgment.mjs`、`check-routing.mjs`、`check-workflows.mjs`。改动套件契约运行 `python -B scripts/check-access.py`。改动共用读取还要运行 `node scripts/check-reader.mjs` 与 `python -B scripts/check-platform.py`。
- 同时核对实际产品入口和失败反例。体验检查不替代正式产品测试。变更公开接口同步更新定义、样例、兼容与迁移方法。运行包排除 contrast、判分材料和用户工作数据。
- 交接按[开发交付说明](docs/development.md#开发结果怎样交接)写清已完成到哪一步、实际命令和观察、用了哪些预置输入、尚缺哪段证据、下次在哪里继续。用[无历史接手验收](docs/development.md#怎样验证陌生开发者可以接手)核对交付边界。不要把未执行的检查写成通过。
