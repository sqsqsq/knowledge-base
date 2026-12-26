# 生产角色的受管扩展

[扩展职责](contracts.md#八类企业扩展) · [生产接手](production-runtime.md) · [独立合成替换件](../../tests/fixtures/production-source.mjs)

## 用现有工作区装配

安装方用工作区制品的 `kit/api/workspace.mjs` 中的 `assemble(root, ports)` 绑定生产扩展。它继续使用该根的任务库、登记、依据与提交检查。返回的调用函数接受原有命令参数和 UTF-8 输入字符串。这里的进程内回调是同步的，授权、对外取数及远端身份由原安装实现提供。

```js
const run = assemble(workspaceRoot, {
  version: 'production-installation/1',
  sourceProvider, facts, mapping, guidance,
});
run(['init', '--config-file', '-', '--apply'], JSON.stringify({
  format: 1,
  sources: [{ id: 'catalog', kind: 'managed' }],
}));
run(['build', '--source', 'catalog', '--goal-file', '-'], '核对领取展品的条件');
```

`managed` 只登记业务来源编号，不携带目录、连接地址或插件路径。由已绑定的来源端口判断该编号是否获准。未装配时返回不可用，失权时拒绝，固定修订不再可核时要求重查。普通材料、候选和工作区登记都不能加载可执行适配。

旧式 `source({ id, kind, commit })` 仍可收窄已经登记的本机 Git 或目录路径。原 `kb.sources.json` 中的 `format: 1`、`sources[].paths` 和判定记录无需改写。旧登记能在同一 W 增加新的 `managed` 编号，原编号、任务和回执保留。当前本机自动迁移只核实本机来源及其授权登记，含受管版本来源的工作区会停在预检。新安装需由原安装方独立绑定授权并核对旧记录。

## 固定来源端口

`sourceProvider.sourceV: 1` 与工作区格式、Git 引用、只读提供方和消费协议各自版本化。实现提供非空 `version`。本机处理输入含装配版本、源码及规则资源、语义映射和指引，也含来源端口版本。事实转换、映射或指引的意义改变时更新安装版本。程序不从可执行函数的名字猜测它的版本。

四种调用的可用回复都带 `status: "ok"` 或 `status: "partial"`。后者带可披露的 `limits`。拒绝、缺少历史、版本不符和暂不可用分别用 `denied`、`missing_history`、`version_mismatch`、`unavailable`。无法实现的能力可用 `unsupported`。失败与部分结果均不能视作已核空集。

| 调用 | 实际约定 |
|---|---|
| `open({ id, revision? })` | 初次返回安装方获准的 `pin: { revision, scope }`，有修订时核对该固定版本及当前授权。两者都是不透明标识，由后续回复回显。当前授权可以明确撤回旧版本。 |
| `list({ id, pin, cursor?, limit })` | 返回 `pin, members, next?`。每个成员有唯一相对 `path`、原位 `locator`、UTF-8 内容的 `sha256` 和 `bytes`。有续页须有本页成员，续页位置随批次工序持久化。缺成员或覆盖不足时保留限制。只有完整末页的空列表才是可核空集。 |
| `read({ id, pin, member })` | 回显该 `pin` 和原位 `member`，返回原始 UTF-8 `text`。原位、内容校验值或实际长度变化时拒绝使用。行段由工作区按原文截取和定位。 |
| `diff({ id, pin, previous, cursor?, limit })` | 回显两边的固定版本，分页返回 `changes`。新增有 `after`，删除有 `before`，变更与改名有两侧成员。工作区与各自已取得的成员核对，不从同名猜历史接续。缺历史或完成不了的对比单列限制。 |

定位符用于原位复读，范围标识不替代审批。重新打开任务或接续批次会核固定版本与当前范围。失权先阻断依据输出。已经发生的可读改名保留两端定位；来源端无法核实的对应，不自动用同名制品补齐。引擎仍用现有清点、独立通读、三道检查及增量重开。

## 事实、映射与额外提示

`facts` 接收获准且已核版本的文档位置、文本及处理版本。私有框架解析器返回带原始位置的 `Program`，并把动态目标或未解析段列进 `gaps`。对于未接管的文件可返回 `undefined` 使用原解析器。位置需能对到原文；无效回复留下缺口。静态引用可以帮调查找到另一端，仍需单独验证现场是否接线。

`mapping` 和 `guidance` 得到的是当前工作项的清点与依据副本。映射产生可审核的候选，指引可以补问题、材料或反例。普通提交检查仍验证证据、归属和规则；回调无权删掉原应核项、改变任务身份、替用户批准或提交。任一回调失败有单独限制，保留另一回调已核结果和原清点。

`api/production-runtime.mts` 装配本机工作区存取、原位读取、默认语法及正式知识适配。`app/production` 使用这些实际操作接口推进任务。下层端口不接受 SQLite 连接、文件系统句柄或随材料传入的回调。准备补丁与受管发布使用从登记取得的真实 K 根及固定引用。发布、回读和切换依旧按[发布契约](publication.md)分别核对。

跨进程接续、空与部分、失权、缺历史、改名、私有框架和旧路径筛选的完整组合见 [实际工作区包用例](../../tests/production-ports.test.mjs)。该用例使用独立合成材料和静态装配。
