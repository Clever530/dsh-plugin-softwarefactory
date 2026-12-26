/**
 * CR-004 工作区服务测试：ProjectRegistry（项目登记/新建/选择，设计 §3.4/§3.7）
 * + MaterialPolicy（资料权限矩阵，REQ-036/Q9/Q10）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import { ValidationError } from '../core/errors.js';
import { MaterialPolicy, MATERIAL_WHITELIST } from './material-policy.js';
import { ProjectRegistry, projectSlug } from './project-registry.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-workspace-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('ProjectRegistry（CR-004/REQ-026）', () => {
  it('create：目录骨架+sf.json+登记+审计；list 回读', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root, now: () => '2026-12-26T16:00:00.000Z' });
    const { project: record, created } = await registry.create({ name: '演示项目', dialogRef: 'conv:test' });
    expect(created).toBe(true);
    expect(record.projectId).toBe('演示项目');
    expect(record.rootPath).toBe(path.join(root, '演示项目'));
    // 目录骨架（sf.json/process/artifacts/exports/dialogue/docs）。
    expect(existsSync(path.join(root, '演示项目', 'sf.json'))).toBe(true);
    expect(existsSync(path.join(root, '演示项目', 'process', 'workitems'))).toBe(true);
    expect(existsSync(path.join(root, '演示项目', 'artifacts', 'S01'))).toBe(true);
    expect(existsSync(path.join(root, '演示项目', 'exports', 'history'))).toBe(true);
    expect(existsSync(path.join(root, '演示项目', 'dialogue'))).toBe(true);
    // sf.json 内容（复用项目初始化语义）。
    const sf = JSON.parse(readFileSync(path.join(root, '演示项目', 'sf.json'), 'utf8')) as Record<string, unknown>;
    expect(sf.processModel).toBe('waterfall-5');
    expect(sf.projectRoot).toBe(path.join(root, '演示项目'));
    // 登记 + 审计。
    const list = await registry.list();
    expect(list).toHaveLength(1);
    expect(list[0]?.projectId).toBe('演示项目');
    const auditText = readFileSync(path.join(root, 'process', 'audit.log'), 'utf8');
    expect(auditText).toContain('project.create');
  });

  it('create：rootPath 越出当前工程根拒绝（设计「工作区根下创建项目目录」）', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root });
    await expect(registry.create({ name: '越界', rootPath: path.join(path.dirname(root), 'outside-proj') }))
      .rejects.toThrow(ValidationError);
  });

  it('create：同名 → 关联既有项目（不重复创建）；select：lastOpenedAt 更新+审计；未知 id 拒绝', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root, now: () => '2026-12-26T16:00:00.000Z' });
    const first = await registry.create({ name: '同名项目' });
    expect(first.created).toBe(true);
    expect(first.project.projectId).toBe('同名项目');
    // 同名关联（用户缺陷修复 2）：再次以同名创建不产生重复项目，返回既有项目（created=false）。
    const second = await registry.create({ name: '同名项目' });
    expect(second.created).toBe(false);
    expect(second.project.projectId).toBe('同名项目');
    expect(second.project.rootPath).toBe(first.project.rootPath);
    // 登记表仍只有一条（未重复登记）。
    expect(await registry.list()).toHaveLength(1);
    const selected = await registry.select('同名项目', 'conv:select');
    expect(selected.lastOpenedAt).toBe('2026-12-26T16:00:00.000Z');
    await expect(registry.select('不存在')).rejects.toThrow(ValidationError);
    const auditText = readFileSync(path.join(root, 'process', 'audit.log'), 'utf8');
    expect(auditText).toContain('project.select');
  });

  it('list：无登记表 → 空数组（不报错）', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root });
    expect(await registry.list()).toEqual([]);
  });

  it('remove：仅注销登记（磁盘文件保留，REQ-017 红线）+ 审计 + 未知 id 拒绝', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root, now: () => '2026-12-26T16:00:00.000Z' });
    const { project: record } = await registry.create({ name: '删除项目', dialogRef: 'conv:del' });
    await registry.remove(record.projectId, 'conv:del');
    expect(await registry.list()).toHaveLength(0);
    // 红线：注销登记不删除真实数据——项目目录与磁盘文件保留。
    expect(existsSync(path.join(root, '删除项目', 'sf.json'))).toBe(true);
    const auditText = readFileSync(path.join(root, 'process', 'audit.log'), 'utf8');
    expect(auditText).toContain('project.remove');
    await expect(registry.remove('不存在')).rejects.toThrow(ValidationError);
  });

  it('projectSlug：保持原有名称（含空格等合法字符），非法名如实抛错', () => {
    // 用户缺陷修复 3：空格等合法字符原样保留，不再连字符化。
    expect(projectSlug('My Project')).toBe('My Project');
    expect(projectSlug('  Software Factory  ')).toBe('Software Factory');
    expect(projectSlug('演示项目')).toBe('演示项目');
    // 不满足目录名 / DSH 工作区起名要求的名称如实拒绝（不静默改写）。
    expect(() => projectSlug('  ')).toThrow(ValidationError);
    expect(() => projectSlug('My:Project')).toThrow(ValidationError);
    expect(() => projectSlug('CON')).toThrow(ValidationError);
    expect(() => projectSlug('Trailing.')).toThrow(ValidationError);
  });

  it('create：项目名称带空格 → 保持原名（projectId/目录均含空格，用户缺陷修复 3）', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root, now: () => '2026-12-26T16:00:00.000Z' });
    const { project: record, created } = await registry.create({ name: 'Software Factory' });
    expect(created).toBe(true);
    expect(record.projectId).toBe('Software Factory');
    expect(record.name).toBe('Software Factory');
    expect(record.rootPath).toBe(path.join(root, 'Software Factory'));
    expect(existsSync(path.join(root, 'Software Factory', 'sf.json'))).toBe(true);
  });

  it('remove：可连续删除全部项目至 0（用户缺陷修复 1）', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root, now: () => '2026-12-26T16:00:00.000Z' });
    await registry.create({ name: '项目甲' });
    await registry.create({ name: '项目乙' });
    await registry.create({ name: 'Software Factory' });
    expect(await registry.list()).toHaveLength(3);
    for (const record of await registry.list()) {
      await registry.remove(record.projectId, 'conv:del');
    }
    expect(await registry.list()).toHaveLength(0);
  });
});

describe('MaterialPolicy（CR-004/REQ-036）', () => {
  it('白名单矩阵：各步骤 + 初始聊天总则（Q9）', () => {
    const policy = new MaterialPolicy();
    expect(policy.whitelistFor('requirement-gen')).toEqual(['initial-chat']);
    expect(policy.whitelistFor('design-gen')).toEqual(['initial-chat', 'requirement']);
    expect(policy.whitelistFor('code-gen')).toEqual(['initial-chat', 'design']);
    expect(policy.whitelistFor('test-gen')).toEqual(['initial-chat', 'requirement', 'design']);
    expect(policy.whitelistFor('acceptance')).toEqual(['initial-chat', 'preview', 'feedback']);
    expect(policy.whitelistFor('change')).toEqual(['initial-chat', 'cr', 'baseline', 'history']);
    // 矩阵数据本身（步骤特定资料，不含总则）。
    expect(MATERIAL_WHITELIST['test-gen']).toEqual(['requirement', 'design']);
    expect(policy.isAllowed('test-gen', 'code')).toBe(false);
    expect(policy.isAllowed('any-step' as never, 'initial-chat')).toBe(true);
  });

  it('check：白名单内放行；越权拒绝 + MaterialAccessRecord 审计', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const policy = new MaterialPolicy(storage, new EventBus(), { now: () => '2026-12-26T16:00:00.000Z' });
    const ok = await policy.check('design-gen', ['initial-chat', 'requirement']);
    expect(ok.allowed).toBe(true);
    expect(ok.denied).toEqual([]);
    const denied = await policy.check('code-gen', ['design', 'code', 'requirement'], { dialogRef: 'conv:x' });
    expect(denied.allowed).toBe(false);
    expect(denied.denied).toEqual(['code', 'requirement']);
    expect(denied.record?.whitelist).toEqual(['initial-chat', 'design']);
    const auditText = readFileSync(path.join(root, 'process', 'audit.log'), 'utf8');
    expect(auditText).toContain('material.denied');
    expect(auditText).toContain('denied=code,requirement');
  });

  it('check：测试生成放大到代码——无确认拒绝；有用户确认放行+留痕（Q10）', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const policy = new MaterialPolicy(storage, new EventBus(), { now: () => '2026-12-26T16:00:00.000Z' });
    const without = await policy.check('test-gen', ['requirement', 'design', 'code']);
    expect(without.allowed).toBe(false);
    expect(without.denied).toEqual(['code']);
    const withConfirmation = await policy.check('test-gen', ['requirement', 'design', 'code'], { expansion: { userConfirmationRef: 'conv:confirm-code' } });
    expect(withConfirmation.allowed).toBe(true);
    expect(withConfirmation.record?.expansion?.userConfirmationRef).toBe('conv:confirm-code');
    const auditText = readFileSync(path.join(root, 'process', 'audit.log'), 'utf8');
    expect(auditText).toContain('material.expansion');
    expect(auditText).toContain('conv:confirm-code');
  });

  it('check：未知步骤拒绝', async () => {
    const policy = new MaterialPolicy();
    await expect(policy.check('unknown-step' as never, ['design'])).rejects.toThrow(ValidationError);
  });
});