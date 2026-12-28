/**
 * dispatch-stage 单元测试（dogfooding 修复 2：阶段按钮派发）。
 * 纯函数（会话挑选/消息提取/打包文档/播种 prompt）+ handleDispatchStage 主流程（假 runtime/假会话）。
 * DSH 会话读取为结构面消费（cordis_inspect 核证 sessions.list()/Session.header/deriveMessages）——
 * 测试用假 Session 对象验证防御式读取与降级路径。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorageAdapter } from '../../storage/file-storage.js';
import type { SfRuntime } from '../../runtime.js';
import type { ChangeRequest, WorkItem } from '../../core/types.js';
import type { SfLiveSession } from './context.js';
import type { ClarificationItem, ElementPoolItem } from '../../executors/dialogue-kit.js';
import {
  buildStagePrompt, buildSummaryDocument, buildTranscriptDocument, describeLiveSession,
  deriveTranscriptMessages, handleDispatchStage, packagePathFor, pickProjectSession, sameDirectory,
} from './dispatch.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-dispatch-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function element(overrides: Partial<ElementPoolItem> = {}): ElementPoolItem {
  return {
    elementId: 'EL-WI-T-001', kind: 'goal', text: '用户想要一个批量重命名工具',
    source: { dialogRef: 'dialog:turn-1' }, status: 'extracted', createdAt: '2026-12-27T00:00:00.000Z',
    ...overrides,
  };
}

function clarification(overrides: Partial<ClarificationItem> = {}): ClarificationItem {
  return {
    questionId: 'Q-WI-T-001', question: '是否需要支持撤销？', status: 'open',
    ...overrides,
  };
}

function workItem(workItemId = 'WI-T'): WorkItem {
  return { workItemId, stageStates: {}, stageRefs: {} } as unknown as WorkItem;
}

function liveSession(overrides: Partial<SfLiveSession> = {}): SfLiveSession {
  return { id: 'sess-1', messages: [], ...overrides };
}

/** 假 runtime：真实 FileStorageAdapter（tmp 根）+ 引擎/变更服务桩。 */
function stubRuntime(root: string, options: { workItems?: WorkItem[]; changes?: ChangeRequest[] } = {}): SfRuntime {
  return {
    projectRoot: root,
    storage: new FileStorageAdapter(root),
    engine: { listWorkItems: () => options.workItems ?? [] },
    changes: { list: async () => options.changes ?? [] },
  } as unknown as SfRuntime;
}

describe('sameDirectory / pickProjectSession（cwd 匹配 + 顶层会话 + 最近活动）', () => {
  it('win32 大小写不敏感、去尾分隔符', () => {
    const a = process.platform === 'win32' ? 'C:\\Projects\\SF' : '/projects/sf';
    const b = process.platform === 'win32' ? 'c:\\projects\\sf\\' : '/projects/sf/';
    expect(sameDirectory(a, b)).toBe(true);
    expect(sameDirectory(a, a + '-x')).toBe(false);
  });

  it('cwd 匹配项目根；排除 subagent/side/rewind；多匹配取 seq 最大', () => {
    const sessions = [
      liveSession({ id: 'sub', cwd: 'E:\\proj', origin: 'subagent', seq: 99 }),
      liveSession({ id: 'other', cwd: 'E:\\elsewhere', seq: 99 }),
      liveSession({ id: 'old', cwd: 'e:\\PROJ\\', seq: 3, createdAt: 500 }),
      liveSession({ id: 'fresh', cwd: 'E:\\proj', seq: 7, createdAt: 100 }),
    ];
    expect(pickProjectSession(sessions, 'E:\\proj')?.id).toBe('fresh');
  });

  it('seq 并列取 createdAt 最新；无匹配 → null', () => {
    const sessions = [
      liveSession({ id: 'a', cwd: 'E:\\proj', seq: 5, createdAt: 100 }),
      liveSession({ id: 'b', cwd: 'E:\\proj', seq: 5, createdAt: 200 }),
    ];
    expect(pickProjectSession(sessions, 'E:\\proj')?.id).toBe('b');
    expect(pickProjectSession([liveSession({ cwd: 'E:\\x' })], 'E:\\proj')).toBeNull();
    expect(pickProjectSession([], 'E:\\proj')).toBeNull();
  });
});

