/**
 * sf-domain · ArtifactService（设计 §3.4：模板渲染、编号（REQ-SC 体系）、版本管理 §8.3；
 * JSON→MD 导出 REQ-019/CR-001：exportRecordMarkdown 覆盖四类记录，仅用户发起，导出产生 ExportRecord 写审计）。
 */
import type {
  AcceptanceScenario, ArtifactVersion, AuditEvent, Evidence, ExportRecord, FiveStateVerdict, JsonValue, Run, WorkItem,
} from '../core/types.js';
import { AUDIT_ACTIONS, type StorageAdapter } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import { NotFoundError, ValidationError } from '../core/errors.js';
import type { ScenarioVerdict, TestReport } from './five-state.js';

/** §8.3 版本编号规则（RC-014：只增不改）。 */
export function parseVersion(version: string): { major: number; minor: number } | null {
  const match = /^v(\d+)\.(\d+)$/.exec(version);
  if (!match) return null;
  return { major: Number.parseInt(match[1] as string, 10), minor: Number.parseInt(match[2] as string, 10) };
}

/** 草稿/候选修订：v0.<n> 递增。 */
export function nextDraftVersion(existing: string[]): string {
  let max = 0;
  for (const version of existing) {
    const parsed = parseVersion(version);
    if (parsed && parsed.major === 0) max = Math.max(max, parsed.minor);
  }
  return `v0.${max + 1}`;
}

/** 评审确认固化：v1.0。 */
export function confirmedVersion(): string {
  return 'v1.0';
}

/** 确认后非破坏性修改：minor+1。 */
export function minorBump(version: string): string {
  const parsed = parseVersion(version);
  if (!parsed) throw new ValidationError([`not a version: ${version}`]);
  if (parsed.major === 0) throw new ValidationError([`draft ${version} cannot minor-bump; confirm to v1.0 first (§8.3)`]);
  return `v${parsed.major}.${parsed.minor + 1}`;
}

/** 确认后破坏性修改：major+1，minor 归零。 */
export function majorBump(version: string): string {
  const parsed = parseVersion(version);
  if (!parsed) throw new ValidationError([`not a version: ${version}`]);
  return `v${parsed.major + 1}.0`;
}

export interface ArtifactRegistryEntry {
  artifactId: string;
  stageId: string;
  workItemId: string;
  versions: Array<{
    version: string;
    kind: ArtifactVersion['kind'];
    path: string;
    frozen: boolean;
    createdAt: string;
    createdBy: string;
    dialogRef?: string;
  }>;
}

export interface ExportableRecord {
  recordType: 'requirement' | 'design' | 'test-record' | 'acceptance';
  id: string;
  version: string;
  title: string;
}

export interface ArtifactServiceOptions {
  actor?: string;
  role?: string;
  now?: () => string;
}

