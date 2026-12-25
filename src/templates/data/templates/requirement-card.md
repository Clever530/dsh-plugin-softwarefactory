# 需求卡 {{workItemId}} {{version}}

| 字段 | 内容 |
| --- | --- |
| 工作项 | {{workItemId}} {{title}} |
| 阶段 / 模型 | S01 需求 / {{processModel}} |
| 生产模式 | {{mode}} |
| 授权等级 | {{riskLevel}} |
| 版本状态 | {{versionStatus}} |
| 编制者 | {{author}} |
| 对话引用 | {{dialogRef}} |

## 1 目标

{{goals}}

## 2 边界（做 / 不做）

{{boundaries}}

## 3 保持不变

{{invariants}}

## 4 需要决定

{{decisions}}

## 5 建议默认值

{{defaults}}

## 6 验收场景表

{{scenarios}}

## 7 评审要点

{{reviewPoints}}

## 8 修订记录

{{revisionHistory}}

---

**冻结规则**：用户确认需求卡与验收场景后，本卡与验收场景表冻结为当前版本（§8.3：评审确认固化；版本号只增不改）；此后修改走版本升级或变更流程。冻结后 AI 若认为某验收条件有误，只能提出修改理由，不得自行放宽（REQ-012）。