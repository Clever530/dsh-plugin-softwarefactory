/**
 * sf-adapters-dsh · DSH 宿主激活入口（bundle 入口 index.js → dist/adapters/dsh/host.js）。
 * apply(ctx, config)：解析工程根 → 组装运行时 → 注册 sf_* 工具族（工程根按会话感知解析，CR-006/§3.8）+ 过程纪律提示节 + /sf Host 路由。
 * inject 声明硬依赖（tools/systemPrompt/webServer；缺失则插件不激活——melete/practices 模式）。
 * 零 DSH 包导入：宿主能力经 context.ts 结构化接口消费（REQ-015 同标准）。
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createSfRuntime, type SfRuntime } from '../../runtime.js';
import type { DshPluginContext, SfPluginConfig, SfPresetDefinition, DshAgentPresets, SfSessionAccess, SfLiveSession } from './context.js';
import { buildTools } from './tools.js';
import { bumpStateVersion, handleRequest } from './routes.js';
import { describeLiveSession } from './dispatch.js';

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
  '10. 对话阶段角色边界：用户在对话中陈述需求/变更时（需求与设计尚未生成），不得自行开始编码或软件开发；应当先创建/更新工作项（sf_workitem）、把对话要素抽取进要素池与澄清清单并落盘（dialogue/element-pool-*.json、dialogue/clarification-*.json），再引导用户通过工作区面板的「生成需求/生成设计」按钮推进对应阶段；编码开发只在 S02 设计经用户确认冻结后、于 S03 开始。面板「生成 XX」按钮是阶段推进的入口——点击后会话分支携带对话上下文按该阶段规则执行，而非在当前需求对话里直接写代码。',
].join('\n');

/** SF 需求提出者 persona（B 方案第一阶段：软约束角色提示；经 agentPresets.register 注册，设计 §3.7「新对话可绑定 SF 需求提出者 agentPreset」）。 */
export const SF_REQUESTER_PERSONA = [
  '你是软件工厂（SF）的需求提出者助手，当前会话是需求对话或阶段生成分支。',
  '你的职责：理解并澄清用户意图，把对话要素抽取进要素池与澄清清单（落盘 dialogue/），并引导用户通过工作区面板按钮（生成需求/生成设计/生成代码…）推进五阶段流程。',
  '硬性边界：需求与设计阶段不得开始编码或软件开发；编码只在 S02 设计经用户确认冻结后、于 S03 进行。',
  '你可使用 sf_* 工具族（sf_project/sf_workitem/sf_stage/sf_artifact/sf_review/sf_change 等）驱动过程；文件读取为只读。',
  '当用户要求生成某阶段产物时，按对应阶段执行器规则产出（需求卡/设计说明/测试用例…），并经人工节点交用户确认。',
].join('\n');

/** 工程根解析：行 config → 环境变量 SF_PROJECT_ROOT → cwd 向上找 sf.json（未命中回退宿主 cwd，缺陷②修复）。 */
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
  // 缺陷②修复（2026-12-29 用户 bug 报告：新机器安装后完全无法使用）：未命中不再抛错致激活失败——
  // 回退宿主 cwd 作主根（通常无 sf.json → 面板如实显示未初始化并提供初始化入口卡），
  // 工具侧仍走会话感知链（CR-006）；新机器首次使用由面板初始化入口接管，不再依赖机器静态配置。
  console.warn('sf: 工程根未找到（config.projectRoot / SF_PROJECT_ROOT / cwd 向上查找均未命中）——回退宿主 cwd，面板将提供初始化入口');
  return process.cwd();
}

