# 测试报告 {{workItemId}} {{version}}

| 字段 | 内容 |
| --- | --- |
| 工作项 | {{workItemId}} {{title}} |
| 阶段 / 模型 | S04 测试 / {{processModel}} |
| 构建版本 | {{buildVersion}} |
| 执行环境 | {{environment}} |
| 判定规则 | 五态诚实标记（§8.7）：已通过/失败/未验证/静态分析通过/人工豁免；测试状态依据实际运行记录计算（REQ-003/013） |

## 1 验证管线（分层，真实执行）

{{pipeline}}

## 2 五态结论表

{{verdicts}}

## 3 Run 记录

{{runs}}

## 4 证据清单（Run 与 Evidence 独立对象，绑定场景/构建版本/环境）

{{evidence}}

## 5 未验证项与缺口清单（不误报通过）

{{gaps}}

## 6 人工豁免记录（接受风险的人/原因/期限，保留原测试状态）

{{waivers}}

## 7 待复查证据（代码或环境变化后旧证据，不得沿用）

{{staleEvidence}}

## 8 人工复核摘要+差异

{{reviewSummary}}