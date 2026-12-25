/**
 * sf-core · 端口契约（§10.2 内部模块接口；实现注入）。
 * 契约置于 core 的原因：执行器（→core 契约与模板，§11.2）须消费 BuildRunner/GitService/AgentBridge；
 * 设计 §3.4 将端口列于领域服务节，依赖方向规则（§11.2）要求契约下沉 core——此为设计一致性精化，非越界。
 */
import type { AgentTask, EnvironmentProbeResult, RunResult } from './types.js';

/** 命令执行端口（GitService/BuildRunner 实现注入；测试可替身）。 */
export interface CommandRunner {
  run(
    exe: string,
    args: string[],
    options?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; input?: string },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

/** GitService 端口（§8.2 双库 git 映射：worktree=开发单元、commit=审计锚点、tag=基线、release=发布库）。 */
export interface GitService {
  currentBranch(cwd: string): Promise<string>;
  /** 主分支当前 SHA（合并前重查用，REQ-016）。 */
  mainSha(cwd: string, mainBranch?: string): Promise<string>;
  /** 创建工作项隔离工作区（REQ-011：不污染主分支与用户未提交内容）。 */
  createWorktree(
    cwd: string,
    branch: string,
    worktreePath: string,
    options?: { baseRef?: string; createBranch?: boolean },
  ): Promise<{ branch: string; worktreePath: string; created: boolean }>;
  removeWorktree(cwd: string, worktreePath: string): Promise<void>;
  listWorktrees(cwd: string): Promise<Array<{ path: string; branch: string; sha: string }>>;
  status(cwd: string): Promise<{ branch: string; clean: boolean; entries: string[] }>;
  /** 暂存并提交全部变更，返回提交 SHA（审计锚点）。 */
  commitAll(cwd: string, message: string): Promise<string>;
  tag(cwd: string, tagName: string, options?: { ref?: string; message?: string; force?: boolean }): Promise<void>;
}

/** 一次执行的结构化结果（BuildRunner 输出，供 Run 记录）。 */
export interface RunOutcome {
  result: RunResult;
  /** 日志落盘路径（证据绑定，§9.3）。 */
  logPath?: string;
  output?: string;
  startedAt: string;
  cost?: { rounds?: number; minutes?: number; tokens?: number | null };
}

/** BuildRunner 端口（§3.2：装依赖/构建/跑测试/启动预览/清理；结构化 Run 结果；真实执行，REQ-003）。 */
export interface BuildRunner {
  installDependencies(cwd: string): Promise<RunOutcome>;
  build(cwd: string): Promise<RunOutcome>;
  test(cwd: string, options?: { filter?: string }): Promise<RunOutcome>;
  startPreview(cwd: string, options?: { entry?: string }): Promise<RunOutcome>;
  cleanup(cwd: string): Promise<RunOutcome>;
}

/** 环境探测端口（REQ-018/PR-001：探测顺序 gh→GitHub Desktop→git→网络→凭据，设计 §3.6）。 */
export interface EnvironmentProber {
  probe(): Promise<EnvironmentProbeResult>;
}

/** AgentBridge 端口（ADR-04：Agent 能力经端口注入；交接包含目标/授权/已完成/失败尝试/缺口/下一步/剩余预算，§3.5）。 */
export interface AgentBridge {
  generate(task: AgentTask): Promise<AgentResult>;
  revise(task: AgentTask, feedback: string): Promise<AgentResult>;
  analyze(query: string, context?: Record<string, unknown>): Promise<AgentResult>;
}

export interface AgentResult {
  output: string;
  /** 产物路径/引用。 */
  artifacts?: string[];
  dialogRef?: string;
  tokens?: number;
}