/**
 * FileStorageAdapter 测试（设计 §3.1/§9.4；RC-013 审计不可篡改；原子写+revision 乐观锁；可迁移导出 §3.5）。
 */
import { existsSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorageAdapter } from './file-storage.js';
import { RevisionConflictError, SfError } from '../core/errors.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-storage-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('原子写与 revision 乐观锁（§9.4）', () => {
  it('写后读回一致；revision 递增', async () => {
    const storage = new FileStorageAdapter(makeRoot());
    const rev1 = await storage.writeJson('process/x.json', { a: 1 });
    expect(rev1).toBe(1);
    const loaded = await storage.readJson<{ a: number }>('process/x.json');
    expect(loaded?.data.a).toBe(1);
    expect(loaded?.revision).toBe(1);
    const rev2 = await storage.writeJson('process/x.json', { a: 2 }, rev1);
    expect(rev2).toBe(2);
    expect((await storage.readJson<{ a: number }>('process/x.json'))?.data.a).toBe(2);
  });

  it('乐观锁不符 → RevisionConflictError（不覆盖他人修改）', async () => {
    const storage = new FileStorageAdapter(makeRoot());
    await storage.writeJson('process/x.json', { a: 1 });
    await storage.writeJson('process/x.json', { a: 2 }); // rev 2（模拟他人写入）
    await expect(storage.writeJson('process/x.json', { a: 3 }, 1)).rejects.toThrow(RevisionConflictError);
    expect((await storage.readJson<{ a: number }>('process/x.json'))?.data.a).toBe(2);
  });

  it('路径逃逸拒绝', async () => {
    const storage = new FileStorageAdapter(makeRoot());
    await expect(storage.writeText('../evil.txt', 'x')).rejects.toThrow(SfError);
  });

  it('损坏 JSON 显式报错（不静默）', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    await storage.mkdirp('process');
    writeFileSync(path.join(root, 'process', 'bad.json'), '{not json');
    await expect(storage.readJson('process/bad.json')).rejects.toThrow(SfError);
  });
});

describe('审计追加（RC-013/§8.6：只追加不修改）', () => {
  it('多次追加按序读回，行数只增不减', async () => {
    const storage = new FileStorageAdapter(makeRoot());
    for (let i = 1; i <= 3; i += 1) {
      await storage.appendAudit({
        ts: `2026-12-26T00:00:0${i}.000Z`, actor: 'test', role: 'agent', action: 'test.action',
        object: `obj-${i}`, before: '', after: '', reason: '', dialogRef: '',
      });
    }
    const events = await storage.readAudit();
    expect(events).toHaveLength(3);
    expect(events.map(event => event.object)).toEqual(['obj-1', 'obj-2', 'obj-3']);
    expect(await storage.auditLineCount()).toBe(3);
    // 再追加：旧条目原样保留。
    await storage.appendAudit({
      ts: '2026-12-26T00:00:04.000Z', actor: 'test', role: 'agent', action: 'test.action2',
      object: 'obj-4', before: '', after: '', reason: '', dialogRef: '',
    });
    const after = await storage.readAudit();
    expect(after).toHaveLength(4);
    expect(after[0]?.object).toBe('obj-1');
  });

  it('损坏行显式暴露（audit-corrupt），不静默跳过', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    await storage.appendAudit({
      ts: '2026-12-26T00:00:01.000Z', actor: 'test', role: 'agent', action: 'a', object: 'o',
      before: '', after: '', reason: '', dialogRef: '',
    });
    const auditPath = path.join(root, 'process', 'audit.log');
    writeFileSync(auditPath, `${JSON.stringify({ ts: 'x' })}\n{corrupt\n`, 'utf8');
    await expect(storage.readAudit()).rejects.toThrow(/not valid JSON/);
  });

  it('limit 读最近 N 条', async () => {
    const storage = new FileStorageAdapter(makeRoot());
    for (let i = 1; i <= 5; i += 1) {
      await storage.appendAudit({
        ts: `2026-12-26T00:00:0${i}.000Z`, actor: 't', role: 'a', action: 'x', object: `o${i}`,
        before: '', after: '', reason: '', dialogRef: '',
      });
    }
    const recent = await storage.readAudit({ limit: 2 });
    expect(recent.map(event => event.object)).toEqual(['o4', 'o5']);
  });
});

describe('索引重建（§9.4 崩溃恢复）', () => {
  it('从目录树重建索引（工作项/阶段/产物/基线/发布）', async () => {
    const storage = new FileStorageAdapter(makeRoot());
    await storage.writeJson('process/workitems/WI-001.json', { workItemId: 'WI-001' });
    await storage.writeJson('process/workitems/WI-002.json', { workItemId: 'WI-002' });
    await storage.writeText('process/stages/WI-001-S01/task-001.json', '{}');
    await storage.writeText('artifacts/S01/card-WI-001-v0.1.md', '# card');
    await storage.rebuildIndex();
    const index = await storage.readJson<{ workItems: string[]; stages: string[]; artifacts: string[] }>('process/index.json');
    expect(index?.data.workItems).toEqual(['WI-001', 'WI-002']);
    expect(index?.data.stages).toEqual(['WI-001-S01']);
    expect(index?.data.artifacts).toEqual(['artifacts/S01/card-WI-001-v0.1.md']);
  });
});

describe('可迁移导出（§3.5：默认排除私聊/凭据/敏感日志；审计随工程）', () => {
  it('导出包含 process/artifacts/审计，排除 dialogue 与凭据类文件', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    await storage.writeJson('sf.json', { projectId: 'sf' });
    await storage.writeJson('process/workitems/WI-001.json', { workItemId: 'WI-001' });
    await storage.appendAudit({
      ts: '2026-12-26T00:00:01.000Z', actor: 't', role: 'a', action: 'x', object: 'o',
      before: '', after: '', reason: '', dialogRef: '',
    });
    await storage.writeJson('dialogue/private-chat.json', { secret: 'private' });
    await storage.writeJson('process/credentials/token.json', { token: 'abc' });
    await storage.writeJson('process/config.json', { ok: true });

    const target = await storage.exportProject();
    expect(existsSync(path.join(target, 'sf.json'))).toBe(true);
    expect(existsSync(path.join(target, 'process', 'workitems', 'WI-001.json'))).toBe(true);
    expect(existsSync(path.join(target, 'process', 'audit.log'))).toBe(true);
    expect(existsSync(path.join(target, 'process', 'config.json'))).toBe(true);
    // 私聊默认排除。
    expect(existsSync(path.join(target, 'dialogue'))).toBe(false);
    // 凭据类文件排除。
    expect(existsSync(path.join(target, 'process', 'credentials', 'token.json'))).toBe(false);
  });

  it('显式包含私聊时导出 dialogue', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    await storage.writeJson('dialogue/private-chat.json', { note: 'keep' });
    const target = await storage.exportProject({ excludePrivateChat: false });
    expect(existsSync(path.join(target, 'dialogue', 'private-chat.json'))).toBe(true);
  });
});
