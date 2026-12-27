/**
 * sf-core · 存储接口定义（§9.4：文件+git 后端；原子写+revision 乐观锁；索引可重建；审计追加式；可迁移导出）。
 * 实现由 sf-storage 提供并注入（依赖方向 §11.2：存储实现 core 接口）。
 * revision 语义：每个 JSON 文档旁挂 <path>.rev 计数文件；写已有文档须带 expectedRevision，
 * 不符抛 RevisionConflictError（工具返回带 revision 乐观锁，§10.1）。
 */
import type { AuditEvent, JsonValue } from './types.js';

export interface StorageReadResult<T> {
  data: T;
  revision: number;
}

export interface ExportOptions {
  /** 默认排除原始私聊/凭据/敏感运行日志（§3.5/§9.4）。 */
  excludePrivateChat?: boolean;
  excludeCredentials?: boolean;
  excludeSensitiveLogs?: boolean;
}

export interface StorageAdapter {
  /** 读 JSON 文档；不存在返回 null。 */
  readJson<T>(path: string): Promise<StorageReadResult<T> | null>;
  /** 原子写 JSON（临时文件+rename）+ revision 递增；expectedRevision 不符抛 RevisionConflictError；新建可省略。 */
  writeJson<T>(path: string, data: T, expectedRevision?: number | null): Promise<number>;
  /** 读 revision（不存在=0）。 */
  readRevision(path: string): Promise<number>;
  /** 审计追加（JSON Lines，只追加不修改，§8.6）。 */
  appendAudit(event: AuditEvent): Promise<void>;
  readAudit(options?: { limit?: number }): Promise<AuditEvent[]>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, content: string, expectedRevision?: number | null): Promise<number>;
  exists(path: string): Promise<boolean>;
  mkdirp(path: string): Promise<void>;
  /** 目录下列举（相对名，含子目录名以 / 结尾由实现约定；M0 返回直接子项名）。 */
  listDir(path: string): Promise<string[]>;
  /** 索引可从目录树重建（§9.4 崩溃恢复）。 */
  rebuildIndex(): Promise<void>;
  /** 工程数据可迁移导出（默认排除私聊/凭据/敏感日志）；返回导出目录路径。 */
  exportProject(options?: ExportOptions): Promise<string>;
}

/** 审计动作常量（引擎/服务共用；覆盖 §8.6 所列事件面）。 */
export const AUDIT_ACTIONS = {
  stageGate: 'stage.gate',
  stageTransition: 'stage.transition',
  workitemTransition: 'workitem.transition',
  artifactVersion: 'artifact.version',
  exportMarkdown: 'artifact.export-markdown',
  reviewOpinion: 'review.opinion',
  reviewDecision: 'review.decision',
  revision: 'review.revision',
  changeRequest: 'change.request',
  changeApproval: 'change.approval',
  changeExecution: 'change.execution',
  baselineCreated: 'baseline.create',
  releaseCreated: 'release.create',
  previewCreated: 'preview.create',
  previewChanged: 'preview.change',
  previewAck: 'preview.ack',
  feedback: 'preview.feedback',
  runRecorded: 'run.recorded',
  evidenceRecorded: 'evidence.recorded',
  evidenceStale: 'evidence.stale',
  budgetExceeded: 'budget.exceeded',
  redline: 'redline.raised',
  humanTakeover: 'stage.human-mode',
  stageSkipped: 'stage.skipped',
  projectInit: 'project.init',
  projectCreate: 'project.create',
  projectSelect: 'project.select',
  projectRemove: 'project.remove',
  openCodeDir: 'workspace.open-code-dir',
  stageDispatch: 'workspace.dispatch-stage',
  suggestionJump: 'workspace.suggestion-jump',
  materialDenied: 'material.denied',
  materialExpansion: 'material.expansion',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export function jsonEqual(a: JsonValue, b: JsonValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
