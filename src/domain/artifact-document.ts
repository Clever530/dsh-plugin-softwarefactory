/**
 * sf-domain · artifact-document（CR-005/REQ-037：过程数据 JSON 真源存储与按需 MD 导出）。
 *
 * 产物文档 = 结构化 JSON（meta 标识 + blocks 文档块）：标题/段落/表格/列表/引用/代码块。
 * - 存储真源：artifacts/<stageId>/<artifactId>-<version>.json（MD 不再是存储介质）；
 * - MD 仅在用户按需导出时经 blocksToMarkdown 生成（REQ-019 入口/审计不变；exportRecordMarkdown 真转换）；
 * - markdownToBlocks：既有 MD 产物迁移用（内容无损；原 MD 移 exports/history/ 保留，不删除——REQ-017）；
 * - 块提取（requirementEntriesFromBlocks 等）与 overview.ts 的 MD 解析规则等价（同输入同输出，测试断言）；
 *   stripMarkdown/extractTokens/moduleShortName 自 overview.ts 移入本模块（overview 导入复用，行为不变）。
 *
 * 依赖方向：sf-domain → sf-core（本模块仅 node 无关纯逻辑）；零宿主依赖（REQ-015）。
 */

// ================= 文档块模型 =================

export type ArtifactBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  /** 列表块；indent=标记前导空格数（嵌套子列表保真——设计说明 §3.5 等；缺省 0）；gapAfter=块后源空行（列表间紧排/空行分隔还原）。 */
  | { kind: 'list'; ordered: boolean; items: string[]; indent?: number; gapAfter?: boolean }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; lang: string; text: string };

export type ArtifactRecordKind =
  | 'requirement-card' | 'acceptance-scenarios' | 'design-spec'
  | 'test-report' | 'acceptance-record' | 'other';

export type ArtifactVersionKind = 'draft' | 'confirmed' | 'minor-revision' | 'major-revision';

/** 产物 JSON 文档（存储真源形状；schemaVersion=1）。 */
export interface ArtifactDocument {
  schemaVersion: number;
  artifactId: string;
  recordType: ArtifactRecordKind;
  version: string;
  kind: ArtifactVersionKind;
  stageId: string;
  workItemId: string;
  frozen: boolean;
  createdAt: string;
  createdBy: string;
  dialogRef?: string;
  /** 迁移溯源：原 MD 文件路径（exports/history/）；原生 JSON 产物无此字段。 */
  sourceMd?: string;
  blocks: ArtifactBlock[];
}

export interface ArtifactDocumentInfo {
  artifactId: string;
  version: string;
  kind: ArtifactVersionKind;
  stageId: string;
  workItemId: string;
  frozen: boolean;
  createdAt: string;
  createdBy: string;
  dialogRef?: string;
  sourceMd?: string;
}

/** 产物 id → 记录类型（导出/清单/查看分派用）。 */
export function recordKindOf(artifactId: string): ArtifactRecordKind {
  if (/需求卡/.test(artifactId)) return 'requirement-card';
  if (/验收场景/.test(artifactId)) return 'acceptance-scenarios';
  if (/设计说明/.test(artifactId)) return 'design-spec';
  if (/测试/.test(artifactId)) return 'test-report';
  if (/验收记录/.test(artifactId)) return 'acceptance-record';
  return 'other';
}

// ================= MD → blocks（迁移解析） =================

