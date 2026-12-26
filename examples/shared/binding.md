---
id: capability.bind
type: BusinessCapability
name: 建立绑定
scenarios:
  - id: scenario.save
    name: 登记
    uses: capability.bind
    evidence: [sample-1/evidence/E1]
  - id: scenario.open
    name: 支付开通
    uses: capability.bind
    evidence: [sample-1/evidence/E1]
---

# 绑定能力与使用者

普通绑定将指定关系置为有效并返回标识。历史恢复也写这个位置，但使用历史状态，不能据此合并两项业务。见 [E1、E2](evidence.md)。

| 使用场景 | 成功路径的后续结果 |
|---|---|
| 登记 | save 取得绑定结果后返回。在该入口没有看到继续调用开通操作。 |
| 支付开通 | open 将绑定返回的标识交给开通处理。是否立即成功还取决于[开通条件](opening.md)。 |

两种使用方式来自 [E1](evidence.md)。材料未覆盖手工、扫码等录入方式与这两个场景的全部映射。不能替企业决定某种方式的适用范围。
