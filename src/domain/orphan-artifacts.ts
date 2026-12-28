/**
 * sf-domain · Orphan artifacts scan（2026-12-29 用户 bug 报告① 产品加固）：
 * 示范副本/部分迁移工程常见「artifacts 有文档、process/workitems 无登记」——引擎/面板/总览
 * 的工作项驱动视图全部识别为零，既有文档成为「孤儿」被静默展示为空。
 * 本模块只读扫描 artifacts/<stage>/ 按文件名（家族-WI-xxx-vN.N.json）聚合既有文档，
 * 返回未登记进 process/workitems（indexedIds）的 WI 摘要，供面板「未索引已有文档」展示
 * 与 routes 层一键索引动作（写副作用由 engine.createWorkItem 承担，本模块零写）。
 */
import type { StorageAdapter } from '../core/storage-interface.js';

export interface OrphanStageSummary {
  stage: string;
  /** 产物家族前缀（需求卡、验收场景、设计说明、测试*、验收* 等）。 */
  family: string;
  /** JSON 真源文件数（md 导出件不计版本计数）。 */
  files: number;
  /** 最高版本号（vN.N 数值比较）。 */
  latestVersion: string;
  /** 最高版本真源相对路径（stageRefs 回写/展示用）。 */
  latestFile: string;
}

export interface OrphanSummary {
  workItemId: string;
  stages: OrphanStageSummary[];
}

/** 产物文件名真源形态：家族-WI-xxx-vN.N.json（md 为导出件，不计入索引计数）。 */
const ARTIFACT_NAME = /^(.+?)-(WI-\d+)-v(\d+)\.(\d+)\.json$/;
const SCAN_STAGES = ['S01', 'S02', 'S03', 'S04', 'S05'];

function versionKey(major: number, minor: number): [number, number] {
  return [major, minor];
}

/**
 * 扫描孤儿文档：indexedIds 之外的 WI 聚合返回（按 WI id 排序；阶段按 S01→S05）。
 * 同一阶段同一家族多版本：计数全部真源，版本取最高。
 */
export async function scanOrphanArtifacts(storage: StorageAdapter, indexedIds: Set<string>): Promise<OrphanSummary[]> {
  const acc = new Map<string, Map<string, { family: string; files: number; major: number; minor: number; latestFile: string }>>();
  for (const stage of SCAN_STAGES) {
    const names = await storage.listDir(`artifacts/${stage}`).catch(() => [] as string[]);
    for (const name of names) {
      const match = ARTIFACT_NAME.exec(name);
      if (!match) continue;
      const family = match[1] as string;
      const workItemId = match[2] as string;
      if (indexedIds.has(workItemId)) continue;
      const major = Number.parseInt(match[3] as string, 10);
      const minor = Number.parseInt(match[4] as string, 10);
      let stages = acc.get(workItemId);
      if (!stages) { stages = new Map(); acc.set(workItemId, stages); }
      const entry = stages.get(family);
      if (!entry) {
        stages.set(family, {
          family,
          files: 1,
          major,
          minor,
          latestFile: `artifacts/${stage}/${name}`,
        });
      } else if (versionKey(major, minor) > versionKey(entry.major, entry.minor)) {
        entry.files += 1;
        entry.major = major;
        entry.minor = minor;
        entry.latestFile = `artifacts/${stage}/${name}`;
      } else {
        entry.files += 1;
      }
    }
  }
  const result: OrphanSummary[] = [];
  for (const workItemId of [...acc.keys()].sort()) {
    const stages = acc.get(workItemId) as Map<string, { family: string; files: number; major: number; minor: number; latestFile: string }>;
    result.push({
      workItemId,
      stages: [...stages.values()]
        .map(entry => ({
          stage: entry.latestFile.split('/')[1] as string,
          family: entry.family,
          files: entry.files,
          latestVersion: `v${entry.major}.${entry.minor}`,
          latestFile: entry.latestFile,
        }))
        .sort((a, b) => a.stage.localeCompare(b.stage)),
    });
  }
  return result;
}
