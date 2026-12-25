/**
 * sf-storage · 文件后端 StorageAdapter 实现（设计 §3.1：目录结构 §8.5、原子写、revision 乐观锁、
 * 索引重建、审计追加、可迁移导出）。依赖方向：sf-storage → sf-core（实现 core 存储接口，注入）。
 */
import { access, appendFile, copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { AuditEvent } from '../core/types.js';
import { NotFoundError, RevisionConflictError, SfError } from '../core/errors.js';
import type { ExportOptions, StorageAdapter, StorageReadResult } from '../core/storage-interface.js';

const AUDIT_FILE = 'process/audit.log';

export interface FileStorageOptions {
  /** 审计之外额外排除的敏感模式（exportProject 用）。 */
  extraExcludePatterns?: string[];
}

export class FileStorageAdapter implements StorageAdapter {
  readonly root: string;
  private tmpCounter = 0;
  private readonly extraExclude: RegExp[];

  constructor(root: string, options?: FileStorageOptions) {
    this.root = path.resolve(root);
    this.extraExclude = (options?.extraExcludePatterns ?? []).map(pattern => new RegExp(pattern));
  }

  private resolve(rel: string): string {
    const full = path.resolve(this.root, rel);
    if (!full.startsWith(this.root + path.sep) && full !== this.root) {
      throw new SfError('path-escape', `path escapes storage root: ${rel}`);
    }
    return full;
  }

  async exists(rel: string): Promise<boolean> {
    try {
      await access(this.resolve(rel));
      return true;
    } catch {
      return false;
    }
  }

  async mkdirp(rel: string): Promise<void> {
    await mkdir(this.resolve(rel), { recursive: true });
  }

  async listDir(rel: string): Promise<string[]> {
    try {
      return await readdir(this.resolve(rel));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  async readRevision(rel: string): Promise<number> {
    try {
      const text = await readFile(this.resolve(`${rel}.rev`), 'utf8');
      const value = Number.parseInt(text.trim(), 10);
      return Number.isFinite(value) ? value : 0;
    } catch {
      return 0;
    }
  }

  async readJson<T>(rel: string): Promise<StorageReadResult<T> | null> {
    let text: string;
    try {
      text = await readFile(this.resolve(rel), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    try {
      return { data: JSON.parse(text) as T, revision: await this.readRevision(rel) };
    } catch {
      throw new SfError('json-corrupt', `${rel}: not valid JSON`);
    }
  }

  async writeJson<T>(rel: string, data: T, expectedRevision?: number | null): Promise<number> {
    return this.writeText(rel, JSON.stringify(data, null, 2), expectedRevision);
  }

  async readText(rel: string): Promise<string | null> {
    try {
      return await readFile(this.resolve(rel), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** 原子写（临时文件+rename）+ revision 递增；乐观锁不符抛 RevisionConflictError（§9.4）。 */
  async writeText(rel: string, content: string, expectedRevision?: number | null): Promise<number> {
    const full = this.resolve(rel);
    const current = await this.readRevision(rel);
    if (expectedRevision !== undefined && expectedRevision !== null && expectedRevision !== current) {
      throw new RevisionConflictError(rel, expectedRevision, current);
    }
    await mkdir(path.dirname(full), { recursive: true });
    this.tmpCounter += 1;
    const tmp = `${full}.tmp-${process.pid}-${this.tmpCounter}`;
    try {
      await writeFile(tmp, content, 'utf8');
      await rename(tmp, full);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    const next = current + 1;
    await writeFile(this.resolve(`${rel}.rev`), String(next), 'utf8');
    return next;
  }

  /** 审计追加（JSON Lines，只追加不修改，§8.6）。 */
  async appendAudit(event: AuditEvent): Promise<void> {
    await this.mkdirp('process');
    await appendFile(this.resolve(AUDIT_FILE), `${JSON.stringify(event)}\n`, 'utf8');
  }

  async readAudit(options?: { limit?: number }): Promise<AuditEvent[]> {
    let text: string;
    try {
      text = await readFile(this.resolve(AUDIT_FILE), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const lines = text.split('\n').filter(line => line.trim().length > 0);
    const events: AuditEvent[] = [];
    for (const [index, line] of lines.entries()) {
      try {
        events.push(JSON.parse(line) as AuditEvent);
      } catch {
        // 审计不可篡改（RC-013）：损坏行必须显式暴露，不静默跳过。
        throw new SfError('audit-corrupt', `${AUDIT_FILE}: line ${index + 1} is not valid JSON`);
      }
    }
    if (options?.limit !== undefined && options.limit >= 0) {
      return events.slice(-options.limit);
    }
    return events;
  }

  /** 索引可从目录树重建（§9.4 崩溃恢复）。 */
  async rebuildIndex(): Promise<void> {
    const workItems: string[] = [];
    for (const name of await this.listDir('process/workitems')) {
      if (name.endsWith('.json')) workItems.push(name.slice(0, -5));
    }
    const stages = (await this.listDir('process/stages')).filter(name => !name.startsWith('.'));
    const artifacts: string[] = [];
    const artifactDirs = await this.listDir('artifacts');
    for (const dir of artifactDirs) {
      const full = path.join(this.root, 'artifacts', dir);
      try {
        if ((await stat(full)).isDirectory()) {
          for (const file of await readdir(full)) {
            if (file.endsWith('.md')) artifacts.push(`artifacts/${dir}/${file}`);
          }
        }
      } catch { /* ignore */ }
    }
    const changes = (await this.listDir('process/changes')).filter(name => name.endsWith('.json'));
    const baselines = (await this.listDir('process/baselines')).filter(name => name.endsWith('.json'));
    const releases = (await this.listDir('releases')).filter(name => !name.startsWith('.'));
    const index = {
      generatedAt: new Date().toISOString(),
      workItems: workItems.sort(),
      stages: stages.sort(),
      artifacts: artifacts.sort(),
      changes: changes.sort(),
      baselines: baselines.sort(),
      releases: releases.sort(),
    };
    await this.writeJson('process/index.json', index);
  }

  /** 工程数据可迁移导出（§3.5/§9.4：默认排除私聊/凭据/敏感日志）。 */
  async exportProject(options?: ExportOptions): Promise<string> {
    const excludePrivateChat = options?.excludePrivateChat !== false;
    const excludeCredentials = options?.excludeCredentials !== false;
    const excludeSensitiveLogs = options?.excludeSensitiveLogs !== false;
    const target = path.join(tmpdir(), `sf-export-${Date.now()}`);
    await mkdir(target, { recursive: true });
    const copyDir = async (rel: string, to: string, skipPatterns: RegExp[]): Promise<void> => {
      const from = this.resolve(rel);
      try {
        await access(from);
      } catch {
        return;
      }
      await mkdir(to, { recursive: true });
      for (const name of await readdir(from)) {
        const source = path.join(from, name);
        const dest = path.join(to, name);
        const info = await stat(source);
        if (info.isDirectory()) {
          await copyDir(`${rel}/${name}`, dest, skipPatterns);
        } else if (!skipPatterns.some(pattern => pattern.test(name))) {
          await copyFile(source, dest);
        }
      }
    };
    const sfJson = await this.readText('sf.json');
    if (sfJson !== null) await writeFile(path.join(target, 'sf.json'), sfJson, 'utf8');
    // 敏感日志排除：凭据/CA/令牌类文件；audit.log 是审计轨迹本体（§8.6），必须随工程导出。
    const sensitivePatterns = excludeSensitiveLogs
      ? [/steamtools-ca-bundle\.pem$/, /credential/i, /secret/i, /token/i, /password/i]
      : [];
    await copyDir('process', path.join(target, 'process'), [...sensitivePatterns, ...this.extraExclude]);
    await copyDir('artifacts', path.join(target, 'artifacts'), this.extraExclude);
    if (!excludePrivateChat) {
      await copyDir('dialogue', path.join(target, 'dialogue'), this.extraExclude);
    }
    await copyDir('releases', path.join(target, 'releases'), [...sensitivePatterns, ...this.extraExclude]);
    return target;
  }

  /** 导出前的完整性自检：审计日志行数只增不减。 */
  async auditLineCount(): Promise<number> {
    const events = await this.readAudit();
    return events.length;
  }
}
