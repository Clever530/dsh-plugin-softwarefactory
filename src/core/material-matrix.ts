/**
 * sf-core · 资料调用权限矩阵（CR-004/REQ-036，设计 §3.7）。
 * 矩阵为静态策略数据——置于 core 使执行器（仅可 import core/templates，§11.2）可注入白名单构造 AgentTask；
 * 判定逻辑（check/审计/放大留痕）在 sf-domain MaterialPolicy。
 * Q9 已裁决=初始聊天为每步基础资料、总则优先（conv:2026-12-26T15:09 会话指令）——withInitialChat 总则放行。
 */

export type MaterialStep = 'requirement-gen' | 'design-gen' | 'code-gen' | 'test-gen' | 'acceptance' | 'change';

export type MaterialKind =
  | 'initial-chat'   // 初始聊天（对话记录 dialogue/）——每步基础资料（Q9 总则优先）
  | 'requirement'    // 需求卡 + 验收场景
  | 'design'         // 设计说明
  | 'code'           // 源代码（测试生成放大须用户确认——Q10）
  | 'preview'        // 体验版
  | 'feedback'       // 反馈记录
  | 'cr'             // CR 变更记录
  | 'baseline'       // 基线
  | 'history';       // 过程历史（审计/Run/Evidence）

/** 步骤白名单（设计 §3.7 矩阵；初始聊天由 withInitialChat 总则单独放行，不重复列入各步）。 */
export const MATERIAL_WHITELIST: Readonly<Record<MaterialStep, readonly MaterialKind[]>> = {
  'requirement-gen': [],
  'design-gen': ['requirement'],
  'code-gen': ['design'],
  'test-gen': ['requirement', 'design'],
  'acceptance': ['preview', 'feedback'],
  'change': ['cr', 'baseline', 'history'],
};

export const MATERIAL_STEP_LABELS: Readonly<Record<MaterialStep, string>> = {
  'requirement-gen': '需求生成',
  'design-gen': '设计生成',
  'code-gen': '代码生成',
  'test-gen': '测试生成',
  'acceptance': '验收确认',
  'change': '变更',
};

/** 阶段 → 生成步骤（变更非阶段执行器——CR 流程，不在阶段映射内）。 */
export const MATERIAL_STEP_BY_STAGE: Readonly<Record<string, MaterialStep>> = {
  S01: 'requirement-gen',
  S02: 'design-gen',
  S03: 'code-gen',
  S04: 'test-gen',
  S05: 'acceptance',
};

/** 总则优先（Q9）：步骤白名单 + 初始聊天。 */
export function withInitialChat(step: MaterialStep): MaterialKind[] {
  return ['initial-chat', ...(MATERIAL_WHITELIST[step] as readonly MaterialKind[])];
}

/**
 * 执行器 buildTask 注入用：阶段 → { step, stage, whitelist }（非阶段返回 null）。
 * 设计 §3.7：执行器 buildTask 按步骤注入白名单构造 AgentTask；适配层按白名单过滤会话上下文与产物引用。
 */
export function materialTaskInputs(stageId: string): { step: MaterialStep; stage: string; whitelist: MaterialKind[] } | null {
  const step = MATERIAL_STEP_BY_STAGE[stageId];
  if (!step) return null;
  return { step, stage: stageId, whitelist: withInitialChat(step) };
}