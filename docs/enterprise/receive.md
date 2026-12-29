# 拿到 KB 企业交付包后，从这里开始

> 这是拟随跨网 ZIP 发放的根目录 README 模板。实际运行从随件的 start.cmd 开始。

## 先认清本次任务

首次只需要经可信渠道核对的运输 ZIP。内含企业工作区与只读候选、合成试跑、同版源码快照、维护工具与锁定离线依赖。到建仓时再提供内网本地 Git 根。生产、读者配置及实际权限由有权方另外交付。

把本页作为接收和接手说明。可先自检、运行本地合成例和预览指定仓。实际导入、提交、合并、试写、发布、分发和切换分别按本次授权办理。中途接手按实际输出区分源码、已选候选、正式文件、归档和在用安装。

## 1　验包和恢复现场

1. 用独立可信记录中的 SHA-256 核原 ZIP，再解压到独立可写目录。如果只收到解压目录，先取得已核原件记录，或由可信工具对照可信清单。包内 `SHA256SUMS.txt` 用于逐项完整性检查。
2. 在含 `start.cmd`、`candidate/` 和 `maintenance/` 的解压根打开 PowerShell。运行 `.\start.cmd --help`、`.\start.cmd doctor` 和 `.\start.cmd status`。首次本地试跑要有 Node 24.x、Git 与系统 `tar.exe`，不需要本地项目仓、npm 缓存或业务资料。维护复建还须匹配的 npm 和离线缓存。已批准的便携 Node 24 可用本进程 `KB_NODE_EXE` 指定其绝对路径。维护复建如果找不到匹配的 npm，用 `KB_NPM_CLI` 指向该发行的 `npm-cli.js`。设置只在本进程生效。
3. 查看自检中的 `trial`、`rebuild` 及图能力。按返回的原因处理所需部分。恢复现场先看 `status`；有本地仓时附 `--repo`。这个路径来自有权方提供的内网引擎工作树，与运输件和 W 分开。每道命令核退出码再继续。

```powershell
$repo = '替换为已准许使用的内网引擎仓绝对路径'
.\start.cmd status --repo "$repo"
```

## 2　先跑本地，再按需联调

执行 `.\start.cmd trial local`。工具验证外网原始候选，在 `local/runs/` 建隔离运行目录并解包两个角色，运行实际合成工作区、Git 和独立 SQLite 读取。成功输出 `local_trial_completed` 和 `trial-result.json` 的位置。核正常结果、后继修订、旧引用、例外、授权与专业交接。正式业务从自己的获准来源开始。

图是单独的受限试验。使用已接入图试跑的运输件时，先运行 `.\start.cmd doctor` 建立 `local/trial.json`，只填 `graph.baseUrl` 即可用 `.\start.cmd doctor graph` 检查获准 HTTP 根地址。`graph_checked` 只证明健康检查。

写入演练按随件 `trial/graph-trial.example.json` 填写 `graph`，由有权方提供 `format: 1`、未到期的 `expiresAt`、`connection.mode: "isolated-trial"`、`connection.baseUrl`，以及 `connection.trial` 内获准的 `target`、`audience` 和 `approval`。不填账号、凭据或业务目标。运行 `.\start.cmd trial graph` 预览，检查预计装载次数和清退影响。确认范围独占且目标为空，才按当次脚本设置 `exclusive: true`、`emptyTarget: true` 并获准追加 `--allow-trial-write`。第一次试写若已留可恢复状态，例如装载后丢回执，从同一解压根、以原候选和未变且仍有效的批准配置重跑同一条带 `--allow-trial-write` 的命令。工具使用 `local/runs/` 里的原运行状态和原快照对账，已完成的试写只复读。若原状态缺失、批准过期或候选及配置不匹配，保留现状交有权方核对。新一轮使用新获准的空置专用目标。候选和正式试验 UUID 分别独立复读；`graph_trial_verified` 是该隔离合成试验的结论。共享生产、撤权及向量需另一组现场证据。

若图入口返回 `unavailable`，查看是配置、所选包能力还是服务不可达；可继续本地试跑与复建。已有正式候选需复验同一候选时，试跑命令附 `--repo "$repo" --candidate "$R"`。

## 3　首次接收源码

先执行 `.\start.cmd diff --repo "$repo"` 或 `.\start.cmd import --repo "$repo"` 预览。工具接受空 Git 仓，或者经核的、只有初始平台 README 的仓。已经有实质工程、未知文件或未提交工作时先查清原用途。正式导入不改变远端、在用安装或现有主线。

获准后执行 `.\start.cmd import --repo "$repo" --commit-standard`，只写 `standard` 和 `import/v<版本>`。若确认初始 README 为占位且已获准替换，只在 `import --commit-standard` 应用时附 `--accept-readme`。预览用原来的 `diff` 或 `import` 命令，原提交留在历史。企业使用流水线时按同一快照生成并核导入提交 I。缺本地 `standard` 或标签时，可以用 `--previous-import <已独立核实的完整 I>` 预览恢复，确认后再应用。禁止按最近主线猜 I。

## 4　复建和选择本次候选

