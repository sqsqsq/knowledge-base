# 工程目录与依赖

[架构总览](README.md) · [开发仓和发行件](delivery.md) · [实施次序](migration.md)

## 当前源码导航

0.2.0 的两个运行角色从各自的编译根计算闭包。下图列主要源码职责，实际装配跟[公开契约](contracts.md#新版逻辑契约)。[逐文件迁移](#逐文件迁移)保留 v3.0 到 P0–P7 的入口对照。

```text
src/
├─ cli/                          参数解析和各角色启动器
├─ transport/                    单次标准流和退出码装配
├─ api/
│  ├─ workspace.mts               生产与读取的受管装配、旧调用转换
│  ├─ access.mts                  只读装配、版本协商、协议分派
│  ├─ index.mts                   共用正式投影入口
│  ├─ index-build.mts             工作区受管建库门面
│  ├─ conventions.mts、convention-*.mts  有限识别、提议、协作与安装
│  └─ managed-workspace.mts、source-coverage.mts  任务加载、接纳检查与影响
├─ app/
│  ├─ production/                 登记、清点、任务、来源覆盖、准备和迁移
│  └─ consumption/                用途调查、实物核对、交付追踪和接收
├─ investigation/
│  ├─ advance.mts                 共用推进、依赖失效和回执
│  ├─ item.mts                    原生产工作项接缝
│  └─ incremental.mts             原增量接缝
├─ knowledge/
│  ├─ model/                      身份、字段、关系、条款、证据、受管语义
│  ├─ judgment/                   条件、相容性、效力、差异、用途
│  ├─ reconstruction/             从事实形成候选、覆盖、合并
│  ├─ projection/                 规范化内容、阅读单元、关系及反查资料
│  └─ conventions/、convention-collaboration/  识别、范围比较、组合及独立对照
├─ access/                        固定视图、定向取证、批读、完整性及历史
├─ publication/                   投影计划、依赖组、意图、回执、切换、撤回
├─ ports/                         来源、事实、映射、指引、投影、发布、读取、套件
├─ adapters/
│  ├─ sources/、syntax/            来源快照、语言和框架的具体实现
│  ├─ workspace/                  W 文件、短事务、任务与迁移
│  ├─ records/                    K 格式编解码、受管 Git 读取与变更准备
│  ├─ index/                      build 与 read 分入口，分开装配
│  ├─ providers/                  本地、平台、受管服务的只读实现
│  └─ publication/                发布台账、传输和读回的具体实现
└─ shared/                        无业务含义的规范化、错误、核对值工具
rules/                            原题目登记、纯计算、选题和建模判据
```

## 模块责任与允许依赖

表中未列出的跨模块调用应先说明必要性，尤其不要新增从领域逻辑到宿主的反向导入。类型引用也有所有者。基础值工具可由各层使用。

| 模块 | 关键输入与输出 | 可依赖 | 不能承担 |
|---|---|---|---|
| cli、transport | 参数与标准输入 → 请求、响应与退出码 | 公开入口、传入的分派及基础值 | 业务判断、拼接企业适配 |
| api | 公开请求与受管绑定 → 调用相应应用并转旧协议 | 对应角色的 app、ports、具体 adapters | 两个角色共用一个导出所有写能力的入口 |
| app/production | 来源、基线、生产目标 → 清点、候选、审查差异和准备结果 | investigation、knowledge、access、publication、ports | 直接签发业务批准、调用消费套件 |
| app/consumption | 用户目标、改动、实物及原登记 → 应核范围、交付限制与差异 | investigation、knowledge、access、ports 中的读与套件能力 | W、源码解析、构建索引、投递及启用 |
| investigation | 待核判断、证据与回执 → 下一状态和有理由的动作 | knowledge 的纯判断、rules、纯值 | 网络、磁盘、权限授予、宿主调用、持久化 |
| knowledge | 已确认的语义输入 → 规范事实、裁决或可投影单元 | 内部数据定义、规则纯计算 | 从访问层查资料、选择模型、读取全局时间 |
| access | 固定的读取参照与指定目标 → 可核观察、缺口及覆盖 | 领域数据及检查、读取契约 | 专业任务状态、渲染全库、替专业套件批准 |
| publication | 受众、正式差异和台账 → 候选、确认、切换结果 | knowledge、access 的核验、发布相关 ports | 令读取方取得未核候选，代替企业批准 |
| ports | 按角色区分能力和数据的契约 | 相应的纯数据类型 | 具体 SDK、应用编排、任意回调传输 |
| adapters | 固定范围内实际取证或执行 → 观察或回执 | 对应端口、编解码、基础值、受管外部能力 | 擅自改变通用裁决和承诺的范围 |
| rules | 题目、上下文与已经归一的输入 → 可复核局部判断 | 自身的登记与纯计算 | 另建业务数据源、按题号伪造事实 |

`app/production` 与 `app/consumption` 是平级调用方。在工作区执行查询时，公开装配复用消费应用。不要从只读入口导入工作区再用运行参数禁用写入。按角色静态组合并校验交付闭包。

v3.2 的编写沿生产、领域计算与任务存储完成。候选试读装配由 W 的公开门面连接生产组合和受限消费。消费仍只持有读端口。正式发布资格留在正式装配。[编写落点](../v32/authoring.md#批量和增量编译) · [试读模块边界](../v32/try-read.md#投影和读取边界)

## 新版调用链

| 入口 | 实际职责与后继 |
|---|---|
| `cli/kb.mts` → `api/workspace.mts` | `app/production/scan.mts`、`survey.mts` 和 `tasks.mts` 处理固定来源、独立范围、原文级工作项、评审与接续。局部事实校验在 `knowledge/reconstruction/local-observations.mts` |
| `api/convention-workspace.mts`、`api/convention-collaboration.mts`、`api/convention-installation.mts` | 以已核工作项准备本地提议，经原受管端口核正式前版、求实际组合、独立复验并读回启用 R。安装绑定由 `api/managed-workspace.mts` 带进生产任务 |
| `api/source-coverage.mts`、`app/production/coverage*.mts` | 独立核对来源与候选、正式 K。覆盖检查和技术资格随准备键复查，后由原评审方实际合入。授权域内从既有回执做影响回放 |
| `api/workspace.mts` 的发布入口 → `publication/lifecycle.mts` | 受管发布按候选 M 投影并实际读回，内容对账在 `publication/projection-readback.mts`。普通读者只经授权绑定已启用 M |
| `api/access.mts` → `app/consumption` | 在已装配的本机或企业读端取得关系、条款、来源限制及证据。消费的 `handoff-trace.mts` 使用原套件持有的实际文件，复用实物核对。只读根不引入生产接口或 W |

## 逐文件迁移

以下是 v3.0 到 P0–P7 的历史路径和迁移对照，均相对 `src/`。表内并列的文件共享同一处理理由，拆分时按对外行为逐次迁入。保留当前行为的入口不等于保留错误语义。标记“分拆”的文件必须逐步移除旧位置的重复实现。

| 当前文件 | 目标归属与处理 | 对应验收 |
|---|---|---|
| `cli/arguments.mts`、`cli/kb.mts`、`cli/kb.cmd` | CLI 只做传输和命令语法。抽出可复用请求转换，调用 workspace 门面 | 原命令、中文路径、非 Git 根、工作根选择 |
| `cli/kb-access.mts`、`cli/kb-access.cmd` | 保留单份标准输入，调用 access 门面。工作区选项不穿透 | 无 W 独立解压，旧错误码 |
| `app/installation.mts`、`app/ports.mts` | 兼容转接。`api/workspace.mts` 和 `api/production-runtime.mts` 装配工作区操作、语法和固定来源，受管配置读取在 workspace 适配器 | 无权改目标，插件版本与来源范围可核 |
| `app/workspace.mts`、`app/configuration.mts`、`app/inspection.mts` | 生产应用负责登记和命令流转，配置解析保留原入口，实际根目录检查和磁盘访问走 workspace 适配器 | 预览无写入、不同 W 不串用 |
| `app/migration.mts`、`adapters/workspace.mts` | 转接已有迁移和工作区登记实现。实际状态复制和校验由 workspace 适配器执行 | 旧写端停用，迁移可恢复 |
| `app/ask.mts` | 转换自然语言请求。`api/workspace.mts` 绑定获准目标，再调用共用的 `api/access.mts` | W 与只读包对应结果一致 |
| `app/tasks.mts` | 兼容转接。`app/production/tasks.mts` 负责生产编排，`scan-plan.mts` 推进固定成员、清点和连接检查点 | 首次中断可恢复，旧引用不漂移 |
| `app/scan.mts`、`app/review.mts` | 兼容转接。生产应用负责分批清点、证据汇合与审查，候选及独立通读保留各自依据 | 错假设、早退、未配对输入输出可见 |
| `investigation/item.mts`、`investigation/advance.mts` | 生产工作项保留兼容路径。生产与 v2 消费使用共用推进，生产任务历史仍由生产应用持有 | 两应用实际调用同一内核、同原因重开及回执核对 |
| `investigation/incremental.mts` | 来源变化和候选历史由生产侧装入。依赖传播、完整空集和重开判断进入共用内核 | 新成员、改一处、恢复与独立项保留 |
| `knowledge/inventory.mts`、`knowledge/flow.mts`、`knowledge/markdown.mts` | 清点数据定义和路径语义进 reconstruction，语法树转换的具体依赖放适配器 | 同一行为换语言不变，无法解析保持缺口 |
| `knowledge/grid.mts`、`knowledge/checks.mts`、`knowledge/order.mts`、`knowledge/rules.mts` | 三道检查保留在重建。分离两端共用的字段、结果和判定输入类型 | 删除一个分支、增加状态、反转回执 |
| `knowledge/revisions.mts`、`knowledge/merge.mts` | 候选合并归重建，适用域、身份对应和版本替代调用统一判定。脱离调查任务容器 | 同名异域不互染、分支不自动替代 |
| `knowledge/identity.mts`、`knowledge/ownership.mts`、`knowledge/records.mts` | 领域模型持有稳定身份、限定关系、条款与出处。依赖抽取按领域定义产生 | 改名指回原对象、来源身份不碰撞 |
| `knowledge/policy.mts`、`adapters/judgment.mts`、`access/judge.mts` | 分拆为知识裁决与共用规则桥接。受权观察的取得仍在各自应用。不能保留一套仅读单条的消费判定 | 冲突、优先、缺证和用途一致 |
| `knowledge/format.mts` | 兼容入口转接 [YAML 编解码](../../src/adapters/records/read/codec.mts)和[阅读投影](../../src/knowledge/projection/pages.mts)。定向索引从[存储中性的正式投影](../../src/knowledge/projection/formal.mts)取事件 | 旧页往返、作用域不扩张、点读不全扫 |
| `access/consume-contract.mts`、`access/dispatch.mts` | v1 校验转接 `app/consumption/legacy`，v1 协议类型归 `ports/legacy-consumption.mts`。公开装配经同一分派处理 v1 和 v2。v2 消费和任务类型位于消费应用 | 旧三操作、错版与未授权 |
| `access/prepare.mts`、`access/verify.mts`、`access/handoff.mts` | 兼容转接。旧 prepare、verify 和 receive 进入 `app/consumption/legacy`，v2 消费另经统一分派接入同一应用层 | 已知集合、展示回执、落稿用途和副本差异 |
| `access/reader.mts`、`access/connector.mts` | 兼容转接。`access/query-v1.mts` 计算查询，`access/fragments.mts` 核对分段，`transport/stdio.mts` 持有标准流。平台绑定留在 providers，旧读数据归 `ports/legacy-reading.mts` | 乱序、局部缺片、受众限制、拒绝与空集 |
| `access/provider.mts`、`access/pages.mts` | 旧文件及 Git 组装在 providers，纯 v1 投影与发布共用 `knowledge/projection/legacy-reading.mts`。定向读取由只读索引或企业适配查询，检索词共用 `shared/search-terms.mts` | 仅取所需页面，不生成全库路径 |
| `access/directory.mts`、`access/git.mts`、`adapters/git.mts` | 旧只读职责转接到 `adapters/records/read`，生产侧 Git 变更仍经生产适配。正式索引与来源清点复用 `adapters/sources/tree-stream.mts` | 大输出、分支、缺内容、旧修订 |
| `access/values.mts` | 把稳定序列化、摘要和错误移到 shared，保留历史读法 | 已有核对值不因搬迁失配 |
| `adapters/knowledge.mts`、`adapters/material.mts` | 变更准备与正式读取分开，原位取证和固定来源归 sources | 原工程不写入、补丁前版核实 |
| `adapters/syntax.mts`、`adapters/syntax.py` | 语言和框架实施点，输出通用带定位的观察 | 仅生产角色可达，不执行来源项目 |
| `adapters/tasks.mts` | 兼容转接。`adapters/workspace/tasks.mts` 存查工作项修订，`scan-store.mts` 保存分批原始观察和派生连接 | 重交、竞争、页中断、旧写端失效 |
| `publication/contracts.mts`、`publication/plan.mts` | 对外投递数据归角色契约，内部组计划留 publication。投影按受众变更构建 | 同一条款所有成员一致，未变组可复用 |
| `publication/ledger.mts`、`publication/release.mts` | 兼容转接。`publication/lifecycle.mts` 通过正式来源端口推进组计划、读回、切换和撤回；Git、台账和具体读取装配留在 `adapters/publication` | 结果未知、晚到、切换、撤回与回退恢复 |

## 怎样证明拆分完成

### 本次源码的实际闭包

按[工作区编译根](../../tsconfig.json)、[只读编译根](../../tsconfig.access.json)、静态导入、类型引用及动态加载路径核对。

| 核对处 | 当前证据与范围 |
|---|---|
| 入口装配 | 工作区从 `cli/kb.mts` 调用 `api/workspace.mts`，经 `ask` 复用只读装配。索引命令走 `api/index-build.mts`。独立只读编译以 `cli/kb-access.mts`、`api/access.mts` 和两个兼容入口 `access/reader.mts`、`access/consume-contract.mts` 为根。两端的消费 v2 经 `access/dispatch.mts` 到消费应用 |
| 纯裁决与调查 | `knowledge/judgment/decide.mts` 共用于生产裁决、消费和历史比较；`investigation/advance.mts` 共用于生产与 v2 消费。读取、时间、授权、写入和宿主回执由调用者传入。旧消费与生产工作项仍有适配转换 |
| 实际只读适配 | 本机索引由 `adapters/index/read/store.mts` 以只读 SQLite 打开。兼容读取保留 Git 或逐文件快照。企业适配使用同一读取契约与独立选定的投影后端。两包构建回归分别核角色闭包，并在解压包中核旧标准流、纯查询和企业读取 |
| 公开类型 | 随包生成 `.d.mts`。定向读取的公开类型由 `api/access.mts` 聚合，工作区装配暴露 `Ports`，共用投影由 `api/index.mts` 提供。已有局部入口仍由兼容调用复验 |
| 随包资源 | YAML 模块与许可在两包，加载从已安装的 `kit` 解析。题目登记由[构建脚本](../../scripts/build.mjs)去掉 `contrast` 后生成。TypeScript 解析器、Python 助手、宿主模板和写端由工作区包提供。SQLite 索引数据与受管身份由安装方另外绑定 |

### 最终封装与交叉阶段复查

1. [构建检查](../../scripts/build.mjs)按角色拒绝生产文件进入只读包。用[归档回执](../development.md#本轮归档的验收)确认最终 ZIP，配合[读取](../../tests/access.test.mjs)、[索引与双包](../../tests/indexed-access.test.mjs)及[发行](../../tests/release.test.mjs)用例验证装配。本页闭包盘点属于源码核对。
2. 分开核静态导入、实际动态加载、声明文件和运行资源。可见模块名和元数据不能替代真实的拒绝、错版、封装后入口和无写权限条件。旧 v1 本地提供方仍要检查整页投影的规模边界，定向索引读按实际能力复核。
3. 对本次归档按受影响范围复跑迁移、暂停、台账、受众读取和原套件实物。每条路径从实际入口开始，查看最终响应、授权与限制。
