/**
 * sf-adapters-dsh · DSH 宿主接口的结构化类型定义。
 * 原则：bundle 零运行时依赖——不 import 任何 DSH/UI 包（与 core 同标准，REQ-015 扩展至适配层）；
 * 宿主能力经 ctx 结构化接口消费（接口形状以 cordis_inspect 运行时核实为准，设计 §12 前置）。
 */

/** 工具输出渲染块（与宿主 ContentBlock 文本块结构一致）。 */
export interface TextContentBlock {
  type: 'text';
  text: string;
}

export interface DshToolOutputDefinition {
  schema: Record<string, unknown>;
  render(args: unknown, value: unknown): TextContentBlock[];
}

export interface DshToolDefinition {
  name: string;
  description: string;
  /** JSON Schema（参数）。 */
  parameters: Record<string, unknown>;
  output: DshToolOutputDefinition;
  execute(args: unknown, exec?: unknown): Promise<unknown>;
}

export interface DshToolRegistry {
  register(tool: DshToolDefinition): () => void;
}

export interface DshPromptSection {
  name: string;
  order: number;
  text: string;
}

export interface DshSystemPrompt {
  section(section: DshPromptSection): () => void;
}

export interface DshWebRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface DshWebResponse {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
}

export interface DshWebPeer {
  principal?: { kind?: string };
}

export interface DshWebRoute {
  kind: 'prefix';
  path: string;
  auth?: 'required' | 'none';
  handler(req: DshWebRequest, res: DshWebResponse, peer?: DshWebPeer): Promise<void> | void;
}

export interface DshWebServer {
  register(route: DshWebRoute): () => void;
}

export type DshEffect = (fn: () => void | (() => void), label?: string) => void;

/** agent preset 组合条目（PresetDefinition.plugins 元素；与 @deepseek-ai/dsh-agent-preset 声明同构）。 */
export interface SfPresetPluginEntry {
  id?: string;
  name: string;
  config?: Record<string, unknown>;
  group?: boolean;
  isolate?: Record<string, boolean>;
  disabled?: boolean;
}

/** agent preset 定义（agentPresets.register 入参；设计 §3.7「agentPresets.register」）。 */
export interface SfPresetDefinition {
  id: string;
  name?: string;
  description?: string;
  order?: number;
  plugins: SfPresetPluginEntry[];
}

/** agentPresets 服务的最小结构化面（仅 register；经 ctx.get 可选访问，缺失则优雅降级不注册）。 */
export interface DshAgentPresets {
  register(definition: SfPresetDefinition): Promise<() => Promise<void>>;
}

// ---------- 会话读取（dispatch-stage；cordis_inspect 2026-12-27 核证：sessions.list()/Session.header/deriveMessages） ----------

/** 对话原文条目（user=直接人类输入；assistant=模型回复 text）。 */
export interface SfTranscriptMessage {
  role: 'user' | 'assistant';
  text: string;
}

/** live Session 的最小结构化投影（host.ts 从 DSH Session 对象防御式读取；结构变化按缺省降级）。 */
export interface SfLiveSession {
  id: string;
  /** header.cwd（会话创建时的规范绝对工作目录）。 */
  cwd?: string;
  /** header.origin：'subagent'|'side'|'rewind'；缺省=普通顶层会话。 */
  origin?: string;
  /** header.createdAt（Unix ms）。 */
  createdAt?: number;
  /** 会话日志事件数（最近活动代理指标）。 */
  seq?: number;
  /** 对话原文（user 直接输入 + assistant text；上限截断）。 */
  messages: SfTranscriptMessage[];
}

/** sessions 服务的可选访问面（host.ts 接线 ctx.get('sessions')；缺失/异常时 dispatch 降级）。 */
export interface SfSessionAccess {
  listLiveSessions(): SfLiveSession[];
}

export interface DshPluginContext {
  tools?: DshToolRegistry;
  systemPrompt?: DshSystemPrompt;
  webServer?: DshWebServer;
  effect?: DshEffect;
  get?(key: string): unknown;
}

/** 插件行 config（cordis.patch.yml config 段；防御式读取，无 schema 依赖）。 */
export interface SfPluginConfig {
  projectRoot?: string;
  gitExe?: string;
  npmExe?: string;
  mode?: 'exploration' | 'standard' | 'rigorous';
  mainBranch?: string;
}
