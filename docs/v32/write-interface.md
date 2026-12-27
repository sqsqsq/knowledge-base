# 工作区编写入口

[业务契约与完整空库表单](authoring.md#编写请求与回执样例) · [安装后的操作指引](../../skills/workspace/authoring.md)

| 入口 | 用法 |
|---|---|
| 工作区启动器 | `kb.cmd write <任务> --request-file - --json` 从标准输入接受 UTF-8 短表单。`review <任务> --summary --json` 带 `writeRevision` 和可操作的 `writeReferences` |
| 同进程工作区 | `assemble(root, ports)(['write', task, '--request-file', '-'], request)` 接受同一短表单或 `WriteRequest`。调用与命令行进入同一编译和存储 |
| 可选草稿 | `kb.cmd write <任务> --draft --json`。`--item`、`--event`、`--target` 可依当前范围选取原件或选项。首次无规则时也返回固定原位观察 |
| 恢复 | `kb.cmd write <任务> --recover <请求号> --json`。按原请求号和内容重试时复用已保存回执。相同号换内容时要求使用新请求号 |
| 短回执与明细 | 应用、预演及恢复可用 `--summary`。`--section`、`--cursor`、`--page-size` 和明细版 `--at` 用于只读恢复或同版预演。字段与错误见[短回执契约](authoring.md#短回执与同版明细) |

受管组合的 `write(task, request, options?)` 和 `recoverWrite(task, requestId, options?)` 可传 `summary`、`section`、`cursor`、`pageSize` 和明细版 `at`。通过 `run` 调用时使用表中的命令参数。

`WriteRequest` 使用 `{request, at, mode, intents}`。`intents` 每项有 `id`、`op`，可带 `item`、`group` 和操作业务字段。批量字段 `basis`、`axis`、`when`、`effect`、`premise`、`stageBasis` 和 `where` 在进程内是字符串数组，在短表单逐行重写字段。`stageBasis` 的表单名为 `stage-basis`。业务操作清单和输入样例见[编写契约](authoring.md#编写请求与回执样例)。

条件只接受 `=` 和 `!=`，清点列值和效果赋值使用 `=`。`<`、`<=`、`>`、`>=` 等其他比较符返回 `unsupported`。需要保留阈值规定时用 `note` 记录原话，或从独立原位核实离散取值后提交枚举。传结构化 `WriteRequest` 时，`axis` 与 `when` 仍用字符串数组，例如 `when: ['复核值 = json:true']`。`json:` 是条件表达式中的单值类型写法，仍按 `basis` 和清点核验。[条件类型与诊断](authoring.md#保留条件的原始类型)

### 原位与订正

- `rule` 可以附 `text` 保存当前分支的说明。旧分支保留原说明和引用。`inventory` 的出口可用 `state` 给该出口的原状态，分别绑定实际条件和后果。状态清点的 `event` 可限定只据以判断某一动作。
- 同组可 `withdraw` 精确清点行，再用 `inventory` 重登该原位。需要订正规则时一并指向实际出口。`replace`、`withdraw` 使用当前可操作短号。正式 K 的观察性条款可绑定前版和当前原位订正，获批条款交原决定入口。若原错句同时出现在 W 和当前 K，表单要明确处理两个实际维护位置。原记录历史仍按旧版读回。
- 修订缺少决定性证据时回执说明待查处。读到普通调用的出口可以保留已核的返回等事实，未核的调用后果继续进入覆盖检查。直接观察事实、规则可算范围和正式用途批准分别保存。
- 有状态的出口需要在同一原位辨认初态和后果。普通原文可以用明确的前后表述。结构化运行材料分别保存输入、初态、返回和结果，同一值出现在不同字段时沿各自角色核对。

### 局部对象补充登记

`object` 缺当前适用的身份策略时仍可保存局部对象。已有策略、原文没有可用章节或编号时，回执引导回读稳定职责，并用 `anchor` 提交逐字原文。`basis` 是含该短语的原位依据。单次实例编号仅作现象依据，具名对象的登记范围仍由工作区策略控制。

已有局部对象可提交 `object`、精确 `target`、`anchor` 和 `basis`。补锚验证当前策略和原对象同一版材料。依据须指向原位或覆盖原位的区段。原名称、类型、适用范围及任务中的维护位置沿用。同组的更名和跨项编写随新登记一并保存，原陈述、关系和规则引用保留。相关端点仍缺身份时回执列其可续引用，可补齐同一 `group` 后预览。受管流程核对实际已有提交的工作项。已有提交的相关范围失权，或同一锚点已有其他登记时先待核。同名本身不给出身份对应。

### 草稿选择

草稿的 `observations` 来自可读工作项。`excerpt: true` 表示首屏只显示原文节选，可凭依据回读。未登记动作、值域或出口时，原始条件和效果显示为待核线索。已经核过独立出口时，`options` 可以从零生成。分母是当前范围内已登记、效果可复核的出口，待核原位另见 `observations` 和 `limits`。

`select` 传 `target` 和选项的 `at`，用 `where` 明确筛选。初态已登记时可写 `where: 原状态 = 值`，各出口沿用自己的原状态。尚无对应规则时另给 `use`，可指定 `name`、`kind` 以及 `stage` 和 `stage-basis`。已有分支保持原说明、前提、依赖和次序，新增出口需分别核其前提。一次请求的独立组选用同一份冻结草稿，写入前逐组重核实际成员。成员被前组撤回时，该成员所在选项需要重新打开。

```text
request: batch-1
at: 当前编写修订
mode: preview
## choose select
target: 当前草稿的选项短号
at: 草稿修订
where: 方式 = 自助柜
use: 使用场景的实际短号
name: 发放记录
```

回执的 `items` 给每项状态、依据及可续位置。`gaps` 与 `checks` 保留未覆盖的格、未核出口及顺序问题。预演和 W 保存的候选通过原 `review` 重建。正式采用需要以实际前版走 `prepare`、合入和受众读回。
