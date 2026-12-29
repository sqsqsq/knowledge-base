# v3.12 企业领域模型与知识演进

**随 0.13.0 实现，后续见 [v3.13](../v313/README.md)。** 先看[实际行为与限制](runtime.md)和[验收与实收](acceptance.md)。前版基线为 [v3.11 / 0.12.0](../v311/README.md)。

## 要让使用者做成什么

一家企业没有现成的领域模型，只有分散的代码和老文档。普通作者先从原件写出有据的业务定义，再登记它在某处叫什么、属于哪一种、归在哪一组。读者用自己部门的叫法就能找到它，看到判断的理由和适用范围。后来的资料证明原来认错了，就更正或撤回那一条，其他内容不动。手里还拿着旧单据或旧引用的人，能查到今天该去哪里，条件不够时先被问清楚。

**一件事叫什么、属于哪一类，只帮助找到它。能不能据此批准、收费或放宽规则，仍看它自己的条款。**

## 主要决定

| 问题 | 决定 | 理由 |
|---|---|---|
| 从哪里开始 | 空库即可开始，不要求先给分类表 | 作者从原件写对象和定义，程序核原位、身份和冲突 |
| 判断保存在哪里 | 同一个正式仓的 `kb-domain/`，一条判断一个文件 | 分类会被单独更正和撤回，也可能只对部分读者可见。写进对象记录会连带改写和遮挡业务内容 |
| 有哪几种 | 称呼、外部登记对应、分组、上下位、旧引用去向 | 五种的用途和推导规则不同。只有上下位可以沿同一范围、同一角度、同一时刻逐级推导 |
| 两端怎样固定 | 每条判断记住对象定义和依据当时的核对值，只核文字和条件，不核出处的多少 | 定义改了，原判断停止生效并等待复核，不会悄悄套到新含义上。多一份佐证不影响它 |
| 谁批准 | 沿用正式仓原有的评审。声明带审批引用和被批准内容的核对值 | 内容在批准后被改动时批准失效。提议不能给自己授权 |
| 规则会不会扩大 | 不会。回执列出受影响的成员和谈到该类的规则，由人决定 | 分类正确不等于规则适用于每个成员 |
| 旧引用怎样处理 | 不自动跳转。按用途给出备选，条件未知时不替读者选 | 一张旧单据可能对应两件事 |
| 怎样读 | 随封存索引附一份可裁剪的只读数据，新增 `domainV: 1` | 原读口含义不变。看不到的判断整条略去，对象本身照常可读 |

## 改动位置

| 工作包 | 内容 | 代码 | 主要检查 |
|---|---|---|---|
| D1 声明与正式差异 | 声明格式、核对、编写、评审、同组提交、合入后读回 | [statement.mts](../../src/knowledge/domain/statement.mts) · [check.mts](../../src/knowledge/domain/check.mts) · [domain-proposals.mts](../../src/app/production/domain-proposals.mts) · [domain.mts](../../src/adapters/domain.mts) | [v312-domain-write](../../tests/v312-domain-write.test.mjs) |
| D2 独立只读 | 随索引封存、按受众裁剪、五种查询 | [view.mts](../../src/knowledge/domain/view.mts) · [access/domain.mts](../../src/access/domain.mts) · [build.mts](../../src/adapters/index/build/build.mts) · [indexed.mts](../../src/adapters/providers/indexed.mts) | [v312-domain-read](../../tests/v312-domain-read.test.mjs) |
| D3 从原件反查 | 原件明说而未登记的称呼与分类，可能推翻已有判断的说法 | [use-check-domain.mts](../../src/api/use-check-domain.mts) · [source-keys.mts](../../src/knowledge/reconstruction/source-keys.mts) | [v312-domain-leads](../../tests/v312-domain-leads.test.mjs) |
| D4 层级与影响 | 多父、时间切片、成环、影响范围 | [hierarchy.mts](../../src/knowledge/domain/hierarchy.mts) · [impact.mts](../../src/knowledge/domain/impact.mts) | [v312-domain](../../tests/v312-domain.test.mjs) |
| D5 身份演进 | 旧引用到新成员的去向 | `domain-proposals.mts` 与 `access/domain.mts` 的 `evolution`、`successors` | [v312-domain-evolution](../../tests/v312-domain-evolution.test.mjs) |
| D6 实际使用 | 专业准备从领域查询开始、人读页面、受管发布的读回 | [domain-starts.mts](../../src/app/consumption/domain-starts.mts) · [reading-page.mts](../../src/knowledge/projection/reading-page.mts) · [projection-readback.mts](../../src/publication/projection-readback.mts) | `v312-domain-read` · `v312-domain-write` · [source-coverage](../../tests/source-coverage.test.mjs) |

依赖方向沿用[模块原则](../next/modules.md)。`src/knowledge/domain/` 只做纯计算，不读磁盘，也不调用模型。

## 与原设计不同的地方

| 原设想 | 实际做法 | 原因 |
|---|---|---|
| 专业准备收下客户端带来的查询回执 | 只收查询条件，由读端在同一快照重新执行 | 回执还要另核真伪和时效，重查一次就够 |
| 发布流程增加专门的领域差异组 | 用原有的 `coverageVersions` 使新判断成为新快照，读回时整份核对 | 原机制已经能表示“内容没变但附带说明变了” |
| 按现有政策自动批准一部分判断 | 不做，全部随补丁进入原评审 | 没有真实的授权规则可供核对。先降低单条判断的复核成本 |
| 评审里一键采纳系统建议 | 不做，提示只给原位和两端名称 | 成立与否要看原件，照抄建议会把线索变成结论 |
| 查询须先知道业务范围和分类角度 | 可以省略，每条结果注明自己的范围和角度 | 只拿到读包的人无从知道有哪些名称 |
| 阅读目录按类别自动生成栏目 | 只在对象页列出已批准的判断 | 栏目由负责人决定，自动增减会改变已有路径 |
| 多个正式仓合成的索引携带判断 | 暂不携带，构建回执注明 | 跨仓判断需要一处统一核对，目前没有实际需求 |
