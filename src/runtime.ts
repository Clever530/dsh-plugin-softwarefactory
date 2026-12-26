/**
 * SF 组合根（composition root）：存储→引擎→领域服务→执行器注册→门禁判定器接线。
 * 位于模块图顶层（允许 import 全部模块）；各模块间依赖方向仍由 §11.2 约束并由 RC-009 扫描把关。
 * 门禁判定器原则（REQ-013）：无真实检查不做 passed——判定器执行真实检查（要素齐套/覆盖/范围/红线/场景报告齐套），
 * 不适用自定义判定的项走引擎默认 Run 证据判定（无真实 Run → unverified+缺口）。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CommandRunner, EnvironmentProber } from './core/ports.js';
import type { Evidence, ProductionMode, ProcessModel, Run } from './core/types.js';
import { ProcessEngine } from './core/engine.js';
import { EventBus } from './core/events.js';
import type { GateContext, GateItemEvaluator } from './core/gate.js';
import type { StageServices } from './core/stage-executor.js';
import { FileStorageAdapter } from './storage/file-storage.js';
import { NodeGitService } from './storage/git-service.js';
import {
  ArtifactService, CmService, ChangeService, MaterialPolicy, NodeBuildRunner, NodeCommandRunner, NodeEnvironmentProber,
  PreviewRuntime, ProjectRegistry, ReviewService, TraceService, computeScenarioVerdict,
} from './domain/index.js';
import {
  createWaterfall5Executors, waterfall5ExecutorIds, DialogueKit, extractReqIds,
} from './executors/index.js';
import {
  loadProcessModel, loadRegressionChecklist, renderTemplate,
  validateChecklistCoverage, validateModelExecutorBindings, validateTemplateReferences, validateRequirementCoverage,
  type RegressionChecklist, type RegressionItem, type TemplateProcessModel,
} from './templates/index.js';
import { scanSourceDir } from './quality/dependency-scan.js';
import { ValidationError } from './core/errors.js';

export interface SfRuntimeOptions {
  /** SF 工程数据根（sf.json/process/artifacts 所在）。 */
  projectRoot: string;
  now?: () => string;
  mode?: ProductionMode;
  actor?: string;
  role?: string;
  /** git 可执行文件（绝对路径；环境探测注入；缺省不启用 GitService）。 */
  gitExe?: string;
  /** npm 可执行文件（缺省不启用 NodeBuildRunner）。 */
  npmExe?: string;
  gitConfigArgs?: string[];
  mainBranch?: string;
  commandRunner?: CommandRunner;
  /** 平台判定依据（PR-001）。 */
  platform?: { userDeclaration?: 'github' | 'non-github' | null; remoteUrl?: string | null };
  /** 是否注册 waterfall-5 执行器（默认 true）。 */
  registerExecutors?: boolean;
  /** 代码目录（S02 依赖方向门禁扫描目标；缺省探测 .worktrees/wi-001-s03/src）。 */
  codeDir?: string;
}

export interface SfRuntime {
  projectRoot: string;
  storage: FileStorageAdapter;
  eventBus: EventBus;
  engine: ProcessEngine;
  artifacts: ArtifactService;
  reviews: ReviewService;
  changes: ChangeService;
  traces: TraceService;
  cm: CmService;
  previews: PreviewRuntime;
  /** CR-004/REQ-026：项目登记与工作区管理。 */
  projects: ProjectRegistry;
  /** CR-004/REQ-036：资料调用权限矩阵。 */
  materials: MaterialPolicy;
  git: NodeGitService | null;
  buildRunner: NodeBuildRunner | null;
  prober: EnvironmentProber;
  model: TemplateProcessModel;
  checklist: RegressionChecklist;
  executorIds: string[];
  codeDir: string | null;
}

/** 读阶段最新草稿（引擎 submitDraft 落盘 draft-<n>.json）。 */
async function latestStageDraft(storage: FileStorageAdapter, workItemId: string, stageId: string): Promise<Record<string, unknown> | null> {
  const dir = `process/stages/${workItemId}-${stageId}`;
  const names = (await storage.listDir(dir)).filter(name => /^draft-\d+\.json$/.test(name)).sort();
  const latest = names[names.length - 1];
  if (!latest) return null;
  const loaded = await storage.readJson<{ draft: Record<string, unknown> }>(`${dir}/${latest}`);
  return loaded?.data.draft ?? null;
}

