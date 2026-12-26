/**
 * sf-core · 过程元模型类型（大纲 §4.1、§9；设计说明 WI-001 v1.0 §2/§4）。
 * 内核零宿主依赖（REQ-015）：本文件及 sf-core 全部模块不 import 任何 DSH/UI 包。
 */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** 生产模式（§4.6：配置而非模型）。 */
export type ProductionMode = 'exploration' | 'standard' | 'rigorous';

/** 风险分级（§2.4，L0–L4）。 */
export type RiskLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

/** 工作项状态机（附录 A）：confirming→designing→building→verifying→previewing→merged/abandoned；继续修改回流 building。 */
export type WorkItemState =
  | 'confirming' | 'designing' | 'building' | 'verifying' | 'previewing' | 'merged' | 'abandoned';

/** 阶段状态机（附录 A）：not-started→inputs-ready→running→review→confirmed→baselined/merged；分支 skipped/human-mode。 */
export type StageState =
  | 'not-started' | 'inputs-ready' | 'running' | 'review' | 'confirmed' | 'baselined' | 'merged' | 'skipped' | 'human-mode';

/** 五态诚实标记（§8.7）。 */
export type FiveStateVerdict = 'passed' | 'failed' | 'unverified' | 'static-pass' | 'waived';

/** 门禁项类型（§6.1 机器门禁）。 */
export type GateItemKind = 'build' | 'lint' | 'test' | 'scenario' | 'coverage' | 'scope' | 'custom';

/** Run 类型（§9.3；lint=静态/lint 检查真实执行）。 */
export type RunKind = 'build' | 'test' | 'lint' | 'preview' | 'cleanup';

/** Run 结果（§9.3）；测试结论按真实运行记录计算（REQ-013）。 */
export type RunResult = 'passed' | 'failed' | 'aborted';

/** 红线类型（§5.5 / REQ-017）。 */
export type RedlineKind = 'unauthorized' | 'delete-real-data' | 'expand-permission' | 'goal-conflict' | 'persistent-failure';

/** 过程模型中的机器门禁项定义。 */
export interface GateItemDef {
  id: string;
  kind: GateItemKind;
  description: string;
}

/** 人工节点定义（按生产模式启用）。 */
export interface HumanNodeDef {
  /** 节点标识，如 confirm-requirements / design-review / acceptance-decision。 */
  node: string;
  description: string;
  /** 启用了该人工节点的生产模式；缺省=全部模式。 */
  modes?: ProductionMode[];
  /** 关键人工节点（S01/S05）默认禁止跳过（§4.4）。 */
  critical?: boolean;
}

/** 阶段定义（StageDef，§4.1）。 */
export interface StageDef {
  stageId: string;
  name: string;
  purpose: string;
  /** 输入清单（准入引用，如 requirement-card、design-spec）。 */
  inputs: string[];
  /** 输出产物清单（模板 id）。 */
  outputs: string[];
  entryCriteria: string[];
  exitCriteria: string[];
  machineGates: GateItemDef[];
  humanNodes: HumanNodeDef[];
  /** 绑定的执行器 id（注册表装载，§11.3）。 */
  executorId: string;
  /** 评审策略要点（§6.1 分层）。 */
  reviewPolicy: {
    /** 标准模式是否抽查确认；严谨模式必审（§4.2）。 */
    standardSpotCheck: boolean;
    rigorousMustReview: boolean;
  };
}

/** 过程模型（ProcessModel，数据定义，§4.6）。 */
export interface ProcessModel {
  modelId: string;
  name: string;
  /** 有序阶段集合。 */
  stages: StageDef[];
}

/** 预算（§5.5：轮次/时长/token）。 */
export interface Budget {
  rounds?: number;
  minutes?: number;
  tokens?: number;
}

export interface BudgetUsed {
  rounds: number;
  minutes: number;
  tokens: number | null;
  note?: string;
}

