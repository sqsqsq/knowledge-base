# 已有设计套件如何使用只读入口

这是合成示例，不接真实平台，不需要生产工作区、数据库、宿主插件或凭证。解压后需要本机 Node.js 24。保持套件原有入口和写入目录，用程序调用包中的只读入口获取材料。例子只识别几种演示术语和固定路径，未实现通用检索、人员鉴权、真实版本检查或企业知识审批。不要向样例发送真实业务数据。

在只读包的解压根执行以下操作。若在研发仓运行，去掉脚本路径的 `kit/` 前缀，从 `examples/access/` 执行。

```powershell
node kit/suite.mjs legacy
node kit/suite.mjs shadow
node kit/suite.mjs kb
node kit/suite.mjs handoff
```

- legacy 用一张合成绑定页代替旧检索。实际迁移时这里调用已有套件原有的检索函数。
- shadow 保留旧结果为 primary，KB 的结果仅在 comparison，绝不自动拼入原设计输入。
- kb 只用新的响应。未得到依据时保留未知，不静默改查旧版。切回 legacy 可以给下一次任务恢复原路。
- handoff 模拟产品设计、架构设计与方案设计三阶段。filterExample 对同一批候选只保留直接命中，显示会丢掉哪条规则。trace 展示原套件如何将该规则标为待确认，后两步按原快照各补读一次来源。补读成功也不能自行关闭前一步的未决项。该过滤是人为构造的反例，未推断实际套件的丢失原因。
- 默认问题只有“新增手工绑卡”。检查 KB 是否多返回了开通条件、授权复用和回执，以及区域策略未决。样例输出的 partial 表示已有可用内容且存在影响判断的缺口。

程序对接时以固定参数启动 `node <解压根>/kit/kb-access.mjs`，用标准输入传入一个 UTF-8 JSON，程序从标准输出读一个 JSON。Windows 也可用无参数的 `kb-access.cmd`。不要把问题拼到 shell 命令中。以下文件给出一查一读示例，工作目录不需要切换。

```powershell
node -e "process.stdout.write(require('fs').readFileSync('context.json'))" | node kit/kb-access.mjs
node -e "process.stdout.write(require('fs').readFileSync('evidence.json'))" | node kit/kb-access.mjs
```

上面是管道演示。旧版 Windows PowerShell 文本管道若未配置 UTF-8，建议直接用前面的 suite.mjs 示例或让调用程序以字节流传输。示例也可以在 cmd.exe 下使用 `kb-access.cmd < context.json`。调用返回的 content 是获准的合成阅读页，包括可直接核实的条件，evidence 是来源定位，不代表已经读过原始代码。

实际接入建议复用 `suite.mjs` 里固定参数、验证返回以及选择主结果的方式。真实适配还应按企业授权选择正式版本和知识目标，并让原套件保留每个关键条件、排除理由与待决事项。这个目录不包含产品、架构、方案的生成模板。

内网专业套件还可在自身程序中导入 `kit/rules/plan.mjs` 的 runPlan。输入按实际权限和版本核实，输出为只读观察、未决和补查建议。判定程序与工作区同源，不能签发权限。原套件持有交接和审批记录。

通用读取部分在打包后的 `kit/reader.mjs`。内网可通过企业自己的启动器调用其 `serve(send)` 并绑定受控的读取连接器。直接运行本包中的 `kb-access.cmd` 仍只访问虚构样例。企业组合演练在研发仓中执行 `python -B scripts/check-platform.py --demo`。
