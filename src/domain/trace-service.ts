/**
 * sf-domain · TraceService（设计 §3.4/§7.7/§7.4：自动追溯图（产物标签+代码轻量标签+Run 引用解析）、
 * 双向查询、漂移告警（REQ-005/RC-015）；只报告不自动修改）。
 */
import type { TraceLink } from '../core/types.js';
import { EventBus } from '../core/events.js';
import type { StorageAdapter } from '../core/storage-interface.js';

export interface TraceServiceOptions {
  now?: () => string;
}

export interface DriftAlert {
  file: string;
  reason: string;
  at: string;
}

const LINKS_FILE = 'process/traces/links.jsonl';

export class TraceService {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly now: () => string;

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: TraceServiceOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.now = options?.now ?? (() => new Date().toISOString());
  }

  async addLink(link: Omit<TraceLink, 'createdAt'> & { createdAt?: string }): Promise<TraceLink> {
    const record: TraceLink = { ...link, createdAt: link.createdAt ?? this.now() };
    const existing = await this.storage.readText(LINKS_FILE);
    const lines = existing ? existing.split('\n').filter(line => line.trim().length > 0) : [];
    lines.push(JSON.stringify(record));
    // 单写者下原子写回（追加语义；索引可重建）。
    await this.storage.writeText(LINKS_FILE, `${lines.join('\n')}\n`);
    return record;
  }

  async query(filter?: { from?: string; to?: string; kind?: TraceLink['kind'] }): Promise<TraceLink[]> {
    const existing = await this.storage.readText(LINKS_FILE);
    if (!existing) return [];
    const result: TraceLink[] = [];
    for (const line of existing.split('\n')) {
      if (!line.trim()) continue;
      try {
        const link = JSON.parse(line) as TraceLink;
        if (filter?.from !== undefined && link.from !== filter.from) continue;
        if (filter?.to !== undefined && link.to !== filter.to) continue;
        if (filter?.kind !== undefined && link.kind !== filter.kind) continue;
        result.push(link);
      } catch { /* 损坏行：追溯图重建时暴露，此处跳过保持查询可用 */ }
    }
    return result;
  }

  /** 双向查询：需求→代码→证据；缺陷→原始意图（§7.7）。 */
  async tracePath(startId: string, direction: 'out' | 'in' = 'out'): Promise<TraceLink[]> {
    const direct = direction === 'out'
      ? await this.query({ from: startId })
      : await this.query({ to: startId });
    const reached = new Set<string>([startId]);
    const path: TraceLink[] = [...direct];
    let frontier = direct.map(link => (direction === 'out' ? link.to : link.from));
    while (frontier.length > 0 && path.length < 200) {
      const next: string[] = [];
      for (const id of frontier) {
        if (reached.has(id)) continue;
        reached.add(id);
        const links = direction === 'out' ? await this.query({ from: id }) : await this.query({ to: id });
        for (const link of links) {
          path.push(link);
          next.push(direction === 'out' ? link.to : link.from);
        }
      }
      frontier = next;
    }
    return path;
  }

  async graph(): Promise<{ nodes: string[]; edges: TraceLink[] }> {
    const edges = await this.query();
    const nodes = new Set<string>();
    for (const edge of edges) {
      nodes.add(edge.from);
      nodes.add(edge.to);
    }
    return { nodes: [...nodes].sort(), edges };
  }

  /**
   * 漂移告警（§7.4）：手改代码或 Agent 偏离范围时自动标红 Spec Drift。
   * changedFiles 来自 git status/diff（注入）；coveredFiles 为追溯图中登记了代码关联的文件集合。
   */
  async driftAlerts(changedFiles: string[]): Promise<DriftAlert[]> {
    const links = await this.query();
    const covered = new Set<string>();
    for (const link of links) {
      if (link.kind === 'code-to-test' || link.kind === 'design-to-code') {
        covered.add(link.from);
        covered.add(link.to);
      }
    }
    const at = this.now();
    return changedFiles
      .filter(file => !covered.has(file))
      .map(file => ({
        file,
        reason: 'code changed without trace coverage (Spec Drift, §7.4): sync requirement card or let agent revert code',
        at,
      }));
  }
}