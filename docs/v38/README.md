# v3.8 在动笔前复核旧知识

**设计 v3.8，软件 0.9.0 正式双包已验证并交指定独立测评。** [归档验收](acceptance.md#0.9.0-正式归档已验证)记录两包和定向复核。[普通维护实测](acceptance.md#普通维护的程序实测)和[候选规模及正式包复验](acceptance.md#候选规模实测与最终包复验)分别记录实际范围。真实作者评价和企业现场另验。[运行契约](runtime.md) · [0.8.0 复验基线](../v37/acceptance.md#0.8.0-正式归档已验证)

## 从实际读到的知识开始

维护者从正式读口取得一句已有说明，当前材料可能支持它、限制它，也可能只是换了版本。普通工作区要让作者在动笔前核实三件事。眼前动作还有哪个前提会改变解释。旧说明实际引用的依据在本次可见来源里有没有同版对应。正式读口给出的对象或条款能否在当前评审中唯一定位为可维护成员。

首轮从空 K 开始时，仍从本次原件找能改变后果的条件。有可读旧知识时，用本次实际取得的条款和依据查能证明的变化。有明确前驱时，可按当前许可复读对应的已知原位。作者可继续调查、维持旧说法、限缩适用范围或提交有据的订正。正式成员、当前写入资格和本次有效证据各沿原流程核实。

## 工作包与代码落点

| 行为 | 现有接续位置 | 能推翻错误实现的对照 |
|---|---|---|
| 从当前动作找到尚待解释的前提 | [来源关系](../../src/knowledge/reconstruction/source-relations.mts)、[取值表达式](../../src/knowledge/reconstruction/source-relation-terms.mts)、[来源选择](../../src/knowledge/reconstruction/source-discovery.mts)及[局部反馈](../../src/app/production/exploration-feedback.mts) | 同一个值决定拒绝又进入嵌套位置实参时，可查实际选择。仅并排调用、后赋值、同名不同绑定等不能组成依赖。 |
| 写前核当前实际读到的旧条款及其依据 | [正式依据对照](../../src/api/use-check-formal-sources.mts)、[复核视图](../../src/api/use-check-frame.mts)与[作者复核](../../src/api/use-check-workspace.mts) | 区分缺精确原位、已证的内容版缺对应和版本层级未知。同形的版号及已知整体修订均可用来反驳误判。 |
| 在明确前驱范围内复读获准原位 | [工作项历史](../../src/adapters/workspace/tasks.mts)、[清点分块](../../src/adapters/workspace/scan-store.mts)、[既有来源批次](../../src/app/production/use-check-sources.mts) | 同版原位且实读一致才说明取得旧依据。换版、撤权、位置未知或只见更宽片段时保留限制。 |
| 大目录按默认堆完成前驱构建并保存增量对照 | [任务推进](../../src/app/production/tasks.mts)、[清点分块](../../src/adapters/workspace/scan-store.mts)及[原增量对照](../../src/app/production/incremental.mts) | 大目录可在关联时内存耗尽，也可在算完后因单个输出容器过大而保存失败。既有对照分段存取后须能跨进程读取和恢复。[规模反例](acceptance.md#默认堆下的前驱续建对照) |
| 从正式读口引用找到当前维护目标 | [正式身份](../../src/knowledge/projection/formal-identity.mts)、[编写引用](../../src/app/production/authoring-references.mts)、[编写目标选择](../../src/app/production/authoring.mts)及[提交保护](../../src/app/production/write-service.mts) | 用当前精确正式引用预演一项维护。过期版、错误类型、同名歧义及旧正式依据都不得替代当前资格。 |

先在 0.8.0 实际入口留下[最小失败对照](acceptance.md#先复现四个会改变维护结果的情况)，再用相同输入和权限核改动。复用现有命令、任务记录、正式身份、读口和已有预算。两包各沿原角色运行，业务判断与采纳仍看实际内容和授权。