/** 验收场景（§9.3；冻结后不可原地修改，REQ-012）。 */
export interface AcceptanceScenario {
  scenarioId: string;
  workItemId: string;
  precondition: string;
  action: string;
  expected: string;
  verifyMethod: string;
  confirmedVersion: string;
  frozen: boolean;
}

/** 执行记录 Run（§9.3）。 */
export interface Run {
  runId: string;
  kind: RunKind;
  workItemId: string;
  stageId: string;
  executor: string;
  inputVersion: string;
  environment: string;
  startedAt: string;
  cost: { rounds?: number; minutes?: number; tokens?: number | null };
  result: RunResult;
  reportRef: string;
}

/** 验证证据 Evidence（§9.3；与 Run/场景/构建版本/环境绑定，REQ-013）。 */
export interface Evidence {
  evidenceId: string;
  runId: string;
  scenarioId?: string;
  buildVersion: string;
  environment: string;
  actualResult: string;
  logPath?: string;
  screenshotPath?: string;
  /** 代码或环境变化后旧证据标记待复查，不得沿用（§8.7）。 */
  pendingReview?: boolean;
  createdAt: string;
}

/** 人工豁免记录（§8.7：接受风险的人/原因/期限，保留原测试状态）。 */
export interface Waiver {
  acceptedBy: string;
  reason: string;
  /** ISO 日期；过期后豁免失效，恢复原测试状态。 */
  validUntil: string;
}

/** 工作项（§9.3）。 */
export interface WorkItem {
  workItemId: string;
  title: string;
  goal: string;
  scope: string[];
  /** 保持不变项（REQ-011～018 等）。 */
  invariants: string[];
  startVersion: string | null;
  scenarioIds: string[];
  riskLevel: RiskLevel;
  budget: Budget;
  budgetUsed: BudgetUsed;
  state: WorkItemState;
  stateNote?: string;
  /** 阶段引用与状态（stageId → 状态/产物/Run 引用）。 */
  stageStates: Record<string, StageState>;
  stageRefs: Record<string, Record<string, JsonValue>>;
  createdAt: string;
  updatedAt: string;
}

/** 项目元信息（sf.json，§8.5）。 */
export interface ProjectMeta {
  schemaVersion: number;
  projectId: string;
  name: string;
  processModel: string;
  mode: ProductionMode;
  gatePolicy: 'machine-first' | 'rigorous';
  projectRoot: string;
  locale: string;
  budgetDefaults: Budget;
  riskDefaults: RiskLevel;
  designBaseline?: string;
  workItems: string[];
  createdAt: string;
  updatedAt: string;
}

/** 审计事件（§8.6：追加式 JSON Lines，只追加不修改）。 */
export interface AuditEvent {
  ts: string;
  actor: string;
  role: string;
  action: string;
  object: string;
  before?: string;
  after?: string;
  reason?: string;
  dialogRef?: string;
}

/** 基线（§8.4：确认快照引用+确认记录；不可原地修改）。 */
export interface Baseline {
  baselineId: string;
  createdAt: string;
  createdBy: string;
  /** 创建依据（确认记录引用）。 */
  basis: string;
  /** 纳入的版本引用清单（artifactId@version）。 */
  artifactVersions: string[];
  /** git tag 锚定（§8.2；缺口 E1 解除后补记）。 */
  gitTag?: string;
  note?: string;
}

/** 发布（§8.2/§8.3：RL-<NNN> 顺序号+不可变快照；只增不改；正式发布单独授权 REQ-014）。 */
export interface Release {
  releaseId: string;
  /** 可选语义标签 v<major>.<minor>.<patch>，发布人指定。 */
  tag?: string;
  notes: string;
  includedVersions: string[];
  releasedBy: string;
  releasedAt: string;
  baselineId?: string;
  /** 单独授权记录（REQ-014）。 */
  authorizationRef: string;
  snapshotDir: string;
}

