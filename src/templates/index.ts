/**
 * sf-templates · 模板/过程模型数据加载与校验（设计 §2：waterfall-5 过程模型数据/模板/回归检查单，无依赖）。
 * 依赖=无（§11.2）：不 import core/其他模块；仅 node 内置。类型为本模块结构类型（与 core 结构兼容，注册时由引擎校验）。
 * 数据为 JSON 文件（§4.6：过程模型为数据定义）；运行时经 node:fs 读取（src 与 dist 双上下文均可解析相对路径）。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** 模板数据错误（本模块自有；不依赖 core）。 */
export class TemplateDataError extends Error {
  readonly details: string[];
  constructor(details: string[]) {
    super(details.join('; '));
    this.name = 'TemplateDataError';
    this.details = details;
  }
}

/** 过程模型结构类型（与 sf-core ProcessModel 结构一致；依赖方向要求模板零依赖）。 */
export interface TemplateProcessModel {
  modelId: string;
  name: string;
  stages: Array<{
    stageId: string;
    name: string;
    purpose: string;
    inputs: string[];
    outputs: string[];
    entryCriteria: string[];
    exitCriteria: string[];
    machineGates: Array<{ id: string; kind: string; description: string }>;
    humanNodes: Array<{ node: string; description: string; modes?: string[]; critical?: boolean }>;
    executorId: string;
    reviewPolicy: { standardSpotCheck: boolean; rigorousMustReview: boolean };
  }>;
}

export interface RegressionItem {
  rcId: string;
  corresponds: string[];
  item: string;
  verify: string;
}

export interface RegressionChecklist {
  checklistId: string;
  source: string;
  items: RegressionItem[];
}

const DATA_DIR = fileURLToPath(new URL('./data/', import.meta.url));

function readJsonFile<T>(file: string): T {
  const full = path.join(DATA_DIR, file);
  if (!existsSync(full)) throw new TemplateDataError([`template data missing: ${file}`]);
  try {
    return JSON.parse(readFileSync(full, 'utf8')) as T;
  } catch (err) {
    throw new TemplateDataError([`template data invalid JSON: ${file}: ${String(err)}`]);
  }
}

/** 装载 waterfall-5 过程模型（含基础形状校验；注册时引用校验见 validateModelExecutorBindings）。 */
export function loadProcessModel(file = 'waterfall-5.json'): TemplateProcessModel {
  const model = readJsonFile<TemplateProcessModel>(file);
  if (!model.modelId || !Array.isArray(model.stages) || model.stages.length === 0) {
    throw new TemplateDataError([`process model invalid: ${file}`]);
  }
  for (const stage of model.stages) {
    if (!stage.stageId || !stage.executorId) {
      throw new TemplateDataError([`process model invalid: stage missing stageId/executorId in ${file}`]);
    }
  }
  return model;
}

export function loadRegressionChecklist(file = 'regression-checklist.json'): RegressionChecklist {
  const checklist = readJsonFile<RegressionChecklist>(file);
  if (!Array.isArray(checklist.items) || checklist.items.length === 0) {
    throw new TemplateDataError([`regression checklist invalid: ${file}`]);
  }
  return checklist;
}

/** 模板 id 列表（文件名去扩展名）。 */
export function listTemplateIds(): string[] {
  const dir = path.join(DATA_DIR, 'templates');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => name.endsWith('.md'))
    .map(name => name.slice(0, -3))
    .sort();
}

/** 渲染模板：{{key}} 替换；缺失键显式报错（不静默留占位）。 */
export function renderTemplate(templateId: string, values: Record<string, string>): string {
  const full = path.join(DATA_DIR, 'templates', `${templateId}.md`);
  if (!existsSync(full)) {
    throw new TemplateDataError([`template not found: ${templateId} (available: ${listTemplateIds().join(', ')})`]);
  }
  const source = readFileSync(full, 'utf8');
  const missing: string[] = [];
  const rendered = source.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = values[key];
    if (value === undefined) {
      missing.push(key);
      return `{{${key}}}`;
    }
    return value;
  });
  if (missing.length > 0) {
    throw new TemplateDataError([`template ${templateId}: missing values for ${[...new Set(missing)].join(', ')}`]);
  }
  return rendered;
}

/** 回归检查单对验收场景的覆盖（G1：期望集从 workitem.scenarioIds 派生，不硬编码——设计 §8）。 */
export function validateChecklistCoverage(
  checklist: RegressionChecklist,
  scenarioIds: string[],
): { covered: string[]; missing: string[] } {
  const coveredSet = new Set<string>();
  for (const item of checklist.items) {
    for (const ref of item.corresponds) {
      if (scenarioIds.includes(ref)) coveredSet.add(ref);
    }
  }
  const covered = scenarioIds.filter(id => coveredSet.has(id));
  const missing = scenarioIds.filter(id => !coveredSet.has(id));
  return { covered, missing };
}

/** 回归检查单对需求编号的覆盖（G2：期望集从需求卡 REQ 编号派生）。 */
export function validateRequirementCoverage(
  checklist: RegressionChecklist,
  reqIds: string[],
): { covered: string[]; missing: string[] } {
  const coveredSet = new Set<string>();
  for (const item of checklist.items) {
    for (const ref of item.corresponds) {
      if (reqIds.includes(ref)) coveredSet.add(ref);
    }
  }
  const covered = reqIds.filter(id => coveredSet.has(id));
  const missing = reqIds.filter(id => !coveredSet.has(id));
  return { covered, missing };
}

/** 模型执行器绑定校验（§11.3：过程模型数据绑定执行器 id，缺失即快速失败）。 */
export function validateModelExecutorBindings(model: TemplateProcessModel, executorIds: string[]): string[] {
  const problems: string[] = [];
  const known = new Set(executorIds);
  for (const stage of model.stages) {
    if (!known.has(stage.executorId)) {
      problems.push(`${model.modelId}/${stage.stageId}: executor binding "${stage.executorId}" not registered`);
    }
  }
  return problems;
}

/**
 * 非模板输出物声明：阶段 outputs 中属于数据产物（代码/证据/记录等）而非 MD 模板的项。
 * validateTemplateReferences 只校验模板类输出（§4.6：outputs=产物清单，MD 模板为其子集）。
 */
export const NON_TEMPLATE_OUTPUTS = new Set([
  'acceptance-scenarios',
  'regression-checklist',
  'candidate-code',
  'evidence',
  'preview-record',
  'acceptance-decision',
]);

/** 模板引用校验：阶段 outputs 中的模板类输出须有对应模板文件。 */
export function validateTemplateReferences(model: TemplateProcessModel): string[] {
  const available = new Set(listTemplateIds());
  const problems: string[] = [];
  for (const stage of model.stages) {
    for (const output of stage.outputs) {
      if (!available.has(output) && !NON_TEMPLATE_OUTPUTS.has(output)) {
        problems.push(`${model.modelId}/${stage.stageId}: output template "${output}" not found`);
      }
    }
  }
  return problems;
}
