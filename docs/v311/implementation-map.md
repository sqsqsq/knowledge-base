# 0.10.1 代码对照与改造清单

按当前工作树的函数和可观察路径核对。**复用**表示保留该职责和原调用契约。**重构**表示原路径已承担职责，需要改变取材或接线。**新增**仅列现有执行链缺少的行为。以下路径是开发定位，关联测试是可接续的旧对照。本表是开工前的对照，实现后的位置见[代码落点](runtime.md#代码落点)。

## 从实际代码看差距

| 工作包 | 可直接复用 | 尚需重构与新增 | 首个对照 |
|---|---|---|---|
| P0 现状 | [正式包基线](../../tests/architecture-baseline.test.mjs)、[发行用例](../../tests/release.test.mjs)和[原始实收](../v39/acceptance.md#0.10.1-原始批次实收) | 分开冻结主操作、可见反馈和实际完成的判断，补齐有失败机会的受控样本 | 旧版原件完整、知识仍然写漏。在两次独立稿互相隔离时保存基线 |
| P1 原式与稿句相遇 | [局部取件](../../src/app/production/exploration-feedback.mts)、[来源读取](../../src/app/production/use-check-sources.mts)、[自动触发](../../src/api/use-check-workspace.mts)与[交付对照](../../src/app/production/delivery-review.mts) | `readbackItem` 与字面定位不能证明语义。补当前稿句与实际原件的联读、绑定歧义和短问题。沿[普通](../../src/api/workspace.mts)和[受管](../../src/api/managed-workspace.mts)最终裁剪结果组装，防止两边提示不同 | [大回包](../../tests/v35-view.test.mjs)、[授权展示](../../tests/v39-view.test.mjs)。改写、改对、改弱要能区分可证明的差异 |
| P2 恢复与收敛 | [推进器](../../src/investigation/advance.mts)、[复核推进](../../src/app/production/use-check.mts)、[试读存储](../../src/adapters/workspace/try-read-store.mts) | `UseCheckProgress.equivalences` 已有逐项保留逻辑，`computeBatch` 的调用未提供。接实同版等价、变化重新核，补仅在跨操作需要的关联和授权接手视图 | [既有推进](../../tests/use-check-progress.test.mjs)、[保存](../../tests/use-check-store.test.mjs)。相同五项只变一项，换版仍重核。动作收完未决仍在 |
| P3 独立来源入口 | [原文窗口](../../src/knowledge/reconstruction/source-windows.mts)、[取材](../../src/knowledge/reconstruction/source-discovery.mts)、[关系](../../src/knowledge/reconstruction/source-relations.mts)、[清点](../../src/knowledge/reconstruction/source-survey.mts) | `sourceProbes` 有原始和结构候选，`sourceRelations` 无锚点即返回空。`sourceReadFeedback` 局限片段且选一项，`checkSourceWindow` 的任务关系另有限额。先新增脱离稿件的来源位置选择，再补控制、传值、忽略返回值的调用与实际后继，按可辨后果合并 | [精确选择](../../tests/v39-source-focus.test.mjs)、[入口](../../tests/v39-entry.test.mjs)。去掉主动选段仍能取到关键原件，保留精确续查 |
| P3 范围与成本 | [成员与块](../../src/adapters/workspace/scan-store.mts) 的 `scopedScan`、[任务读取](../../src/adapters/workspace/tasks.mts) | `hydrateScan` 无具体工作项可取全量，`authorCheckRows` 取任务历史。重构根项定向读取和候选生成前的授权分区选择。先测索引能否复用，再决定额外查找 | [局部取件](../../tests/v37-scoped-read.test.mjs)、[成本](../../tests/v39-cost.test.mjs)、[增量内存](../../tests/v38-incremental-memory.test.mjs) |
| P4 异构材料 | [语法适配](../../src/adapters/syntax/production.mts)、[原位观察](../../src/knowledge/reconstruction/local-observations.mts)、[约定计算](../../src/knowledge/conventions/recognize.mts) | 内置处理覆盖 Markdown、部分 JS/TS 和 Python，未知材料保留原文限制。重构[静态连接](../../src/app/production/scan.mts)的候选使用，新增分段查证、未解另一端与可推翻的装配条件。`fieldRoutes` 能验证已登记路径，不能自行发明路径 | [原位事实](../../tests/local-code-facts.test.mjs)、[约定工作区](../../tests/convention-workspace.test.mjs)。错名、同名、缺配置和失效约定均可留未核 |
| P5 后继重建 | [增量](../../src/app/production/incremental.mts)、[字段变化](../../src/app/production/source-impact.mts)、[范围回放](../../src/app/production/coverage-impact.mts) | 旧依据、原反查、旧出口与已知引用已有复算。新增从后到材料主动反找**未曾引用它**的结论，复核排他范围、使用者与旧否定。无 W 时按授权回执或冷建恢复 | [既有维护](../../tests/v38-maintenance.test.mjs)、[来源覆盖](../../tests/source-coverage.test.mjs)。新增相关资料与无关资料分开比较，原代码摘要不变 |
| P6 低摩擦编写 | [编写入口](../../src/app/production/write-service.mts)、[依据解析](../../src/app/production/authoring-references.mts)、[意图编译](../../src/app/production/authoring.mts)、[提交](../../src/adapters/workspace/tasks.mts) | 原表单只允许已列意图，取证登记会改变输入。加显式简稿和批量相对定位，补组内临时选择和随修订提交的依赖。核 `recoverWrite`、预演及新证据进入复核的范围 | [编写](../../tests/authoring.test.mjs)、[事务](../../tests/write-store.test.mjs)。未提交不改变输入，重试不重新解释，越权不给正文 |
| P7 合稿与交付 | [双向配对](../../src/app/production/handoff-comparison.mts)、[实际准备](../../src/app/production/tasks.mts)、[正式读取](../../src/app/consumption/reading.mts)和[实物](../../src/app/consumption/natural-artifact.mts) | 新增从两侧独有的正确判断及反证复读实际组合。查原件、候选、准备、有效正式引用与实际消费的首个差异。多义与缺证仍交模型解释 | [交接](../../tests/v39-handoff.test.mjs)、[受众实物](../../tests/natural-artifact.test.mjs)。互换底稿并拒绝错误传入 |
| P7 外部检索 | [读取端口](../../src/ports/enterprise-reading.mts)、[企业索引](../../src/access/enterprise-index.mts)、[提供方](../../src/adapters/providers/enterprise.mts)与[消费编排](../../src/app/consumption/consume.mts) | 重构候选结果分类和实际恢复行动，保留旧精确引用核验，补同清单多修订的接入样例 | [读取反馈对照](reading-feedback.md)。同查询只变结果类型，须辨别空、错版和不可用。不同修订逐项读实物 |
| R1、R2 人读入口 | [正式读取](../../src/access/pages.mts)、[条款投影](../../src/knowledge/projection/pages.mts)和[正式身份](../../src/knowledge/projection/formal-identity.mts) | 增加组织方案、权限内归属、真实目录和可审差异。现有 `views` 不能直接替代受管文件树 | [v3.10 反例](../v310/plan.md#必验场景与反例)。只有 K 的两个入口，换领域无需改算法 |
| R3 正式准备 | [选择与三道检查](../../src/app/production/tasks.mts)、[Git 补丁与采用](../../src/adapters/knowledge.mts) | 当前拒绝没有候选或可准备记录的任务。`createPatch` 按正式记录渲染。重构附属文件差异与采用核对，增加独立组织准备。不能用空数组的成功冒充知识已采用 | 分类迁移、人工修改、留置项、基线竞争，增量与干净重建对齐 |
| R4、R5、P8 兼容与发行 | [既有索引](../../src/adapters/records/build-source.mts)、[发布装配](../../src/adapters/publication/formal-catalog.mts)、[迁移](../../src/adapters/workspace/migration.mts) | 旧路径对树外 Markdown、元数据和容量的处理不同。补受管页隔离、受众副本、旧 W 接续、工作区能力协商与迁移 | [发布](../../tests/publication.test.mjs)、[定向读](../../tests/indexed-access.test.mjs)、[正式发行](../../tests/release.test.mjs)。混版、撤权及无 W 的独立读取 |

## 哪些能力不能算现成

1. [SourceCoverageHost](../../src/ports/source-coverage.mts) 已能接收独立来源陈述，`interpret` 为可选项。比较给定的结构化语义可以很精确。普通空库没有这个输入时，先从来源提出有限的反证问题，不能把系统自己写的候选复制回去当独立依据。
2. [试读](../../src/ports/try-read.mts)记录题目、返回、引用和回答。资格通过不能证明引用能推出自然语言答案。作者、受管解释、独立评价和实际使用各自留证。
3. [技术约定安装](../next/convention-installation.md)与[协作](../next/technical-conventions.md)已有入口，实际企业私有框架和正式安装依赖各自的有权材料。通用程序只补从真实未解问题到既有提议与复验的连接，不新增通用脚本执行器。
4. [专业消费](../next/consume-port.md)已有实际使用和交接协议。套件若没有交回实物，只能说明查询和返回，不能声称约束已采用。

## 代码变动原则

先补既有选择、编译、复验和存储接口之间的缺口。仅当新逻辑有独立输入输出时，在原目录提取纯函数。候选生成放 `knowledge/reconstruction`，授权与工作区编排放 `app/production`，可逆页面投影放 `knowledge/projection`，具体 I/O 留 `adapters`。保留既有兼容导出、公共协议和原始反例。测试新行为时按[实施方案](plan.md)沿真实调用验证，不能只测新函数。
