# 软件工厂 SF（dsh-plugin-softwarefactory）详情文档

版本：0.2.0（WI-001 S03 阶段交付；CR-003 返工后含过程总览五模块；UI202612291815 面板升级）
设计依据：《软件设计大纲》V0.3 + 设计说明 WI-001 v1.0（冻结）。本文档描述已实现行为与边界；与大纲冲突处以大纲为准。

## 1. 定位

对话驱动的五阶段软件研制流水线 DSH 插件：

- **waterfall-5**：S01 需求 → S02 设计 → S03 代码 → S04 测试 → S05 验收。
- **机器门禁为主准出**（REQ-002）：每个阶段有机器门禁项+人工节点；没有真实 Run 证据的机器项一律「未验证+缺口」，绝不默认通过。
- **真实执行优先**（REQ-003/REQ-013）：构建/测试结论必须来自真实子进程运行记录；静态推演只能给「静态分析通过」；旧证据在代码/环境变化后标「待复查」，不得沿用。
- **五态诚实标记**（§8.7）：已通过 / 失败 / 未验证 / 静态分析通过 / 人工豁免。
- **体验即评审**（REQ-004）：S05 产出体验版本（Preview），试用/认可/合并/发布是四个独立动作（REQ-014）。
- **过程数据以文件为准**：`sf.json`、`process/`、`artifacts/`、`dialogue/`、`releases/` 落工作区；会话是一次性的（§2.4），断点恢复从文件重建（SC-008）。

## 2. 架构与依赖方向（§11.2，RC-009 静态扫描把关）

```
src/core        过程元模型/状态机/门禁/预算/引擎/端口契约/事件总线/存储接口   依赖：无（零宿主依赖）
src/templates   waterfall-5 模型数据/回归检查单/MD 模板/覆盖校验            依赖：无
src/storage     FileStorageAdapter（原子写+revision 乐观锁+审计追加）/GitService  依赖：core
src/domain      五态/产物编号/评审/变更 CR/追溯/配置基线发布/预览/Node 运行器    依赖：core
src/executors   DialogueKit + S01~S05 阶段执行器                            依赖：core+templates
src/runtime.ts  组合根（装配+门禁判定器接线）                                依赖：全部（顶层）
src/quality     依赖扫描/数据拷贝/S03 准出自检                               依赖：core+templates+executors
src/adapters/dsh DSH 宿主适配（10 工具+提示节+/sf 路由+过程总览聚合）          依赖：core+domain+templates+storage+executors+runtime
```

- **零运行时依赖**：bundle 不携带任何 npm 依赖；`src/core`、`src/templates`、`src/storage`、`src/domain`、`src/executors` 不 import 任何 DSH/UI 包（REQ-015）。适配层经结构化接口消费宿主能力（`context.ts`），同样不 import DSH 包。
- 依赖方向由 `npm run check`（G-RC009）在构建后静态扫描验证，含环检测。

## 3. 五阶段过程（waterfall-5）

| 阶段 | 机器门禁 | 人工节点 | 执行器 |
| --- | --- | --- | --- |
| S01 需求 | s01-elements-complete（要素齐套） | confirm-requirements（critical） | w5-s01 |
| S02 设计 | s02-scenario-coverage / s02-requirement-coverage / s02-dependency-direction / s02-scope | design-confirm | w5-s02 |
| S03 代码 | s03-build / s03-selftest / s03-no-redline | — | w5-s03 |
| S04 测试 | s04-static / s04-unit / s04-integration / s04-scenario | test-review | w5-s04 |
| S05 验收 | s05-integration-regression | acceptance-decision（critical） | w5-s05 |

- 关键人工节点阶段（S01/S05）默认禁止跳过（§4.4，SkipForbiddenError）。
- 人工决定只记录裁决；阶段 `confirmed` 统一由 `exitStage` 的「机器门禁+人工节点」合并判定（防门禁绕过）。
- 阶段状态机：not-started → inputs-ready → running → review → confirmed → baselined/merged；分支 skipped/human-mode。
- 工作项状态机：confirming → designing → building → verifying → previewing → merged/abandoned；继续修改回流 previewing → building。
- 预算（轮次/时长/token）超限暂停并给出四个选项（继续加预算/缩小范围/人工接管/放弃，§5.5）；红线（越权/删除真实数据/扩大权限/目标冲突/持续失败）立即暂停升级人工（REQ-017）。
- 合并前硬校验：集成回归 Run（passed，kind=test）+ 主分支重查钩子（REQ-016）。

## 4. 工具族（§10.1，10 个）

`sf_project`（init/status/export）、`sf_workitem`（create/get/list/abandon）、`sf_stage`（start/draft/decide/exit/skip/redo/human-mode）、`sf_artifact`（version/read/export-markdown/list-exportables）、`sf_review`（opinion-add/opinion-resolve/decision/revision/list）、`sf_change`（create/transition/analyze/approve/execute/verify/get/list）、`sf_baseline`（create/list/compare）、`sf_release`（publish/list）、`sf_run`（record-run/record-evidence/list/mark-stale）、`sf_preview`（create/change/ack/feedback/accept/continue/abandon/get/list）。

- 写操作返回 revision 乐观锁信息；全部写操作自动审计（JSON Lines，只追加不修改，§8.6）。
- 用户专属动作（decide/export-markdown/发布授权）必须携带对话引用（dialogRef）或单独授权记录——工具记录用户裁决，不代替用户决定。
- 发布（RL-<NNN> 不可变快照）缺 `authorizationRef` 拒绝（REQ-014：正式发布单独授权，合并不自动触发发布）。

