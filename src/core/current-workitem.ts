/**
 * sf-core · 当前工作项选择（用户指令 2026-12-29：过程总览顶栏与项目阶段必须对应）。
 * 旧逻辑取目录序最后一个为当前——多工作项工程下尾部恰为已放弃工作项（如示范副本 WI-004 abandoned）时，
 * 顶栏（state/预算/阶段横条）与产物派生的阶段卡片（S01/S02 已冻结等）完全不对应。
 * 新规则（确定性）：
 * ① 工程声明清单（sf.json.workItems）优先：取清单中最后一条在记录里真实存在的工作项；
 * ② 回退：非 abandoned 中 updatedAt 最新；
 * ③ 再回退：全部 updatedAt 最新。
 */
import type { WorkItem } from './types.js';

export function selectCurrentWorkItem(workItems: WorkItem[], declaredIds?: readonly string[]): WorkItem | undefined {
  if (workItems.length === 0) return undefined;
  const declared = (declaredIds ?? []).filter(id => workItems.some(workItem => workItem.workItemId === id));
  if (declared.length > 0) {
    const lastDeclared = declared[declared.length - 1];
    const hit = workItems.find(workItem => workItem.workItemId === lastDeclared);
    if (hit) return hit;
  }
  const active = workItems.filter(workItem => workItem.state !== 'abandoned');
  const pool = active.length > 0 ? active : workItems;
  const sorted = [...pool].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  return sorted[0] ?? pool[pool.length - 1];
}