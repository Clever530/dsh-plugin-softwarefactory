/**
 * 当前工作项选择单元测试（用户指令 2026-12-29：视图与阶段对应）。
 */
import { describe, expect, it } from 'vitest';
import type { WorkItem } from './types.js';
import { selectCurrentWorkItem } from './current-workitem.js';

function wi(id: string, state: string, updatedAt: string): WorkItem {
  return { workItemId: id, state, updatedAt } as unknown as WorkItem;
}

describe('selectCurrentWorkItem', () => {
  it('声明清单优先（尾部 abandoned 不再决定当前）', () => {
    const items = [wi('WI-001', 'building', '2026-12-28T20:40:00+08:00'), wi('WI-004', 'abandoned', '2026-12-26T17:26:59Z')];
    expect(selectCurrentWorkItem(items, ['WI-001'])?.workItemId).toBe('WI-001');
  });

  it('无声明：非 abandoned 中 updatedAt 最新', () => {
    const items = [
      wi('WI-001', 'building', '2026-12-26T12:00:00Z'),
      wi('WI-002', 'confirming', '2026-12-26T15:35:08Z'),
      wi('WI-004', 'abandoned', '2026-12-27T00:00:00Z'),
    ];
    expect(selectCurrentWorkItem(items)?.workItemId).toBe('WI-002');
  });

  it('全部 abandoned：updatedAt 最新', () => {
    const items = [wi('WI-001', 'abandoned', '2026-12-26T12:00:00Z'), wi('WI-004', 'abandoned', '2026-12-27T00:00:00Z')];
    expect(selectCurrentWorkItem(items)?.workItemId).toBe('WI-004');
  });

  it('空列表 undefined；声明全部不存在时回退 updatedAt 规则', () => {
    expect(selectCurrentWorkItem([])).toBeUndefined();
    const items = [wi('WI-001', 'building', '2026-12-28T20:40:00Z'), wi('WI-002', 'confirming', '2026-12-26T15:35:08Z')];
    expect(selectCurrentWorkItem(items, ['WI-999'])?.workItemId).toBe('WI-001');
  });
});