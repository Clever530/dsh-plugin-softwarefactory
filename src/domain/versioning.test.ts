/**
 * 版本编号与配置管理测试（§8.3 版本号规则；RC-014；§8.4 基线；§8.2/REQ-014 发布）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import { CmService } from './cm-service.js';
import {
  confirmedVersion, majorBump, minorBump, nextDraftVersion, parseVersion,
} from './artifact-service.js';
import { ArtifactService } from './artifact-service.js';
import { ValidationError } from '../core/errors.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-version-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function makeServices(root: string): { storage: FileStorageAdapter; bus: EventBus; artifacts: ArtifactService; cm: CmService } {
  const storage = new FileStorageAdapter(root);
  const bus = new EventBus();
  const artifacts = new ArtifactService(storage, bus, { now: () => '2026-12-26T01:00:00.000Z' });
  const cm = new CmService(storage, bus, { now: () => '2026-12-26T01:00:00.000Z' });
  return { storage, bus, artifacts, cm };
}

describe('版本号规则（§8.3/RC-014）', () => {
  it('parseVersion/nextDraftVersion：v0.n 草稿递增', () => {
    expect(parseVersion('v0.1')).toEqual({ major: 0, minor: 1 });
    expect(parseVersion('v1.0')).toEqual({ major: 1, minor: 0 });
    expect(parseVersion('bad')).toBeNull();
    expect(nextDraftVersion([])).toBe('v0.1');
    expect(nextDraftVersion(['v0.1'])).toBe('v0.2');
    expect(nextDraftVersion(['v0.1', 'v0.3', 'v1.0'])).toBe('v0.4');
  });

  it('确认固化 v1.0；minor/major 递增', () => {
    expect(confirmedVersion()).toBe('v1.0');
    expect(minorBump('v1.0')).toBe('v1.1');
    expect(minorBump('v1.9')).toBe('v1.10');
    expect(majorBump('v1.0')).toBe('v2.0');
    expect(majorBump('v2.3')).toBe('v3.0');
  });

  it('ArtifactService：草稿编号→确认固化→minor/major 修订（只增不改）', async () => {
    const { artifacts } = makeServices(makeRoot());
    const d1 = await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'a', kind: 'draft', author: 'agent' });
    const d2 = await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'b', kind: 'draft', author: 'agent' });
    expect(d1.version).toBe('v0.1');
    expect(d2.version).toBe('v0.2');
    expect(d1.frozen).toBe(false);

    const confirmed = await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'c', kind: 'confirm', author: 'user' });
    expect(confirmed.version).toBe('v1.0');
    expect(confirmed.frozen).toBe(true);
    expect(confirmed.kind).toBe('confirmed');

    // 重复确认拒绝（版本号只增不改）。
    await expect(artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'd', kind: 'confirm', author: 'user' })).rejects.toThrow(ValidationError);

    const minor = await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'e', kind: 'minor', author: 'agent' });
    expect(minor.version).toBe('v1.1');
    const major = await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'f', kind: 'major', author: 'agent' });
    expect(major.version).toBe('v2.0');

    // 未确认产物不能 minor/major 修订。
    await expect(artifacts.createVersion({ artifactId: 'fresh', stageId: 'S01', workItemId: 'WI-001', content: 'x', kind: 'minor', author: 'a' })).rejects.toThrow(ValidationError);

    const entry = await artifacts.listVersions('card');
    expect(entry?.versions.map(version => version.version)).toEqual(['v0.1', 'v0.2', 'v1.0', 'v1.1', 'v2.0']);
    expect(await artifacts.latestVersion('card')).toBe('v2.0');
    expect(await artifacts.readVersion('card', 'v1.0')).toBe('c');
  });

  it('contentBuilder 在版本号确定后渲染（模板头含版本号）', async () => {
    const { artifacts } = makeServices(makeRoot());
    const version = await artifacts.createVersion({
      artifactId: 'card', stageId: 'S01', workItemId: 'WI-001',
      contentBuilder: (v: string) => `# 需求卡 ${v}`, kind: 'draft', author: 'agent',
    });
    expect(version.version).toBe('v0.1');
    expect(await artifacts.readVersion('card', 'v0.1')).toBe('# 需求卡 v0.1');
  });

  it('minor 修订基线=最新确认版本（多确认版本取首缺陷修复，CR-005 执行实测）', async () => {
    const root = makeRoot();
    const { artifacts, storage } = makeServices(root);
    // 模拟多确认版本注册表（v1.0/v1.2 CR 固化实际形态）。
    await storage.writeJson('process/artifacts/card.json', {
      artifactId: 'card', stageId: 'S01', workItemId: 'WI-001',
      versions: [
        { version: 'v1.0', kind: 'confirmed', path: 'artifacts/S01/card-v1.0.json', frozen: true, createdAt: '', createdBy: '' },
        { version: 'v1.2', kind: 'confirmed', path: 'artifacts/S01/card-v1.2.json', frozen: true, createdAt: '', createdBy: '' },
      ],
    });
    const minor = await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'x', kind: 'minor', author: 'agent' });
    expect(minor.version).toBe('v1.3');
  });

  it('版本号冲突拒绝（§8.3 禁覆盖）', async () => {
    const root = makeRoot();
    const { artifacts, storage } = makeServices(root);
    await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'a', kind: 'confirm', author: 'user' });
    await storage.writeText('artifacts/S01/card-v1.1.json', '{}');
    await expect(artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'b', kind: 'minor', author: 'agent' })).rejects.toThrow(ValidationError);
  });
});

describe('配置项版本只增不改（§8.1/§8.3）', () => {
  it('registerCI 重复登记拒绝；bumpVersion 只增', async () => {
    const { cm } = makeServices(makeRoot());
    const item = await cm.registerCI({ name: 'waterfall-5', type: 'template', owner: 'user', currentVersion: 'v1.0' });
    expect(item.ciId).toBe('CI-waterfall-5');
    await expect(cm.registerCI({ name: 'waterfall-5', type: 'template', owner: 'user', currentVersion: 'v1.1' })).rejects.toThrow(ValidationError);
    const bumped = await cm.bumpVersion('CI-waterfall-5', 'v1.1', '更新');
    expect(bumped.currentVersion).toBe('v1.1');
    await expect(cm.bumpVersion('CI-waterfall-5', 'v0.9')).rejects.toThrow(ValidationError);
    await expect(cm.bumpVersion('CI-waterfall-5', 'v1.0')).rejects.toThrow(ValidationError);
  });
});

describe('基线（§8.4）', () => {
  it('创建条件：关联产物全部已确认 + 无未决致命意见', async () => {
    const { artifacts, cm } = makeServices(makeRoot());
    await artifacts.createVersion({ artifactId: 'card', stageId: 'S01', workItemId: 'WI-001', content: 'c', kind: 'confirm', author: 'user' });
    const confirmedOnly = new CmService(cm['storage'] as FileStorageAdapter, new EventBus(), {
      now: () => '2026-12-26T01:00:00.000Z',
      isVersionConfirmed: async (artifactId, version) => {
        const entry = await artifacts.listVersions(artifactId);
        const found = entry?.versions.find(candidate => candidate.version === version);
        return found?.kind === 'confirmed';
      },
    });
    const baseline = await confirmedOnly.createBaseline({ basis: 'DE-1 用户确认', artifactVersions: ['card@v1.0'], createdBy: 'user' });
    expect(baseline.baselineId).toBe('B1');

    // 未确认版本拒绝入基线。
    await artifacts.createVersion({ artifactId: 'draft-only', stageId: 'S02', workItemId: 'WI-001', content: 'x', kind: 'draft', author: 'agent' });
    await expect(confirmedOnly.createBaseline({ basis: 'DE-2', artifactVersions: ['draft-only@v0.1'], createdBy: 'user' })).rejects.toThrow(ValidationError);
  });

  it('未决致命意见阻塞基线', async () => {
    const root = makeRoot();
    const { cm } = makeServices(root);
    const blocked = new CmService(new FileStorageAdapter(root), new EventBus(), {
      now: () => '2026-12-26T01:00:00.000Z',
      hasOpenFatalOpinions: async () => true,
    });
    await expect(blocked.createBaseline({ basis: 'DE-1', artifactVersions: ['card@v1.0'], createdBy: 'user' })).rejects.toThrow(ValidationError);
  });

  it('基线不可原地修改：同 id 二次创建拒绝；编号递增', async () => {
    const { cm } = makeServices(makeRoot());
    await cm.createBaseline({ baselineId: 'B1', basis: 'DE-1', artifactVersions: ['a@v1.0'], createdBy: 'user' });
    await expect(cm.createBaseline({ baselineId: 'B1', basis: 'DE-2', artifactVersions: ['a@v1.1'], createdBy: 'user' })).rejects.toThrow(ValidationError);
    const second = await cm.createBaseline({ basis: 'DE-2', artifactVersions: ['a@v1.1'], createdBy: 'user' });
    expect(second.baselineId).toBe('B2');
  });

  it('compare 输出差异清单', async () => {
    const { cm } = makeServices(makeRoot());
    await cm.createBaseline({ baselineId: 'B1', basis: 'DE-1', artifactVersions: ['a@v1.0', 'b@v1.0'], createdBy: 'user' });
    await cm.createBaseline({ baselineId: 'B2', basis: 'DE-2', artifactVersions: ['b@v1.0', 'c@v1.0'], createdBy: 'user' });
    const diff = await cm.compare('B1', 'B2');
    expect(diff.onlyInA).toEqual(['a@v1.0']);
    expect(diff.onlyInB).toEqual(['c@v1.0']);
    expect(diff.common).toEqual(['b@v1.0']);
  });
});

describe('发布（§8.2/§8.3/REQ-014）', () => {
  it('RL-<NNN> 顺序号；无单独授权记录拒绝发布', async () => {
    const root = makeRoot();
    const { cm, storage } = makeServices(root);
    await storage.writeText('snapshots/file-a.txt', 'content-a');
    await expect(cm.publishRelease({
      notes: 'n', includedVersions: ['a@v1.0'], releasedBy: 'user', authorizationRef: '',
      snapshotFiles: [{ source: 'snapshots/file-a.txt' }],
    })).rejects.toThrow(ValidationError);

    const release = await cm.publishRelease({
      tag: 'v1.0.0', notes: '首个发布', includedVersions: ['a@v1.0'], releasedBy: 'user',
      authorizationRef: 'AUTH-001 用户单独授权', snapshotFiles: [{ source: 'snapshots/file-a.txt' }],
    });
    expect(release.releaseId).toBe('RL-001');
    expect(release.tag).toBe('v1.0.0');
    const second = await cm.publishRelease({
      notes: 'n2', includedVersions: ['a@v1.1'], releasedBy: 'user', authorizationRef: 'AUTH-002',
      snapshotFiles: [{ source: 'snapshots/file-a.txt' }],
    });
    expect(second.releaseId).toBe('RL-002');
    const releases = await cm.listReleases();
    expect(releases.map(item => item.releaseId)).toEqual(['RL-001', 'RL-002']);
  });

  it('快照源缺失 → 报错（不静默跳过）', async () => {
    const { cm } = makeServices(makeRoot());
    await expect(cm.publishRelease({
      notes: 'n', includedVersions: [], releasedBy: 'u', authorizationRef: 'AUTH-1',
      snapshotFiles: [{ source: 'snapshots/missing.txt' }],
    })).rejects.toThrow();
  });
});