export async function createSfRuntime(options: SfRuntimeOptions): Promise<SfRuntime> {
  const now = options.now ?? (() => new Date().toISOString());
  const storage = new FileStorageAdapter(options.projectRoot);
  const eventBus = new EventBus();
  const runner: CommandRunner = options.commandRunner ?? new NodeCommandRunner();

  const model = loadProcessModel();
  const checklist = loadRegressionChecklist();
  const executorIds = waterfall5ExecutorIds();
  const bindingProblems = validateModelExecutorBindings(model, executorIds);
  const templateProblems = validateTemplateReferences(model);
  if (bindingProblems.length > 0 || templateProblems.length > 0) {
    throw new ValidationError([...bindingProblems, ...templateProblems]);
  }

  const defaultCodeDir = path.join(options.projectRoot, '.worktrees', 'wi-001-s03', 'src');
  const codeDir = options.codeDir ?? (existsSync(defaultCodeDir) ? defaultCodeDir : null);

  const git = options.gitExe
    ? new NodeGitService({ gitExe: options.gitExe, runner, mainBranch: options.mainBranch, gitConfigArgs: options.gitConfigArgs })
    : null;
  const buildRunner = options.npmExe
    ? new NodeBuildRunner({
      runner,
      npmExe: options.npmExe,
      logDir: path.join(options.projectRoot, 'process', 'stages', '_build-logs'),
      now,
    })
    : null;
  const prober = new NodeEnvironmentProber({ runner, now, platform: options.platform });

  const artifacts = new ArtifactService(storage, eventBus, { actor: options.actor, role: options.role, now });
  const reviews = new ReviewService(storage, eventBus, { actor: options.actor, role: options.role, now });
  const traces = new TraceService(storage, eventBus, { now });
  const changes = new ChangeService(storage, eventBus, {
    actor: options.actor,
    role: options.role,
    now,
    markStale: (workItemId, stageId, reason) => engine.markEvidenceStale(workItemId, stageId, reason),
  });
  const cm = new CmService(storage, eventBus, {
    actor: options.actor,
    role: options.role,
    now,
    git: git ?? undefined,
    gitCwd: options.projectRoot,
    isVersionConfirmed: async (artifactId, version) => {
      const entry = await artifacts.listVersions(artifactId);
      const found = entry?.versions.find(candidate => candidate.version === version);
      return found?.kind === 'confirmed' || found?.frozen === true;
    },
    hasOpenFatalOpinions: async (artifactId) => {
      const opinions = await reviews.listOpinions();
      return opinions.some(opinion =>
        opinion.artifactId === artifactId
        && opinion.status === 'open'
        && (opinion.severity === 'L3' || opinion.severity === 'L4'));
    },
  });

  const services: StageServices = {
    renderTemplate: (templateId, values) => renderTemplate(templateId, values),
    saveArtifact: (input) => artifacts.createVersion(input),
    addTraceLink: async (link) => { await traces.addLink(link); },
    readArtifact: (artifactId, version) => (version === 'latest'
      ? (async () => {
        const latest = await artifacts.latestVersion(artifactId);
        return latest === null ? null : artifacts.readVersion(artifactId, latest);
      })()
      : artifacts.readVersion(artifactId, version)),
    stageDataDir: (workItemId, stageId) => `process/stages/${workItemId}-${stageId}`,
    computeVerdict: (input) => computeScenarioVerdict(input.scenario, input.runs, input.evidence, {
      buildVersion: input.buildVersion,
      environment: input.environment,
      now: input.now,
      expectationMatch: input.expectationMatch,
      staticCheckOnly: input.staticCheckOnly,
      waiver: input.waiver,
    }),
  };

  // ---- 自定义门禁判定器（真实检查；无真实检查不 passed，REQ-013） ----
  const engineHolder: { engine?: ProcessEngine } = {};
  const gateItemEvaluators = new Map<string, GateItemEvaluator>();

  gateItemEvaluators.set('s01-elements-complete', async (_item, ctx) => {
    const kit = new DialogueKit(storage);
    const completeness = await kit.elementCompletenessCheck(ctx.workItemId);
    return completeness.complete
      ? { status: 'passed', evidenceRefs: [`dialogue/element-pool-${ctx.workItemId}.json`] }
      : { status: 'failed', gap: `要素齐套校验未通过：${completeness.gaps.join('; ')}` };
  });

  gateItemEvaluators.set('s02-scenario-coverage', async (_item, ctx) => {
    const draft = await latestStageDraft(storage, ctx.workItemId, 'S02');
    const design = draft?.design as { checklist?: RegressionItem[] } | undefined;
    const items = design?.checklist ?? [];
    if (items.length === 0) return { status: 'failed', gap: '设计草稿无回归检查单（G1）' };
    const workItem = await storage.readJson<{ scenarioIds: string[] }>(`process/workitems/${ctx.workItemId}.json`);
    const scenarioIds = workItem?.data.scenarioIds ?? [];
    const coverage = validateChecklistCoverage({ checklistId: 'gate', source: 's02-draft', items }, scenarioIds);
    return coverage.missing.length === 0
      ? { status: 'passed', evidenceRefs: [`process/stages/${ctx.workItemId}-S02/`] }
      : { status: 'failed', gap: `回归检查单未覆盖场景：${coverage.missing.join(', ')}（G1）` };
  });

  gateItemEvaluators.set('s02-requirement-coverage', async (_item, ctx) => {
    const draft = await latestStageDraft(storage, ctx.workItemId, 'S02');
    const design = draft?.design as { checklist?: RegressionItem[]; reqIds?: string[]; content?: string } | undefined;
    const items = design?.checklist ?? [];
    const reqIds = design?.reqIds ?? extractReqIds(design?.content ?? '');
    if (reqIds.length === 0) return { status: 'failed', gap: '设计草稿未解析出 REQ 编号（G2 期望集无法派生）' };
    const coverage = validateRequirementCoverage({ checklistId: 'gate', source: 's02-draft', items }, reqIds);
    return coverage.missing.length === 0
      ? { status: 'passed', evidenceRefs: [`process/stages/${ctx.workItemId}-S02/`] }
      : { status: 'failed', gap: `设计未落点需求：${coverage.missing.join(', ')}（G2）` };
  });

  gateItemEvaluators.set('s02-dependency-direction', async (_item, ctx) => {
    void ctx;
    if (!codeDir || !existsSync(codeDir)) {
      return { status: 'unverified', gap: '代码目录未指定/尚未生成（greenfield：依赖方向在 S03 出口经 npm run check 复扫，REQ-018 如实标记）' };
    }
    const report = scanSourceDir(codeDir);
    return report.violations.length === 0
      ? { status: 'passed', evidenceRefs: [codeDir] }
      : {
        status: 'failed',
        gap: `依赖方向违规 ${report.violations.length} 处：${report.violations.slice(0, 5).map(v => `${v.file}: ${v.rule}`).join('; ')}`,
      };
  });

  gateItemEvaluators.set('s02-scope', async (_item, ctx) => {
    const draft = await latestStageDraft(storage, ctx.workItemId, 'S02');
    const design = draft?.design as { exclusions?: string } | undefined;
    const exclusions = (design?.exclusions ?? '').trim();
    return exclusions.length > 0
      ? { status: 'passed', evidenceRefs: [`process/stages/${ctx.workItemId}-S02/`] }
      : { status: 'failed', gap: '缺少范围外排除清单节（REQ-010 范围受控）' };
  });

  gateItemEvaluators.set('s03-no-redline', async (_item, ctx) => {
    void ctx;
    if (engineHolder.engine?.isPausedByRedline) {
      return { status: 'failed', gap: '红线暂停中：准出冻结，升级人工（REQ-017）' };
    }
    return { status: 'passed' };
  });

  gateItemEvaluators.set('s04-scenario', async (_item, ctx) => {
    // 场景冒烟门禁：报告齐套性——失败=门禁失败；unverified 必须显式缺口（SC-005）；判定本身保持诚实（不冒充 passed）。
    const workItem = await storage.readJson<{ scenarioIds: string[]; stageRefs: Record<string, Record<string, unknown>> }>(`process/workitems/${ctx.workItemId}.json`);
    const scenarioIds = workItem?.data.scenarioIds ?? [];
    const buildVersion = String(workItem?.data.stageRefs.S03?.candidateVersion ?? 'unbound');
    const base = `process/stages/${ctx.workItemId}-S04`;
    const runs: Run[] = [];
    const evidence: Evidence[] = [];
    for (const name of await storage.listDir(`${base}/runs`)) {
      const loaded = await storage.readJson<Run>(`${base}/runs/${name}`);
      if (loaded) runs.push(loaded.data);
    }
    for (const name of await storage.listDir(`${base}/evidence`)) {
      const loaded = await storage.readJson<Evidence>(`${base}/evidence/${name}`);
      if (loaded) evidence.push(loaded.data);
    }
    const problems: string[] = [];
    for (const scenarioId of scenarioIds) {
      const verdict = computeScenarioVerdict(
        { scenarioId, workItemId: ctx.workItemId, precondition: '', action: '', expected: '', verifyMethod: '', confirmedVersion: 'frozen', frozen: true },
        runs, evidence,
        { buildVersion, environment: 'gate', now: now() },
      );
      if (verdict.verdict === 'failed') problems.push(`${scenarioId}: failed`);
      if (verdict.verdict === 'unverified' && !verdict.gap) problems.push(`${scenarioId}: unverified without gap (REQ-018)`);
    }
    return problems.length === 0
      ? { status: 'passed', evidenceRefs: [base] }
      : { status: 'failed', gap: `场景冒烟报告不齐套：${problems.join('; ')}` };
  });

  const engine = new ProcessEngine({
    storage,
    eventBus,
    mode: options.mode,
    now,
    services,
    actor: options.actor,
    role: options.role,
    gateItemEvaluators,
    mainBranchCheck: git
      ? async () => {
        try {
          const sha = await git.mainSha(options.projectRoot);
          return { ok: true, detail: `main sha ${sha.slice(0, 12)}` };
        } catch (err) {
          return { ok: false, detail: String(err) };
        }
      }
      : undefined,
  });
  engineHolder.engine = engine;
  // 过程模型为数据定义（§4.6）：TemplateProcessModel 与 core ProcessModel 结构兼容；
  // 注册时引擎做引用校验（重复 id/空阶段），数据语义由 loadProcessModel 形状校验把关。
  engine.registerModel(model as unknown as ProcessModel);
  if (options.registerExecutors !== false) {
    for (const executor of createWaterfall5Executors()) {
      engine.registerExecutor(executor);
    }
  }

  const previews = new PreviewRuntime(storage, eventBus, {
    actor: options.actor,
    role: options.role,
    now,
    changes,
    reviews,
    onAcceptMerge: (workItemId, mergeOptions) => engine.mergeWorkItem(workItemId, mergeOptions),
    onContinueModify: (workItemId, reason, dialogRef) => engine.continueModify(workItemId, reason, { dialogRef }),
  });

  // CR-004：项目登记 + 资料权限（设计 §3.4/§3.7）。
  const projects = new ProjectRegistry(storage, eventBus, {
    projectRoot: options.projectRoot, actor: options.actor, role: options.role, now,
  });
  const materials = new MaterialPolicy(storage, eventBus, { actor: options.actor, role: options.role, now });

  await engine.resume();
  await storage.rebuildIndex().catch(() => undefined);

  return {
    projectRoot: options.projectRoot,
    storage,
    eventBus,
    engine,
    artifacts,
    reviews,
    changes,
    traces,
    cm,
    previews,
    projects,
    materials,
    git,
    buildRunner,
    prober,
    model,
    checklist,
    executorIds,
    codeDir,
  };
}