## 5. 面板与 Host 路由

- Client 侧：sidebar 面板双视图（Q4）——**需求提出者视图**（不变）+ **过程总览**（工程视图扩展，CR-003/REQ-021~025；UI 定稿 `docs/过程总览-UI预览-v0.6.html`，用户确认）。经同源 `fetch('/sf/state')` 轮询投影（5s），`POST /sf/action` 执行用户动作（refresh/export-markdown/feedback/ack-preview/record-confirmation）；过程总览另经 `fetch('/sf/overview')` 取数（仅工程视图激活时轮询）。
- Host 路由 `/sf`（auth required，owner 校验）：`GET /sf/state` 返回 `{stateVersion, initialized, workItems, pendingHumanNodes, gates, runs, reviews, changes, baselines, releases, previews, exportables, gaps}`；事件驱动 stateVersion 递增。
- `GET /sf/overview`（`overview.ts` 聚合，只读）：过程总览五模块数据一次取齐——① 阶段产物五卡（需求卡/验收场景/设计说明/代码模块/回归检查单，Markdown 表格解析为结构化条目）② 追溯图（治理层/需求/场景/设计/代码/回归六列布局 + 结构派生边 ∪ TraceService links.jsonl；`graph-interaction.ts` 提供一跳/同向级联/下级全量交互语义的规范实现与测试）③ 基线（版本轴+纳入清单+相邻差异）④ 当前阶段（状态机横条+词条）⑤ 待办（待决定/待批 CR/待复查证据/环境缺口/未处理反馈/待补记，分组聚合）。旧证据（pendingReview）在图中聚合为「待复查」节点，不静默沿用（REQ-013）。
- 工具与面板共享同一领域服务（一操作两调用方，逻辑只实现一次）。

## 6. 数据与审计

- `process/audit.log`：JSON Lines 审计，追加式；损坏行显式报错（RC-013），不静默跳过。
- 所有 JSON 文档带 `.rev` 边车 revision；`writeJson(rel, data, expectedRevision)` 乐观锁冲突抛 RevisionConflictError。
- `exportProject` 默认排除私聊（dialogue/）、凭据/令牌/密码类文件；审计日志随工程导出（§3.5）。
- 产物编号（§8.3）：草稿 v0.n 递增；用户确认固化 v1.0（冻结）；minor/major 修订基于确认版；版本号只增不改。
- 基线（§8.4）：关联产物全部已确认+无未决致命意见才可创建；不可原地修改；git tag 锚定（git 不可用时如实标注）。

## 7. 构建、测试与自检

```sh
npm install          # devDependencies：typescript、vitest、@types/node（零运行时依赖）
npm run build        # tsc → dist/ + 模板数据拷贝（copy-data）
npm test             # vitest（17 文件 219 用例：状态机/门禁/预算/引擎/存储/五态/编号/导出/评审/CR/预览/执行器/依赖扫描/工具/路由/组合根 + 图交互语义 + 过程总览聚合）
npm run check        # S03 准出自检：G-BUILD + G-RC009 依赖扫描 + G-MODEL 模型校验 + G-SC-COVERAGE（--scenarios 传入验收场景文件时派生期望集）+ G-TESTS 自测聚合
```

## 8. 安装与配置（DSH）

本地目录安装（Plugins → Add plugin，或 `plugin_manager install_bundle` 传目录绝对路径）。安装前需完成构建。

插件行 config（cordis.patch.yml `config:` 段）：

```yaml
config:
  projectRoot: 'E:/Software Factory'   # SF 工程数据目录（可选）
  gitExe: 'C:/.../git.exe'             # git 可执行（可选；缺省探测 GitHub Desktop 内置 git）
  npmExe: 'C:/.../npm.cmd'             # npm 可执行（可选；BuildRunner 用）
  mode: standard                        # exploration | standard | rigorous
  mainBranch: main                      # 主分支名
```

项目根解析顺序：行 config `projectRoot` → 环境变量 `SF_PROJECT_ROOT` → 自会话 cwd 向上查找 `sf.json`；均未命中则激活时报错（如实，不猜测）。

## 9. 限制与已知缺口（M0 诚实声明）

1. **DSH 实机 dogfooding 未做**：本阶段验证止于单测+静态自检+构建；面板交互、工具在真实会话中的表现、`/sf` 路由鉴权行为待安装后验证。
2. **面板为手写单文件浏览器模块**（无框架、零依赖）：需求提出者视图覆盖核心动作；过程总览五模块按 v0.6 定稿实现（布局/交互/文案），实机 dogfooding 待 S05 前验证。
3. **GitService/BuildRunner 依赖宿主环境**：git/npm 未注入时相应能力如实降级（基线 git tag 标注 pending、构建门禁 unverified+缺口），不伪造证据。
4. **预算数值上限**：WI-001 期间按 Q6 override 执行（数值上限暂停、红线仍生效、budgetUsed 续记）。
5. **场景定义 M0 占位**：验收场景完整定义（前置/操作/预期/验证方法）由 S04 执行器草稿提供；产物侧冻结表与工具联动后续阶段打通。
6. **追溯图**：links.jsonl 追加式边+漂移告警已实现；过程总览含可视化模块（手写 SVG 渲染，REQ-022 零依赖）；S04 阶段将补 SC-012~016/RC-019~022 的场景化测试覆盖。
