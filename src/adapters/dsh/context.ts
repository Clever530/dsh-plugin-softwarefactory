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