/** 体验版变更（REQ-020/CR-002）。 */
export interface PreviewChange {
  changeId: string;
  previewId: string;
  fromBuild: string;
  toBuild: string;
  /** 触发源：体验反馈回流/关联 CR/开发环修复/手动重建。 */
  trigger: 'feedback' | 'cr' | 'dev-fix' | 'manual';
  diffSummary: string;
  operator: string;
  at: string;
  userAcked: boolean;
}

/** 体验版本（§9.3；运行于开发侧，不等于发布 §8.2）。 */
export interface Preview {
  previewId: string;
  workItemId: string;
  buildId: string;
  entry: string;
  validUntil: string;
  knownLimits: string[];
  compareWith?: string;
  feedbackIds: string[];
  state: 'active' | 'replaced' | 'closed';
  /** 替换试用中的体验版须用户知悉（REQ-020）。 */
  userAcked: boolean;
  changes: PreviewChange[];
}

/** 评审意见（§6.4）。 */
export interface ReviewOpinion {
  opinionId: string;
  workItemId: string;
  stageId: string;
  artifactId: string;
  baseVersion: string;
  author: string;
  role: string;
  type: 'suggestion' | 'defect' | 'question' | 'preview-feedback';
  severity: 'L0' | 'L1' | 'L2' | 'L3' | 'L4';
  location?: string;
  content: string;
  expected?: string;
  status: 'open' | 'adopted' | 'partially-adopted' | 'rejected' | 'resolved';
  resolution?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  dialogRef?: string;
  /** 体验反馈回流关联的体验版本与场景（§7.1）。 */
  previewId?: string;
  scenarioId?: string;
  createdAt: string;
}

/** 评审决定（§6.4）。 */
export interface ReviewDecision {
  decisionId: string;
  stageId: string;
  artifactId: string;
  version: string;
  decision: 'confirm' | 'reject' | 'confirm-with-conditions';
  decider: string;
  decidedAt: string;
  comment?: string;
  conditions?: string[];
  dialogRef?: string;
}

/** 修订记录（§6.4；路径 A 人工直接修改 / 路径 B 意见驱动+自动重验证 §6.2）。 */
export interface RevisionRecord {
  revisionId: string;
  artifactId: string;
  fromVersion: string;
  toVersion: string;
  path: 'A' | 'B';
  opinionIds: string[];
  diffSummary: string;
  testEvidenceIds: string[];
  author: string;
  at: string;
}

/** 变更请求（§7.3）。 */
export interface ChangeRequest {
  crId: string;
  title: string;
  description: string;
  requester: string;
  requestedAt: string;
  targets: string[];
  reason: string;
  urgency: 'normal' | 'urgent';
  riskLevel: RiskLevel;
  proposerImpact?: string;
  attachments?: string[];
  status: CrStatus;
  /** 变更域（CR-004/设计 §4：requirement/design/code/test/acceptance——需求提出者工作区变更域排序依据，REQ-035）。 */
  domains?: string[];
  domainsNote?: string;
}

/** CR 状态机（§7.2）。 */
export type CrStatus =
  | 'draft' | 'submitted' | 'impact-analysis' | 'pending-approval'
  | 'approved' | 'executing' | 'verifying' | 'closed'
  | 'rejected' | 'shelved' | 'cancelled' | 'rolled-back';

/** 影响分析（§7.4：自动图+漂移）。 */
export interface ImpactAnalysis {
  crId: string;
  artifactImpacts: string[];
  stageImpacts: string[];
  requirementImpacts: string[];
  testImpacts: string[];
  conflicts: string[];
  rollbackStrategy?: string;
  driftAlerts: string[];
  at: string;
}

/** 审批记录（§7.5）。 */
export interface ApprovalRecord {
  crId: string;
  approver: string;
  decidedAt: string;
  conclusion: 'approved' | 'rejected' | 'escalated';
  conditions?: string[];
  basis: string;
}

