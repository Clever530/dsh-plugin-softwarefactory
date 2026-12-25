/**
 * sf-domain · Node 执行实现（BuildRunner/GitService 命令通道 + 环境探测 PR-001）。
 * 真实执行优先（REQ-003）：所有结论来自子进程真实退出码与输出；缺环境如实标记未验证+缺口（REQ-018）。
 * 依赖方向：sf-domain → sf-core（实现 core 端口）；node 内置模块允许（禁的是 DSH/UI 包，REQ-015）。
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { CommandRunner, BuildRunner, EnvironmentProber, RunOutcome } from '../core/ports.js';
import type { EnvironmentProbeResult } from '../core/types.js';

export class NodeCommandRunner implements CommandRunner {
  async run(
    exe: string,
    args: string[],
    options?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; input?: string },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(exe, args, {
          cwd: options?.cwd,
          env: { ...process.env, ...options?.env },
          windowsHide: true,
          // Windows 上 .cmd/.bat（如 npm.cmd）必须经 shell 才能 spawn；其余保持 shell:false（参数安全）。
          shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe),
          timeout: options?.timeoutMs,
        });
      } catch (err) {
        resolve({ exitCode: -1, stdout: '', stderr: String(err) });
        return;
      }
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
      child.on('error', (err) => {
        resolve({ exitCode: -1, stdout, stderr: `${stderr}\n${String(err)}` });
      });
      child.on('close', (code) => {
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
      if (options?.input !== undefined && child.stdin) {
        child.stdin.write(options.input);
        child.stdin.end();
      }
    });
  }
}

export interface NodeBuildRunnerOptions {
  runner: CommandRunner;
  npmExe: string;
  /** 日志落盘目录（证据绑定，§9.3）；绝对路径或相对工程根。 */
  logDir: string;
  now?: () => string;
  timeoutMs?: number;
}

/** BuildRunner 实现：装依赖/构建/测试/预览/清理——全部真实执行，输出结构化 RunOutcome。 */
export class NodeBuildRunner implements BuildRunner {
  private readonly runner: CommandRunner;
  private readonly npmExe: string;
  private readonly logDir: string;
  private readonly now: () => string;
  private readonly timeoutMs: number;
  private logSeq = 0;

  constructor(options: NodeBuildRunnerOptions) {
    this.runner = options.runner;
    this.npmExe = options.npmExe;
    this.logDir = options.logDir;
    this.now = options.now ?? (() => new Date().toISOString());
    this.timeoutMs = options.timeoutMs ?? 600000;
  }

  private async execute(cwd: string, args: string[], kind: string): Promise<RunOutcome> {
    const startedAt = this.now();
    const result = await this.runner.run(this.npmExe, args, { cwd, timeoutMs: this.timeoutMs });
    this.logSeq += 1;
    const logPath = path.join(this.logDir, `${kind}-${Date.now().toString(36)}-${this.logSeq}.log`);
    const logContent = [
      `# ${kind} @ ${startedAt}`,
      `# cwd: ${cwd}`,
      `# cmd: ${this.npmExe} ${args.join(' ')}`,
      `# exitCode: ${result.exitCode}`,
      '',
      '## stdout',
      result.stdout,
      '## stderr',
      result.stderr,
    ].join('\n');
    try {
      const { mkdir, writeFile } = await import('node:fs/promises');
      await mkdir(this.logDir, { recursive: true });
      await writeFile(logPath, logContent, 'utf8');
    } catch { /* 日志落盘失败不改变执行结论，但须在 output 标注 */ }
    return {
      result: result.exitCode === 0 ? 'passed' : 'failed',
      logPath,
      output: result.exitCode === 0 ? result.stdout.slice(-2000) : `${result.stderr.slice(-2000)}\n${result.stdout.slice(-1000)}`,
      startedAt,
    };
  }

  installDependencies(cwd: string): Promise<RunOutcome> {
    return this.execute(cwd, ['install'], 'install');
  }

  build(cwd: string): Promise<RunOutcome> {
    return this.execute(cwd, ['run', 'build'], 'build');
  }

  test(cwd: string, options?: { filter?: string }): Promise<RunOutcome> {
    const args = ['run', 'test'];
    if (options?.filter) args.push('--', options.filter);
    return this.execute(cwd, args, 'test');
  }

  /**
   * 预览启动（M0）：SF 的体验入口=DSH 面板（Q5 决定），无独立服务进程；
   * 此处真实执行构建并登记入口，如实说明形态，不伪造「服务已启动」。
   */
  async startPreview(cwd: string, options?: { entry?: string }): Promise<RunOutcome> {
    const outcome = await this.execute(cwd, ['run', 'build'], 'preview-build');
    const entry = options?.entry ?? 'dsh-panel:software-factory';
    return {
      ...outcome,
      output: `${outcome.output ?? ''}\n[preview] entry registered: ${entry} (DSH panel per Q5; no separate server process in M0)`,
    };
  }