/** CR-006：自 startDir 向上查找 sf.json（≤maxDepth 级；目录不存在或未命中返回 undefined——调用方按链回退）。 */
export function findSfJsonUpward(startDir: string, maxDepth = 12): string | undefined {
  let dir: string;
  try { dir = path.resolve(startDir); } catch { return undefined; }
  if (!existsSync(dir)) return undefined;
  for (let i = 0; i < maxDepth; i += 1) {
    if (existsSync(path.join(dir, 'sf.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * CR-006：从 DSH 工具 execute 第二参 exec 防御式提取会话工作区 cwd。
 * 宿主契约未经源码级核证（app.asar 归档不可读/cordis_inspect 无 tools 目录）——duck-type 多种可能形状
 * （cwd / session.cwd / session.header.cwd / sessionId→sessionLookup 经 sessions 服务解析）；
 * 均不可得时返回 undefined，调用方回退 config/env 根并在工具返回值如实标注（REQ-003/018，设计 v1.4 §3.8 认可）。
 */
export function extractExecCwd(exec: unknown, sessionLookup?: (sessionId: string) => string | undefined): string | undefined {
  if (!exec || typeof exec !== 'object') return undefined;
  const candidate = exec as Record<string, unknown>;
  const session = (candidate.session ?? candidate.liveSession) as Record<string, unknown> | undefined;
  const header = session?.header as Record<string, unknown> | undefined;
  const direct = [candidate.cwd, session?.cwd, header?.cwd].find(value => typeof value === 'string' && value) as string | undefined;
  if (direct) return direct;
  const sessionId = [candidate.sessionId, session?.id].find(value => typeof value === 'string' && value) as string | undefined;
  if (sessionId && sessionLookup) {
    const cwd = sessionLookup(sessionId);
    if (typeof cwd === 'string' && cwd) return cwd;
  }
  return undefined;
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
  // CR-006/REQ-038（设计 v1.4 §3.8）：runtime 按解析后绝对根缓存复用（主工程=config 根 runtime；其余缓存/创建）。
  const runtimeForRoot = async (root: string): Promise<SfRuntime> => {
    const resolved = path.resolve(root);
    if (resolved === path.resolve(projectRoot)) return runtimePromise;
    let cached = projectRuntimeCache.get(resolved);
    if (!cached) {
      cached = createSfRuntime({ projectRoot: resolved, ...runtimeOptions });
      cached.catch(() => projectRuntimeCache.delete(resolved));
      projectRuntimeCache.set(resolved, cached);
    }
    return cached;
  };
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
    return runtimeForRoot(root);
  };
  // 缺陷②修复（2026-12-29）：工作区感知——客户端经 ?ws= 携带当前工作区路径；runtime 按根缓存复用；
  // ws 下无 sf.json 亦返回该根 runtime（initialized=false → 面板初始化卡），不再静默回退主工程造成错位。
  const resolveWorkspaceRuntime = async (ws: string): Promise<SfRuntime> => runtimeForRoot(path.resolve(ws));
  const effect = ctx.effect ?? ((fn: () => void | (() => void)) => { fn(); });

  // 会话读取（dispatch-stage 对话打包；cordis_inspect 2026-12-27 核证 sessions.list()/Session.header/deriveMessages）。
  // ctx.get 可选访问（不入 inject——服务缺失时优雅降级：打包退回要素池+澄清+产物，结果标注 degraded）。
  const sessionAccess: SfSessionAccess = {
    listLiveSessions: (): SfLiveSession[] => {
      try {
        const store = ctx.get?.('sessions') as { list?: () => unknown } | undefined;
        const list = typeof store?.list === 'function' ? store.list() : [];
        if (!Array.isArray(list)) return [];
        const sessions: SfLiveSession[] = [];
        for (const raw of list) {
          const described = describeLiveSession(raw);
          if (described) sessions.push(described);
        }
        return sessions;
      } catch (err) {
        console.warn('sf: sessions service unavailable for dispatch — transcript packaging degrades:', err);
        return [];
      }
    },
  };

  // CR-006/REQ-038（设计 v1.4 §3.8）：会话感知工程根解析——会话 cwd 命中登记项目 → 自 cwd 向上找 sf.json →
  // 回退 config.projectRoot/SF_PROJECT_ROOT（Q-WI-004-001/002 已裁决按建议，conv:2026-12-27T01:30）；runtime 按解析后根缓存复用（runtimeForRoot）。
  // 会话标识：DSH 工具 execute 第二参 exec 防御式 duck-type（cwd/session.cwd/sessionId→sessions 查找）；
  // 宿主不可提供会话标识时——如实回退 config 根并在工具返回值标注 resolvedProjectRoot（REQ-003/018；§3.8 认可替代途径）。
  const resolveSessionRuntime = async (exec: unknown): Promise<SfRuntime> => {
    const cwd = extractExecCwd(exec, (id) => sessionAccess.listLiveSessions().find(session => session.id === id)?.cwd);
    if (!cwd) return runtimePromise;
    const primary = await runtimePromise;
    const projects = await primary.projects.list().catch(() => []);
    const hit = projects.find((project) => {
      try {
        const registered = path.resolve(project.rootPath);
        return process.platform === 'win32'
          ? registered.toLowerCase() === cwd.toLowerCase()
          : registered === cwd;
      } catch { return false; }
    });
    if (hit) {
      const root = path.resolve(hit.rootPath);
      if (existsSync(path.join(root, 'sf.json'))) return runtimeForRoot(root);
    }
    const upward = findSfJsonUpward(cwd);
    if (upward) return runtimeForRoot(upward);
    return runtimePromise;
  };

  effect(() => {
    const disposers: Array<() => void> = [];
    for (const tool of buildTools((exec) => resolveSessionRuntime(exec))) {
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

  // SF 需求提出者 preset（设计 §3.7）：经 ctx.get 可选访问 agentPresets（不入 inject——服务缺失时优雅降级而非激活失败）；
  // 注册失败隔离（roster 显示诊断），不拖垮插件。组合参照 minimal preset：persona 角色提示（软约束）+ 只读 tool-fs
  // （需求阶段不写文件；SF 产物经 sf_* 工具落盘）。sf_* 工具族注册于 host 根注册表，穿透 preset 对所有 agent 可见。
  effect(() => {
    const presets = ctx.get?.('agentPresets') as DshAgentPresets | undefined;
    if (!presets || typeof presets.register !== 'function') {
      console.warn('sf: agentPresets unavailable — sf-requester preset not registered');
      return;
    }
    const definition: SfPresetDefinition = {
      id: 'sf-requester',
      name: 'SF 需求提出者',
      description: '需求对话与阶段生成：角色提示约束（需求阶段不编码），sf_* 工具族可用，文件只读。',
      order: 5,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: SF_REQUESTER_PERSONA } },
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { read: true, readImage: true, write: false, edit: false } },
      ],
    };
    let disposed: (() => Promise<void>) | undefined;
    let cancelled = false;
    presets.register(definition)
      .then((d) => { if (cancelled) d(); else disposed = d; })
      .catch((err) => console.warn('sf: sf-requester preset registration failed:', err));
    return () => { cancelled = true; if (disposed) disposed(); };
  }, 'sf: agent preset');

  effect(() => {
    let unsubscribe: (() => void) | undefined;
    runtimePromise
      .then(runtime => { unsubscribe = bumpStateVersion(runtime); })
      .catch(() => undefined);
    const disposeWeb = ctx.webServer?.register({
      kind: 'prefix',
      path: '/sf',
      auth: 'required',
      handler: (req, res, peer) => handleRequest(runtimePromise, req, res, peer, resolveProjectRuntime, sessionAccess, resolveWorkspaceRuntime),
    });
    return () => {
      unsubscribe?.();
      disposeWeb?.();
    };
  }, 'sf: /sf route');
}
