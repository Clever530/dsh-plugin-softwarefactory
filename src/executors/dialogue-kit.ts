/**
 * sf-executors-w5 · DialogueKit（大纲 §5.3 对话工程：要素抽取、澄清清单、项目记忆；
 * 边界：只读必要会话内容；抽取结果落盘项目文件，不依赖长会话记忆）。
 * 项目记忆规则：重复反馈提炼为有来源、范围与生效条件的规则候选，经用户确认后转成检查项或回归测试；
 * 一次随口建议不自动升级为永久规则（§5.3）。
 */
import type { JsonValue } from '../core/types.js';
import type { StorageAdapter } from '../core/storage-interface.js';
import { ValidationError } from '../core/errors.js';

export interface ElementPoolItem {
  elementId: string;
  kind: 'goal' | 'constraint' | 'invariant' | 'decision' | 'default' | 'scenario' | 'env' | 'other';
  text: string;
  /** 对话来源引用（追溯最上游，§5.3）。 */
  source: { dialogRef: string; excerpt?: string };
  status: 'extracted' | 'clarified' | 'decided';
  createdAt: string;
}

export interface ClarificationItem {
  questionId: string;
  elementId?: string;
  question: string;
  options?: string[];
  /** 建议默认值（用户裁决「按建议」时生效）。 */
  recommendation?: string;
  status: 'open' | 'answered' | 'held';
  answer?: string;
  decidedBy?: string;
  dialogRef?: string;
}

export interface MemoryRuleCandidate {
  ruleId: string;
  kind: 'user-preference' | 'team-decision' | 'known-defect' | 'unconfirmed-assumption';
  content: string;
  /** 来源（对话引用）与范围、生效条件。 */
  source: { dialogRef: string };
  scope?: string;
  effectiveCondition?: string;
  /** candidate → confirmed 仅经用户确认；被替代决策保留历史与新依据（§5.3）。 */
  status: 'candidate' | 'confirmed' | 'rejected' | 'superseded';
  confirmedBy?: string;
  supersededBy?: string;
  createdAt: string;
}

export interface ElementCompletenessResult {
  complete: boolean;
  gaps: string[];
  counts: Record<string, number>;
}

export class DialogueKit {
  private readonly storage: StorageAdapter;

  constructor(storage: StorageAdapter) {
    this.storage = storage;
  }

  private poolPath(workItemId: string): string {
    return `dialogue/element-pool-${workItemId}.json`;
  }

  private clarificationPath(workItemId: string): string {
    return `dialogue/clarification-${workItemId}.json`;
  }

  private memoryPath(): string {
    return 'dialogue/project-memory.json';
  }

  async addElements(workItemId: string, items: Array<Omit<ElementPoolItem, 'createdAt'> & { createdAt?: string }>): Promise<ElementPoolItem[]> {
    const path = this.poolPath(workItemId);
    const loaded = await this.storage.readJson<ElementPoolItem[]>(path);
    const existing = loaded?.data ?? [];
    const added = items.map((item, index) => ({
      ...item,
      elementId: item.elementId || `EL-${workItemId}-${String(existing.length + index + 1).padStart(3, '0')}`,
      createdAt: item.createdAt ?? new Date().toISOString(),
    }));
    await this.storage.writeJson(path, [...existing, ...added], loaded?.revision ?? null);
    return added;
  }

  async listElements(workItemId: string, filter?: { kind?: ElementPoolItem['kind']; status?: ElementPoolItem['status'] }): Promise<ElementPoolItem[]> {
    const loaded = await this.storage.readJson<ElementPoolItem[]>(this.poolPath(workItemId));
    let items = loaded?.data ?? [];
    if (filter?.kind) items = items.filter(item => item.kind === filter.kind);
    if (filter?.status) items = items.filter(item => item.status === filter.status);
    return items;
  }

  async addClarifications(workItemId: string, items: Array<Omit<ClarificationItem, 'questionId' | 'status'> & { questionId?: string; status?: ClarificationItem['status'] }>): Promise<ClarificationItem[]> {
    const path = this.clarificationPath(workItemId);
    const loaded = await this.storage.readJson<ClarificationItem[]>(path);
    const existing = loaded?.data ?? [];
    const added = items.map((item, index) => ({
      ...item,
      questionId: item.questionId || `Q-${workItemId}-${String(existing.length + index + 1).padStart(3, '0')}`,
      status: item.status ?? 'open',
    }));
    await this.storage.writeJson(path, [...existing, ...added], loaded?.revision ?? null);
    return added;
  }