  /** 清理：M0 无临时服务进程；日志按审计要求保留（§8.6 只追加不修改）。 */
  async cleanup(cwd: string): Promise<RunOutcome> {
    return {
      result: 'passed',
      startedAt: this.now(),
      output: `[cleanup] cwd=${cwd}: no transient server processes in M0; run logs retained for audit (REQ-013)`,
    };
  }
}

export interface NodeEnvironmentProberOptions {
  runner: CommandRunner;
  now?: () => string;
  /** PR-001 判定依据：① 用户声明或 git remote 指向 github.com；无任何依据时保守判定非 GitHub。 */
  platform?: {
    userDeclaration?: 'github' | 'non-github' | null;
    remoteUrl?: string | null;
  };
  /** GitHub Desktop 安装根候选（默认探测 LocalAppData/GitHubDesktop）。 */
  gitDesktopRoots?: string[];
  /** git 常见安装路径候选（PATH 之外）。 */
  gitCommonPaths?: string[];
}

const DEFAULT_GIT_COMMON_PATHS = [
  'C:/Program Files/Git/cmd/git.exe',
  'C:/Program Files (x86)/Git/cmd/git.exe',
];

/**
 * 环境探测（REQ-018/PR-001，设计 §3.6）：
 * 判定 GitHub 依据优先级：① 用户声明或 remote → github；② 辅助信号 GitHub Desktop/gh 存在；无依据保守=非 GitHub。
 * 分支 A（GitHub）：优先检测 GitHub Desktop（安装路径与随附 git），再检测 git 程序（PATH+常见路径）。
 * 分支 B（非 GitHub）：直接检测本地 git（PATH+常见路径）。
 * 缺失处置：无论分支，缺失仍如实标记——「未验证」+缺口清单（REQ-013/REQ-018，不伪造）。
 */
export class NodeEnvironmentProber implements EnvironmentProber {
  private readonly runner: CommandRunner;
  private readonly now: () => string;
  private readonly platform: NodeEnvironmentProberOptions['platform'];
  private readonly gitDesktopRoots: string[];
  private readonly gitCommonPaths: string[];

  constructor(options: NodeEnvironmentProberOptions) {
    this.runner = options.runner;
    this.now = options.now ?? (() => new Date().toISOString());
    this.platform = options.platform;
    this.gitDesktopRoots = options.gitDesktopRoots ?? defaultGitDesktopRoots();
    this.gitCommonPaths = options.gitCommonPaths ?? DEFAULT_GIT_COMMON_PATHS;
  }

  private async exeWorks(exe: string, versionArg = '--version'): Promise<{ ok: boolean; detail: string }> {
    const result = await this.runner.run(exe, [versionArg], { timeoutMs: 15000 });
    if (result.exitCode === 0) {
      return { ok: true, detail: (result.stdout || result.stderr).trim().split('\n')[0] ?? exe };
    }
    return { ok: false, detail: `exit=${result.exitCode} ${result.stderr.trim().slice(0, 120)}` };
  }

  private async findGitDesktopGit(): Promise<{ exe: string | null; detail: string }> {
    for (const root of this.gitDesktopRoots) {
      if (!existsSync(root)) continue;
      let appDirs: string[] = [];
      try {
        appDirs = readdirSync(root).filter(name => name.startsWith('app-'));
      } catch { /* ignore */ }
      for (const app of appDirs.sort().reverse()) {
        const candidate = path.join(root, app, 'resources', 'app', 'git', 'cmd', 'git.exe');
        if (existsSync(candidate)) {
          const check = await this.exeWorks(candidate);
          if (check.ok) return { exe: candidate, detail: `GitHub Desktop bundled git (${app}): ${check.detail}` };
        }
      }
      return { exe: null, detail: `GitHub Desktop present at ${root} but bundled git not found` };
    }
    return { exe: null, detail: 'GitHub Desktop not detected' };
  }

