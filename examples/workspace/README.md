# 工作区体验包

以下操作在解压后的根目录执行。研发仓中的源材料需先用 `python scripts/package-examples.py` 构建。已用旧版的用户请解压到新目录，不覆盖旧工作区。

仅供试用入口和会话交接。需要已安装 Node.js 24（本次在 Windows 24.15.0 验证）。无须 npm install、Git、管理员或网络。演示自身无网络请求，Agent 使用其本来的模型及权限。这里不含分析引擎、真实企业资料或模型凭据。

1. 将压缩包解压到其他 Git 仓之外的独立位置，用 Agent 打开同时含 `AGENTS.md` 和 `kb.cmd` 的根目录。仅在看过内容并同意后按宿主提示信任。
2. 新会话可以直接问“改成自助领用后，哪些要求仍要保留？”支持自动读取项目指令的宿主会将根目录的 `AGENTS.md` 交给 AI。若会话未识别工作区，明确说“请先读本目录的 AGENTS.md，再回答我的问题”。
3. 说“创建演练任务”，等它显示等待分析。在另一个会话或宿主打开同一目录，说“继续演练并记录演示草稿”。
4. 说“查看进度”。想从头来就再解压一份。移动时请在进程结束后完整移动工作目录，包含隐藏目录。不要将有 .kb 的使用中目录作为共享安装包。
5. 也可以在 PowerShell 的解压根目录用 `.\kb.cmd status`、`.\kb.cmd ask`、`.\kb.cmd build`、`.\kb.cmd resume` 查看 CLI 输出。Windows 以外用 `node --no-warnings ./kit/kb.mjs status` 等。只传固定操作名，业务问题直接留给会话。

也可以显式调用技能。Claude Code、DSH 或 Pi 试 `/kb ask 改为自助领取还需核实什么？`，Codex CLI 用 `$kb ask 改为自助领取还需核实什么？`，Pi 也可 `/skill:kb ask`。将 ask 换成 build、resume 或 status 即可执行相应动作。能否加载项目说明和能否显示快捷命令取决于各自的宿主设置。

本包的 build 只建立一项合成调查，submit 只记录一个枚举选项，不能证明实际业务质量。实际正式版形态见工具研发仓中的设计，当前包不能用于真实业务。

若 Codex 版本仅扫描 .agents/skills/，可在这个新的体验目录把 .codex/skills/kb 整个移动到 .agents/skills/kb，重新打开。两处不要同时保留同名入口。共享指引 .agents/kb/guide.md 保持原位。

### 查看能力问题和任务判定

可直接问“只提绑卡时，怎样避免在交接中丢掉授权条件？”也可在工作区根使用以下命令。

```powershell
.\kb.cmd judge CQ-D2
.\kb.cmd judge plan applicability changed_scope transfer
.\kb.cmd judge structure
.\kb.cmd judge demo
```

第一条查单题的职责，第二条按任务和事件选证据，第三条从已有结构草稿检查表达，第四条读取合成知识并检验范围变化和阶段交接。规则程序不启动模型、不写任务或正式知识。

### 试用确定性建模规则

直接问“绑卡记录里出现渠道，是字段还是独立对象？加入渠道登记和停用后呢？”或在根目录运行 `.\kb.cmd model compare` 获取两批差异和证据片段。用 `.\kb.cmd model draft base` 与 `.\kb.cmd model draft more` 查看全量结构草稿。再执行 `.\kb.cmd model probe` 查看一组相反结果。命令只读取合成事实，不能在本工作区注册本体。模型独立试测可在 cmd.exe 运行 `kb.cmd model task more > task.json`，只向被测模型提供这份题面，随后用 `kb.cmd model check more < answer.json` 核对回答。使用 UTF-8 文件。

这里的交互示例使用设备领用。程序化接口 `kb.cmd ask --request-file - --json` 则与只读接入体验包共用同一份绑卡样例。接入已有套件只需只读包，不必安装本目录。