  async listClarifications(workItemId: string, status?: ClarificationItem['status']): Promise<ClarificationItem[]> {
    const loaded = await this.storage.readJson<ClarificationItem[]>(this.clarificationPath(workItemId));
    let items = loaded?.data ?? [];
    if (status) items = items.filter(item => item.status === status);
    return items;
  }

  async answerClarification(workItemId: string, questionId: string, answer: { answer: string; decidedBy: string; status?: ClarificationItem['status']; dialogRef?: string }): Promise<ClarificationItem> {
    const path = this.clarificationPath(workItemId);
    const loaded = await this.storage.readJson<ClarificationItem[]>(path);
    if (!loaded) throw new ValidationError([`no clarification list for ${workItemId}`]);
    const item = loaded.data.find(entry => entry.questionId === questionId);
    if (!item) throw new ValidationError([`question not found: ${questionId}`]);
    item.answer = answer.answer;
    item.decidedBy = answer.decidedBy;
    item.status = answer.status ?? 'answered';
    item.dialogRef = answer.dialogRef;
    await this.storage.writeJson(path, loaded.data, loaded.revision);
    return item;
  }

  /** 要素齐套校验（S01 机器门禁：要素齐套校验，§4.2）——缺口如实列明。 */
  async elementCompletenessCheck(workItemId: string): Promise<ElementCompletenessResult> {
    const elements = await this.listElements(workItemId);
    const clarifications = await this.listClarifications(workItemId);
    const gaps: string[] = [];
    const counts: Record<string, number> = {};
    for (const item of elements) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    if ((counts.goal ?? 0) === 0) gaps.push('要素池缺少目标要素（goal）');
    if ((counts.constraint ?? 0) + (counts.invariant ?? 0) === 0) gaps.push('要素池缺少边界/保持不变要素');
    const openQuestions = clarifications.filter(item => item.status === 'open');
    const heldQuestions = clarifications.filter(item => item.status === 'held');
    // 「需要决定」清零或显式挂起（§4.3-S01 准出）：held=显式挂起，允许。
    if (openQuestions.length > 0) {
      gaps.push(`未决澄清 ${openQuestions.length} 条（需清零或显式挂起 held）：${openQuestions.map(item => item.questionId).join(', ')}`);
    }
    const decidedElements = elements.filter(item => item.kind === 'decision' && item.status !== 'decided');
    if (decidedElements.length > 0) {
      gaps.push(`decision 要素未裁决 ${decidedElements.length} 条：${decidedElements.map(item => item.elementId).join(', ')}`);
    }
    void heldQuestions;
    return { complete: gaps.length === 0, gaps, counts };
  }

  // ---------- 项目记忆（§5.3） ----------

  async proposeMemoryRule(rule: Omit<MemoryRuleCandidate, 'status' | 'createdAt'>): Promise<MemoryRuleCandidate> {
    const loaded = await this.storage.readJson<MemoryRuleCandidate[]>(this.memoryPath());
    const existing = loaded?.data ?? [];
    const candidate: MemoryRuleCandidate = { ...rule, status: 'candidate', createdAt: new Date().toISOString() };
    await this.storage.writeJson(this.memoryPath(), [...existing, candidate], loaded?.revision ?? null);
    return candidate;
  }

  /** 经用户确认转成检查项/回归测试；一次随口建议不自动升级（仅此处显式确认路径）。 */
  async confirmMemoryRule(ruleId: string, confirmedBy: string): Promise<MemoryRuleCandidate> {
    const loaded = await this.storage.readJson<MemoryRuleCandidate[]>(this.memoryPath());
    if (!loaded) throw new ValidationError(['no project memory']);
    const rule = loaded.data.find(entry => entry.ruleId === ruleId);
    if (!rule) throw new ValidationError([`memory rule not found: ${ruleId}`]);
    if (rule.status !== 'candidate') throw new ValidationError([`${ruleId}: only candidates can be confirmed (status=${rule.status})`]);
    rule.status = 'confirmed';
    rule.confirmedBy = confirmedBy;
    await this.storage.writeJson(this.memoryPath(), loaded.data, loaded.revision);
    return rule;
  }

  async listMemoryRules(status?: MemoryRuleCandidate['status']): Promise<MemoryRuleCandidate[]> {
    const loaded = await this.storage.readJson<MemoryRuleCandidate[]>(this.memoryPath());
    let rules = loaded?.data ?? [];
    if (status) rules = rules.filter(rule => rule.status === status);
    return rules;
  }

  /** 要素池序列化为 JSON（供 AgentTask/导出）。 */
  async poolAsJson(workItemId: string): Promise<JsonValue> {
    const elements = await this.listElements(workItemId);
    const clarifications = await this.listClarifications(workItemId);
    return { elements, clarifications } as unknown as JsonValue;
  }
}