describe('deriveTranscriptMessages / describeLiveSession（DSH Session 结构面防御式读取）', () => {
  const text = (value: string) => [{ type: 'text', text: value }];

  it('仅直接人类输入（source.kind=user）+ assistant text；合成注入/工具/system 不入', () => {
    const session = {
      id: 's1',
      seq: 4,
      header: { cwd: 'E:\\proj', createdAt: 1 },
      deriveMessages: () => [
        { role: 'user', source: { kind: 'user' }, content: text('我想要批量重命名') },
        { role: 'user', source: { kind: 'instructions' }, content: text('合成注入不是对话原文') },
        { role: 'assistant', source: { kind: 'model' }, content: text('好的，我来澄清') },
        { role: 'tool', source: { kind: 'tool', callId: 'c1' }, content: text('工具结果') },
        { role: 'system', source: { kind: 'system-prompt' }, content: text('系统提示') },
      ],
    };
    expect(deriveTranscriptMessages(session)).toEqual([
      { role: 'user', text: '我想要批量重命名' },
      { role: 'assistant', text: '好的，我来澄清' },
    ]);
  });

  it('source.kind 缺失的 user 消息保留（防御）；deriveMessages 缺失/抛错 → []', () => {
    expect(deriveTranscriptMessages({
      deriveMessages: () => [{ role: 'user', content: text('无 source') }],
    })).toEqual([{ role: 'user', text: '无 source' }]);
    expect(deriveTranscriptMessages({})).toEqual([]);
    expect(deriveTranscriptMessages({ deriveMessages: () => { throw new Error('boom'); } })).toEqual([]);
  });

  it('describeLiveSession：字段缺省降级；非对象/无 id → null', () => {
    const described = describeLiveSession({
      id: 's1',
      header: {},
      deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: text('hi') }],
    });
    expect(described).toMatchObject({ id: 's1', cwd: undefined, origin: undefined, messages: [{ role: 'user', text: 'hi' }] });
    expect(describeLiveSession(null)).toBeNull();
    expect(describeLiveSession({ header: {} })).toBeNull();
  });
});

describe('packagePathFor / buildTranscriptDocument / buildSummaryDocument', () => {
  it('打包文件名：S01 原文 JSON；S02/CR 归纳 MD；S03/S04/S05 无', () => {
    expect(packagePathFor('S01', 'WI-T')).toBe('dialogue/transcript-WI-T.json');
    expect(packagePathFor('S02', 'WI-T')).toBe('dialogue/design-input-WI-T.md');
    expect(packagePathFor('CR', 'WI-T')).toBe('dialogue/change-input-WI-T.md');
    expect(packagePathFor('S03', 'WI-T')).toBeUndefined();
    expect(packagePathFor('S04', 'WI-T')).toBeUndefined();
    expect(packagePathFor('S05', 'WI-T')).toBeUndefined();
  });

  it('S01 存档文档：消息+要素+澄清+来源标注', () => {
    const doc = buildTranscriptDocument({
      stageId: 'S01', workItemId: 'WI-T', projectRoot: 'E:\\proj',
      session: liveSession({ id: 's1', cwd: 'E:\\proj', messages: [{ role: 'user', text: '原始对话' }] }),
      transcriptSource: 'sessions', capturedAt: '2026-12-27T00:00:00.000Z',
      elements: [element()], clarifications: [clarification()], truncated: false, degraded: [],
    });
    expect(doc.kind).toBe('sf-dialogue-transcript');
    expect(doc.transcriptSource).toBe('sessions');
    expect(doc.messages).toEqual([{ role: 'user', text: '原始对话' }]);
    expect(doc.elements).toHaveLength(1);
    expect(doc.clarifications).toHaveLength(1);
  });

  it('归纳文档：要素/澄清/产物/存档引用；CR 附既有 CR 列表；降级如实标注', () => {
    const md = buildSummaryDocument({
      stageId: 'CR', workItemId: 'WI-T', capturedAt: '2026-12-27T00:00:00.000Z',
      elements: [element({ text: '目标要素文本' })],
      clarifications: [clarification({ status: 'answered', answer: '需要', decidedBy: '用户' })],
      artifactRefs: ['artifacts/S01/需求卡-WI-T-v1.0.json'],
      transcriptPath: 'dialogue/transcript-WI-T.json', transcriptExists: true,
      changes: [{ crId: 'CR-001', title: '旧变更', status: 'closed', riskLevel: 'L1', domains: ['code'] } as ChangeRequest],
      degraded: ['未读到项目会话对话'],
    });
    expect(md).toContain('变更输入归纳（CR）——WI-T');
    expect(md).toContain('目标要素文本');
    expect(md).toContain('Q-WI-T-001');
    expect(md).toContain('artifacts/S01/需求卡-WI-T-v1.0.json');
    expect(md).toContain('dialogue/transcript-WI-T.json');
    expect(md).toContain('CR-001：旧变更');
    expect(md).toContain('未读到项目会话对话');
  });
});

