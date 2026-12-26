---
id: rule.open
type: BusinessRule
name: 开通条件
applies_to: scenario.open
claims:
  - id: reusable
    kind: implementation
    evidence: [sample-1/evidence/E3]
    scope: 绑定有效且外部判断正常返回
    when: 外部返回 REUSABLE
    effect: 直接开通，跳过新请求
unknown:
  - 外部策略的地区判定依据
---

# 支付开通条件

该规则约束[支付开通场景](binding.md)，不能推广到只做登记的入口。下表是同一规则的阅读视图。

| 条件 | 在这个版本中看到的结果 |
|---|---|
| 进入开通时绑定无效 | 先返回需要绑定。 |
| 绑定有效，外部判断返回 REUSABLE | 直接开通，本次不发起新的授权请求。 |
| 绑定有效，外部判断返回其他正常值 | 写入等待状态并发出授权请求。没有材料说明外部服务内部如何判定。 |

[依据 E3](evidence.md)。上表不覆盖外部接口抛出异常时的处理。

授权侧通过时记录授权并发送结果。开通侧只对仍在等待中的申请应用相应回执，通过则开通，拒绝则标为拒绝。样例中回执处理没有再次检查绑定。产生授权与回执生效之间存在交接；申请等待不能单独证明授权尚未产生。参见 [E4、E5](evidence.md)。

关于地域复用，只有一份[待定提案 E6](evidence.md)。不能据此认定某地已允许或禁止复用。
