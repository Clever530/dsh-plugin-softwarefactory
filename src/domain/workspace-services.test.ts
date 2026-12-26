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
    const record = await registry.create({ name: '演示项目', dialogRef: 'conv:test' });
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

  it('create：同名冲突 → slug 后缀；select：lastOpenedAt 更新+审计；未知 id 拒绝', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const registry = new ProjectRegistry(storage, new EventBus(), { projectRoot: root, now: () => '2026-12-26T16:00:00.000Z' });
    const first = await registry.create({ name: '同名项目' });
    const second = await registry.create({ name: '同名项目' });
    expect(first.projectId).toBe('同名项目');
    expect(second.projectId).toBe('同名项目-2');
    // rootPath 跟随最终 projectId（同名不同目录——缺陷修复验证：原实现死循环挂起）。
    expect(second.rootPath).toBe(path.join(root, '同名项目-2'));
    expect(first.rootPath).not.toBe(second.rootPath);
    const selected = await registry.select('同名项目-2', 'conv:select');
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

  it("projectSlug：非字母数字转 '-'，空名回退 project", () => {
    expect(projectSlug('My Project!')).toBe('My-Project');
    expect(projectSlug('  ')).toBe('project');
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