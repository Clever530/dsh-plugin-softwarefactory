/**
 * orphan-artifacts 单元测试（2026-12-29 缺陷①产品加固）：孤儿文档扫描的聚合/版本/去重语义。
 */
import { describe, expect, it } from 'vitest';
import type { StorageAdapter } from '../core/storage-interface.js';
import { scanOrphanArtifacts } from './orphan-artifacts.js';

function fakeStorage(map: Record<string, string[]>): StorageAdapter {
  return {
    readJson: async () => null,
    writeJson: async () => 1,
    readRevision: async () => 0,
    appendAudit: async () => undefined,
    readAudit: async () => [],
    readText: async () => null,
    writeText: async () => 1,
    exists: async () => false,
    mkdirp: async () => undefined,
    listDir: async (rel: string) => map[rel] ?? [],
    rebuildIndex: async () => undefined,
    exportProject: async () => '',
  };
}

describe('scanOrphanArtifacts', () => {
  it('聚合未登记 WI 的家族/计数/最高版本', async () => {
    const storage = fakeStorage({
      'artifacts/S01': [
        '需求卡-WI-001-v0.1.json',
        '需求卡-WI-001-v1.5.json',
        '需求卡-WI-001-v1.7.json',
        '验收场景-WI-001-v1.0.json',
        '需求卡-WI-002-v0.1.json',
        '需求卡-WI-001-v1.0.md',
      ],
      'artifacts/S02': ['设计说明-WI-001-v1.5.json'],
    });
    const result = await scanOrphanArtifacts(storage, new Set());
    expect(result.map(item => item.workItemId)).toEqual(['WI-001', 'WI-002']);
    const wi001 = result[0];
    const s02 = wi001.stages.find(stage => stage.stage === 'S02');
    const requirement = wi001.stages.find(stage => stage.family === '需求卡');
    const scenario = wi001.stages.find(stage => stage.family === '验收场景');
    expect(requirement?.files).toBe(3);
    expect(requirement?.latestVersion).toBe('v1.7');
    expect(requirement?.latestFile).toBe('artifacts/S01/需求卡-WI-001-v1.7.json');
    expect(scenario?.files).toBe(1);
    expect(s02?.latestVersion).toBe('v1.5');
    // md 导出件不计入计数与版本
    expect(wi001.stages.every(stage => !/\.md$/.test(stage.latestFile))).toBe(true);
  });

  it('跳过已登记工作项', async () => {
    const storage = fakeStorage({
      'artifacts/S01': ['需求卡-WI-001-v1.0.json', '需求卡-WI-002-v0.1.json'],
    });
    const result = await scanOrphanArtifacts(storage, new Set(['WI-001']));
    expect(result.map(item => item.workItemId)).toEqual(['WI-002']);
  });

  it('空目录/无产物返回空列表', async () => {
    const storage = fakeStorage({});
    const result = await scanOrphanArtifacts(storage, new Set());
    expect(result).toEqual([]);
  });
});