1. 执行 `.\start.cmd rebuild --repo "$repo" --ref standard`。由工具在隔离检出解压本包缓存，以锁文件离线复建，对比程序、模板、版本、角色和指纹。输出留在运输目录的 `local/rebuilds/`。内外提交号各自真实。缺依赖时按日志核工具链、随包缓存和 lock，不改仓外 npm 设置，不临时联网。
2. 在有权 Git 流程中把已核 I 纳入内网默认主线。空仓从 I 建立实际默认分支；无改动时快进；有站点扩展时在集成分支按企业流程合并，确保 I 是实际 H 的祖先。运行 `status` 核明本次 I 和当前主线后再取候选。
3. 只改运行配置且构建输入与外网一致时选 `transfer`，保留外网原始字节。运行模块、依赖或模板改变时划入受控本站构建，先 `rebuild --repo "$repo" --ref "<批准验证的内网集成提交>"`，再选 `internal`。内部确有另获准的锁定依赖时，复建 H 可附 `--cache "<直接含 _cacache 的已核目录>"`。标准 I 始终用随包缓存。
4. 内网 `site/` 只接受已审的 `workspace.mjs` 和 `access.mjs`，按角色静态编入，运行时不从业务输入加载。只读模块不带写依赖。实际服务实例、配置、身份与秘密留在安装方控制的位置，不进工程快照。核返回的 `siteModules` 和实际候选，另验该接线。
5. 预览选件，确认后附 `--apply`。再执行 `.\start.cmd check --repo "$repo" --candidate "$R"`，核隔离实装及同一份候选。发布号用产品版本或受控 `<版本>-r<序号>`。同号异件不得替换。

```powershell
$R = '替换为本次获准使用的发布号'
$source = 'transfer'
.\start.cmd candidate --repo "$repo" --source "$source" --release "$R"
.\start.cmd check --repo "$repo" --candidate "$R"
```

候选落在 `dist/candidates/<R>/`。把实际 `release`、`version`、完整 `source`、`candidateSha256`、测试结果、申请范围及恢复依据交原审批流程。同一 `source` 记录含外网来源、标准与实际指纹、构建提交、I 与 H。缺批准则停在候选。

## 5　正式发布、归档和分发

发布执行者从原有批准渠道取得受信 JSON、旁边以 `.sig` 追加在原文件名后的 64 字节原始签名，以及从独立渠道配置的 Ed25519 公钥 PEM。JSON 按原字节验签，字段为 `format: 1`、`product: "kb-enterprise"`、`edition: "enterprise"`、`action: "release-software"`、批准 `id`、与实际候选相同的 `release`、`version`、`source`、`candidateSha256`，以及 `scope`。当前工具只接受 `scope.modes: ["sqlite"]` 和有内容的 `scope.audiences` 清单。接收者保持批准文件原字节，软件批准权限由原企业流程控制。

```powershell
$approval = '替换为原批准系统交付的 JSON 绝对路径'
$env:KB_RELEASE_TRUST_KEY = '替换为独立配置的受信公钥 PEM 绝对路径'
.\start.cmd publish --repo "$repo" --release "$R" --approval "$approval"
```

公钥在运输件和项目目录之外。预览核当前 H、批准与候选后，已获执行权限才追加 `--apply`。若主线已前移，只有经确认本次仍获准发布原 H，才可显式附 `--allow-original-integration`。正式输出 `dist/releases/<R>/` 转存候选两件与随件说明，保留字节，生成独立 `kb-enterprise-release.json` 和清单。

1. 执行 `.\start.cmd check --repo "$repo" --released "$R"`，换机器取回全套后用 `.\start.cmd check --release-dir "<取回的正式目录>"`。提供受信公钥可重验原批准，无公钥时仍需独立可信正式回执。工具的本机核查不授予归档、部署或工位切换状态。
2. 项目受控归档至少保存获准软件原件、正式回执、可信取件摘要、外网来源 C、导入 I、集成 H、批准范围和升级恢复依据。生产者领取企业工作区 ZIP、`producer.md`、`init.example.json` 和受权安装配置。在独立解压根用 `kb.cmd doctor --json`，按随件说明预览登记 S 和 K。读者和套件领取同一次发布的 `kb-enterprise-release.json` 和 `kb-enterprise-access.zip`。只有独立获准的配置或受信宿主能绑定读者与知识快照。
3. 套件维护者从可信运输件取得 `maintenance/suite/consumer.mjs`，用独立可信记录提供正式回执摘要，在套件仓完成依赖锁定。示例命令使用已核文件的绝对路径变量。

```powershell
node "$consumerTool" lock --receipt "$receipt" --archive "$accessZip" --trusted-sha256 "$trustedReceiptSha256" --lock ".\consumer.json"
```

为只读安装选择一个父目录已存在、目标目录尚未创建的路径。安装完成后在同一路径核对实际文件。

```powershell
$installation = '替换为父目录已存在且尚未创建的只读安装路径'
node "$consumerTool" install --receipt "$receipt" --archive "$accessZip" --trusted-sha256 "$trustedReceiptSha256" --lock ".\consumer.json" --installation "$installation"
node "$consumerTool" check --receipt "$receipt" --archive "$accessZip" --trusted-sha256 "$trustedReceiptSha256" --lock ".\consumer.json" --installation "$installation"
```

内层角色 `release.json` 用于核包内元数据，正式依赖凭外层回执与可信摘要确定。套件随后按自身流程构建和分发。

## 6　收到下一版

用完整新版运输件在新目录试跑。核上次标准导入、内网主线、实际安装、只读依赖锁与回退点。按第 3 节复查增删及配置差异，更新 `standard`，再把经复建的提交纳入主线。已存在同版时对账。同一版本的不同内容保留现场并交有权方处理。

程序、W 数据、正式知识、读者绑定和套件按各自验证结果切换。对 W 先停原写端和备份，从新根按角色随件的 `producer.md` 做迁移预检、复读历史及恢复。获准且预检通过才应用。如果新根已有实际写入，按迁移契约保全新增变更；软件回退只能取仍获准且能实际读取的旧件。套件选择新版需显式更新依赖锁并另行发布，受众和撤回需用当期绑定。

交接只需给可核实的提交和实物、实际已办事项、权限或证据缺口、下次入口和仍可用的恢复点。现场地址、凭据和业务材料留在各自授权范围。
