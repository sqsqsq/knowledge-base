# 编写后怎样续做

[编写与短表单](authoring.md#编写请求与回执样例) · [受限准备](authoring.md#受限准备)

需要比较一批同类操作时，可用 `kb.cmd write <任务> --draft --json` 打开草稿，按需指定 `--item` 和 `--event`。核对 `observations` 和 `options` 的完整成员、差异及待核范围。把选项的 `ref` 和所示 `at` 带回短表单，通过 `select` 处理。只打算采用部分成员时，用 `where` 写出能核对的业务筛选条件。直接编写仍可从当前 `review` 开始。

用 `review --summary --json` 取得当前 `writeRevision`。在短表单的 `at` 填此值，在 `request` 填本次操作的唯一请求号。给必须一起成立的意图填写相同 `group`。例如拆掉旧关系与接上替代关系需要一起复核。另一工作项的独立补记可单独分组。

在已登记的工作区先做一次可撤回的演练。把下面的 `$revision` 和 `$task` 替换成实际评审版及任务号。在任务有多个可选工作项时，给意图加 `item` 指定工作项。改为 `mode: apply` 时可使用同一请求号，预演不会占用它。

```powershell
@"
request: check-follow-up
at: $revision
mode: preview
## note note
text: 现场交接时间仍需核对。
"@ | .\kb.cmd write $task --request-file - --json
```

预演显示当前三道检查与拟出现的变化。保存以后程序从任务库重新读取候选，`delta` 比较操作前后的合并记录，`checks` 给出当前组合的复算。有据摘记可存于工作项，缺少正式身份的对象可保留局部指向。两者都可能没有正式知识补丁。用原 `review` 查当前内容，用 `read --result <工作项> --revision <修订号>` 查原版。[历史修订与当前证据分页](exploration.md#普通读和评审)

- 若调用超时，使用同一 `request`、`at` 和业务内容再发一遍。也可用 `kb.cmd write <任务> --recover <request> --json` 续读。`replay` 表示找到了已保存回执，`items` 给出当时结果，`revision` 给出本次读回的当前版。恢复会重新核对现行访问。已失去访问时请找原授权方。
- 若回执报 `stale_input`，先看变化的工作项与当前证据。补读原文也可能改变输入，即使该项修订号相同。同组 `blocked` 的意图没有写入，独立组的 `saved` 已生效。复核原适用范围后，用当前 `writeRevision` 和新请求号重新提交仍需要的变更。
- `prepare` 再核实际拟交付的组合。用 `review --section /preparation` 查看拟纳入的记录、留置范围和能定位的依赖。依赖未核时，同一作用点的条件及后果一起留置。若保留的正式条款还引用原组合中的成员，先保留该成员直到可以同时订正引用方。准备得到 W 内的补丁和回执，合入前再次核对权限、前版及拟纳入内容，后续仍用已有评审、合入与受众读回流程。

任务、回执及候选使用同一 W 的任务库。跨目录续做走原工作区迁移，停用旧写端后从目标工作区重读。提交的一组变更与回执一起保存，回执读取发生中断时可从新进程继续。
