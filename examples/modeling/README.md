# 自动判定和模型试测

这是工作区体验包中只读的合成实验。源文件由打包脚本静态解析，程序不会执行待分析代码，也不访问真实平台。解压后只需 Node.js 24。完整语义和未覆盖范围见[建模规则](../../docs/semantics/modeling.md)。

## 先看程序能自行决定什么

从体验包根目录运行。

```powershell
.\kb.cmd model compare
.\kb.cmd model draft base
.\kb.cmd model draft more
.\kb.cmd model probe
```

compare 并列给出最初的属性、新增材料和仍保留的属性。decision.summary 给出变更范围内的结构结论，carrier 标明每项复用的已有表达。返回的 proof 是本例允许引用的原始片段，origin 是来源定位，不是要在体验目录里打开的路径。base 与 more 使用同一套程序，只有事实范围不同。draft 输出的是结构草稿，带规则编号、证据编号和补查方向。它不需要模型，不写任务库或正式知识。probe 比较一个能区分结果的规则表示和一个故意只保留读取关系的对照。

- [原始样例](fixture.py)提供绑定、协议、设备及一个外部读取。[扩展输入](extra.py)只增加渠道登记、停用和按字段查询。
- [提取脚本](../../scripts/model_inputs.py)用 Python 语法树读取限定格式的存储、发送和提前返回。遇到未知控制流时保留缺口，停止解释该入口剩余部分。嵌套逻辑、跨函数数据流、真实框架注册和跨仓身份不在演练范围。
- [判定器](model.mjs)只读由打包过程生成的事实。槽位用于本次核对，F 编号不是长期知识身份。换版本后不能拼接不同快照的回答。
- 在开发仓执行 `python -B scripts/check-modeling.py`，临时打包并检查结构、错误建议、反例、缺证与更新。

## 独立试测一个内网模型

将下面的两条命令分别放到 Windows 的 cmd.exe 中执行。其他系统将 `kb.cmd` 替换为 `node --no-warnings ./kit/kb.mjs`。只有操作人员接触完整工作区。运行试测的 Agent 只收到题面文本，不能访问工具目录、答案或检查程序。

```text
kb.cmd model task base > base-input.json
kb.cmd model task more > more-input.json
```

每轮新开上下文，分别将一个输入文件的完整内容交给被测模型。关闭目录读取和其他工具，不追加答案或提示。保存输出，然后由操作人员在原体验包中评分。

```text
kb.cmd model check base < base-answer.json
kb.cmd model check more < more-answer.json
```

用 UTF-8，保留模型实际输出。裸 JSON 或单个 JSON 代码块可以直接评分。混入其他文本、错版或外层格式不符时执行失败，不能将失败算作全对。检查结果中 matched 表示形式与证据均一致的项数，total 是程序枚举的项目总数，extra 是虚构条目数，issues 列出遗漏、重项、分类或证据错误，draft 为程序自己的候选。退出码 0 仅表示完成评分。

该试测衡量在已提供事实和限制规则时的执行表现。各题共用部分事实，不能把它们当成独立样本统计准确率。正式使用前还需要真实来源、实际业务语义和端到端结果的独立抽查。
