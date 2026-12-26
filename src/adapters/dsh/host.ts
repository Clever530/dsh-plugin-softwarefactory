/**
 * sf-adapters-dsh · DSH 宿主激活入口（bundle 入口 index.js → dist/adapters/dsh/host.js）。
 * apply(ctx, config)：解析工程根 → 组装运行时 → 注册 sf_* 工具族 + 过程纪律提示节 + /sf Host 路由。
 * inject 声明硬依赖（tools/systemPrompt/webServer；缺失则插件不激活——melete/practices 模式）。
 * 零 DSH 包导入：宿主能力经 context.ts 结构化接口消费（REQ-015 同标准）。
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createSfRuntime, type SfRuntime } from '../../runtime.js';
import type { DshPluginContext, SfPluginConfig } from './context.js';
import { buildTools } from './tools.js';
import { bumpStateVersion, handleRequest } from './routes.js';

export const inject = ['tools', 'systemPrompt', 'webServer'];

/** 过程纪律提示节（§5.3/§6.3/§7/§8/REQ 规则的用户侧纪律；order=500 中段）。 */
export const PROCESS_DISCIPLINE_PROMPT = [
  '软件工厂（SF）过程纪律——本会话受五阶段瀑布过程（S01 需求→S02 设计→S03 代码→S04 测试→S05 验收）管理：',
  '1. 开始新任务先查 SF 工程状态（sf_project status）；未初始化时引导用户初始化（sf_project init）。',
  '2. 阶段推进由机器门禁+人工节点驱动（sf_stage start/draft/exit）；人工节点决定（confirm-requirements/design-confirm/test-review/acceptance-decision）必须由用户作出——如实记录决定人与对话引用，不得代替用户决定。',
  '3. 验收条件经用户确认后冻结（v1.0）；如认为条件有误只能提出修改理由，不得自行放宽条件让测试通过（REQ-012）。',
  '4. 构建/测试必须真实执行（BuildRunner），禁止伪造证据（REQ-003/013）；缺环境如实标记未验证并列明缺口（REQ-018）。',
  '5. 基线变更走变更流程（sf_change）；审批按风险分级（L3/L4 需更高层审批与兼容/回滚策略）。',
  '6. 合并前必须集成回归（REQ-016）；试用/认可/合并/发布是四个独立动作（REQ-014），正式发布须单独授权。',
  '7. 体验版变更走 PreviewChange 流程（REQ-020）：触及验收场景/目标边界的变更升级 CR；替换试用中版本须用户知悉。',
  '8. 超预算→暂停并给出选项（AI 继续/自审继续/用户接管）；红线（越权/删除真实数据/扩大权限/目标冲突/持续失败）→立即暂停升级人工（REQ-017）。',
  '9. 过程数据以文件为准（process/、artifacts/）；会话是一次性的（§2.4）；上下文丢失后从文件重读状态继续，不依赖长会话记忆。',
].join('\n');

/** 工程根解析：行 config → 环境变量 SF_PROJECT_ROOT → cwd 向上找 sf.json（找不到即如实报错）。 */
export function resolveProjectRoot(config?: SfPluginConfig): string {
  const fromConfig = config?.projectRoot;
  if (fromConfig && existsSync(fromConfig)) return fromConfig;
  const fromEnv = process.env.SF_PROJECT_ROOT;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  let dir = process.cwd();
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(path.join(dir, 'sf.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('sf: 工程根未找到（config.projectRoot / 环境变量 SF_PROJECT_ROOT / cwd 向上查找 sf.json 均未命中）');
}

/** GitHub Desktop 内置 git 探测（用户机器常见 git 来源；找不到则 GitService 不启用——如实降级）。 */
function findGitHubDesktopGit(): string | undefined {
  const base = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'GitHubDesktop') : '';
  if (!base || !existsSync(base)) return undefined;
  try {
    for (const entry of readdirSync(base)) {
      const candidate = path.join(base, entry, 'resources', 'app', 'git', 'cmd', 'git.exe');
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function resolveGitExe(config?: SfPluginConfig): string | undefined {
  if (config?.gitExe && existsSync(config.gitExe)) return config.gitExe;
  const fromEnv = process.env.SF_GIT_EXE;
  if (fromEnv) return fromEnv;
  return findGitHubDesktopGit();
}

function resolveNpmExe(config?: SfPluginConfig): string | undefined {
  if (config?.npmExe && existsSync(config.npmExe)) return config.npmExe;
  const fromEnv = process.env.SF_NPM_EXE;
  if (fromEnv) return fromEnv;
  const candidates = [
    path.join(path.dirname(process.execPath), 'npm.cmd'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', 'npm.cmd'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function apply(ctx: DshPluginContext, config?: SfPluginConfig): void {
  const projectRoot = resolveProjectRoot(config);
  const gitExe = resolveGitExe(config);
  const npmExe = resolveNpmExe(config);
  const runtimeOptions = {
    gitExe,
    npmExe,
    mainBranch: config?.mainBranch,
    mode: config?.mode,
    actor: 'sf-adapter',
    role: 'agent(dsh-adapter)',
  };
  const runtimePromise: Promise<SfRuntime> = createSfRuntime({ projectRoot, ...runtimeOptions });
  // 项目感知路由（2026-12-26 用户缺陷修复）：已登记项目的 /sf/* 数据按 projectId 解析到对应工程根。
  // 缓存按解析后绝对路径复用运行时；未知/不可用项目由路由层返回 404（不静默回退主工程）。
  const projectRuntimeCache = new Map<string, Promise<SfRuntime>>();
  const resolveProjectRuntime = async (projectId: string): Promise<SfRuntime | null> => {
    const primary = await runtimePromise;
    const meta = await primary.storage.readJson<Record<string, unknown>>('sf.json').catch(() => null);
    const primaryId = String(meta?.data?.projectId ?? 'current');
    if (projectId === primaryId) return primary;
    const record = await primary.projects.list()
      .then(list => list.find(project => project.projectId === projectId))
      .catch(() => undefined);
    if (!record) return null;
    const root = path.resolve(record.rootPath);
    if (!existsSync(path.join(root, 'sf.json'))) return null;
    let cached = projectRuntimeCache.get(root);
    if (!cached) {
      cached = createSfRuntime({ projectRoot: root, ...runtimeOptions });
      cached.catch(() => projectRuntimeCache.delete(root));
      projectRuntimeCache.set(root, cached);
    }
    return cached;
  };
  const effect = ctx.effect ?? ((fn: () => void | (() => void)) => { fn(); });

  effect(() => {
    const disposers: Array<() => void> = [];
    for (const tool of buildTools(runtimePromise)) {
      const dispose = ctx.tools?.register(tool);
      if (dispose) disposers.push(dispose);
    }
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, 'sf: tools');

  effect(() => {
    const disposePrompt = ctx.systemPrompt?.section({
      name: 'sf-process-discipline',
      order: 500,
      text: PROCESS_DISCIPLINE_PROMPT,
    });
    return () => disposePrompt?.();
  }, 'sf: system prompt');

  effect(() => {
    let unsubscribe: (() => void) | undefined;
    runtimePromise
      .then(runtime => { unsubscribe = bumpStateVersion(runtime); })
      .catch(() => undefined);
    const disposeWeb = ctx.webServer?.register({
      kind: 'prefix',
      path: '/sf',
      auth: 'required',
      handler: (req, res, peer) => handleRequest(runtimePromise, req, res, peer, resolveProjectRuntime),
    });
    return () => {
      unsubscribe?.();
      disposeWeb?.();
    };
  }, 'sf: /sf route');
}