# 0.15.0 候选实收

[实际入口](runtime.md) · [验收要求](acceptance.md) · [企业 T01–T32](../enterprise/plan.md#3　关键验收矩阵) · [前版正式实收](../v313/acceptance.md#0.14.4-实收)

这是已核范围的接手记录。0.15.0 为当前研发和交付候选。分别记录源码中的入口、局部真实运行证据与最终候选整批验收。同一合成结果只覆盖该受众、输入和版本。

| 范围 | 已核 | 复验入口 |
|---|---|---|
| P0 / M1 | 明确工作区与只读角色。同一 0.15.0 候选构建四件，改 tsconfig 名仍按显式角色，禁止写文件进入两种只读件。旧未决同算，缺省控制对象、运行时载荷变化与空匹配分别有失败对照。 | [企业构建](../../tests/enterprise-release.test.mjs) · [投影](../../tests/enterprise-projection.test.mjs) · [分项结果](../../tests/result-evidence.test.mjs) |
| W 普通写入与重开 | 合成原件短引文、自然声明和枚举路径确认可分别回读。撤权不扩大结果，新增相邻材料可重新调查。保留数值域及实际出口的两种依据，带单位数值与裸数字不混用。 | [编写对照](../../tests/authoring-source-contrast.test.mjs) · [数值](../../tests/numeric-rules.test.mjs) · [来源覆盖](../../tests/source-coverage.test.mjs) |
| P2 / P5 本地，M2 | 实际本机 Git 送审回查、合成正式修订与独立 SQLite 读入，含领域、精确引用、弃权与接收附件反例。旧 0.14.4 只读模块在已核合成投影上对新局部限制保守返回。 | [企业本地](../../tests/enterprise-local.test.mjs) · [投影载荷一致性](../../tests/enterprise-rule-integrity.test.mjs) |
| P3 / P4 与 P5 图部分 | 本机独立 HTTP 替身核扁平协议、截断、错版、载荷和读写隔离。P4 合成 Git 到图候选及正式 UUID 两次装载，并按真实接收分片、读口和保护项复核。图写入只到隔离试验，候选切换及恢复不代表生产启用。 | [图 HTTP](../../tests/enterprise-graph-http.test.mjs) · [图发布](../../tests/enterprise-graph-publication.test.mjs) |
| P6 与 P9 的本机隔离演练 | 用实际运输件验证本地试跑、离线输入、源码导入、受控站点、两版接收、回执与套件锁定。独立传入和检查过带受控签名的合成软件发行原件。 | [Git 接收](../../tests/enterprise-transfer-git.test.mjs) · [站点](../../tests/enterprise-transfer-site.test.mjs) · [批准](../../tests/enterprise-transfer-approval.test.mjs) |

最终同提交的四包联合回归和运输收口按实际交付原件补录。第二轮 owner 原位，真实图端保留、不可变和撤回，向量、图领域、现场部署及实际软件批准尚待对应证据。真实作者自然使用、模型收益与企业受众实收按 V0–V7 和实际现场另验。
