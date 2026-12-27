# 受管组合 R 的安装接入

[技术约定](technical-conventions.md#多工作区并发与试投) · [验收反例](v31-acceptance.md#每个工作包的最小反例)

0.2.0 工作区包的 `kit/api/convention-installation.mjs` 及其声明提供 `assembleConventionInstallation(installation, collaboration, evaluator)`。企业安装宿主按已认证的目标和安装范围装配三个端口。原部署记录继续维护批准、实际加载、历史资格、限用和停用。[安装端口声明](../../src/ports/convention-installation.mts)给出读取与提交的事务边界。

## 试投和切换

安装方按现有发布机制暂存制品，固定实际装配、处理版本、正式约定引用与可用范围。调用 `trial(operationId)` 前，由宿主登记可读取的操作批准、预期安装前版和当前授权。试验复用独立评价器，以实际装配中可用的原组合同拟投组合对照预选材料。回执固定到该操作、制品、评审、试点、前版、判据与材料。评价细节留在评价域。

安装端口声明 `installationV: 1`。宿主批准区分 `activate`、`recover`、`limit`、`disable`。`trial(operationId)` 用于需切换装配的启用和恢复。`apply(operationId)` 读取宿主批准，复算待投组合，核对现行正式资格和精确旁路回执。 `conventionRelease(scope, artifact)` 复算 R，身份纳入目标、范围、制品、正式引用和组合内容。处理版本与任务的 R 分开保存。

| 返回 | 依据 |
| --- | --- |
| `needs_trial` | 当前前版、制品和评价范围还缺可用旁路回执 |
| `ineligible` | 制品、资格、依赖或旁路结果未满足切换条件 |
| `confirmed` | 操作有持久回执，当前安装也已读回预期状态 |
| `unconfirmed` | 操作已有回执，但实际加载或限制仍待核对 |
| `historical` | 回执属于先前安装修订，当前使用资格另行读取 |

原安装事务按批准标识去重，提交前核对当前批准、预期前版、确切制品、正式资格和独立回执。限制变更也推进安装修订。超时后用原标识查询，历史回执只提供历史事实。实际加载以读取端口的独立观察为准。无权读操作时以 `out_of_scope` 处理，预期前版改变或批准失效须重查 `stale_input`，回执与实际组合不一致时核不可用或未确认状态。

恢复批准可指定已安装过的备选 R。重新核对备选 R 的技术和授权资格，并对照现行可用组合。现用加载无法核实时，旁路以原文调查为基线。备选 R 无合法资格或独立对照未通过时，恢复操作停用该范围。适用的恢复成功后读回备选 R，并停用故障 R。按规则或指引修订限用时，限制同时适用于获准读取的历史 R 和后续试投。K 和 M 分别沿用正式评审和读回流程。

停用后重新启用时，由宿主暂存仍获准的制品，以当前空安装前版发出新的 `activate` 批准，再做旁路试验和实际读回。若运行时升级导致原 R 不兼容，先停用受影响的范围，再按新装配和处理版本试投。

## W 的选择和复查

- 新任务调用 `select()`，将返回的 `pin` 作为该任务的 R 保存。 `binding` 供 C 的 `recognizeConventions` 使用。宿主将授权证据和固定来源观察附在任务的 frame，指引保留其适用条件。
- 恢复、重连及正式采用前，以持久任务记录调用 `recheck(pin)`。普通升级后原 R 仍有资格时，沿用原版。宿主在每次读取核对已实际装载的历史资格和当前权限。限制后的绑定只含可用输出组，任务可按原使用记录定位需重查的部分。
- `raw` 表示本轮继续使用原文及独立有据的局部证据。再次获得当前权限和实际 R 后，按任务的原 R 重查相关依赖。

[受管试点](../../tests/fixtures/convention-installation.mjs)以合成来源、独立判据和测试用 SQLite 装配端口。[安装集成测试](../../tests/convention-installation.test.mjs)核对工作区及只读包边界、识别、反例、失联、迟到、失权及读回。企业认证与实际部署在有权安装中复验。

### 正式 W 的受管调用

工作区包的 `kit/api/managed-workspace.mjs` 提供 `assembleManagedWorkspace(root, ports, installation, host)`。其中 `installation` 取上节的受管安装接口，`host` 遵循 [ConventionWorkspaceHost](../../src/ports/convention-workspace.mts)。宿主可将获准的规则绑定到当前 frame 的源码证据。规则、指引和安装资格始终由实际 R 的当前读回约束。

- `run(args, input)` 沿用现有命令参数。任务创建将准确 R 写入原任务事务。离线或处理版本不匹配时，新任务固定为原文调查。旧任务的普通恢复按原 R 复查，`conventionRecheck` 列出已引用而待重查的输出。应用自身的处理指纹变化仍走现有的重查流程。
- `conventions.catalog(selection)` 列出固定来源中的观察。 `investigate(selection, expected)` 以 `selection={task,item?,site?}` 和目录的 `pin.input` 调用，保存 C 的实际使用回执，返回作用点、规则修订、适用条件、已核结果和必要追问。 `guidance(selection, expected)` 提供当前权限和已核条件下适用的指引。首轮无提示材料继续通过 `resume --independent` 与 `read --independent` 取得。
- 采用受管输出的候选用 `conventionUses` 记录 `{ receipt, output }`，其中 `output` 是 C 的输出身份。业务候选仍引用其原文证据。这些使用引用随工作项修订保存，增量合并保留前驱引用。 `verifyUse(selection, dependency)` 可由 F 读取并复算单个输出，即使同一回执的其他输出已限用。 `prepare` 为补丁归集可核的使用引用，原评审方在接纳前调用 `beforeMerge(task, key)` 复核准确补丁、当前资格和 K 前版，再由原流程处理正式合入。独立原文候选继续走既有同步入口。`run` 异步；普通 `assemble` 适用于原文路径，依赖 `conventionUses` 的接纳须用受管入口。`beforeMerge` 传 `prepare` 返回的任务号和 `key`。它复查后返回原准备记录。装配来源覆盖时同时核其指纹和当前资格，并返回已检查的用法。正式合入仍由原有权调用者执行并核对当前 K。准备键、影响回放及受众读回见[来源覆盖接线](source-coverage.md#从评审准备到受众读回)。

从原文重核后，在同一工作项的 `withdraw` 中提交 `{ kind: "convention", receipt, output, reason, evidence }`。 `receipt` 和 `output` 指向前一修订中的一条使用引用，`reason` 说明替代依据，`evidence` 填本项实际读取、已登记的原文依据。空的 `conventionUses` 表示本次没有新增引用。同一回执的其他输出及已有的独立原文事实在原任务中保留。

每次 `prepare` 固定本次工作项输入和修订，包括纯原文候选。候选更新后重新 `prepare`，即使生成的补丁字节相同也会获得新的准备标识。已有补丁缺少这项修订绑定时，先重新准备再调用 `beforeMerge`。

[正式 W 对照](../../tests/managed-workspace.test.mjs)从解包后的入口核对任务创建、升级、跨进程复查、撤权、停用和候选准备。