const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*$/;
const FENCE_PATTERN = /^```(\w*)\s*$/;
const UNORDERED_LIST_PATTERN = /^(\s{0,3})[-*+]\s+(.*)$/;
const ORDERED_LIST_PATTERN = /^(\s{0,3})\d+[.)]\s+(.*)$/;
const QUOTE_PATTERN = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEPARATOR_CELL = /^:?-{3,}:?$/;

function isTableLine(line: string): boolean {
  return line.trimStart().startsWith('|');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed;
  const withoutEnd = inner.endsWith('|') ? inner.slice(0, -1) : inner;
  return withoutEnd.split('|').map(cell => cell.trim());
}

function isTableSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every(cell => cell.length > 0 && TABLE_SEPARATOR_CELL.test(cell));
}

/**
 * Markdown → 文档块（迁移用；单层级列表/标准表格/围栏代码/引用/标题/段落）。
 * 归一化语义：块边界与标记按本文档约定规范化（导出往返 blocksToMarkdown(markdownToBlocks(x))
 * 再解析应得同构块——测试断言幂等）；不承诺与原文逐字节一致（如表格分隔行空格归一）。
 */
export function markdownToBlocks(markdown: string): ArtifactBlock[] {
  const lines = markdown.split('\n');
  const blocks: ArtifactBlock[] = [];
  let index = 0;
  let paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
      paragraph = [];
    }
  };
  while (index < lines.length) {
    const line = lines[index] as string;
    if (line.trim().length === 0) { flushParagraph(); index += 1; continue; }
    const fence = FENCE_PATTERN.exec(line.trim());
    if (fence) {
      flushParagraph();
      const lang = fence[1] ?? '';
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !FENCE_PATTERN.test((lines[index] ?? '').trim())) {
        body.push(lines[index] ?? '');
        index += 1;
      }
      index += 1; // 跳过闭合围栏。
      blocks.push({ kind: 'code', lang, text: body.join('\n') });
      continue;
    }
    const heading = HEADING_PATTERN.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({ kind: 'heading', level: (heading[1] ?? '#').length, text: (heading[2] ?? '').trim() });
      index += 1;
      continue;
    }
    if (isTableLine(line)) {
      flushParagraph();
      const tableLines: string[] = [];
      while (index < lines.length && isTableLine(lines[index] ?? '')) {
        tableLines.push(lines[index] ?? '');
        index += 1;
      }
      const parsed = tableLines.map(splitTableRow);
      const headers = parsed.shift() ?? [];
      const rows = parsed.length > 0 && isTableSeparator(parsed[0] ?? []) ? parsed.slice(1) : parsed;
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }
    const unordered = UNORDERED_LIST_PATTERN.exec(line);
    const ordered = ORDERED_LIST_PATTERN.exec(line);
    if (unordered || ordered) {
      flushParagraph();
      const isOrdered = !unordered && ordered !== null;
      const match = (isOrdered ? ordered : unordered) as RegExpExecArray | null;
      const indent = (match?.[1] ?? '').length;
      const items: string[] = [(match?.[2] ?? '').trim()];
      index += 1;
      // 同缩进同类型的连续行归入同块；缩进变化（嵌套子列表）另起块——渲染时紧排还原层级。
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const next = isOrdered ? ORDERED_LIST_PATTERN.exec(current) : UNORDERED_LIST_PATTERN.exec(current);
        if (!next || (next[1] ?? '').length !== indent) break;
        items.push((next[2] ?? '').trim());
        index += 1;
      }
      // 块后空行记录（列表块间分隔还原：紧排 vs 空行）；仅当空行后确有后续内容才置位（EOF 尾随换行不算）。
      let lookahead = index;
      let sawBlank = false;
      while (lookahead < lines.length && (lines[lookahead] ?? '').trim().length === 0) {
        sawBlank = true;
        lookahead += 1;
      }
      const gapAfter = sawBlank && lookahead < lines.length;
      blocks.push({ kind: 'list', ordered: isOrdered, items, indent, ...(gapAfter ? { gapAfter: true } : {}) });
      continue;
    }
    const quote = QUOTE_PATTERN.exec(line);
    if (quote) {
      flushParagraph();
      const quoteLines: string[] = [(quote[1] ?? '').trim()];
      index += 1;
      while (index < lines.length) {
        const next = QUOTE_PATTERN.exec(lines[index] ?? '');
        if (!next) break;
        quoteLines.push((next[1] ?? '').trim());
        index += 1;
      }
      blocks.push({ kind: 'quote', text: quoteLines.join('\n') });
      continue;
    }
    paragraph.push(line.trim());
    index += 1;
  }
  flushParagraph();
  return blocks;
}

// ================= blocks → MD（按需导出渲染） =================

/**
 * 文档块 → Markdown（REQ-019 按需导出；与 markdownToBlocks 互为归一化往返）。
 * 不附加尾随换行（readVersion 原样返回源内容；导出侧 exportRecordMarkdown 按需补尾随换行——
 * 源文件以 '\n' 结尾为工程约定，导出补全保持「内容与源一致」RC-017）。
 */
export function blocksToMarkdown(blocks: ArtifactBlock[]): string {
  const rendered: string[] = [];
  for (const block of blocks) {
    if (block.kind === 'heading') {
      rendered.push(`${'#'.repeat(Math.max(1, Math.min(6, block.level)))} ${block.text}`);
    } else if (block.kind === 'paragraph') {
      rendered.push(block.text);
    } else if (block.kind === 'table') {
      const headerLine = `| ${block.headers.join(' | ')} |`;
      const separator = `| ${block.headers.map(() => '---').join(' | ')} |`;
      const rowLines = block.rows.map(row => `| ${row.join(' | ')} |`);
      rendered.push([headerLine, separator, ...rowLines].join('\n'));
    } else if (block.kind === 'list') {
      const indent = ' '.repeat(Math.max(0, block.indent ?? 0));
      rendered.push(block.items.map((item, itemIndex) => (block.ordered ? `${indent}${itemIndex + 1}. ${item}` : `${indent}- ${item}`)).join('\n'));
    } else if (block.kind === 'quote') {
      rendered.push(block.text.split('\n').map(line => `> ${line}`).join('\n'));
    } else {
      rendered.push(['```' + (block.lang || ''), block.text, '```'].join('\n'));
    }
  }
  let out = '';
  for (let i = 0; i < blocks.length; i += 1) {
    if (i > 0) {
      const previous = blocks[i - 1] as ArtifactBlock;
      const current = blocks[i] as ArtifactBlock;
      // 列表块间：源无空行（gapAfter 缺省）→ 紧排还原层级（嵌套子列表/同级连续）；有 gapAfter → 空行。
      // 其余块间一律空行。
      const listPair = previous.kind === 'list' && current.kind === 'list';
      out += listPair && !previous.gapAfter ? '\n' : '\n\n';
    }
    out += rendered[i] as string;
  }
  return out;
}

// ================= 共享文本工具（自 overview.ts 移入；overview 导入复用） =================

/** 去除 Markdown 强调/行内码标记（展示用纯文本）。 */
export function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\\([|*_[\]])/g, '$1')
    .trim();
}

/**
 * 从文本提取 REQ/SC/RC 编号。写法区分（真实文档实测）：
 * - 「PREFIX-NNN」独立编号（「、」「，」分隔的逐个匹配）；
 * - 「PREFIX-NNN~MMN」/「PREFIX-NNN~PREFIX-MMN」范围 → 展开；
 * - 「PREFIX-NNN/MMN」同前缀列表续写 → 逐个收录不展开（REQ-012/013 → REQ-012+REQ-013）；
 * - 「PREFIX-NNN/PREFIX-MMM」完整前缀重复 → 各自独立匹配（REQ-013/REQ-018 不展开为区间）。
 */
export function extractTokens(text: string): string[] {
  const found = new Set<string>();
  const pattern = /(REQ|SC|RC)-(\d{3})(?:(?:\s*[~～]\s*(?:\1-)?(\d{3}))|(?:\/\s*(\d{3})))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const prefix = match[1] as string;
    const start = Number.parseInt(match[2] as string, 10);
    found.add(`${prefix}-${String(start).padStart(3, '0')}`);
    if (match[3]) {
      const end = Number.parseInt(match[3], 10);
      for (let i = start + 1; i <= end && i <= start + 200; i += 1) found.add(`${prefix}-${String(i).padStart(3, '0')}`);
    }
    if (match[4]) found.add(`${prefix}-${String(Number.parseInt(match[4], 10)).padStart(3, '0')}`);
  }
  return [...found].sort();
}

/** 模块代码 → 展示短名（设计 §2 模块表）。 */
export function moduleShortName(code: string): string {
  const map: Record<string, string> = {
    'sf-core': '内核', 'sf-domain': '领域服务', 'sf-executors-w5': '阶段执行器',
    'sf-templates': '模板数据', 'sf-storage': '存储', 'sf-adapters-dsh': 'DSH 适配',
  };
  return map[code] ?? code;
}

// ================= 文档构造/守卫/渲染 =================

export function documentFromMarkdown(markdown: string, info: ArtifactDocumentInfo): ArtifactDocument {
  return {
    schemaVersion: 1,
    artifactId: info.artifactId,
    recordType: recordKindOf(info.artifactId),
    version: info.version,
    kind: info.kind,
    stageId: info.stageId,
    workItemId: info.workItemId,
    frozen: info.frozen,
    createdAt: info.createdAt,
    createdBy: info.createdBy,
    ...(info.dialogRef !== undefined ? { dialogRef: info.dialogRef } : {}),
    ...(info.sourceMd !== undefined ? { sourceMd: info.sourceMd } : {}),
    blocks: markdownToBlocks(markdown),
  };
}

/** 文档 → Markdown（读取/导出共用）。 */
export function renderDocumentMarkdown(document: ArtifactDocument): string {
  return blocksToMarkdown(document.blocks);
}

/** JSON 文档形状守卫（存储读取防御；不合法返回 false）。 */
export function isArtifactDocument(value: unknown): value is ArtifactDocument {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1) return false;
  for (const key of ['artifactId', 'version', 'stageId', 'workItemId', 'createdAt', 'createdBy'] as const) {
    if (typeof candidate[key] !== 'string') return false;
  }
  if (typeof candidate.frozen !== 'boolean') return false;
  if (!Array.isArray(candidate.blocks)) return false;
  return (candidate.blocks as unknown[]).every(block => {
    if (!block || typeof block !== 'object') return false;
    const kind = (block as Record<string, unknown>).kind;
    if (kind === 'heading') return typeof (block as { text?: unknown }).text === 'string' && typeof (block as { level?: unknown }).level === 'number';
    if (kind === 'paragraph' || kind === 'quote') return typeof (block as { text?: unknown }).text === 'string';
    if (kind === 'table') {
      const table = block as { headers?: unknown; rows?: unknown };
      return Array.isArray(table.headers) && Array.isArray(table.rows);
    }
    if (kind === 'list') {
      const list = block as { ordered?: unknown; items?: unknown };
      return typeof list.ordered === 'boolean' && Array.isArray(list.items);
    }
    if (kind === 'code') return typeof (block as { text?: unknown }).text === 'string';
    return false;
  });
}

// ================= 块提取（与 overview.ts MD 解析规则等价） =================

export interface RequirementEntry { code: string; name: string; group: string; text: string; src: string; }

/**
 * 需求卡块提取：表格行 [REQ-NNN, 需求, 来源]（3 列）。
 * 分组规则与 parseRequirementEntries（MD 版）一致：§2→边界；§3→不变项；其余节来源含 CR-NNN 则「增补 · CR-NNN」，否则「目标」。
 */
export function requirementEntriesFromBlocks(blocks: ArtifactBlock[]): RequirementEntry[] {
  const entries: RequirementEntry[] = [];
  let sectionNumber = '';
  for (const block of blocks) {
    if (block.kind === 'heading' && block.level === 2) {
      const top = /^(\d+(?:\.\d+)*)\s+(.*)$/.exec(block.text);
      if (top) sectionNumber = top[1] as string;
      continue;
    }
    if (block.kind !== 'table') continue;
    for (const row of block.rows) {
      if (row.length !== 3) continue;
      const code = (row[0] ?? '').trim();
      if (!/^REQ-\d{3}$/.test(code)) continue;
      const requirement = (row[1] ?? '').trim();
      const source = (row[2] ?? '').trim();
      let group: string;
      if (sectionNumber === '2') group = '边界';
      else if (sectionNumber === '3') group = '不变项';
      else {
        const cr = /CR-(\d{3})/.exec(source);
        group = cr ? `增补 · CR-${cr[1]}` : '目标';
      }
      const bold = /^\*\*(.+?)\*\*/.exec(requirement);
      let name: string;
      if (bold) name = stripMarkdown(bold[1] as string).replace(/[（(]\s*CR-\d{3}\s*[）)]\s*$/, '').trim();
      else {
        const colon = requirement.indexOf('：');
        name = colon > 0 && colon <= 30 ? requirement.slice(0, colon) : requirement.slice(0, 20);
      }
      entries.push({ code, name, group, text: stripMarkdown(requirement), src: `需求卡 §${sectionNumber}（来源 ${source || '—'}）` });
    }
  }
  return entries;
}

export interface ScenarioEntry { code: string; name: string; corresponds: string[]; frozen: boolean; text: string; src: string; }

/**
 * 验收场景块提取：表格行首列 SC-NNN（7 列：编号/场景/前置/操作/预期/验证/对应）。
 * 与 parseScenarioEntries（MD 版）一致；frozen 由调用方传入（文档级冻结标志——MD 版以全文 /frozen/ 检测）。
 */
export function scenarioEntriesFromBlocks(blocks: ArtifactBlock[], frozen: boolean): ScenarioEntry[] {
  const entries: ScenarioEntry[] = [];
  for (const block of blocks) {
    if (block.kind !== 'table') continue;
    for (const row of block.rows) {
      const code = (row[0] ?? '').trim();
      if (!/^SC-\d{3}$/.test(code)) continue;
      const name = stripMarkdown(row[1] ?? '');
      const precondition = stripMarkdown(row[2] ?? '');
      const action = stripMarkdown(row[3] ?? '');
      const expected = stripMarkdown(row[4] ?? '');
      const verify = stripMarkdown(row[5] ?? '');
      const correspond = stripMarkdown(row[6] ?? '');
      const corresponds = extractTokens(correspond);
      entries.push({
        code, name, corresponds, frozen,
        text: `前置：${precondition}；操作：${action}；预期：${expected}；验证：${verify}`,
        src: `验收场景 场景表（对应 ${correspond || '—'}）`,
      });
    }
  }
  return entries;
}

export interface DesignSectionNode { id: string; label: string; title: string; body: string; }
export interface RcItemParsed { rcId: string; corresponds: string[]; item: string; verify: string; }
export interface ModuleEntryParsed { code: string; name: string; text: string; }
export interface CodeModuleParsed { name: string; req: string; }

interface RawSection { number: string; title: string; blocks: ArtifactBlock[]; }

/** 按 `## N 标题` 切分顶层节（### 子节归入父节——与 splitSections/splitSubsections 语义一致）。 */
function splitBlockSections(blocks: ArtifactBlock[]): RawSection[] {
  const sections: RawSection[] = [];
  let current: RawSection | null = null;
  for (const block of blocks) {
    if (block.kind === 'heading' && block.level === 2) {
      const top = /^(\d+(?:\.\d+)*)\s+(.*)$/.exec(block.text);
      if (top) {
        if (current) sections.push(current);
        current = { number: top[1] as string, title: (top[2] ?? '').trim(), blocks: [] };
        continue;
      }
    }
    if (current) current.blocks.push(block);
  }
  if (current) sections.push(current);
  return sections;
}

