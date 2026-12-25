/**
 * sf-storage · GitService 实现（§8.2 双库 git 映射：worktree/branch=开发单元、commit=审计锚点、tag=基线、release=发布库）。
 * 命令执行经注入的 CommandRunner（E1：git 可执行文件绝对路径由环境注入，不硬编码——GitHub Desktop 内置 git）。
 * 依赖方向：sf-storage → sf-core（实现 core 端口契约）。
 */
import type { CommandRunner, GitService } from '../core/ports.js';
import { SfError } from '../core/errors.js';

export interface NodeGitServiceOptions {
  /** git 可执行文件（绝对路径；环境探测注入）。 */
  gitExe: string;
  runner: CommandRunner;
  /** 主分支名（默认 main）。 */
  mainBranch?: string;
  /** 每次调用附加的 git 配置（如 core.sshCommand、协议兼容项）。 */
  gitConfigArgs?: string[];
}

export class NodeGitService implements GitService {
  private readonly gitExe: string;
  private readonly runner: CommandRunner;
  private readonly mainBranch: string;
  private readonly configArgs: string[];

  constructor(options: NodeGitServiceOptions) {
    this.gitExe = options.gitExe;
    this.runner = options.runner;
    this.mainBranch = options.mainBranch ?? 'main';
    this.configArgs = options.gitConfigArgs ?? [];
  }

  private async git(cwd: string, args: string[]): Promise<string> {
    const result = await this.runner.run(this.gitExe, [...this.configArgs, ...args], { cwd });
    if (result.exitCode !== 0) {
      throw new SfError('git-failed', `git ${args.join(' ')} exited ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim()}`);
    }
    return result.stdout;
  }

  /** 不抛错版本：供存在性探测（show-ref 等）。 */
  private async tryGit(cwd: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return this.runner.run(this.gitExe, [...this.configArgs, ...args], { cwd });
  }

  async currentBranch(cwd: string): Promise<string> {
    const out = await this.git(cwd, ['branch', '--show-current']);
    return out.trim();
  }

  async mainSha(cwd: string, mainBranch?: string): Promise<string> {
    const branch = mainBranch ?? this.mainBranch;
    const out = await this.git(cwd, ['rev-parse', branch]);
    return out.trim();
  }

  async createWorktree(
    cwd: string,
    branch: string,
    worktreePath: string,
    options?: { baseRef?: string; createBranch?: boolean },
  ): Promise<{ branch: string; worktreePath: string; created: boolean }> {
    const existing = await this.listWorktrees(cwd);
    const normalized = pathNormalize(worktreePath);
    const found = existing.find(entry => pathNormalize(entry.path) === normalized);
    if (found) return { branch: found.branch || branch, worktreePath: found.path, created: false };
    const args = ['worktree', 'add'];
    if (options?.baseRef) {
      args.push('-b', branch);
    } else {
      // 分支已存在则检出该分支；不存在才新建（-b 对已存在分支会失败）。
      const refCheck = await this.tryGit(cwd, ['show-ref', '--verify', `refs/heads/${branch}`]);
      if (refCheck.exitCode === 0) {
        args.push(branch);
      } else {
        args.push('-b', branch);
      }
    }
    args.push(worktreePath);
    if (options?.baseRef) args.push(options.baseRef);
    await this.git(cwd, args);
    return { branch, worktreePath, created: true };
  }

  async removeWorktree(cwd: string, worktreePath: string): Promise<void> {
    await this.git(cwd, ['worktree', 'remove', worktreePath]);
  }

  async listWorktrees(cwd: string): Promise<Array<{ path: string; branch: string; sha: string }>> {
    const out = await this.git(cwd, ['worktree', 'list', '--porcelain']);
    const entries: Array<{ path: string; branch: string; sha: string }> = [];
    let current: { path: string; branch: string; sha: string } | null = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('worktree ')) {
        if (current) entries.push(current);
        current = { path: line.slice('worktree '.length).trim(), branch: '', sha: '' };
      } else if (line.startsWith('HEAD ') && current) {
        current.sha = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ') && current) {
        current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '').trim();
      }
    }
    if (current) entries.push(current);
    return entries;
  }

  async status(cwd: string): Promise<{ branch: string; clean: boolean; entries: string[] }> {
    const branch = (await this.git(cwd, ['branch', '--show-current'])).trim();
    const porcelain = await this.git(cwd, ['status', '--porcelain']);
    const entries = porcelain.split('\n').filter(line => line.trim().length > 0);
    return { branch, clean: entries.length === 0, entries };
  }

  async commitAll(cwd: string, message: string): Promise<string> {
    const status = await this.status(cwd);
    if (status.clean) {
      return this.mainSha(cwd, status.branch || this.mainBranch).catch(() => this.currentSha(cwd));
    }
    await this.git(cwd, ['add', '-A']);
    await this.git(cwd, ['commit', '-m', message]);
    return this.currentSha(cwd);
  }

  private async currentSha(cwd: string): Promise<string> {
    const out = await this.git(cwd, ['rev-parse', 'HEAD']);
    return out.trim();
  }

  async tag(cwd: string, tagName: string, options?: { ref?: string; message?: string; force?: boolean }): Promise<void> {
    const args = ['tag'];
    if (options?.force) args.push('-f');
    if (options?.message) args.push('-a', tagName, '-m', options.message);
    else args.push(tagName);
    if (options?.ref) args.push(options.ref);
    await this.git(cwd, args);
  }
}

function pathNormalize(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
