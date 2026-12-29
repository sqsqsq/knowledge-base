# v3.14 实施依赖与交付

[设计入口](README.md) · [企业 P0–P9 和 M1–M4](../enterprise/plan.md) · [验收](acceptance.md)

从可重建的 [0.14.4 基线](../v313/acceptance.md#0.14.4-实收)出发。检查运行版本、当前已有改动、锁、Node 24 和原双包入口。保留同期企业设计与保存点，历史归档继续作原实收凭证。旧指纹证明旧构建输入；对比新检出的差异时分别核源码、构建输入、包内文件和已发行原件，不能按版本号推定字节一致。公开材料、脚本、构建及验收从源码树可独立接手，不用历史发布目录、工作笔记或企业私有资料。

## 开放实际入口的顺序

| 范围 | 可先做 | 开放或交付的依赖 |
|---|---|---|
| P0 公共边界 | 固定正常与反例输入、手工预期、真实调用与错误归属 | [四个 P0 反例](acceptance.md#p0-最小反例)确定后，构建、旧知识判定、试跑和隔离 HTTP 能并行实施 |
| 旧知识和本地链 | 收编旧条款判定；企业 P2/P5 接真实 Git、SQLite 与独立套件 | 先用旧格式交付 M2。实际入口核同一未决、批准、例外、旧引用、同版领域文件和授权。正式采用与相应读回有证据 |
| 运行精确口和 HTTP | P3 传输、读取选择、原始错误映射、限制、替身对照；P6 可先核离线输入和导入预览 | 公共精确口接同版保真与有界读取，核发布实物、绑定和运行细节。P4/P5 图链依赖真实 K、投递和公共读回，候选及正式 UUID 分别复读 |
| 分项记录和作者入口 | W 内可先生成局部对照和选择；同一表达先完成枚举，再把有单位的单字段阈值接通 | 先让读端和合稿按影响范围支持，随后允许新写入、维护及正式投影。不能使用将忽略局部限制的旧写端。读者、正文、计算和实际成果须同版 |
| 持续订正 | 已知前提跟随结果，未知对端定向搜索，来源覆盖用于重开 | 只增文档、只改覆盖集合、撤权和单项改变分别重核。用同题和未受影响邻例复读闭环 |
| M1、M3、M4 与 P9 | P1 真正构建四包，P6 准备冷复建与导入，P7 仅在授权范围联调 | M1 核四个实际入口及同一来源。M3 核独立跨网试装。M4 对 SQLite、图精确与图加语义按获批模式发证。首次也用两次受控快照演练升级及恢复 |

真实图保留、权限和向量证据不足时，先做到已获授权的本地或隔离阶段。工程实施与第一层 RSI 验收各有完成条件。某能力未满足兼容或授权时暂停相应入口，并交代独立可用的能力和未证部分。未经批准不写外部目标、推送或签发。

## 代码落点

以下是现有接线起点和新增模块预期边界。用实际调用和回归确认，避免增设平行判定、投影、来源证明或发布台账。

| 工程变化 | 优先复用 |
|---|---|
| 条款判定与批准 | [policy](../../src/knowledge/policy.mts)、[任务评审](../../src/app/production/tasks.mts)、[条款归一](../../src/knowledge/projection/clauses.mts)、[正式投影](../../src/knowledge/projection/formal.mts)、[消费判定](../../src/app/consumption/assessment.mts)、[decide](../../src/knowledge/judgment/decide.mts) |
| 分项依据、范围与差异 | [语义](../../src/knowledge/model/semantics.mts)、[记录](../../src/knowledge/records.mts)、[写入校验](../../src/app/production/item.mts)、[分支](../../src/knowledge/reconstruction/rules.mts)、[覆盖](../../src/knowledge/reconstruction/grid.mts)、[合稿](../../src/knowledge/reconstruction/merge.mts)、[交付视图](../../src/app/production/delivery-view.mts)、[人读页](../../src/knowledge/projection/reading-page.mts) |
| 普通入口和来源调查 | [编写契约](../../src/ports/authoring.mts)、[编写](../../src/app/production/authoring.mts)、[草稿](../../src/app/production/authoring-draft.mts)、[观察](../../src/app/production/authoring-observations.mts)、[清点](../../src/knowledge/reconstruction/inventory.mts)、[来源选择](../../src/api/use-check-sources.mts)、[已有分块](../../src/adapters/workspace/scan-store.mts)、[覆盖影响](../../src/app/production/coverage-impact.mts) |
| 读取、发布与版本绑定 | [选择](../../src/shared/projection-query.mts)、[企业索引](../../src/access/enterprise-index.mts)、[企业提供方](../../src/adapters/providers/enterprise.mts)、[发布核验](../../src/publication/projection-readback.mts)、[投影绑定](../../src/adapters/publication/enterprise-projection.mts) |
| 企业接线和交付 | [企业模块划分](../enterprise/README.md#4　仓内结构与改动归属)、[构建与归档](../enterprise/release.md)、[接收手册](../enterprise/receive.md)。企业侧处理装配、传输、授权与版本实收；核心共同判定保持在当前仓公共模块。 |

## 完成标准

按[开发说明](../development.md#今天可以执行)选择实际已有的检查。本版新增功能以真实目标测试覆盖，生产与接口变更运行类型检查，首次跨面交付与发行运行完整回归、四包和独立启动。普通文档只核链接、相关差异和基线。以实际候选记录命令、输入、实见版本、首个差异、失败修正和未证范围。软件工程、知识保真、自然纠错、真实部署分别得出结论。单项填写通过、不适用、待外部验证或失败。
