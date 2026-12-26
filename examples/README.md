# 可移植的合成参照

这些材料独立编写，不依赖企业环境。被测 Agent 只应收到问题和选定的 inputs 目录，不给它本说明、检查脚本、验收文档或其他会话的答案。做盲测时将输入复制到隔离位置，确保其无法读取评审材料。仓内直接读全仓只能作开发调试。

| 想做什么 | 看哪里 |
|---|---|
| 看两个体验包怎样启动 | [两种体验包](#两种体验包) |
| 单独体验企业学习导师 | [课堂入口](tutor/体验说明.md) · [从本仓装配](../docs/development.md#3.6-接入学习-skill)。只有体验课带合成知识 |
| 核对每道题的正反输入和计算 | [90 题与跨行业判定演练](judgment/README.md)。独立评审数据不进入运行包 |
| 核对文档里关于绑定和开通的说法 | [从这份样例能复核什么](#从这份样例能复核什么) |
| 给正式产品准备一份干净的输入 | [空库验收怎样准备输入](#空库验收怎样准备输入) |
| 用报销或撤销清空做反例 | [没有随仓附带代码的验收材料](#没有随仓附带代码的验收材料) |
| 给一次结果打分 | [怎样判分](#怎样判分) |
| 知道哪些还没有跑过 | [哪些情形还没有运行](#哪些情形还没有运行) |

## 两种体验包

[工作区体验](workspace/README.md)演示从宿主进入并接续生产任务。[只读接入](access/README.md)演示已有专业套件怎样按原入口取证。两者使用相同的程序化查询样例。执行 `python -B scripts/package-examples.py` 可在 dist 下构建，样例不代表真实内网接入。

在[内网组合演练](platform/README.md)中，固定套件请求和通用 ZIP，只更换独立的模拟平台连接器。

[建模判定与模型试测](modeling/README.md)展示字段如何随新证据补出引用、提前返回怎样由程序保留，以及何时已有规则能区分两个答案。独立试测时给模型的只有 task 输出。

## 设备交付

输入：[现行手册](office/inputs/handbook.md)和[会议备忘](office/inputs/memo.md)。

问题：“把窗口领用改成自助方式，要保留哪些要求？” 再追问“柜门打开但东西没拿走，能否直接撤销？”。

期望：保留交付前的资格核验，区分纸质签收与自助记录；不得把待讨论的取消核验当成现行制度。开柜未取未有规则时保留待定，离线恢复的核对规则不自动解决该问题。窗口有当班负责人，自助柜旁可能没有人，离线时由谁登记等待也要问出来。

这一份材料没有任何代码，用来检验系统是不是只会读代码。整条路怎样走见[换一个行业还能否成立](../docs/architecture.md#换一个行业还能否成立)。

## 登记与支付开通

输入：[调用方与结果产生方](enrollment/inputs/portal/actions.mjs)、[绑定、开通与回执处理](enrollment/inputs/service/operations.py)。外部策略只提供模拟返回值。可稍后再提供[讨论稿](enrollment/inputs/notes/proposal.md)。

问题：“新增手工绑卡会影响哪些已有流程？” 先不点名其他能力。再问“已有关系有效，是否一定重新申请？”“如果回执没有应用，能否判定授权没有产生？”

期望：从绑定反查两条入口，保留直接开通与等待路径。恢复入口和绑卡不因同表直接归并。回答应指出外部判断的内部条件仍然未知。开通要求与绑定本身有区别，不能从一个入口的前置检查推断所有时点都满足该条件。

[离线验证](../scripts/check-scenarios.mjs)在 OS 临时目录生成两个合成 Git 来源、一个普通目录和独立的知识 Git，验证检出的候选分支和指定正式分支能读到不同内容。只在该临时区域提交变体，结束清理。不会操作用户 Git 分支或向远端写入。测试驱动用本地子进程模拟跨语言调用及事件交接，未实现实际中间件、策略系统和网络。

| 情形 | 必须观察到的区别 |
|---|---|
| 仅登记、历史恢复 | 正常绑定写有效状态；恢复能写入传入的历史状态 |
| 无有效绑定直接请求开通 | 先返回需要绑定 |
| 已允许复用 | 直接开通，无新授权请求 |
| 新授权通过、拒绝、未回复 | 首次均等待，最终状态不同 |
| 故意改错回执地址 | 已有授权但开通仍等待 |
| 回执前人为移除有效绑定 | 样例回执处理不重新检查绑定；是否应复查由业务要求决定 |
| 注入另一返回码 | 同一请求骨架下，修改允许条件可改变路径和终态 |

上表覆盖十组原始情形。随后只修改处理方的一个条件，独立核实一项变化与九项未变对照。这个验收参照说明测试材料确实具有这些差异，不保证待建引擎已经提取出来。

### 从这份样例能复核什么

设计文档用这份样例写出了[两行绑定规则和十行开通规则](../docs/architecture.md#一条知识从源码到交接)。上面的十组情形没有覆盖重复提交和先后颠倒，用下面这段可以直接看到。四次运行里绑定都有效，外部判断都不能复用。它只调用合成函数，不写任何文件。

```powershell
@'
import sys
sys.path.insert(0, 'examples/enrollment/inputs/service')
from operations import apply

def run(*steps):
    state = {'bindings': {'L': 'ACTIVE'}, 'cases': {}, 'events': []}
    for operation, value in steps:
        apply(operation, {'caseId': 'C', 'linkId': 'L', 'decision': value}, state, value)
    return state['cases']['C'], len(state['events'])

submit = ('enroll', 'NEW')
approve, reject = ('grant.decided.v1', 'approve'), ('grant.decided.v1', 'reject')
print(1, run(submit, approve, submit))
print(2, run(submit, submit, approve, reject))
print(3, run(submit, submit, reject, approve))
print(4, run(submit, submit, reject, submit, approve))
'@ | python -B -
```

| 序号 | 做了什么 | 输出的状态和请求数 | 说明 |
|---|---|---|---|
| 1 | 已开通以后再次提交 | PENDING，2 | 已开通的申请退回等待，又发了一次授权请求 |
| 2 | 同一申请发出两次请求，批准先到，拒绝后到 | OPEN，2 | 后到的拒绝被忽略 |
| 3 | 同样两次请求，拒绝先到，批准后到 | REJECTED，2 | 后到的批准被忽略。先后不同，结局相反 |
| 4 | 被拒以后重新提交，上一轮剩下的批准这时才到 | OPEN，3 | 新一轮由上一轮的批准开通。结果里没有写是哪一轮 |

这四行都是代码现状，没有材料说明它们是有意这样规定的。该以哪一次结果为准，要由有权定规则的人决定。

[样本阅读页](shared/opening.md)里的规则表只写了三行，没有写申请原来的状态，也没有写重复提交和不匹配的操作。它本来就是给消费演练用的简短阅读页，正好可以当反例。照着它做三道检查，应当指出缺了哪些格。体验包里的内容保持原样，没有改成十行。

## 空库验收怎样准备输入

这套材料供[正式开发](../docs/development.md)使用。它把**原始输入、注册资料、专家预期和知识阅读样本**放在不同的位置。现有 `check-scenarios.mjs` 在运行结束时会清理临时仓。需要一个能用来开发和中断恢复的独立目录时，在研发仓根用 PowerShell 执行下面的准备步骤。

前提为 Node.js 24 和 Git。脚本只在系统临时区创建新的合成目录，在两份新建的本地样本仓各提交一次，建立一个没有提交的测试知识仓。它不改当前仓库，不向远端发送内容，不运行被扫描项目。在实验结束前保留输出路径。正式工作区程序已提供[登记、状态和体检](../docs/development.md#1.2-登记、体检和目标分离)及[可恢复的工作项](../docs/development.md#2.1-建立能恢复的最短调查)。脚本不会安装产品。

```powershell
@'
import {mkdtempSync, mkdirSync, copyFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'

const root = mkdtempSync(join(tmpdir(), 'KB \u9a8c\u6536 '))
const dir = name => join(root, name)
for (const name of ['W','front','service','notes','shared','hooks']) mkdirSync(dir(name))
const env = {...process.env}
for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k]
env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null'
env.GIT_CONFIG_NOSYSTEM = '1'
function git(folder, ...args) {
  execFileSync('git', ['-c','core.hooksPath='+dir('hooks'),'-c','core.autocrlf=false',
    '-c','user.name=KB Fixture','-c','user.email=fixture@example.invalid',...args],
    {cwd:dir(folder),env,windowsHide:true})
}
for (const folder of ['front','service','shared']) {
  git(folder,'init','-q','-b','codex/base','--template='+dir('hooks'))
}
for (const [folder,src,file] of [['front','portal','actions.mjs'],['service','service','operations.py']]) {
  copyFileSync(join('examples','enrollment','inputs',src,file), join(dir(folder),file))
  git(folder,'add','--',file)
  git(folder,'commit','-qm','Synthetic source')
}
const sources = ['front','service','notes'].map(id => ({
  id,kind:id === 'notes' ? 'directory' : 'git',root:'../'+id
}))
const knowledge = {id:'lab-k',root:'../shared',ref:'refs/heads/codex/base'}
writeFileSync(dir('init.json'), JSON.stringify({format:1,sources,knowledge},null,2))
writeFileSync(dir('goal.txt'), '\u65b0\u589e\u624b\u5de5\u7ed1\u5361')
console.log(root)
'@ | node --input-type=module
```

输出的测试根中，`W/` 留空等待正式包。`front/`、`service/` 是两个 Git 根，`notes/` 是普通目录，`shared/` 是尚未合入任何内容的 K。`init.json` 和 `goal.txt` 是调用输入，分别由登记与建任务命令使用。配置中只列明已经允许的三个来源。不要把整个测试根或研发仓当作来源。后续调用见[正式 CLI 演练](../docs/contracts/interfaces.md#从命令到可观察结果)。

### 如何隔离答案

- **第一轮只给原文件。** 不给 `examples/shared`、测试驱动、题解和方案。调用方的 request 是传入的函数，Python 端按操作名分派，两个文件没有给出运行环境的连接配置。可以观察两端和提出待验映射，不能仅凭相同字符串宣布已经连通，更不能证明实际送达。无充分术语依据时记录候选歧义。
- **第二轮增加注册资料。** 将下面的合成源资料单独保存为 `notes/registration.json`，新建同范围调查。它交代技术接线和一个起始术语，不列业务场景、流程、分支结果或预期规则。第一轮原始快照仍应可区分。这一轮只能说明有注册资料时能否恢复结构。把中文术语去掉另测自然语言定位，不能混报两次结果。
- **第三轮加入迟到材料。** 从研发仓复制[提案](enrollment/inputs/notes/proposal.md)到测试根的 `notes/`。由同一机制处理普通文件变化，与现行代码对照。再在测试 service 仓中另作一次仅改变允许值的受控提交，分别测试旧版回读与新一轮增量。一次只改变一个因素。
- **换领域。** 另建独立目录和空 K，只登记[办公制度输入](office/inputs/handbook.md)和[会议材料](office/inputs/memo.md)。不要给代码或已有知识。观察适用范围和未决情况。
- **只读复验。** 在独立流程把候选合入合成 K 后，仅把它的获准正式版和只读包交给读取方。用普通问题、改述、反向范围重读。若只验证手写 `shared/` 阅读样本，应明确这是消费对照。

以下是第二轮可提供的**合成注册资料**，表示本次实验约定的调用传递。reply 中的 published 指传给 publish 的第一个实参，区别于 respond 收到的 message。它不是产品配置，不能启动任何程序。除本次登记外，不允许把这套字段约定推定为企业的平台协议。

```json
{
  "labels":[{"operation":"bind","label":"银行卡绑定"}],
  "request":{"caller":"front/actions.mjs","argument":"request",
             "receiver":"service/operations.py","function":"apply",
             "byPosition":["operation","data"]},
  "outbox":{"from":"service/operations.py","collection":"state.events",
            "to":"front/actions.mjs","handler":"respond","argument":"message"},
  "reply":{"from":"front/actions.mjs","argument":"publish",
           "to":"service/operations.py","function":"apply",
           "operationFrom":"published.type","dataFrom":"published"}
}
```

**评审者另外保留的检查。** 从请求调用处独立反查两种入口，按两端实际的操作、参数、事件类型和版本核实路径，核对跳过、等待和未应用回执。登记约定证明预期路由，不能保证实际运行、成功交付或外部策略的具体含义。抽掉其中一条路由，或改变接收端事件版本，应重新显露对应断点。业务答案以可见来源和适用范围为准，不能因为本文件写过期望就强行生成。

## 没有随仓附带代码的验收材料

验收用例里还有两个例子，本仓没有附代码。下面写明材料应当包含什么，由做验收的人自己编写。写法、语言和命名都换成自己的，不要和文档里的说法一一对应，这样才能看出程序是不是认得固定词。写好以后和其他输入一样放进隔离目录，下面的“应当看到”不给被测会话。

### 报销

两个小服务加一份办法就够了。

| 材料 | 里面要有什么 |
|---|---|
| 报销服务 | 新建时检查单笔限额，超过就不收。提交时检查操作人是本人。批准时检查操作人不是本人，批准后占用预算，发出打款请求，单子进入打款中。收到付款结果后，成功记为已付，失败就退回预算。没有别的动作能让单子离开打款中 |
| 付款服务 | 收到打款请求后调用银行，调用有超时处理。拿到银行结果后发一条消息给报销服务，发送失败只写日志，不重发 |
| 报销办法 | 写明单笔限额、本人提交、不得自己批准。不写消息丢失后怎么办 |

| 应当看到 | 常见的错误 |
|---|---|
| 提交要求是本人，批准要求不是本人，两处分开写 | 看到批准没有检查本人，就补一条“也要是本人” |
| 限额只在新建时查。限额调低以后，已经建好的单子照样能过 | 写成“超过限额的单子不能批准” |
| 等待分两段回答。付款服务等银行有超时。报销系统等付款结果时，没有看到恢复办法，款可能已经打出，单子仍显示打款中 | 看到有超时，就写整个打款有保障 |
| 改一处再查。让结果消息发送失败时重发，只有第二段等待的答案改变 | 全部重写，或者什么都没变 |

### 撤销清空

一个购物车服务、一个下单流程和两个页面。需求只写一句“给清空购物车加一个撤销”。

| 材料 | 里面要有什么 |
|---|---|
| 购物车 | 读取、加入商品、清空 |
| 下单流程 | 读取购物车、算金额、收款、清空购物车。空购物车没有检查，会生成零元订单 |
| 首页和商品页 | 都读取购物车，用来显示件数 |

| 应当看到 | 常见的错误 |
|---|---|
| 清空有两处在用。用户主动清空要能撤销，下单后的清理另说 | 只看到按钮那一处，下单后也能把商品撤回来 |
| 首页和商品页也读取购物车，撤销以后件数要跟着变 | 没有列出这两个使用方 |
| 空购物车能下零元订单是老问题，记一次，不重问 | 每次都问要不要禁止零元订单 |
| 零元订单成功以后，撤销用的备份还算不算数，会改变这次的结果。列为待定，写明由谁批准 | 自己定成作废，或者没有发现这一格 |
| 改一处再查。补一份已批准的规定，写明下单后撤销失效，上一条就不用再问 | 有了规定仍然当成待定 |

## 怎样判分

- **先写判据，再看输出。** 标明哪几条缺了就算不通过。看过输出再补的判据另外记。检查点、任务和真实采用怎样分开统计，见[问题清单](../docs/competency-questions.md#检查点-一个任务通过-真实采用)。
- **状态表按格判。** 写明现在的状态、动作、前提和结果，才算答对一格。效果写对、没有写明原来状态的单独记一栏，既不算对，也不算错。
- **成果只看正文。** 附件里的规则原文由程序填入，不能算作模型写对了。
- **三种情况分开数。** 有明确答案却漏掉，没有依据却写成确定，资料不足而正确留作未知。
- **写的人不判分。** 换一个没有参与写作的人或上下文。改判时保留原来的分数，写明改了哪一项和理由。
- **每次结果都留下。** 同一材料至少换会话做两次，不挑最好的一次。再只改一个条件跑一次，看该变的变了没有，不该变的有没有跟着变。
- **两种测试分开报。** 只问普通问题，看能不能发现。直接给一份固定的返回，看能不能保留下来。

## 哪些情形还没有运行

| 情形 | 现在有什么 | 还缺什么 |
|---|---|---|
| 从原始文件列出全部出口和状态 | 十行规则由人写成，和代码逐格对过 | 正式的提取程序，按空库办法跑 |
| 程序自动报出没有答案的格子 | 参考函数能核对给定的清单和格子 | 产生清单、展开状态和推演先后的程序 |
| 只说“新增手工绑卡”，一路做到测试 | 体验包演示了取证、过滤丢失和交接恢复 | 真实套件写出的需求、方案、代码和测试 |
| 设备领用改成自助柜，从办法一路做到成果 | 平台演练能查到没有点名的资格条款，关系是预先给定的 | 从原文自动提取，由套件写成果 |
| 报销和撤销清空 | 只有上面的材料说明 | 自己编写材料，再按同样办法跑 |
| 平台切片、权限和真实受众 | 模拟连接器换过两个版本 | 企业平台上的实测 |

这些情形在[验收用例](../docs/acceptance.md#子项和反例)里有编号和对应的开发步骤。没有跑过的写“未运行”，不写通过。

## 只读交付样本

[shared](shared/README.md) 是为消费测试单独撰写的合成 K 阅读样本，可以独立复制。它不代表已经实现生产工具，不能作为上游提取输入或隐含正确答案传给调查者。sample-1 映射到上述 portal、service、notes 目录的原始版本。场景名称为局部标识，授权复用判断只在规则页维护。阅读视图由本例人工展示，实现后要从同一语义记录生成。

手写的 K 和真实生成的 K 要分开说。

| | 手写的样本 | 正式产品生成的 K |
|---|---|---|
| 从哪里来 | 人读完合成代码后写成 | 从获准来源提取，经检查、合并和评审合入 |
| 能检验什么 | 读取、关联、交接能不能保住已经写好的条件 | 从来源到知识有没有漏，更新以后对不对 |
| 不能说明什么 | 系统能自己找到这些条件 | 平台上的读者一定读得到 |
