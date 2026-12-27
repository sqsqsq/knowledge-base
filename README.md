# Knowledge Base

一套让企业用现有 AI Agent 构建、核实和使用知识的工具。人可以查清一个问题、学会接手一项业务，也可以在专业套件里把知识用到需求、设计、开发和测试中。企业知识独立管理，业务仓不需要逐个安装框架。本仓是这套通用工具的研发仓。

**当前设计 v3.3，软件版本 0.4.0。** 工作区已在正常知识任务中提供同一 Agent 的作者使用复核。清点就绪、有效修订和准备成功后可按权限取得实际观察、缺口和接续位置。[现有入口与接手](docs/v33/README.md#从现有入口接手) · [本地实跑与现场边界](docs/v33/acceptance.md#0.4.0-本地已验证范围)

工作区包和独立只读包从同一份锁文件构建，保留 v3.2/0.3.0 的正常入口。[0.3.0 基线入口](docs/v32/README.md#当前入口) · [已有联调证据](docs/v32/acceptance.md#当前联调已观察的范围) · [0.2.0 兼容基线](docs/next/contracts.md#新版逻辑契约)

| 使用目的 | 现在可以使用的入口 |
|---|---|
| 调查、恢复和准备提交 | 工作区 `kb.cmd` 登记获准来源、固定版本、独立取原件并评审。[操作指引](skills/workspace/使用说明.md) · [独立原件](docs/v32/exploration.md) |
| 直接编写、草稿和候选试读 | 用 `write` 保存有据的业务意图，按需打开草稿或恢复回执。评审期用 `try-read` 验证候选材料，后续准备沿原流程。[编写及恢复](docs/v32/write-recovery.md) · [候选试读](docs/v32/try-read.md) |
| 在当前会话复核实际用法 | 工作区声明 `useCheckV: 1` 时，查看原操作返回的 `useCheck`，按需用 `try-read --check` 续算或读明细。[主体、续算与恢复](docs/v33/use-check.md#作者复核接口) |
| 提议和复验可复用的调查方法 | 工作区的 `kit/cli/kb-conventions.mjs` 可准备提议和旁路试查。受管协作、受权安装与工作区加载按企业装配执行。[技术约定与调用](docs/next/technical-conventions.md#从本地提议到受管协作) |
| 读取已登记的 K 或封存索引 | `kb-access.cmd`，或工作区 `kb.cmd ask --request-file -`。旧 Git 与文件快照读取仍适用，定向读取用固定快照查询对象、用途、条款、证据和历史。[只读包接入](skills/access/接入说明.md) |
| 封存和更新读取索引 | 工作区包内的 `kit/cli/kb-index.cmd`。支持固定树、批次恢复、增量投影和同版读回。[索引构建及规模验收](docs/next/reading.md#本机增量与规模验收) |
| 发布与核对受众读回 | 工作区通过受管目标、SQLite 台账及精确读取核对候选、切换、回退和撤回。企业文件后端可在没有 SQLite 的读进程运行。[发布与读回](docs/next/publication.md#本地装配与迁移) |
| 在原专业套件使用知识 | `kb.consume/1` 兼容原接入。`kb.consume/2` 可用受管定向读取和原任务回执追查从输入到实收的差异，普通稿件可由独立原文观察支持核对，跨受众按接收方 M 核验。[套件运行接入](docs/next/consume-port.md) |
| 教学或复算判定 | 独立[学习 Skill](skills/kb-tutor/SKILL.md)、合成课堂、90 题参考程序及两个体验包。真实学习效果按 A25 验收。[验证边界](docs/acceptance.md#分别验收哪些结果) |

## 它要解决什么

有人提了一句“新增手工绑卡，本期不做扫描”。绑好的卡如果接着用来开通支付，还要处理授权条件和等待。这些规则写在另一个服务里，用户没有提，搜“绑卡”也不一定搜得到。需求里漏掉以后，设计、代码和测试会跟着一起漏。

生产时从代码、文档和配置里提取规则，逐条写明现在是什么状态、发生什么、结果怎样。程序再拿另外列出的清单核对，指出哪种情况没有答案。同一份知识支持三种一级消费能力。

- **知识查询。** 问“绑卡以后会怎样”，按用途给出答案、依据和还不知道的部分。
- **知识学习。** 新人先分清绑定和开通，跨模块接手的人练习判断回执。换一个情形，看看能否独立解释结果。
- **知识应用。** 先问清这次用于哪种用途，再把相关规则带进需求、设计、代码和测试。每一步都写明本次结果，换人接手也能查到理由。

知识怎样从来源走到使用者，见[架构总图](docs/architecture.md#先看系统全貌)。

## 你是哪一种读者

| 你是谁 | 日常打开什么 | 先读 |
|---|---|---|
| 开发这套工具的人或 AI | 本仓 | [AGENTS.md](AGENTS.md)，再读[开发说明书](docs/development.md) |
| 整理和维护企业知识的人 | 解压工作区包得到的新目录，不打开本仓 | [产品与使用方式](docs/product.md) · [知识生产](docs/workflows/production.md) |
| 行业新人、跨模块接手或转换角色的人 | 启用了 kb-tutor 的现有 Agent，或解压后的独立体验目录 | [导师体验说明](examples/tutor/体验说明.md) · [知识学习](docs/workflows/learning.md) |
| 做产品、架构、方案、开发和测试的人 | 原来的专业套件和任务目录，不用换入口 | [知识消费](docs/workflows/consumption.md) |
| 只想查阅知识的人 | 获准的知识仓或平台页面，两个包都不用装 | [一份合成的阅读样本](examples/shared/README.md) |
| 在内网组合企业版本的人 | 内网自己的集成仓，取本仓发布的通用包 | [平台接入](docs/integration/platform-integration.md) · [企业扩展与发布](docs/integration/extensions.md) · [套件接入](docs/integration/suite-integration.md) |
| 评审方案的业务或架构负责人 | 架构主文档一份就够 | [4+1 架构设计](docs/architecture.md) |

外网维护通用工具，内网组合企业版本。工作区包和只读包共用同一套读取和判定程序。只读包不带写入能力。

## 第一次接手开发

先读[根指令](AGENTS.md)和[接手说明](docs/development.md#第一次接手)，运行 `node scripts/check-baseline.mjs`。从[v3.3 现有入口](docs/v33/README.md#从现有入口接手)和[L1 验收矩阵](docs/v33/acceptance.md#l1-验收矩阵)选择要复现的行为或证据缺口。从[0.3.0 公开复验](docs/v32/walkthrough.md)查相邻的既有行为。两包版本、指纹与独立解压按[发行检查](docs/development.md#4.4-发行、迁移和持续执行)核对。

- [准备两个 Git 来源、普通目录和空 K](examples/README.md#空库验收怎样准备输入)。只依赖本仓文件与开发工具，不要求内网凭据、历史讨论或研究目录。
- [从工作项提交到回读](docs/contracts/interfaces.md#从命令到可观察结果) · [从原始事实重建候选](docs/development.md#工作包-2-从空库重建可核实的候选) · [从判定到专业交接](docs/contracts/judgment-contract.md#从一次查询到可交接的判定)。
- [90 题的产品取证与使用路径](docs/acceptance.md#90-题怎样进入正式产品)。题目和计算已有参考程序，全链路接入要在实际产品上另验。

## 跟着一个例子走完全程

各篇文档都用同一个绑卡例子，可以从源码一路跟到测试。

1. **源码。** [两个入口](examples/enrollment/inputs/portal/actions.mjs)和[绑定、开通的处理](examples/enrollment/inputs/service/operations.py)，合起来五十多行。
2. **规则。** [十行开通规则](docs/architecture.md#一条知识从源码到交接)，可以逐行对照源码。
3. **检查。** [三道检查](docs/architecture.md#三道检查怎样拦住漏写)怎样指出只写三行时漏了什么。[从样例能复核什么](examples/README.md#从这份样例能复核什么)可以自己跑一遍。
4. **使用。** [同一句话走出三种成果](docs/architecture.md#同一句话走出三种成果)，再看[每个角色写什么](docs/workflows/consumption.md#7-走到底的例子-新增手工绑卡)。
5. **丢失。** [一条条件会在哪里丢](docs/architecture.md#一条条件会在哪里丢)，以及怎样一处处往回查。

没有源码的业务也走同一条路，例子是[设备领用从窗口改成自助柜](docs/architecture.md#换一个行业还能否成立)。

## 文档导航

每项约定只在一处写完整，别处用链接。

| 想知道什么 | 阅读 |
|---|---|
| **总览** | |
| 从五个视角看完整系统 | [4+1 架构设计](docs/architecture.md) |
| 产品、入口和四种目录 | [产品与使用方式](docs/product.md) |
| 需求全集 | [80 个知识问题与 10 个任务问题](docs/competency-questions.md) |
| 为什么这样定，什么情况下重评 | [设计决策](docs/decisions.md) |
| v3.2 从业务编写、试读到改进 | [新架构与实施路线](docs/v32/README.md) · [两层 RSI](docs/v32/rsi.md) |
| v3.3 单会话使用复核 | [设计和实施路线](docs/v33/README.md) · [作者接口](docs/v33/use-check.md) · [L1 验收](docs/v33/acceptance.md) |
| **知识怎样表达** | |
| 对象、规则、依据怎样定义、对齐和归属 | [知识语义](docs/semantics/knowledge.md) |
| 什么时候该多写一种状态、一个对象或一条关系 | [建模判断](docs/semantics/modeling.md) |
| 90 题在哪一步用到，哪些要人决定 | [判定体系](docs/semantics/judgment.md) |
| **知识怎样流转** | |
| 从空库清点、写规则、检查、合并到更新 | [知识生产](docs/workflows/production.md) |
| 查答案、学业务或做专业任务，从哪里开始 | [知识消费](docs/workflows/consumption.md) |
| 从行业导览到独立接手，如何练习、复习与续学 | [知识学习](docs/workflows/learning.md) |
| 谁作决定，怎样更正，怎样迁移已有资产 | [知识治理](docs/workflows/governance.md) |
| **接口** | |
| 命令、工作项、知识格式和错误 | [工程接口](docs/contracts/interfaces.md) |
| 判定程序的输入、输出和限制 | [判定契约](docs/contracts/judgment-contract.md) |
| **接入企业** | |
| 已有设计套件要改哪几处 | [套件接入](docs/integration/suite-integration.md) · [只读体验](examples/access/README.md) |
| 接上企业知识平台，升级和回退 | [平台接入](docs/integration/platform-integration.md) · [连接器替换演练](examples/platform/README.md) |
| 私有框架、提取工具和发布流程怎样装进来 | [企业扩展与发布](docs/integration/extensions.md) |
| **开发和验收** | |
| 先做什么，每一步交付什么 | [开发说明书](docs/development.md) |
| 怎样算做对，哪些还没有验证 | [验收与开工判断](docs/acceptance.md) |
| 合成输入、判分口径和未运行的情形 | [示例说明](examples/README.md) |

## 今天可以运行什么

正式工程的安装、测试和打包见[1.1](docs/development.md#1.1-干净构建和空状态)。在仓库根目录使用 Node.js 24 和 Python 3.10 及以上版本。以下参考命令不安装依赖，不读取业务工程。Git 样例、平台演练和其他命令见[完整检查表](docs/development.md#今天可以执行)。

```powershell
node scripts/check-baseline.mjs
node scripts/check-judgment.mjs
node scripts/check-routing.mjs
node scripts/check-workflows.mjs
node scripts/build-rulebook.mjs
python -B scripts/check-access.py
python -B scripts/check-modeling.py
python -B scripts/package-examples.py
```

- **复算判定。** `check-judgment.mjs` 把 90 题的正反输入逐题算一遍。`build-rulebook.mjs` 在 dist 下生成可以离线翻看的判定手册。单题的含义从[判定体系](docs/semantics/judgment.md)进入，组合用法见[跨行业演练](examples/judgment/README.md)。
- **看体验包。** `package-examples.py` 在 dist 下生成工作区和只读两个 ZIP，解压后需要本机的 Node.js 24。

这些命令核对参考程序和合成样例。正式产品从实际入口复验，业务语义和成果采用保留独立证据。

## 哪些内容不进本仓

本仓只接收通用实现、公开引用与独立构造的合成测试。企业知识、内部适配、审批材料、设备路径、账号和任务记录留在所属环境。