describe('buildStagePrompt（按按钮打包 spec）', () => {
  const base = {
    workItemId: 'WI-T', artifactRefs: [], elements: [],
    transcriptSource: 'not-applicable' as const, degraded: [] as string[],
  };

  it('S01：引用对话存档+要素池，禁编码', () => {
    const prompt = buildStagePrompt({ ...base, stageId: 'S01', packagePath: 'dialogue/transcript-WI-T.json', transcriptSource: 'sessions' });
    expect(prompt).toContain('S01 需求生成');
    expect(prompt).toContain('dialogue/transcript-WI-T.json');
    expect(prompt).toContain('dialogue/element-pool-WI-T.json');
    expect(prompt).toContain('不得开始编码');
  });

  it('S02：引用归纳文档+需求产物，不提对话原文存档', () => {
    const prompt = buildStagePrompt({ ...base, stageId: 'S02', packagePath: 'dialogue/design-input-WI-T.md', artifactRefs: ['artifacts/S01/需求卡-WI-T-v1.0.json'] });
    expect(prompt).toContain('S02 设计生成');
    expect(prompt).toContain('dialogue/design-input-WI-T.md');
    expect(prompt).toContain('artifacts/S01/需求卡-WI-T-v1.0.json');
    expect(prompt).not.toContain('transcript-WI-T.json');
  });

  it('S03/S04：不读对话——只引用产物，无对话存档引用', () => {
    const s03 = buildStagePrompt({ ...base, stageId: 'S03', artifactRefs: ['artifacts/S02/设计说明-WI-T-v1.0.json'] });
    expect(s03).toContain('不读对话');
    expect(s03).toContain('artifacts/S02/设计说明-WI-T-v1.0.json');
    // 不引用对话存档/原文（'dialogue/' 仅允许作为过程数据目录出现在纪律脚注）。
    expect(s03).not.toContain('transcript-');
    expect(s03).not.toContain('对话存档');
    expect(s03).not.toContain('design-input');
    expect(s03).not.toContain('change-input');
    const s04 = buildStagePrompt({ ...base, stageId: 'S04', artifactRefs: ['artifacts/S01/x.json', 'artifacts/S02/y.json'] });
    expect(s04).toContain('不读对话');
    expect(s04).not.toContain('transcript-');
    expect(s04).not.toContain('对话存档');
    expect(s04).not.toContain('design-input');
    expect(s04).not.toContain('change-input');
  });

  it('CR：引用归纳文档+既有 CR 指引；降级注记进入 prompt', () => {
    const prompt = buildStagePrompt({ ...base, stageId: 'CR', packagePath: 'dialogue/change-input-WI-T.md', degraded: ['未读到项目会话对话'] });
    expect(prompt).toContain('变更流程（CR 分支会话');
    expect(prompt).toContain('dialogue/change-input-WI-T.md');
    expect(prompt).toContain('sf_change list');
    expect(prompt).toContain('未读到项目会话对话');
  });

  it('要素内联摘要进入 S01/S02/CR prompt（上限截断）', () => {
    const many = Array.from({ length: 60 }, (_, i) => element({ elementId: `EL-${i}`, text: `要素${i}` }));
    const prompt = buildStagePrompt({ ...base, stageId: 'S01', elements: many, packagePath: 'dialogue/transcript-WI-T.json' });
    expect(prompt).toContain('要素摘要');
    expect(prompt).toContain('要素0');
    expect(prompt).not.toContain('要素59');
  });
});

