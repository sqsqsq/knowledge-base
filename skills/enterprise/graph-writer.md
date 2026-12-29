# 图写入试验安装

工作区 ZIP 内的图写入接口供安装方装配自己的隔离试验宿主。[图写入样例](graph-writer.example.json)只用于可丢弃的合成目标。普通工作区发布继续由原受信发布组装载。正式受管网关可按[图读取安装](graph-reader.md)独立提供只读服务。

1. 复制样例为 `kb.graph-writing.json`，保存在批准的独立绝对目录。配置只允许 `isolated-trial`，填获准服务根地址、唯一的隔离试验目标和受众、审批引用和到期时间。配置不含服务账号和生产凭据。
2. 在受信脚本中从工作区 `kit/api/enterprise-workspace.mjs` 导入 `loadGraphTrialWriteConfig(目录)` 和 `createGraphWriter`。加载器只看所给目录里的写入文件，过期时拒绝。写入与读取采用独立配置和授权。SQLite 与图读取安装互斥的规则见[图读取安装](graph-reader.md)。
3. 用工作区专用核验者的图读口作为 `inspect`。先执行 `health`、inspect 和预检。先看本次会写入的对象、当前已保留版本、候选和失败占位及清退影响。 `graphPreflight(file)` 可离线核原投影。获准后 `writer.validate(file)` 只请求远程校验。
4. 经原流程批准实际试写后，在独占同条知识线的宿主中补充 `scope.authorizeNew(key)`、`scope.protectedSnapshots(line)` 和 `scope.retentionEvidence(line)`。宿主从原台账或该目标的受控回执供给完整且当前的实际保留集合，串行执行同条知识线的写入。证据未知时有保护项就停止写入。候选、失败和试写都占最近三版容量。当前图服务本身无法保护在用版，因此本入口仅用于隔离目标。
5. 使用完整封存的原投影调用 `load`，只能写入新快照。使用同一原件执行 `reconcile` 及逐项独立读回。回执丢失、对账失败、实收不完整或保留异常时保留待核，沿原发布流程处理。装载时的可达性和受理结果不授予启用资格。
