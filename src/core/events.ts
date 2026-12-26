/**
 * sf-core · EventBus（§3.2：进程内事件，供投影/审计/UI 只读订阅；§10.2 跨服务通知走 EventBus）。
 * 监听器异常不互相吞噬：全部执行后聚合抛出（失败透明，§5.2）。
 */

export type SfEventType =
  | 'workitem.transition'
  | 'stage.transition'
  | 'gate.result'
  | 'budget.event'
  | 'redline.raised'
  | 'audit.appended'
  | 'artifact.versioned'
  | 'review.updated'
  | 'change.updated'
  | 'baseline.created'
  | 'release.created'
  | 'preview.changed'
  | 'evidence.stale'
  | 'project.created'
  | 'project.selected'
  | 'project.removed';

export interface SfEvent<P = Record<string, unknown>> {
  type: SfEventType;
  payload: P;
  at: string;
}

export type SfEventListener = (event: SfEvent<never>) => void;

export class EventBus {
  private readonly listeners = new Map<SfEventType | '*', Set<SfEventListener>>();

  subscribe(type: SfEventType | '*', listener: SfEventListener): () => void {
    const set = this.listeners.get(type);
    if (set) {
      set.add(listener);
    } else {
      this.listeners.set(type, new Set([listener]));
    }
    return () => {
      const target = type === '*' ? null : this.listeners.get(type);
      if (target) target.delete(listener);
      for (const [key, set2] of this.listeners) {
        if (set2.size === 0) this.listeners.delete(key);
      }
      void target;
    };
  }

  emit<P>(type: SfEventType, payload: P, at: string): void {
    const event = { type, payload, at } as SfEvent<never>;
    const errors: unknown[] = [];
    const targets: SfEventListener[] = [];
    const direct = this.listeners.get(type);
    if (direct) targets.push(...direct);
    const star = this.listeners.get('*');
    if (star) targets.push(...star);
    for (const listener of targets) {
      try {
        listener(event);
      } catch (err) {
        errors.push(err);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, `${errors.length} EventBus listeners failed for ${type}`);
  }
}
