# 从原题到程序结果

这个目录保存独立的合成输入与测试调用方。运行目录中的 [问题登记](../../rules/catalog.json) 按原编号维护。普通应用不持有试题和预期结果。设计说明见[判定体系](../../docs/semantics/judgment.md)及[接口](../../docs/contracts/judgment-contract.md)。

## 开发仓中的离线复算

在仓库根使用 Node.js 24，无需网络或模型。

```powershell
node scripts/check-judgment.mjs
node scripts/check-routing.mjs
node scripts/check-workflows.mjs
node scripts/build-rulebook.mjs
```

- [逐题检查](../../scripts/check-judgment.mjs)核对全量题号、登记字段、[两组输入](cases.mjs)和每个操作的预期结果。每题再注入未检查、拒绝、过期或失败，确保不会产生同样的成功判定。
- [任务分流](../../scripts/check-routing.mjs)检查目标和事件能否选到相关问题、未取证项能否保留、模型能否越权、同范围补查和人工事项能否去重。
- [跨行业检查](../../scripts/check-workflows.mjs)对照原清单的 12 个任务。绑定例调用现有读取示例，恢复一个被遗漏的未决项。新进程只收到交接结果，重新核实已发布的合成依据。
- [生成手册](../../scripts/build-rulebook.mjs)将正式问题、规则、正反输入和实际计算结果组合为 dist 下的离线文件。它是供实施和验收人员核对的阅读视图，不作为模型盲测输入。

## 从两个交付包复用

工作区和只读包都携带 kit/rules。已安装的专业套件可以在自己的调用程序中导入 `kit/rules/plan.mjs`，使用同一组判断。观察由专业套件与已批准适配器提供，必须先按实际权限筛选。只读判断模块不会调用平台、初始化生产工作区或替人发起审批。工作区另附下面的 CLI 演练。

```powershell
.\kb.cmd judge
.\kb.cmd judge CQ-D1
.\kb.cmd judge plan applicability changed_scope transfer
.\kb.cmd judge structure
.\kb.cmd judge demo
```

- judge 查看可用任务和事件。指定题号可查该题的输入、计算、模型职责、缺口和人工条件。
- plan 查看同一问题被多项需求触发时为什么只处理一次。未提供证据时，计划不能充当已执行记录。
- structure 使用工作区的 model 示例映射到结构形态，再用两个具有相反答案的条件验证已有表达。
- [demo](demo.mjs)利用当前只读示例中的条件页与 E3，按已知的合成关系映射复核 D1、D2、T3、T4。只按 current 理解当前范围，hypotheticalOnly 中的两个对照不能当作已排除或已确定的结论。真实平台只给出一串路径时，不应自行推断边的含义。

演练把受控阅读页中两列表格的条件和结果按原顺序提供给 Agent。对每个已取得的条件行生成与当前版本一起使用的局部引用。交接清单保留引用，接手进程按原权限和版次回读原文。它能检查此次已读和已登记的条款，不证明某个未见条款不存在。真实平台若只有片段，必须按获准的发布投影核实覆盖范围。

## 能证明到哪里

[输入辅助函数](input.mjs)只为合成观察提供本地引用。大多数对照直接给出已归一的记录。没有实现任意代码、原始文档或自然语言自动转成所有字段。单题结果与程序化回归、模型解释、真实会话、企业审批和线上正确性分别验收。