function splitBlockSubsections(blocks: ArtifactBlock[]): Array<{ number: string; title: string; blocks: ArtifactBlock[] }> {
  const subs: Array<{ number: string; title: string; blocks: ArtifactBlock[] }> = [];
  let current: { number: string; title: string; blocks: ArtifactBlock[] } | null = null;
  for (const block of blocks) {
    if (block.kind === 'heading') {
      const sub = /^(\d+(?:\.\d+)+)\s+(.*)$/.exec(block.text);
      if (sub) {
        if (current) subs.push(current);
        current = { number: sub[1] as string, title: (sub[2] ?? '').trim(), blocks: [] };
        continue;
      }
      if (current) { subs.push(current); current = null; }
      continue;
    }
    if (current) current.blocks.push(block);
  }
  if (current) subs.push(current);
  return subs;
}

/**
 * 设计说明块提取：设计节节点（§1 + §3.x 子节）、模块表（§2）、RC 表（§5）、代码模块（§3.5 ①~⑤）。
 * 与 parseDesignSpec（MD 版）一致；designSection.body 为块渲染 MD（归一化——token 集等价，测试断言）。
 */
export function designSpecFromBlocks(blocks: ArtifactBlock[]): {
  designSections: DesignSectionNode[];
  rcItems: RcItemParsed[];
  modules: ModuleEntryParsed[];
  codeModules: CodeModuleParsed[];
} {
  const sections = splitBlockSections(blocks);
  const designSections: DesignSectionNode[] = [];
  let desIndex = 0;
  const rcItems: RcItemParsed[] = [];
  const modules: ModuleEntryParsed[] = [];
  const codeModules: CodeModuleParsed[] = [];

  for (const section of sections) {
    if (section.number === '1') {
      desIndex += 1;
      designSections.push({
        id: `des${desIndex}`, label: `§${section.number} ${section.title}`, title: section.title,
        body: blocksToMarkdown(section.blocks),
      });
    }
    if (section.number === '2') {
      for (const block of section.blocks) {
        if (block.kind !== 'table') continue;
        for (const row of block.rows) {
          if (row.length !== 3) continue;
          const code = (row[0] ?? '').trim();
          if (!/^sf-[\w-]+$/.test(code)) continue;
          modules.push({
            code,
            name: moduleShortName(code),
            text: `职责：${stripMarkdown(row[1] ?? '')}。依赖：${stripMarkdown(row[2] ?? '')}。`,
          });
        }
      }
    }
    if (section.number === '5') {
      for (const block of section.blocks) {
        if (block.kind !== 'table') continue;
        for (const row of block.rows) {
          if (row.length !== 4) continue;
          const rcId = (row[0] ?? '').trim();
          if (!/^RC-\d{3}$/.test(rcId)) continue;
          rcItems.push({
            rcId,
            corresponds: extractTokens(row[1] ?? ''),
            item: stripMarkdown(row[2] ?? ''),
            verify: stripMarkdown(row[3] ?? ''),
          });
        }
      }
    }
    if (section.number === '3') {
      for (const sub of splitBlockSubsections(section.blocks)) {
        desIndex += 1;
        const shortTitle = sub.title.replace(/（.*?）/g, '').trim();
        const body = blocksToMarkdown(sub.blocks);
        designSections.push({ id: `des${desIndex}`, label: `§${sub.number} ${shortTitle}`, title: sub.title, body });
        if (sub.number === '3.5') {
          const bulletPattern = /[①②③④⑤⑥⑦⑧⑨]\s*([^（(\n]+?)（(REQ-\d{3})）/g;
          let match: RegExpExecArray | null;
          while ((match = bulletPattern.exec(body)) !== null) {
            codeModules.push({ name: (match[1] as string).trim(), req: match[2] as string });
          }
        }
      }
    }
  }
  return { designSections, rcItems, modules, codeModules };
}