describe('handleDispatchStage（主流程：打包落盘 + 降级 + 校验）', () => {
  async function seed(root: string, storage: FileStorageAdapter): Promise<void> {
    await storage.writeJson('dialogue/element-pool-WI-T.json', [element()]);
    await storage.writeJson('dialogue/clarification-WI-T.json', [clarification()]);
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(path.join(root, 'artifacts', 'S01'), { recursive: true });
    writeFileSync(path.join(root, 'artifacts', 'S01', '需求卡-WI-T-v1.0.json'), '{}');
  }

  it('S01 + 匹配会话：原文 JSON 落盘 dialogue/，transcriptSource=sessions，审计留痕', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, { workItems: [workItem()] });
    const storage = runtime.storage as FileStorageAdapter;
    await seed(root, storage);
    const access = {
      listLiveSessions: () => [liveSession({ id: 's1', cwd: root, seq: 3, messages: [{ role: 'user' as const, text: '原始对话原文' }] })],
    };
    const result = await handleDispatchStage(runtime, { stageId: 'S01' }, { sessionAccess: access });
    expect(result.ok).toBe(true);
    expect(result.stageId).toBe('S01');
    expect(result.workItemId).toBe('WI-T');
    expect(result.packagePath).toBe('dialogue/transcript-WI-T.json');
    expect(result.transcriptSource).toBe('sessions');
    expect(result.degraded).toBeUndefined();
    const written = await storage.readJson<Record<string, unknown>>('dialogue/transcript-WI-T.json');
    expect(written?.data.messages).toEqual([{ role: 'user', text: '原始对话原文' }]);
    expect(written?.data.sessionId).toBe('s1');
    expect(result.prompt).toContain('dialogue/transcript-WI-T.json');
    const audit = await storage.readAudit();
    expect(audit.some(entry => entry.action === 'workspace.dispatch-stage')).toBe(true);
  });

  it('S01 无会话可读：降级 transcriptSource=degraded，如实注记，文件仍落盘', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, { workItems: [workItem()] });
    const storage = runtime.storage as FileStorageAdapter;
    await seed(root, storage);
    const result = await handleDispatchStage(runtime, { stageId: 'S01' }, { sessionAccess: { listLiveSessions: () => [] } });
    expect(result.ok).toBe(true);
    expect(result.transcriptSource).toBe('degraded');
    expect(result.degraded?.some(note => note.includes('降级'))).toBe(true);
    const written = await storage.readJson<Record<string, unknown>>('dialogue/transcript-WI-T.json');
    expect(written?.data.transcriptSource).toBe('degraded');
    expect(written?.data.elements).toHaveLength(1);
    expect(result.prompt).toContain('降级');
  });

  it('S01 sessions 服务抛错：不阻断，降级', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, { workItems: [workItem()] });
    const result = await handleDispatchStage(runtime, { stageId: 'S01' }, {
      sessionAccess: { listLiveSessions: () => { throw new Error('sessions down'); } },
    });
    expect(result.ok).toBe(true);
    expect(result.transcriptSource).toBe('degraded');
    expect(result.degraded?.some(note => note.includes('sessions down'))).toBe(true);
  });

  it('S02：归纳 MD 落盘（要素+澄清+需求产物引用）', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, { workItems: [workItem()] });
    const storage = runtime.storage as FileStorageAdapter;
    await seed(root, storage);
    const result = await handleDispatchStage(runtime, { stageId: 'S02' }, {
      sessionAccess: { listLiveSessions: () => [liveSession({ id: 's1', cwd: root, messages: [] })] },
    });
    expect(result.packagePath).toBe('dialogue/design-input-WI-T.md');
    const md = await storage.readText('dialogue/design-input-WI-T.md');
    expect(md).toContain('设计输入归纳（S02）');
    expect(md).toContain('用户想要一个批量重命名工具');
    expect(md).toContain('Q-WI-T-001');
    expect(md).toContain('artifacts/S01/需求卡-WI-T-v1.0.json');
    expect(result.prompt).toContain('dialogue/design-input-WI-T.md');
  });

  it('CR：归纳 MD 附既有 CR 列表', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, {
      workItems: [workItem()],
      changes: [{ crId: 'CR-002', title: '既有变更', status: 'submitted', riskLevel: 'L2', domains: ['design'] } as ChangeRequest],
    });
    const storage = runtime.storage as FileStorageAdapter;
    await seed(root, storage);
    const result = await handleDispatchStage(runtime, { stageId: 'CR' }, {
      sessionAccess: { listLiveSessions: () => [liveSession({ cwd: root, messages: [] })] },
    });
    expect(result.packagePath).toBe('dialogue/change-input-WI-T.md');
    const md = await storage.readText('dialogue/change-input-WI-T.md');
    expect(md).toContain('CR-002：既有变更');
  });

  it('S03：无打包文件（prompt 只引用产物），不读会话', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, { workItems: [workItem()] });
    const storage = runtime.storage as FileStorageAdapter;
    await seed(root, storage);
    let accessed = false;
    const result = await handleDispatchStage(runtime, { stageId: 'S03' }, {
      sessionAccess: { listLiveSessions: () => { accessed = true; return []; } },
    });
    expect(result.ok).toBe(true);
    expect(result.packagePath).toBeUndefined();
    expect(result.transcriptSource).toBe('not-applicable');
    expect(accessed).toBe(false);
    expect(await storage.exists('dialogue/transcript-WI-T.json')).toBe(false);
    expect(result.prompt).toContain('artifacts/S01/需求卡-WI-T-v1.0.json');
  });

  it('非法 stageId → validation；无工作项 → 占位 id + 降级注记', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root);
    const bad = await handleDispatchStage(runtime, { stageId: 'S99' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('validation');
    const result = await handleDispatchStage(runtime, { stageId: 's01' });
    expect(result.ok).toBe(true);
    expect(result.stageId).toBe('S01');
    expect(result.workItemId).toBe('no-workitem');
    expect(result.degraded?.some(note => note.includes('无工作项'))).toBe(true);
  });

  it('显式 workItemId 优先于最近工作项', async () => {
    const root = makeRoot();
    const runtime = stubRuntime(root, { workItems: [workItem('WI-A'), workItem('WI-B')] });
    const result = await handleDispatchStage(runtime, { stageId: 'S03', workItemId: 'WI-X' });
    expect(result.workItemId).toBe('WI-X');
  });
});