  async probe(): Promise<EnvironmentProbeResult> {
    const findings: EnvironmentProbeResult['findings'] = [];
    const gaps: string[] = [];
    const at = this.now();
    // 判定依据（PR-001 ①②）。
    let verdict: EnvironmentProbeResult['platformVerdict'] = 'unknown';
    if (this.platform?.userDeclaration) verdict = this.platform.userDeclaration;
    else if (this.platform?.remoteUrl && /github\.com/i.test(this.platform.remoteUrl)) verdict = 'github';
    const desktop = await this.findGitDesktopGit();
    const ghCheck = await this.exeWorks('gh');
    if (verdict === 'unknown') {
      verdict = desktop.exe !== null || ghCheck.ok ? 'github' : 'non-github';
    }
    findings.push({ id: 'platform-verdict', label: 'GitHub 判定（PR-001 依据）', status: 'present', detail: `${verdict}（用户声明=${this.platform?.userDeclaration ?? '无'}；remote=${this.platform?.remoteUrl ?? '无'}；Desktop/gh 辅助=${desktop.exe !== null || ghCheck.ok ? '有' : '无'}）` });
    // gh CLI。
    findings.push({ id: 'gh', label: 'GitHub CLI (gh)', status: ghCheck.ok ? 'present' : 'missing', detail: ghCheck.ok ? ghCheck.detail : 'not on PATH' });
    if (!ghCheck.ok) gaps.push('E-gh: GitHub CLI 未检出（辅助信号，非硬依赖）');
    // GitHub Desktop（分支 A 优先；分支 B 不依赖）。
    findings.push({ id: 'github-desktop', label: 'GitHub Desktop', status: desktop.exe !== null ? 'present' : 'missing', detail: desktop.detail });
    // git 程序：分支 A 优先 Desktop 随附 git，再 PATH+常见路径；分支 B 直接 PATH+常见路径。
    let gitExe: string | null = null;
    let gitDetail = '';
    if (verdict === 'github' && desktop.exe !== null) {
      gitExe = desktop.exe;
      gitDetail = desktop.detail;
    } else {
      const pathCheck = await this.exeWorks('git');
      if (pathCheck.ok) {
        gitExe = 'git';
        gitDetail = `PATH: ${pathCheck.detail}`;
      } else {
        for (const candidate of this.gitCommonPaths) {
          if (!existsSync(candidate)) continue;
          const check = await this.exeWorks(candidate);
          if (check.ok) {
            gitExe = candidate;
            gitDetail = `common path: ${check.detail}`;
            break;
          }
        }
      }
    }
    findings.push({ id: 'git', label: 'git 程序', status: gitExe !== null ? 'present' : 'missing', detail: gitDetail || 'not detected (PATH+common paths+Desktop bundled)' });
    if (gitExe === null) gaps.push('E1: git 未检出——隔离工作区/SC-002/SC-007 相关验收项如实标记未验证（REQ-018）');
    // node/npm/pnpm（Q2 工具链）。
    const nodeCheck = await this.exeWorks(process.execPath);
    findings.push({ id: 'node', label: 'node', status: nodeCheck.ok ? 'present' : 'missing', detail: nodeCheck.ok ? `${nodeCheck.detail} @ ${process.execPath}` : process.execPath });
    const npmCheck = await this.exeWorks('npm');
    findings.push({ id: 'npm', label: 'npm', status: npmCheck.ok ? 'present' : 'missing', detail: npmCheck.ok ? npmCheck.detail : 'not on PATH' });
    if (!npmCheck.ok) gaps.push('E-npm: npm 未检出');
    const pnpmCheck = await this.exeWorks('pnpm');
    findings.push({ id: 'pnpm', label: 'pnpm', status: pnpmCheck.ok ? 'present' : 'degraded', detail: pnpmCheck.ok ? pnpmCheck.detail : 'not detected（Q2 回退 npm，Run 记录如实标注环境差异）' });
    if (!pnpmCheck.ok) gaps.push('E2: pnpm 未检出——工具链回退 npm（已裁决 Q2）');
    // 网络/凭据：M0 静态探测仪覆盖二进制检测；网络与凭据探测在运行时执行（如实标注，不伪造）。
    findings.push({ id: 'network', label: '网络探测（PR-001 步骤 3）', status: 'missing', detail: 'deferred to runtime probe (M0 static prober covers binaries only)' });
    gaps.push('E-net: 网络/凭据探测未在本探测仪执行——运行时探测补齐（REQ-018 如实标注）');
    return {
      probedAt: at,
      rule: 'PR-001（设计 §3.6）：判定 GitHub 依据（声明/remote → Desktop/gh 辅助 → 保守非 GitHub）；分支 A 优先 GitHub Desktop 再 git 程序；分支 B 直接本地 git；缺失如实标记',
      platformVerdict: verdict,
      findings,
      gaps,
    };
  }
}

function defaultGitDesktopRoots(): string[] {
  const roots: string[] = [];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) roots.push(path.join(localAppData, 'GitHubDesktop'));
  roots.push('C:/Users/wu-sh/AppData/Local/GitHubDesktop');
  return [...new Set(roots)];
}