export class ArtifactService {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: ArtifactServiceOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.actor = options?.actor ?? 'sf-artifact-service';
    this.role = options?.role ?? 'agent(artifact-service)';
    this.now = options?.now ?? (() => new Date().toISOString());
  }

  private registryPath(artifactId: string): string {
    return `process/artifacts/${artifactId}.json`;
  }

  /** 列出版本（注册表 + 文件系统双来源；注册表缺失时从文件重建——索引可重建 §9.4）。 */
  async listVersions(artifactId: string): Promise<ArtifactRegistryEntry | null> {
    const loaded = await this.storage.readJson<ArtifactRegistryEntry>(this.registryPath(artifactId));
    if (loaded) return loaded.data;
    // 从 artifacts/<stageId>/<artifactId>-v*.md 重建。
    for (const stageDir of await this.storage.listDir('artifacts')) {
      const files = await this.storage.listDir(`artifacts/${stageDir}`);
      const pattern = new RegExp(`^${escapeRegExp(artifactId)}-(v\\d+\\.\\d+)\\.md$`);
      const versions: ArtifactRegistryEntry['versions'] = [];
      for (const file of files) {
        const match = pattern.exec(file);
        if (match && match[1]) {
          versions.push({
            version: match[1],
            kind: 'draft',
            path: `artifacts/${stageDir}/${file}`,
            frozen: false,
            createdAt: '',
            createdBy: '',
          });
        }
      }
      if (versions.length > 0) {
        versions.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }));
        return { artifactId, stageId: stageDir, workItemId: '', versions };
      }
    }
    return null;
  }

  async createVersion(input: {
    artifactId: string;
    stageId: string;
    workItemId: string;
    content?: string;
    contentBuilder?: (version: string) => string;
    kind: 'draft' | 'confirm' | 'minor' | 'major';
    author: string;
    dialogRef?: string;
    frozen?: boolean;
  }): Promise<ArtifactVersion> {
    const existing = await this.listVersions(input.artifactId);
    const existingVersions = existing?.versions.map(entry => entry.version) ?? [];
    let version: string;
    let kind: ArtifactVersion['kind'];
    if (input.kind === 'draft') {
      version = nextDraftVersion(existingVersions);
      kind = 'draft';
    } else if (input.kind === 'confirm') {
      if (existingVersions.includes(confirmedVersion())) {
        throw new ValidationError([`${input.artifactId}: already confirmed at ${confirmedVersion()} (§8.3 版本号只增不改)`]);
      }
      version = confirmedVersion();
      kind = 'confirmed';
    } else {
      const confirmed = existingVersions.find(entry => parseVersion(entry) && parseVersion(entry)!.major >= 1);
      if (!confirmed) throw new ValidationError([`${input.artifactId}: no confirmed version to revise (§8.3)`]);
      version = input.kind === 'minor' ? minorBump(confirmed) : majorBump(confirmed);
      kind = input.kind === 'minor' ? 'minor-revision' : 'major-revision';
    }
    const at = this.now();
    const filePath = `artifacts/${input.stageId}/${input.artifactId}-${version}.md`;
    let content = input.content;
    if (content === undefined) {
      if (!input.contentBuilder) throw new ValidationError([`${input.artifactId}: content or contentBuilder required`]);
      content = input.contentBuilder(version);
    }
    await this.storage.writeText(filePath, content);
    const record: ArtifactVersion = {
      artifactId: input.artifactId,
      version,
      kind,
      stageId: input.stageId,
      workItemId: input.workItemId,
      path: filePath,
      contentRef: filePath,
      frozen: input.frozen ?? input.kind === 'confirm',
      createdAt: at,
      createdBy: input.author,
      dialogRef: input.dialogRef,
    };
    const entry: ArtifactRegistryEntry = existing ?? {
      artifactId: input.artifactId,
      stageId: input.stageId,
      workItemId: input.workItemId,
      versions: [],
    };
    const revision = existing ? await this.storage.readRevision(this.registryPath(input.artifactId)) : 0;
    entry.versions.push({
      version: record.version,
      kind: record.kind,
      path: record.path,
      frozen: record.frozen,
      createdAt: record.createdAt,
      createdBy: record.createdBy,
      dialogRef: record.dialogRef,
    });
    await this.storage.writeJson(this.registryPath(input.artifactId), entry, input.kind === 'draft' && existing ? revision : null);
    await this.audit(AUDIT_ACTIONS.artifactVersion, `${input.artifactId}@${version}`, undefined, `kind=${kind} path=${filePath}`, `author=${input.author}`, input.dialogRef);
    this.eventBus.emit('artifact.versioned', { artifactId: input.artifactId, version }, at);
    return record;
  }

  async readVersion(artifactId: string, version: string): Promise<string | null> {
    const entry = await this.listVersions(artifactId);
    const found = entry?.versions.find(candidate => candidate.version === version);
    if (!found) return null;
    return this.storage.readText(found.path);
  }

  async latestVersion(artifactId: string): Promise<string | null> {
    const entry = await this.listVersions(artifactId);
    if (!entry || entry.versions.length === 0) return null;
    return entry.versions[entry.versions.length - 1]?.version ?? null;
  }

  /**
   * JSON→MD 导出（REQ-019/CR-001）：四类记录——需求（需求卡）/设计（设计说明）/测试记录（Run+Evidence+报告）/验收记录（场景+结论）。
   * 仅用户发起（工具/面板/对话指令触发）；导出产生 ExportRecord 写入审计；内容与源一致（RC-017）。
   */
  async exportRecordMarkdown(input: {
    recordType: ExportRecord['recordType'];
    id: string;
    version: string;
    exporter: string;
    outputPath?: string;
    dialogRef?: string;
  }): Promise<ExportRecord> {
    let content: string;
    if (input.recordType === 'requirement' || input.recordType === 'design') {
      const source = await this.readVersion(input.id, input.version);
      if (source === null) throw new NotFoundError(`artifact ${input.recordType}`, `${input.id}@${input.version}`);
      content = source;
    } else if (input.recordType === 'test-record') {
      content = await this.renderTestRecordMarkdown(input.id, input.version);
    } else {
      content = await this.renderAcceptanceMarkdown(input.id, input.version);
    }
    const outputPath = input.outputPath ?? `exports/${input.recordType}-${input.id}-${input.version}.md`;
    await this.storage.writeText(outputPath, content);
    const at = this.now();
    const record: ExportRecord = {
      exportId: `EX-${Date.now().toString(36)}`,
      recordType: input.recordType,
      id: input.id,
      targetVersion: input.version,
      outputPath,
      exporter: input.exporter,
      at,
      dialogRef: input.dialogRef,
    };
    await this.audit(AUDIT_ACTIONS.exportMarkdown, `${input.recordType}:${input.id}@${input.version}`, undefined, outputPath, `exporter=${input.exporter}（REQ-019 按需导出）`, input.dialogRef);
    return record;
  }

  private async renderTestRecordMarkdown(workItemId: string, version: string): Promise<string> {
    const { runs, evidence, report } = await this.collectTestRecords(workItemId);
    const verdictLines = report.verdicts.map(verdict =>
      `| ${verdict.scenarioId} | ${verdictLabel(verdict.verdict)} | ${verdict.gap ?? '-'} | ${verdict.runRefs.join(', ') || '-'} | ${verdict.evidenceRefs.join(', ') || '-'} |`);
    return [
      `# 测试记录导出 ${workItemId} ${version}`,
      '',
      `> REQ-019 按需导出；源：Run/Evidence 记录（process/stages/${workItemId}-*/）。构建版本：${report.buildVersion}；环境：${report.environment}。`,
      '',
      '## 五态结论',
      '',
      '| 场景 | 状态 | 缺口/说明 | Run | Evidence |',
      '| --- | --- | --- | --- | --- |',
      ...verdictLines,
      '',
      '## Run 记录',
      '',
      '| runId | kind | result | startedAt |',
      '| --- | --- | --- | --- |',
      ...runs.map(run => `| ${run.runId} | ${run.kind} | ${run.result} | ${run.startedAt} |`),
      '',
      '## 证据',
      '',
      '| evidenceId | scenario | build | actualResult | pendingReview |',
      '| --- | --- | --- | --- | --- |',
      ...evidence.map(item => `| ${item.evidenceId} | ${item.scenarioId ?? '-'} | ${item.buildVersion} | ${item.actualResult.slice(0, 80)} | ${item.pendingReview ? '是（待复查）' : '否'} |`),
      '',
    ].join('\n');
  }

  private async renderAcceptanceMarkdown(workItemId: string, version: string): Promise<string> {
    const workItem = await this.storage.readJson<WorkItem>(`process/workitems/${workItemId}.json`);
    if (!workItem) throw new NotFoundError('workitem', workItemId);
    const scenarioFiles = (await this.storage.listDir('artifacts/S01')).filter(name => name.includes(workItemId));
    const decisions = Object.entries(workItem.data.stageRefs)
      .filter(([key]) => key.startsWith('S'))
      .map(([stageId, refs]) => {
        const list = (refs.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
        return list.map(decision => `| ${stageId} | ${String(decision.decision ?? '')} | ${String(decision.decider ?? '')} | ${String(decision.dialogRef ?? decision.comment ?? '')} |`);
      })
      .flat();
    return [
      `# 验收记录导出 ${workItemId} ${version}`,
      '',
      `> REQ-019 按需导出；源：验收场景文件 + 阶段确认记录。场景文件：${scenarioFiles.join(', ') || '（见 artifacts/S01/）'}。`,
      '',
      '## 验收场景',
      '',
      `工作项场景编号：${workItem.data.scenarioIds.join(', ')}`,
      '',
      '## 确认/验收决定记录',
      '',
      '| 阶段 | 决定 | 决定人 | 引用/备注 |',
      '| --- | --- | --- | --- |',
      ...decisions,
      '',
    ].join('\n');
  }

  /** 归集 Run/Evidence 并计算五态（S04 执行器与导出共用）。 */
  async collectTestRecords(workItemId: string): Promise<{
    runs: Run[]; evidence: Evidence[]; report: TestReport;
  }> {
    const { computeScenarioVerdict, buildTestReport } = await import('./five-state.js');
    const stageDirs = (await this.storage.listDir('process/stages')).filter(name => name.startsWith(`${workItemId}-`));
    const runs: Run[] = [];
    const evidence: Evidence[] = [];
    for (const dir of stageDirs) {
      for (const name of await this.storage.listDir(`process/stages/${dir}/runs`)) {
        if (!name.endsWith('.json')) continue; // .rev 边车等辅助文件不参与归集。
        const loaded = await this.storage.readJson<Run>(`process/stages/${dir}/runs/${name}`);
        if (loaded) runs.push(loaded.data);
      }
      for (const name of await this.storage.listDir(`process/stages/${dir}/evidence`)) {
        if (!name.endsWith('.json')) continue;
        const loaded = await this.storage.readJson<Evidence>(`process/stages/${dir}/evidence/${name}`);
        if (loaded) evidence.push(loaded.data);
      }
    }
    const workItem = await this.storage.readJson<WorkItem>(`process/workitems/${workItemId}.json`);
    const buildVersion = String(workItem?.data.stageRefs.__build?.version ?? 'unbound');
    const scenarios: AcceptanceScenario[] = [];
    // 场景定义来自验收场景产物（MD 冻结表）；M0 以 scenarioIds 占位，S04 执行器提供完整定义。
    for (const scenarioId of workItem?.data.scenarioIds ?? []) {
      scenarios.push({
        scenarioId,
        workItemId,
        precondition: '',
        action: '',
        expected: '',
        verifyMethod: '',
        confirmedVersion: 'v1.2',
        frozen: true,
      });
    }
    const verdicts = scenarios.map(scenario => computeScenarioVerdict(scenario, runs, evidence, {
      buildVersion,
      environment: 'unit-test',
      now: this.now(),
    }));
    const report = buildTestReport({
      workItemId,
      buildVersion,
      environment: 'unit-test',
      now: this.now(),
      scenarios,
      runs,
      evidence,
      verdicts,
    });
    return { runs, evidence, report };
  }

  /** 面板/工具用：可导出记录清单（REQ-019：按需选择，不自动导出）。 */
  async listExportables(): Promise<ExportableRecord[]> {
    const result: ExportableRecord[] = [];
    const artifactNames = await this.storage.listDir('process/artifacts');
    for (const name of artifactNames) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<ArtifactRegistryEntry>(`process/artifacts/${name}`);
      if (!loaded) continue;
      const entry = loaded.data;
      const latest = entry.versions[entry.versions.length - 1];
      if (!latest) continue;
      const recordType = entry.stageId === 'S01' ? 'requirement' : entry.stageId === 'S02' ? 'design' : null;
      if (recordType) result.push({ recordType, id: entry.artifactId, version: latest.version, title: entry.artifactId });
    }
    const workItemNames = await this.storage.listDir('process/workitems');
    for (const name of workItemNames) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      result.push({ recordType: 'test-record', id, version: 'current', title: `${id} 测试记录` });
      result.push({ recordType: 'acceptance', id, version: 'current', title: `${id} 验收记录` });
    }
    return result;
  }

  private async audit(action: string, object: string, before: string | undefined, after: string | undefined, reason: string | undefined, dialogRef: string | undefined): Promise<void> {
    const event: AuditEvent = {
      ts: this.now(), actor: this.actor, role: this.role, action, object,
      before: before ?? '', after: after ?? '', reason: reason ?? '', dialogRef: dialogRef ?? '',
    };
    await this.storage.appendAudit(event);
    this.eventBus.emit('audit.appended', { action, object }, event.ts);
  }
}

function verdictLabel(verdict: FiveStateVerdict): string {
  const labels: Record<FiveStateVerdict, string> = {
    passed: '已通过', failed: '失败', unverified: '未验证', 'static-pass': '静态分析通过', waived: '人工豁免',
  };
  return labels[verdict];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export type { ScenarioVerdict };
