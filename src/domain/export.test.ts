/**
 * JSON→MD 导出测试（REQ-019/CR-001/RC-017：四类记录按需导出；内容与源一致；导出留审计）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import { ArtifactService } from './artifact-service.js';
import { NotFoundError } from '../core/errors.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-export-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function makeServices(root: string): { storage: FileStorageAdapter; bus: EventBus; artifacts: ArtifactService } {
  const storage = new FileStorageAdapter(root);
  const bus = new EventBus();
  const artifacts = new ArtifactService(storage, bus, { now: () => '2026-12-26T01:00:00.000Z' });
  return { storage, bus, artifacts };
}

describe('需求/设计导出（RC-017 内容与源一致）', () => {
  it('需求卡导出：MD 文件存在且内容与源版本一致', async () => {
    const root = makeRoot();
    const { artifacts, storage } = makeServices(root);
    await artifacts.createVersion({ artifactId: 'requirement-card-WI-001', stageId: 'S01', workItemId: 'WI-001', content: '# 需求卡 v1.0\n\n目标：x\n', kind: 'confirm', author: 'user' });
    const record = await artifacts.exportRecordMarkdown({
      recordType: 'requirement', id: 'requirement-card-WI-001', version: 'v1.0', exporter: 'user', dialogRef: 'conv:1',
    });
    expect(record.recordType).toBe('requirement');
    expect(existsSync(path.join(root, record.outputPath))).toBe(true);
    const exported = readFileSync(path.join(root, record.outputPath), 'utf8');
    expect(exported).toBe('# 需求卡 v1.0\n\n目标：x\n');
  });

  it('导出未存在版本 → NotFoundError（不静默）', async () => {
    const { artifacts } = makeServices(makeRoot());
    await expect(artifacts.exportRecordMarkdown({
      recordType: 'requirement', id: 'nope', version: 'v1.0', exporter: 'u',
    })).rejects.toThrow(NotFoundError);
  });

  it('导出产生 ExportRecord 审计（REQ-019 用户发起留痕）', async () => {
    const { artifacts, storage } = makeServices(makeRoot());
    await artifacts.createVersion({ artifactId: 'design-spec-WI-001', stageId: 'S02', workItemId: 'WI-001', content: '# 设计', kind: 'confirm', author: 'user' });
    await artifacts.exportRecordMarkdown({ recordType: 'design', id: 'design-spec-WI-001', version: 'v1.0', exporter: 'user' });
    const audit = await storage.readAudit();
    const exportEvents = audit.filter(event => event.action === 'artifact.export-markdown');
    expect(exportEvents).toHaveLength(1);
    expect(exportEvents[0]?.object).toContain('design:design-spec-WI-001@v1.0');
  });

  it('listExportables 列出可导出记录', async () => {
    const root = makeRoot();
    const { artifacts, storage } = makeServices(root);
    await artifacts.createVersion({ artifactId: 'requirement-card-WI-001', stageId: 'S01', workItemId: 'WI-001', content: '# c', kind: 'confirm', author: 'user' });
    await storage.writeJson('process/workitems/WI-001.json', {
      workItemId: 'WI-001', title: 't', goal: 'g', scope: [], invariants: [], startVersion: null,
      scenarioIds: ['SC-001'], riskLevel: 'L2', budget: {}, budgetUsed: { rounds: 0, minutes: 0, tokens: null },
      state: 'confirming', stageStates: {}, stageRefs: {}, createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z',
    });
    const exportables = await artifacts.listExportables();
    expect(exportables.some(item => item.id === 'requirement-card-WI-001')).toBe(true);
    expect(exportables.some(item => item.recordType === 'acceptance' && item.id === 'WI-001')).toBe(true);
  });
});

describe('测试记录/验收记录导出（四类齐备）', () => {
  it('test-record 导出含五态结论表（Run/Evidence 归集）', async () => {
    const root = makeRoot();
    const { artifacts, storage } = makeServices(root);
    await storage.writeText(`process/stages/WI-001-S04/runs/RUN-1.json`, JSON.stringify({
      runId: 'RUN-1', kind: 'test', workItemId: 'WI-001', stageId: 'S04', executor: 'fake',
      inputVersion: 'v0.1', environment: 'node', startedAt: '2026-12-26T00:00:00.000Z', cost: {}, result: 'passed', reportRef: 'r',
    }));
    await storage.writeText(`process/stages/WI-001-S04/evidence/EV-1.json`, JSON.stringify({
      evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001', buildVersion: 'v0.1',
      environment: 'node', actualResult: 'ok', createdAt: '2026-12-26T00:00:00.000Z',
    }));
    await storage.writeJson('process/workitems/WI-001.json', {
      workItemId: 'WI-001', title: 't', goal: 'g', scope: [], invariants: [], startVersion: null,
      scenarioIds: ['SC-001'], riskLevel: 'L2', budget: {}, budgetUsed: { rounds: 0, minutes: 0, tokens: null },
      state: 'verifying', stageStates: { S04: 'running' }, stageRefs: {}, createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z',
    });
    const record = await artifacts.exportRecordMarkdown({ recordType: 'test-record', id: 'WI-001', version: 'v0.1', exporter: 'user' });
    const content = readFileSync(path.join(root, record.outputPath), 'utf8');
    expect(content).toContain('五态结论');
    expect(content).toContain('SC-001');
    expect(content).toContain('RUN-1');
  });

  it('acceptance 导出含验收场景与决定记录', async () => {
    const root = makeRoot();
    const { artifacts, storage } = makeServices(root);
    await storage.writeJson('process/workitems/WI-001.json', {
      workItemId: 'WI-001', title: 't', goal: 'g', scope: [], invariants: [], startVersion: null,
      scenarioIds: ['SC-001', 'SC-002'], riskLevel: 'L2', budget: {}, budgetUsed: { rounds: 0, minutes: 0, tokens: null },
      state: 'previewing', stageStates: {}, stageRefs: { S01: { decisions: [{ decision: 'confirm', decider: 'user', dialogRef: 'conv:1' }] } },
      createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z',
    });
    const record = await artifacts.exportRecordMarkdown({ recordType: 'acceptance', id: 'WI-001', version: 'v1.0', exporter: 'user' });
    const content = readFileSync(path.join(root, record.outputPath), 'utf8');
    expect(content).toContain('SC-001, SC-002');
    expect(content).toContain('conv:1');
  });
});