/** 变更执行（§7.6）。 */
export interface ChangeExecution {
  crId: string;
  executedBy: string;
  at: string;
  newVersions: string[];
  downstreamPendingReview: string[];
  verificationRef?: string;
  closedAt?: string;
}

/** 追溯边（TraceLink 连接任意对象，§9.1）。 */
export interface TraceLink {
  from: string;
  to: string;
  kind: 'requirement-to-scenario' | 'scenario-to-design' | 'design-to-code' | 'code-to-test'
    | 'test-to-evidence' | 'opinion-to-revision' | 'cr-to-artifact' | 'baseline-to-artifact'
    | 'release-to-baseline' | 'preview-to-feedback' | 'feedback-to-cr' | 'evidence-to-run'
    | 'custom';
  dialogRef?: string;
  createdAt: string;
}

/** JSON→MD 导出记录（REQ-019/CR-001；导出产生 ExportRecord 写入审计）。 */
export interface ExportRecord {
  exportId: string;
  recordType: 'requirement' | 'design' | 'test-record' | 'acceptance';
  id: string;
  targetVersion: string;
  outputPath: string;
  exporter: string;
  at: string;
  dialogRef?: string;
}

/** 产物版本（配置项及其版本，§9.1）。 */
export interface ArtifactVersion {
  artifactId: string;
  version: string;
  /** v0.n 草稿 / v1.0 确认固化 / minor+1 / major+1（§8.3）。 */
  kind: 'draft' | 'confirmed' | 'minor-revision' | 'major-revision';
  stageId: string;
  workItemId: string;
  path: string;
  contentRef: string;
  frozen: boolean;
  createdAt: string;
  createdBy: string;
  dialogRef?: string;
}

/** 环境探测结果（REQ-018/PR-001：探测顺序 gh→GitHub Desktop→git→网络→凭据，设计 §3.6）。 */
export interface EnvironmentProbeResult {
  probedAt: string;
  rule: string;
  /** 判定依据：github / non-github / unknown（保守=非 GitHub）。 */
  platformVerdict: 'github' | 'non-github' | 'unknown';
  findings: Array<{
    id: string;
    label: string;
    status: 'present' | 'missing' | 'degraded';
    detail: string;
  }>;
  /** 缺口清单（未验证项如实列明，REQ-013/REQ-018）。 */
  gaps: string[];
}

/** AgentBridge 交接包（§3.5 执行者可替换：字段固定）。 */
export interface HandoverPackage {
  goal: string;
  authorization: string;
  completed: string[];
  failedAttempts: string[];
  gaps: string[];
  nextSteps: string[];
  budgetRemaining: { rounds?: number; minutes?: number; tokens?: number | null };
}

/** AgentTask：数据对象，DSH 适配翻译为提示与工具交互（§5.4）。 */
export interface AgentTask {
  taskId: string;
  stageId: string;
  workItemId: string;
  /** 任务指令（面向 Agent 的自然语言+结构化约束）。 */
  instruction: string;
  /** 硬约束（如 REQ-012 不得放宽验收条件）。 */
  constraints: string[];
  inputs: Record<string, JsonValue>;
  handover?: HandoverPackage;
  /** 预算剩余（超限暂停升级，§5.5）。 */
  budgetRemaining?: { rounds?: number; minutes?: number; tokens?: number | null };
}

/** 五态判定结果（§8.7；形状在 core 定义，计算由 domain 实现注入——执行器经 StageServices 消费）。 */
export interface ScenarioVerdictResult {
  scenarioId: string;
  verdict: FiveStateVerdict;
  /** unverified/failed 时的缺口或失败说明。 */
  gap?: string;
  evidenceRefs: string[];
  runRefs: string[];
  /** 人工豁免时保留的原测试状态（§8.7）。 */
  originalVerdict?: FiveStateVerdict;
  waiver?: Waiver;
}
