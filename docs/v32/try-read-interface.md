# 候选试读怎样接入

[设计与验收](try-read.md) · [工作区操作](../../skills/workspace/try-read.md)

工作区的 `capabilities.commands` 和 `doctor` 列出 `try-read`。作者可以从已登记的空 K 开始，通过旧 `submit` 或编写入口形成候选。试读先核任务、处理版、获准来源、当前约定和固定 K，再复用评审合并、记录投影和正常消费准备。试读的 `mode` 为 `candidate`。

## 请求与结果

| 动作 | 请求字段 | 结果 |
|---|---|---|
| `ask` | `requestId`、一至十六个 `questions`。可用 `revision` 要求同版重读 | 每题返回 `status`、`materials`、`findings`、`gaps` 及调查提示 `next`。整批 `ok` 表示请求已处理，以各题状态为准 |
| `read` | `requestId`、`questionId`、`revision`、`query` | `items`、`coverage`、`gaps`，后续还有材料时返回 `nextCursor` |
| `answer` | `requestId`、`questionId`、`revision`、`answer`、`refs`、`unresolved`，可加 `conditions` | 保存首答后返回 `receipt`。本题实际出现的精确引用记为 `returned_for_question`。无引用时为 `none`。当前入口的实际送达为 `unobserved` |

一题含 `id`、`question`、`role`、`purpose`、可选的 `inputs`。说明与影响分别用 `explain`、`impact`。题号由发起方给定。同一候选下可换题号发新题，同一题号及修订沿用原题面。答案引用使用实际结果中的 `ref`，保留开头的试读修订。返回过引用只证明本题取得该位置，语义支持仍要与原件核对。

`ask` 的 `materials` 是正常消费返回的投影材料。要精读或引用某条规则，取 `findings` 中该规则的 `rule.ref`，或取材料中已返回的条款精确引用。需要继续定位时，可用 `read` 查询，取得条款结果的 `member.ref` 后再留答。首问取材遇到尚未登记作用阶段的可读条款时，题级 `gaps` 会说明这个限制。

`query` 支持 [ReadV2](../../src/ports/reading.mts) 的 `open`、`resolve`、`search`、`neighbors`、`rulesFor`、`fetch`。外层请求已负责 `requestId`、目标和版本，不在 `query` 重复传入。候选可以在缺作用阶段时直接读取条款。精确 `rulesFor` 用实际登记的对象、动作和阶段。读失败、候选待裁决、阶段缺失、权限范围及未命中分别看状态和缺口。无代码材料可以走同一入口。

可重新打开 W 获得同版试读的续页。页过大时减小 `pageSize` 或每次精读的引用数。源或 K 前版变化要按现状重新核对，撤权后的旧页与旧回执可能返回 `denied`、`stale_input` 或 `version_mismatch`。当前身份及可见范围未变时，精确重发首答可得到原回执。新答案用新候选修订，原首答保留。

## 宿主怎样隔离

`assembleManagedWorkspace(root, ports, installation, host)` 的 `host.tryRead.reader` 根据当前任务授权资料和宿主的会话标识提供当前读者权限。下例中的 `authorizeReader` 由宿主实现。它每次从当前会话与授权系统取得 `actor`、稳定的授权范围 `scope` 和 `disclose(entry)`。披露检查既能用正式记录及成员标识，也能用已有 W 依据对应的来源和位置。

```js
const managed = assembleManagedWorkspace(workspaceRoot, ports, installation, {
  ...workspaceHost,
  tryRead: {
    reader: (pin, session) => authorizeReader(pin, session),
    observer: (pin, session) => authorizeObserver(pin, session),
  },
});
const questions = [{ id: 'q1', question: '设备领用的交付怎样记录？', role: '交付人员', purpose: 'explain' }];
const reader = managed.bindTryRead({ task, session: readerSession, questions });
const first = await reader.run({ op: 'ask', requestId: 'start', questions });
```

读者只获得绑定后的 `reader.run` 与它应见的题面。它没有生产命令、宿主授权回调、工作区路径或原文读取能力。界面上标 `host_bound` 表示使用了读者授权的绑定。能否记录为独立首答，还取决于宿主确实隔离了实际工具、历史和共享记忆。

另一会话通过 `managed.bindTrialObserver({ task, session, questions }, originals)` 获得固定位置下的 `read(questionId, location)`、`retain(questionId, {requestId, observation, refs})`。位置为 `{source, path, lines?}`，由发起方提供获准范围，现行授权再逐次收窄。观察方只获得原件和原件回执。独立取读不登记作者观察，也不改候选修订。原位读取与首答记录各自在 W 的任务库留存。比较后由原有生产流程决定补查或订正。

供评审者使用的 `managed.compareTrial({ reader, observer, originals, questionId, revision })` 复核当前授权与输入，按两次宿主绑定和相同题面取双方首次记录。两份记录齐备时返回 `answer` 和 `original`，否则为 `pending`。宿主只把这个入口交给有权协调比较的一方。订正前把该轮对照保存到原任务评审记录。订正后的比较用实际新修订，旧首答仍留在原 W 任务记录。

直接在工作区启动或经 `managed.run` 自查时，标记为 `author_check`。`review` 的 `trial` 提示作者可读、受限或暂不可用，能确定组合时给当前作者自查修订及同内容是否已有首答。受管读者按自身范围使用 `ask` 返回的修订。
