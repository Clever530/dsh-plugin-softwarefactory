/**
 * Client 入口（bundle 根）：SF 面板双视图（Q4 决定）+ 过程总览五模块（CR-003/REQ-021~025）。
 * 需求提出者视图（不变）+ 过程总览（工程视图扩展，设计说明 v1.1 §3.5；UI 定稿=docs/过程总览-UI预览-v0.6.html，用户确认）。
 * 数据：GET /sf/state（需求提出者视图）+ GET /sf/overview（过程总览五模块，Host 只读聚合）。
 * 用户动作经 POST /sf/action 与 Agent 工具族共享同一领域服务（一操作两调用方，逻辑只实现一次）。
 * 不用 iframe、不替换应用根；样式用宿主主题令牌（带兜底值）；零运行时依赖（图渲染手写 SVG，REQ-022）。
 * 五模块：① 阶段产物 ② 追溯图（点击关联/同向级联/下级全量）③ 基线 ④ 当前阶段 ⑤ 待办；图交互语义与
 * src/adapters/dsh/graph-interaction.ts 规范实现一致（bundle 加载机制限制客户端自包含）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-softwarefactory',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const API = '/sf';
    const NS = 'dsh-plugin-softwarefactory';
    const PANEL_ID = 'software-factory';

    // DSH Client 上下文（apply 捕获）——项目选择/新建/变更跳转原生链路（设计 §3.7；2026-12-26 cordis_inspect 核实）：
    // ctx.workspaces.create({path}) 登记/解析工作区 → ctx.uiWorkspace.openWorkspace 跳转（选择/新建项目）
    // 或 connectWorkspace+openSession 开启新对话（变更）。workspaces/uiWorkspace 已列入插件 inject 声明；
    // 服务缺失/调用失败时如实提示（用户指令 2026-12-26 缺陷修复——此前静默降级导致「不跳转」无感知）。
    let dshCtx = null;

    const DICT = {
      zh: {
        panel: '软件工厂',
        title: '软件工厂 SF',
        viewRequester: '需求提出者视图',
        viewEngineering: '工程视图',
        secWant: '我想做什么',
        secDecide: '等我决定',
        secPreview: '可以体验',
        secHistory: '历史版本',
        secFeedback: '反馈回流',
        secExport: '可导出记录',
        secWorkitems: '工作项与阶段',
        secGates: '门禁结果',
        secRuns: 'Run 记录',
        secReviews: '评审队列',
        secChanges: '变更队列',
        secGaps: '未验证与缺口',
        none: '（无）',
        notInitialized: '尚未初始化 SF 项目：在对话中用 sf_project 初始化，或检查 projectRoot 配置。',
        refresh: '刷新',
        submitFeedback: '提交反馈',
        feedbackPlaceholder: '在体验中发现的问题……（一键回流，关联工作项与场景）',
        confirmStage: '确认',
        exportMd: '导出 MD',
        exportHint: 'REQ-019：按需选择导出 Markdown，不自动导出；导出动作留审计记录。',
        ackPreview: '知悉替换',
        openEntry: '体验入口',
        validUntil: '有效期至',
        knownLimits: '已知限制',
        errorPrefix: '状态读取失败：',
        ok: '已提交',
        loading: '…',
        // 过程总览（CR-003）
        ovTitle: '过程总览',
        ovLoading: '读取过程数据…',
        ovError: '过程总览读取失败：',
        ovNoOverview: '宿主未提供 /sf/overview 路由（请更新插件版本后重载窗口）。',
        modArtifacts: '阶段产物',
        modTrace: '追溯图',
        modBaselines: '基线',
        modStage: '当前阶段',
        ovStageLabel: '当前阶段（常驻）',
        ovTodoTitle: '待办事项',
        ovTodoLv1: '一级页面',
        ovCascade: '级联展开（2 跳）',
        ovDescBtn: '下级全量',
        ovDescOn: '下级全量：开（点击关闭）',
        ovDescModeOn: '下级全量模式已开启：点击图中任一节点，点亮其全部下级节点（传递下游）。',
        ovDescModeOff: '下级全量模式已关闭。',
        ovDescLit: '下级全量追加点亮 {n} 个下级节点（传递下游，上级选择保留）',
        ovCloseDetail: '✕ 退出条目详情',
        ovChainBtn: '节点全量',
        ovChainOn: '节点全量：开（点击关闭）',
        ovChainModeOn: '节点全量模式已开启：点击图中任一节点，点亮其全部上级与下级节点（传递上下游）。',
        ovChainModeOff: '节点全量模式已关闭。',
        ovChainLit: '节点全量选择 {u} 个上级与 {d} 个下级节点（传递上下游）',
        ovReset: '复位',
        ovTraceEmpty: '（追溯图暂无数据）',
        ovNoTodos: '无待办',
        ovUngenerated: '未生成',
        ovClickItem: '点击条目看具体内容',
        ovCloseHint: '点击其他区域或按 Esc 关闭',
        ovBaselineCurrent: '当前基线',
        ovViewing: '正在查看',
        ovSrcPrefix: '来源',
        ovDetailBasis: '依据',
        ovDetailSource: '来源',
        ovNodesSuffix: '节点',
        ovEdgesSuffix: '条边',
        ovTraceHint: '点击节点查看关联（一跳高亮，可级联/下级全量）；基线纳入关联为淡线（选中基线点亮）。',
        // 需求提出者工作区（CR-004/REQ-026~036；预览 v0.2）
        wsTitle: '需求提出者工作区',
        // 项目下拉标签（用户指令 2026-12-26 缺陷修复 3）：仅列登记表项目，不存在「当前项目」选项。
        wsProjectsLabel: '项目',
        wsNewProject: '＋ 新建项目',
        wsProjectNamePlaceholder: '新项目名（工作区根下创建→登记→自动开启新对话）',
        wsCreateProject: '创建',
        wsNavJumped: '已跳转至项目工作区',
        wsNavCreated: '已创建项目工作区并开启新对话',
        wsNavAssociated: '名称已存在——已关联到该项目并跳转（未重复创建）',
        wsNavChange: '已在项目工作区开启新对话——请在此对话中描述变更',
        // 对话执行操作跳转（用户指令 2026-12-26 缺陷修复 3）：生成/修改/测试/验收等写操作经对话完成。
        wsNavDialogue: '已跳转至项目工作区——请在对话中描述要执行的操作',
        // 阶段按钮派发（dogfooding 修复 2）：dispatch-stage 打包对话→新会话播种 prompt。
        wsStageSeed: '已在项目工作区开启新会话——阶段指令已写入输入框草稿，请确认后发送',
        wsDispatchFail: '阶段派发失败：',
        wsNavFail: '工作区跳转失败：',
        wsNoCurrentProject: '尚无项目——请先新建或选择项目',
        wsCodeDirLabel: '代码目录：',
        wsCodeDirFail: '打开代码目录失败：',
        wsFlowPosition: '流程位置',
        wsSortMode: '排序',
        wsSortNormal: '常态',
        wsSortChange: '变更态',
        wsChangeDomains: '变更域',
        wsNotStarted: '未进行',
        wsStateOk: '可用',
        wsStateNone: '未开始',
        wsStatePending: '进行中',
        wsMaterialMatrix: '资料调用权限矩阵（REQ-036 · Q9/Q10 已裁决版）',
        wsMatrixInitialChat: '初始聊天',
        wsMatrixInitialChatNote: '每一步的基础资料，均可调用（Q9 总则，已裁决）',
        wsMatrixDeniedNote: '越权调用将被拒绝并记录（MaterialAccessRecord）；对话/产物引用由 MaterialPolicy 白名单过滤。',
        wsZoomTitle: '查看',
        wsZoom: '缩放',
        wsZoomReset: '重置',
        wsZoomClose: '✕ 关闭',
        wsZoomLoading: '读取产物…',
        wsZoomEmpty: '该阶段暂无产物',
        wsDialogueHint: '生成/修改/测试等写操作经对话完成（单写者调度 REQ-016）；左侧对话为 DSH 原生会话视图。',
        wsWorkspaceError: '工作区读取失败：',
        wsNoWorkspace: '宿主未提供 /sf/workspace 路由（请更新插件版本后重载窗口）。',
        // 2026-12-26 用户指令：删除项目/工程视图式展开卡/审核内容查看
        wsDeleteProject: '删除',
        wsDeleteConfirm: '确认删除登记？仅移除登记记录，磁盘项目文件保留。',
        wsDeleteCancel: '取消',
        wsDeleteDone: '已删除项目登记（磁盘文件保留）',
        wsCollapseCard: '收起简洁版',
        wsFullDoc: '全文档缩放',
        wsDecideView: '查看审核内容',
        // CR-007 待决策卡四动作（REQ-039/SC-029，设计 §3.9）
        wsDecideReject: '否决',
        wsDecideRejectReason: '否决理由（必填）',
        wsDecideRejectSubmit: '提交否决',
        wsDecideRejectCancel: '取消',
        wsRejectReasonRequired: '否决理由必填——空理由被阻止（设计 §3.9）',
        wsDecideSuggest: '其他建议',
        wsRejectDone: '否决已记录（决定=reject，理由在案，阶段回 running 等待返工）',
        wsSuggestJumped: '已跳转工作区对话——请在对话中陈述您的建议',
        wsSuggestFail: '跳转失败：',
        wsExpandLoading: '读取工程视图数据…',
        // 2026-12-29 缺陷①/②修复：未索引已有文档卡 + 面板初始化入口。
        wsUnindexedTitle: '未索引的已有文档',
        wsUnindexedNote: 'artifacts/ 存在既有文档但 process/workitems 无登记（副本不完整/部分迁移）。一键索引仅建立工作项登记，不伪造确认/基线态。',
        wsIndexAll: '一键索引',
        wsIndexDone: '已索引：',
        wsInitHere: '在当前工作区初始化',
        wsInitPick: '选择目录初始化…',
        wsInitNamePlaceholder: '项目名（默认取目录名）',
        wsInitDone: '已初始化：',
        ovTodoExpandAll: '展开全部',
        ovTodoCollapseAll: '收起全部',
        ovTodoPillHint: '点击分组查看明细',
        ovStageDetailToggle: '阶段与环境详情',
        ovDiffExpandAll: '展开全部演进',
        ovDiffCollapse: '仅看最近',
        wsMatrixExpand: '展开详情',
        wsMatrixCollapse: '收起',
      },
      en: {
        panel: 'Software Factory',
        title: 'Software Factory',
        viewRequester: 'Requester view',
        viewEngineering: 'Engineering view',
        secWant: 'What I want',
        secDecide: 'Waiting on me',
        secPreview: 'Ready to try',
        secHistory: 'History',
        secFeedback: 'Feedback',
        secExport: 'Exportable records',
        secWorkitems: 'Work items & stages',
        secGates: 'Gate results',
        secRuns: 'Runs',
        secReviews: 'Review queue',
        secChanges: 'Change queue',
        secGaps: 'Unverified & gaps',
        none: '(none)',
        notInitialized: 'No SF project initialized yet: run sf_project in conversation, or check the projectRoot config.',
        refresh: 'Refresh',
        submitFeedback: 'Send feedback',
        feedbackPlaceholder: 'Issues found while trying the preview… (routed back, linked to work item & scenarios)',
        confirmStage: 'Confirm',
        exportMd: 'Export MD',
        exportHint: 'REQ-019: opt-in Markdown export, never automatic; exports are audited.',
        ackPreview: 'Acknowledge replacement',
        openEntry: 'Preview entry',
        validUntil: 'Valid until',
        knownLimits: 'Known limits',
        errorPrefix: 'State fetch failed: ',
        ok: 'Submitted',
        loading: '…',
        ovTitle: 'Process overview',
        ovLoading: 'Loading process data…',
        ovError: 'Overview fetch failed: ',
        ovNoOverview: 'Host does not serve /sf/overview (update the plugin and reload the window).',
        modArtifacts: 'Stage artifacts',
        modTrace: 'Trace graph',
        modBaselines: 'Baselines',
        modStage: 'Current stage',
        ovStageLabel: 'Current stage (persistent)',
        ovTodoTitle: 'To-dos',
        ovTodoLv1: 'Top-level',
        ovCascade: 'Cascade (2 hops)',
        ovDescBtn: 'All downstream',
        ovDescOn: 'All downstream: on (click to close)',
        ovDescModeOn: 'All-downstream mode is on: click any node to light up all of its downstream nodes (transitive closure).',
        ovDescModeOff: 'All-downstream mode is off.',
        ovDescLit: 'All downstream adds {n} downstream nodes (transitive closure; upstream selection kept)',
        ovCloseDetail: '✕ Close item detail',
        ovChainBtn: 'Full chain',
        ovChainOn: 'Full chain: on (click to close)',
        ovChainModeOn: 'Full-chain mode is on: click any node to light up all of its upstream and downstream nodes (transitive both ways).',
        ovChainModeOff: 'Full-chain mode is off.',
        ovChainLit: 'Full chain selects {u} upstream and {d} downstream nodes (transitive both ways)',
        ovReset: 'Reset',
        ovTraceEmpty: '(trace graph has no data yet)',
        ovNoTodos: 'No to-dos',
        ovUngenerated: 'Not generated',
        ovClickItem: 'Click an item for details',
        ovCloseHint: 'Click outside or press Esc to close',
        ovBaselineCurrent: 'Current baseline',
        ovViewing: 'Viewing',
        ovSrcPrefix: 'Source',
        ovDetailBasis: 'Basis',
        ovDetailSource: 'Source',
        ovNodesSuffix: ' nodes',
        ovEdgesSuffix: ' edges',
        ovTraceHint: 'Click a node to inspect links (1-hop highlight, cascade / all-downstream available); baseline inclusion links render faint (lit when the baseline is selected).',
        // Requester workspace (CR-004/REQ-026~036; preview v0.2)
        wsTitle: 'Requester workspace',
        // Project dropdown label (user directive 2026-12-26 defect fix 3): registry projects only; no "current project" option.
        wsProjectsLabel: 'Projects',
        wsNewProject: '+ New project',
        wsProjectNamePlaceholder: 'New project name (created under workspace root → registered → new conversation)',
        wsCreateProject: 'Create',
        wsNavJumped: 'Jumped to the project workspace',
        wsNavCreated: 'Project workspace created; new conversation opened',
        wsNavAssociated: 'Name already exists — linked to that project and jumped (no duplicate created)',
        wsNavChange: 'New conversation opened in the project workspace — describe the change there',
        // Dialogue-executed operations jump (user directive 2026-12-26 defect fix 3): generate/modify/test/accept writes run via dialogue.
        wsNavDialogue: 'Jumped to the project workspace — describe the operation in the conversation',
        // Stage-button dispatch (dogfooding fix 2): dispatch-stage packages dialogue → seeds the new session prompt.
        wsStageSeed: 'New stage session opened in the project workspace — the stage prompt is pre-filled as a draft; review and send it',
        wsDispatchFail: 'Stage dispatch failed: ',
        wsNavFail: 'Workspace navigation failed: ',
        wsNoCurrentProject: 'No projects yet — create or select one first',
        wsCodeDirLabel: 'Code directory: ',
        wsCodeDirFail: 'Open code directory failed: ',
        wsFlowPosition: 'Flow position',
        wsSortMode: 'Order',
        wsSortNormal: 'Normal',
        wsSortChange: 'Change mode',
        wsChangeDomains: 'Change domains',
        wsNotStarted: 'Not started',
        wsStateOk: 'Available',
        wsStateNone: 'Not started',
        wsStatePending: 'In progress',
        wsMaterialMatrix: 'Material access matrix (REQ-036 · Q9/Q10 ruled)',
        wsMatrixInitialChat: 'Initial chat',
        wsMatrixInitialChatNote: 'Base material for every step, always callable (Q9 general rule, ruled)',
        wsMatrixDeniedNote: 'Out-of-whitelist calls are denied and recorded (MaterialAccessRecord); dialogue/artifact references filtered by MaterialPolicy.',
        wsZoomTitle: 'View',
        wsZoom: 'Zoom',
        wsZoomReset: 'Reset',
        wsZoomClose: '✕ Close',
        wsZoomLoading: 'Loading artifacts…',
        wsZoomEmpty: 'No artifacts in this stage',
        wsDialogueHint: 'Generate/modify/test writes happen via dialogue (single-writer REQ-016); left pane is the DSH native session view.',
        wsWorkspaceError: 'Workspace fetch failed: ',
        wsNoWorkspace: 'Host does not serve /sf/workspace (update the plugin and reload the window).',
        wsDeleteProject: 'Delete',
        wsDeleteConfirm: 'Remove this registration? Only the registry record is removed; project files on disk are kept.',
        wsDeleteCancel: 'Cancel',
        wsDeleteDone: 'Project registration removed (files kept on disk)',
        wsCollapseCard: 'Collapse',
        wsFullDoc: 'Full document',
        wsDecideView: 'Review content',
        // CR-007 pending-decision card four actions (REQ-039/SC-029, design §3.9)
        wsDecideReject: 'Reject',
        wsDecideRejectReason: 'Rejection reason (required)',
        wsDecideRejectSubmit: 'Submit rejection',
        wsDecideRejectCancel: 'Cancel',
        wsRejectReasonRequired: 'Rejection reason is required — empty reason is blocked (design §3.9)',
        wsDecideSuggest: 'Other suggestions',
        wsRejectDone: 'Rejection recorded (decision=reject, reason kept, stage back to running)',
        wsSuggestJumped: 'Jumped to workspace dialogue — state your suggestion there',
        wsSuggestFail: 'Jump failed: ',
        wsExpandLoading: 'Loading engineering view data…',
        wsUnindexedTitle: 'Unindexed existing artifacts',
        wsUnindexedNote: 'artifacts/ holds documents but process/workitems has no registration (incomplete copy / partial migration). One-click indexing only creates workitem records; confirmation/baseline states are never fabricated.',
        wsIndexAll: 'Index all',
        wsIndexDone: 'Indexed: ',
        wsInitHere: 'Initialize in current workspace',
        wsInitPick: 'Choose directory…',
        wsInitNamePlaceholder: 'Project name (defaults to directory name)',
        wsInitDone: 'Initialized: ',
        ovTodoExpandAll: 'Expand all',
        ovTodoCollapseAll: 'Collapse all',
        ovTodoPillHint: 'Click a group for details',
        ovStageDetailToggle: 'Stage & env details',
        ovDiffExpandAll: 'Show all diffs',
        ovDiffCollapse: 'Show recent',
        wsMatrixExpand: 'Expand',
        wsMatrixCollapse: 'Collapse',
      },
    };

    // 项目感知（2026-12-26 用户缺陷修复 3/4）：GET 路由统一带 ?project=<projectId>——需求提出者视图/工程视图共用激活项目。
    // 缺陷②修复（2026-12-29）：追加 ?ws=<工作区路径>——工作区感知派生（host 按 ws 根解析 runtime）；
    // ws 路径由项目选择/新建/初始化跳转时记住（localStorage），新机器无 ws 时 host 回退主根并显示初始化卡。
    const WS_PATH_KEY = 'dsh-plugin-softwarefactory:ws-path';
    function readWsPath() {
      try { return (typeof localStorage !== 'undefined' && localStorage.getItem(WS_PATH_KEY)) || ''; } catch (err) { return ''; }
    }
    function writeWsPath(pathValue) {
      try {
        if (typeof localStorage === 'undefined') return;
        if (pathValue) localStorage.setItem(WS_PATH_KEY, pathValue);
        else localStorage.removeItem(WS_PATH_KEY);
      } catch (err) { /* localStorage 不可用：降级为不带 ws 参数 */ }
    }
    // 缺陷修复（2026-12-29 用户报告：查看弹窗 HTTP 400）：参数串不带前导 ?，由调用方按已有查询串拼接
    // （fetchArtifact 已带 ?stage=，旧版直接追加 ?project= 产生双 ? 令 stage 校验失败）。
    function projectParams(projectId) {
      const params = [];
      if (projectId) params.push('project=' + encodeURIComponent(projectId));
      const wsPath = readWsPath();
      if (wsPath) params.push('ws=' + encodeURIComponent(wsPath));
      return params.join('&');
    }

    // 404 响应判别（用户指令 2026-12-26 缺陷修复 2/3）：unknown-project=激活项目不可解析（如登记已删除）→
    // 调用方自愈切回主工程；其余 404 保持 NO_ROUTE 语义（宿主路由缺失）。
    async function responseError(res) {
      if (res.status !== 404) return 'HTTP ' + res.status;
      try {
        const body = await res.json();
        if (body && body.error === 'unknown-project') return 'unknown-project';
      } catch { /* 404 非 JSON 响应 → NO_ROUTE */ }
      return 'NO_ROUTE';
    }

    function isUnknownProjectError(err) {
      return String(err && err.message ? err.message : err) === 'unknown-project';
    }

    async function fetchState(projectId) {
      const params = projectParams(projectId);
      const res = await fetch(API + '/state' + (params ? '?' + params : ''), { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(await responseError(res));
      return res.json();
    }

    async function fetchOverview(projectId) {
      const params = projectParams(projectId);
      const res = await fetch(API + '/overview' + (params ? '?' + params : ''), { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(await responseError(res));
      return res.json();
    }

    async function postAction(action, payload) {
      const res = await fetch(API + '/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(Object.assign({ action }, payload || {})),
      });
      return res.json();
    }

    // 需求提出者工作区（CR-004）：/sf/workspace 只读聚合 + /sf/artifact 查看视图内容源。
    async function fetchWorkspace(projectId) {
      const params = projectParams(projectId);
      const res = await fetch(API + '/workspace' + (params ? '?' + params : ''), { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(await responseError(res));
      return res.json();
    }

    async function fetchArtifact(stage, projectId) {
      const params = projectParams(projectId);
      const res = await fetch(API + '/artifact?stage=' + encodeURIComponent(stage) + (params ? '&' + params : ''), { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    const CSS = [
      // ===== Linear Porcelain 浅色瓷白 & 深色曜石双套 Design Tokens（严禁月牙边 · 去三层套框） =====
      '.sf-root {',
      '  --sf-bg: #fbfbfd; --sf-bg-subtle: #f3f5f9; --sf-surface: #ffffff; --sf-surface-hover: #f7f8fc;',
      '  --sf-border: #e5e8ef; --sf-border-strong: #cfd5e2; --sf-divider: #eef0f5;',
      '  --sf-text: #11141c; --sf-text-2: #4b5466; --sf-muted: #7c8599;',
      '  --sf-accent: #3b5bdb; --sf-accent-fg: #ffffff; --sf-accent-soft: rgba(59,91,219,.085); --sf-accent-line: rgba(59,91,219,.34);',
      '  --sf-ok: #0f7b4c; --sf-ok-soft: rgba(15,123,76,.09);',
      '  --sf-warn: #c2610c; --sf-warn-soft: rgba(194,97,12,.09);',
      '  --sf-danger: #d13438; --sf-danger-soft: rgba(209,52,56,.09);',
      '  --sf-shadow: 0 1px 2px rgba(16,24,40,.035); --sf-shadow-elev: 0 3px 10px rgba(16,24,40,.06);',
      '  --sf-r: 9px; --sf-rb: 6px;',
      '  display:flex; flex-direction:column; gap:12px; height:100%; overflow:auto; box-sizing:border-box;',
      '  padding:14px 16px 20px; font-size:13px; line-height:1.5;',
      '  background:var(--sf-bg); color:var(--sf-text);',
      '  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Inter",sans-serif;',
      '  -webkit-font-smoothing:antialiased; }',
      '.sf-root[data-sf-theme="dark"] {',
      '  --sf-bg: #101115; --sf-bg-subtle: #181a22; --sf-surface: #15171e; --sf-surface-hover: #1d202a;',
      '  --sf-border: rgba(255,255,255,.085); --sf-border-strong: rgba(255,255,255,.16); --sf-divider: rgba(255,255,255,.06);',
      '  --sf-text: #f1f3f8; --sf-text-2: #a9b2c4; --sf-muted: #737d91;',
      '  --sf-accent: #6b8eff; --sf-accent-fg: #0b1020; --sf-accent-soft: rgba(107,142,255,.14); --sf-accent-line: rgba(107,142,255,.42);',
      '  --sf-ok: #3dd68c; --sf-ok-soft: rgba(61,214,140,.13);',
      '  --sf-warn: #f2b441; --sf-warn-soft: rgba(242,180,65,.14);',
      '  --sf-danger: #f87171; --sf-danger-soft: rgba(248,113,113,.14);',
      '  --sf-shadow: inset 0 1px 0 rgba(255,255,255,.04); --sf-shadow-elev: inset 0 1px 0 rgba(255,255,255,.07), 0 6px 20px rgba(0,0,0,.3); }',
      '.sf-root *, .sf-root *::before, .sf-root *::after { box-sizing:border-box; }',
      // 顶栏
      '.sf-head { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;',
      '  padding:10px 14px; margin:-14px -16px 2px; background:var(--sf-surface); border-bottom:1px solid var(--sf-border); }',
      '.sf-head-left { display:flex; align-items:center; gap:9px; flex-wrap:wrap; }',
      '.sf-logo-sm { width:24px; height:24px; border-radius:6px; background:var(--sf-accent-soft); color:var(--sf-accent);',
      '  display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; }',
      '.sf-title { font-weight:700; font-size:13.5px; letter-spacing:-.01em; color:var(--sf-text); }',
      '.sf-toggle { display:inline-flex; padding:2px; gap:2px; background:var(--sf-bg-subtle);',
      '  border:1px solid var(--sf-border); border-radius:7px; }',
      '.sf-toggle button { padding:4px 11px; border:0; border-radius:5px; cursor:pointer; font-size:12px;',
      '  font-weight:600; background:transparent; color:var(--sf-muted); transition:all .13s; }',
      '.sf-toggle button:hover { color:var(--sf-text); }',
      '.sf-toggle button[data-active="1"] { background:var(--sf-surface); color:var(--sf-text);',
      '  box-shadow:0 1px 2px rgba(0,0,0,.08); }',
      // 独立垂直短竖标（放在标题左端，不触碰卡片圆角，彻底消除月牙边）
      '.sf-vbar { width:3px; height:14px; border-radius:99px; background:var(--sf-accent); display:inline-block; flex-shrink:0; }',
      '.sf-vbar-warn { background:var(--sf-warn); }',
      '.sf-vbar-ok { background:var(--sf-ok); }',
      // 通用卡片与原子
      '.sf-sec { background:var(--sf-surface); border:1px solid var(--sf-border); border-radius:var(--sf-r);',
      '  padding:12px 14px; box-shadow:var(--sf-shadow); }',
      '.sf-sec h4 { margin:0 0 8px; font-size:12.5px; font-weight:700; color:var(--sf-text); }',
      '.sf-row { display:flex; gap:7px; align-items:center; flex-wrap:wrap; padding:3px 0; }',
      '.sf-chip { display:inline-flex; align-items:center; gap:4px; padding:2px 8px; border-radius:999px; font-size:11px;',
      '  font-weight:600; background:var(--sf-bg-subtle); color:var(--sf-text-2); border:1px solid transparent; white-space:nowrap; }',
      '.sf-chip[data-ok="1"] { background:var(--sf-ok-soft); color:var(--sf-ok); }',
      '.sf-chip[data-ok="0"] { background:var(--sf-danger-soft); color:var(--sf-danger); }',
      '.sf-chip[data-kind="state"] { background:var(--sf-accent-soft); color:var(--sf-accent); }',
      '.sf-chip[data-kind="warn"] { background:var(--sf-warn-soft); color:var(--sf-warn); }',
      '.sf-chip[data-kind="ok"] { background:var(--sf-ok-soft); color:var(--sf-ok); }',
      // 按钮分级（默认中性 / 主色 / 确认绿 / 克制警示 / 幽灵）
      '.sf-btn { display:inline-flex; align-items:center; justify-content:center; gap:4px; padding:4.5px 10px;',
      '  border-radius:var(--sf-rb); cursor:pointer; font-size:12px; font-weight:550; font-family:inherit;',
      '  border:1px solid var(--sf-border-strong); background:var(--sf-surface); color:var(--sf-text);',
      '  white-space:nowrap; transition:all .13s ease; }',
      '.sf-btn:hover:not(:disabled) { background:var(--sf-surface-hover); border-color:var(--sf-accent-line); }',
      '.sf-btn:disabled { opacity:.48; cursor:default; }',
      '.sf-btn.active { background:var(--sf-accent-soft); border-color:var(--sf-accent-line); color:var(--sf-accent); font-weight:600; }',
      '.sf-btn-pri { background:var(--sf-accent); border-color:var(--sf-accent); color:var(--sf-accent-fg); font-weight:600; }',
      '.sf-btn-pri:hover:not(:disabled) { background:var(--sf-accent); filter:brightness(1.07); color:var(--sf-accent-fg); }',
      '.sf-btn-ok { background:var(--sf-ok); border-color:var(--sf-ok); color:#fff; font-weight:600; }',
      '.sf-btn-ok:hover:not(:disabled) { background:var(--sf-ok); filter:brightness(1.07); color:#fff; }',
      '.sf-btn-ghost { background:transparent; border-color:transparent; color:var(--sf-text-2); padding:4px 8px; }',
      '.sf-btn-ghost:hover:not(:disabled) { background:var(--sf-bg-subtle); border-color:transparent; color:var(--sf-text); }',
      '.sf-btn-danger-sub { background:transparent; border-color:var(--sf-border-strong); color:var(--sf-text-2); }',
      '.sf-btn-danger-sub:hover:not(:disabled), .sf-btn-danger-on { color:var(--sf-danger); background:var(--sf-danger-soft);',
      '  border-color:color-mix(in srgb, var(--sf-danger) 42%, transparent); }',
      '.sf-btn-danger-solid { background:var(--sf-danger); border-color:var(--sf-danger); color:#fff; font-weight:600; }',
      '.sf-btn-danger-solid:hover:not(:disabled) { background:var(--sf-danger); filter:brightness(1.07); color:#fff; }',
      '.sf-btn-sm { padding:3.5px 8.5px; font-size:11.5px; }',
      '.sf-input { width:100%; border-radius:var(--sf-rb); padding:7px 9px; font-size:12px; font-family:inherit;',
      '  border:1px solid var(--sf-border-strong); background:var(--sf-surface); color:var(--sf-text);',
      '  resize:vertical; min-height:54px; outline:none; transition:border-color .13s; }',
      '.sf-input:focus { border-color:var(--sf-accent); }',
      '.sf-dim { color:var(--sf-muted); }',
      '.sf-err { color:var(--sf-danger); font-weight:600; }',
      // ===== 过程总览（Linear Porcelain 减负版 · 移除冗余当前阶段 Tab · 分组胶囊待办） =====
      '.sf-ov { display:flex; flex-direction:column; gap:12px; }',
      '.sf-card { background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:13px 15px; box-shadow:var(--sf-shadow); }',
      '.sf-ov-hero { display:flex; flex-direction:column; gap:11px; }',
      '.sf-topbar { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap; }',
      '.sf-brand { display:flex; align-items:center; gap:10px; }',
      '.sf-logo { width:34px; height:34px; border-radius:8px; background:var(--sf-accent-soft); color:var(--sf-accent);',
      '  border:1px solid var(--sf-accent-line); display:flex; align-items:center; justify-content:center;',
      '  font-weight:800; font-size:13px; letter-spacing:.3px; flex-shrink:0; }',
      '.sf-title-lg { font-size:15px; font-weight:750; letter-spacing:-.01em; color:var(--sf-text); }',
      '.sf-subtitle { font-size:12px; color:var(--sf-muted); margin-top:1px; }',
      '.sf-chips { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }',
      // 常驻状态机横条（紧凑卡片栅格，宽窄屏自适应）
      '.sf-sm-wrap { padding-top:10px; border-top:1px solid var(--sf-divider); }',
      '.sf-sm-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; flex-wrap:wrap; }',
      '.sf-sm { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }',
      '.sf-sm-node { flex:1; min-width:94px; display:flex; align-items:center; gap:7px; padding:6px 8px;',
      '  border-radius:7px; background:var(--sf-bg-subtle); border:1px solid transparent; }',
      '.sf-sm-dot { width:20px; height:20px; border-radius:50%; border:1px solid var(--sf-border-strong);',
      '  display:flex; align-items:center; justify-content:center; font-size:10px; font-weight:700;',
      '  background:var(--sf-surface); color:var(--sf-muted); flex-shrink:0; }',
      '.sf-sm-node.done .sf-sm-dot { background:var(--sf-ok-soft); border-color:transparent; color:var(--sf-ok); }',
      '.sf-sm-node.current { background:var(--sf-accent-soft); border-color:var(--sf-accent-line); }',
      '.sf-sm-node.current .sf-sm-dot { background:var(--sf-accent); border-color:var(--sf-accent); color:var(--sf-accent-fg); }',
      '.sf-sm-meta { min-width:0; }',
      '.sf-sm-name { font-family:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace; font-size:11px; font-weight:700;',
      '  color:var(--sf-text-2); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.sf-sm-node.current .sf-sm-name { color:var(--sf-accent); }',
      '.sf-sm-sub { font-size:10.5px; color:var(--sf-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.sf-sm-node.done .sf-sm-sub { color:var(--sf-ok); }',
      '.sf-sm-node.current .sf-sm-sub { color:var(--sf-accent); }',
      '.sf-stage-drawer { margin-top:10px; padding-top:9px; border-top:1px dashed var(--sf-divider); }',
      // 待办事项：分组计数胶囊栏 + 按需抽屉（100% 保留全部条目，不再霸屏）
      '.sf-todo-head { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.sf-todo-head-left { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.sf-todo-head h2 { font-size:13.5px; font-weight:700; margin:0; color:var(--sf-text); }',
      '.sf-todo-pills { display:flex; gap:6px; flex-wrap:wrap; margin-top:9px; }',
      '.sf-todo-pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px;',
      '  border:1px solid var(--sf-border); background:var(--sf-bg-subtle); color:var(--sf-text-2);',
      '  font-size:11.5px; font-weight:600; cursor:pointer; font-family:inherit; transition:all .13s; }',
      '.sf-todo-pill:hover { border-color:var(--sf-accent-line); color:var(--sf-text); }',
      '.sf-todo-pill.active { background:var(--sf-accent-soft); border-color:var(--sf-accent-line); color:var(--sf-accent); }',
      '.sf-todo-pill .cnt { font-family:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace; font-size:10.5px;',
      '  font-weight:700; padding:0 6px; border-radius:999px; background:var(--sf-surface); color:var(--sf-text); }',
      '.sf-todo-drawer { margin-top:10px; padding-top:8px; border-top:1px solid var(--sf-divider); max-height:280px; overflow-y:auto; }',
      '.sf-todo-group { margin-bottom:10px; }',
      '.sf-todo-group:last-child { margin-bottom:0; }',
      '.sf-todo-group-head { display:flex; align-items:center; gap:6px; margin-bottom:4px; font-size:11.5px; font-weight:700; color:var(--sf-muted); }',
      '.sf-todo-count { font-family:ui-monospace,monospace; font-size:10.5px; border-radius:999px; padding:0 6px; background:var(--sf-bg-subtle); color:var(--sf-text-2); }',
      '.sf-todo-item { display:flex; gap:8px; align-items:baseline; padding:6px 6px; border-bottom:1px solid var(--sf-divider);',
      '  cursor:pointer; font-size:12px; color:var(--sf-text); transition:background .12s; }',
      '.sf-todo-item:last-child { border-bottom:0; }',
      '.sf-todo-item:hover { background:var(--sf-surface-hover); }',
      '.sf-todo-item.open { background:var(--sf-accent-soft); border-radius:5px; }',
      '.sf-todo-item.warn .sf-todo-dot { color:var(--sf-warn); }',
      '.sf-todo-item.info .sf-todo-dot { color:var(--sf-accent); }',
      '.sf-todo-dot { width:6px; height:6px; border-radius:50%; background:currentColor; color:var(--sf-muted); flex-shrink:0; transform:translateY(-1px); }',
      '.sf-todo-detail { display:none; margin:4px 4px 8px 16px; font-size:11.5px; color:var(--sf-text-2);',
      '  border-left:2px solid var(--sf-accent); background:var(--sf-bg-subtle); border-radius:0 6px 6px 0; padding:6px 10px; }',
      '.sf-todo-detail.open { display:block; }',
      '.sf-todo-detail div { padding:1.5px 0; }',
      '.sf-todo-empty { font-size:11.5px; color:var(--sf-muted); padding:4px 6px; }',
      // 三大核心 Tab（阶段产物 | 追溯图 | 基线）
      '.sf-tabs { display:flex; gap:5px; border-bottom:1px solid var(--sf-border); padding-bottom:8px; flex-wrap:wrap; }',
      '.sf-tab { border:1px solid transparent; background:transparent; color:var(--sf-text-2);',
      '  border-radius:7px; padding:5px 12px; font-size:12.5px; font-weight:600; cursor:pointer; font-family:inherit; transition:all .13s; }',
      '.sf-tab:hover { background:var(--sf-bg-subtle); color:var(--sf-text); }',
      '.sf-tab.active { background:var(--sf-accent-soft); border-color:var(--sf-accent-line); color:var(--sf-accent); }',
      // 阶段产物（去三层套框：单白卡 + 浅底简述 + 无框底线条目 + 2px 蓝线详情框）
      '.sf-art-grid { display:flex; flex-direction:column; gap:10px; }',
      '.sf-art-card { background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:13px 15px; box-shadow:var(--sf-shadow); }',
      '.sf-art-card.sf-art-compact { padding:10px 14px; }',
      '.sf-art-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.sf-art-stage { font-family:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace; font-weight:700; font-size:11.5px;',
      '  color:var(--sf-muted); }',
      '.sf-art-name { font-size:13.5px; font-weight:700; color:var(--sf-text); }',
      '.sf-st { font-size:11px; border-radius:999px; padding:2px 8px; font-weight:600; margin-left:auto; white-space:nowrap; }',
      '.sf-st-frozen { background:var(--sf-ok-soft); color:var(--sf-ok); }',
      '.sf-st-warn { background:var(--sf-warn-soft); color:var(--sf-warn); }',
      '.sf-st-none { background:var(--sf-bg-subtle); color:var(--sf-muted); }',
      '.sf-brief { margin:10px 0; padding:9px 12px 9px 26px; border-radius:7px; background:var(--sf-bg-subtle);',
      '  font-size:12px; color:var(--sf-text-2); line-height:1.55; }',
      '.sf-brief li { margin:2px 0; }',
      '.sf-art-items-label { font-size:11.5px; font-weight:650; color:var(--sf-text-2); padding:4px 0 5px; border-bottom:1px solid var(--sf-border); }',
      '.sf-art-items { display:flex; flex-direction:column; max-height:220px; overflow:auto; }',
      '.sf-art-row { display:flex; align-items:center; gap:8px; padding:6.5px 6px; border-bottom:1px solid var(--sf-divider);',
      '  cursor:pointer; font-size:12px; transition:background .12s; }',
      '.sf-art-row:last-child { border-bottom:0; }',
      '.sf-art-row:hover { background:var(--sf-surface-hover); }',
      '.sf-art-row.sel { background:var(--sf-accent-soft); border-radius:5px; }',
      '.sf-art-code { font-family:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace; font-weight:700; font-size:11.5px; color:var(--sf-accent); white-space:nowrap; }',
      '.sf-art-nm { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--sf-text); }',
      '.sf-art-grp { font-size:11px; color:var(--sf-muted); white-space:nowrap; }',
      // v0.6 条目详情：左竖排磁贴 + 右 2px 蓝线引导详情框（左直角零月牙边）
      '.sf-art-detail { display:flex; gap:12px; margin-top:8px; }',
      '.sf-art-rail { display:flex; flex-direction:column; gap:3px; width:146px; flex-shrink:0;',
      '  max-height:214px; overflow-y:auto; padding-right:8px; border-right:1px solid var(--sf-divider); }',
      '.sf-art-tile { border:1px solid transparent; border-radius:6px; background:transparent; cursor:pointer;',
      '  padding:5px 7px; font-family:inherit; text-align:left; width:100%; color:var(--sf-text-2); }',
      '.sf-art-tile:hover { background:var(--sf-surface-hover); color:var(--sf-text); }',
      '.sf-art-tile .c { font-family:ui-monospace,monospace; font-weight:700; font-size:10.5px; color:var(--sf-accent);',
      '  display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.sf-art-tile .n { font-size:11px; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.sf-art-tile.active { border-color:var(--sf-accent-line); background:var(--sf-accent-soft); color:var(--sf-text); }',
      '.sf-art-body { flex:1; min-width:0; max-height:214px; overflow-y:auto; border:0;',
      '  border-left:2px solid var(--sf-accent); border-radius:0 7px 7px 0; padding:10px 13px; background:var(--sf-bg-subtle); }',
      '.sf-art-idhead { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px; }',
      '.sf-art-idhead .t { font-size:13px; font-weight:700; color:var(--sf-text); }',
      '.sf-art-idhead .t b { color:var(--sf-accent); font-family:ui-monospace,monospace; margin-right:6px; }',
      '.sf-art-idhead .grp { font-weight:500; color:var(--sf-muted); font-size:11.5px; }',
      '.sf-art-close { border:1px solid var(--sf-border-strong); border-radius:6px; padding:2.5px 8px; font-size:11px;',
      '  cursor:pointer; font-family:inherit; background:var(--sf-surface); color:var(--sf-text-2); }',
      '.sf-art-close:hover { border-color:var(--sf-danger); color:var(--sf-danger); }',
      '.sf-art-idtext { font-size:12.5px; color:var(--sf-text); line-height:1.6; }',
      '.sf-art-issrc { margin-top:8px; font-size:11px; color:var(--sf-muted); }',
      '.sf-art-issrc code { font-family:ui-monospace,monospace; }',
      '.sf-art-card.idetail .sf-art-items-label, .sf-art-card.idetail .sf-art-items,',
      '.sf-art-card.idetail .sf-art-note { display:none; }',
      '.sf-entry { display:flex; gap:10px; padding:4px 0; font-size:12px; align-items:baseline; }',
      '.sf-el { flex-shrink:0; font-weight:600; color:var(--sf-muted); min-width:68px; }',
      '.sf-ev { min-width:0; word-break:break-word; color:var(--sf-text); }',
      '.sf-art-note { font-size:11.5px; color:var(--sf-muted); margin-top:8px; border-top:1px solid var(--sf-divider); padding-top:6px; }',
      '.sf-art-src { font-size:11px; color:var(--sf-muted); margin-top:5px; font-family:ui-monospace,monospace; word-break:break-all; }',
      '.sf-art-empty { font-size:12px; color:var(--sf-muted); padding:4px 0 0; }',
      // 追溯图（干净高对比画布）
      '.sf-trace-detail { background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:11px 14px; margin-bottom:10px; box-shadow:var(--sf-shadow); }',
      '.sf-td-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px; }',
      '.sf-td-id { font-family:ui-monospace,monospace; font-weight:750; font-size:13.5px; color:var(--sf-text); }',
      '.sf-td-status { font-size:11px; border-radius:999px; padding:1.5px 8px; background:var(--sf-bg-subtle); color:var(--sf-text-2); font-weight:600; }',
      '.sf-td-desc { font-size:12px; color:var(--sf-text-2); margin-bottom:4px; }',
      '.sf-td-src { font-size:11px; color:var(--sf-muted); font-family:ui-monospace,monospace; word-break:break-all; }',
      '.sf-rel-chips { display:flex; flex-wrap:wrap; gap:5px; margin-top:7px; }',
      '.sf-rel-chip { font-size:11px; border:1px solid var(--sf-border-strong); border-radius:999px;',
      '  padding:2.5px 9px; cursor:pointer; background:var(--sf-surface); color:var(--sf-text); font-family:inherit; }',
      '.sf-rel-chip:hover { border-color:var(--sf-accent); color:var(--sf-accent); }',
      '.sf-rel-chip em { font-style:normal; color:var(--sf-muted); margin-right:3px; }',
      '.sf-trace-canvas { background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:10px 12px; overflow:auto; box-shadow:var(--sf-shadow); }',
      '.sf-trace-tools { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:2px 4px 8px;',
      '  border-bottom:1px solid var(--sf-divider); margin-bottom:8px; font-size:12px; color:var(--sf-text-2); }',
      '.sf-trace-tools label { display:inline-flex; align-items:center; gap:5px; cursor:pointer; }',
      '.sf-legend { display:flex; gap:10px; flex-wrap:wrap; padding:0 4px 8px; }',
      '.sf-legend span { display:inline-flex; align-items:center; gap:4px; font-size:11px; color:var(--sf-text-2); }',
      '.sf-legend i { width:8px; height:8px; border-radius:50%; display:inline-block; }',
      '.sf-ov svg { width:100%; height:auto; display:block; min-width:980px; }',
      '.sf-g-col { font-size:12px; font-weight:700; fill:var(--sf-muted); }',
      '.sf-g-node { cursor:pointer; transition:opacity .16s; }',
      '.sf-g-node text { font-size:11.5px; fill:var(--sf-text); pointer-events:none; }',
      '.sf-g-node.major text { font-size:12.5px; font-weight:700; }',
      '.sf-g-edge { stroke:var(--sf-border-strong); stroke-width:1.25; opacity:.5; transition:all .16s; fill:none; }',
      '.sf-g-edge.planned { stroke-dasharray:5 4; }',
      '.sf-g-edge.bl-ink { opacity:.18; }',
      '.sf-g-edge.hl { stroke:var(--sf-accent); stroke-width:2.3; opacity:1; }',
      '.sf-g-dim { opacity:.12; }',
      '.sf-g-edge.bl-ink.sf-g-dim { opacity:.05; }',
      '.sf-trace-hint { font-size:11.5px; color:var(--sf-muted); margin-top:8px; padding:6px 10px; background:var(--sf-bg-subtle); border-radius:7px; }',
      // 基线模块
      '.sf-diff-box { background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:11px 14px; margin-bottom:10px; box-shadow:var(--sf-shadow); }',
      '.sf-diff-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:5px; }',
      '.sf-diff-row { display:flex; gap:10px; padding:5px 0; border-bottom:1px solid var(--sf-divider); font-size:12px; flex-wrap:wrap; align-items:baseline; }',
      '.sf-diff-row:last-child { border-bottom:none; }',
      '.sf-diff-tag { font-family:ui-monospace,monospace; font-weight:700; font-size:11px; color:var(--sf-accent);',
      '  background:var(--sf-accent-soft); padding:1px 7px; border-radius:999px; white-space:nowrap; }',
      '.sf-bl-wrap { display:flex; gap:14px; align-items:flex-start; }',
      '.sf-bl-axis { display:flex; flex-direction:column; gap:3px; width:178px; flex-shrink:0;',
      '  background:var(--sf-surface); border:1px solid var(--sf-border); border-radius:var(--sf-r); padding:7px; }',
      '.sf-bl-axis-node { display:flex; align-items:center; gap:8px; background:transparent; border:1px solid transparent;',
      '  cursor:pointer; padding:6px 8px; font-family:inherit; text-align:left; border-radius:7px; color:var(--sf-text-2); }',
      '.sf-bl-axis-node:hover { background:var(--sf-surface-hover); color:var(--sf-text); }',
      '.sf-bl-axis-node.active { background:var(--sf-accent-soft); border-color:var(--sf-accent-line); color:var(--sf-text); }',
      '.sf-bl-dot { width:9px; height:9px; border-radius:50%; border:2px solid var(--sf-border-strong); flex-shrink:0; }',
      '.sf-bl-axis-node.current .sf-bl-dot { border-color:var(--sf-ok); background:var(--sf-ok); }',
      '.sf-bl-axis-node.active .sf-bl-dot { border-color:var(--sf-accent); }',
      '.sf-bl-ver { font-family:ui-monospace,monospace; font-weight:750; font-size:12.5px; }',
      '.sf-bl-axis-node.active .sf-bl-ver { color:var(--sf-accent); }',
      '.sf-bl-axis-node.current .sf-bl-ver { color:var(--sf-ok); }',
      '.sf-bl-date { font-size:10.5px; color:var(--sf-muted); margin-left:auto; }',
      '.sf-bl-content { flex:1; min-width:0; background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:13px 15px; box-shadow:var(--sf-shadow); }',
      '.sf-bl-head { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px; }',
      '.sf-bl-id { font-size:16px; font-weight:800; font-family:ui-monospace,monospace; color:var(--sf-text); }',
      '.sf-sha { font-family:ui-monospace,monospace; font-size:11px; color:var(--sf-muted); }',
      '.sf-stage-note { font-size:12px; color:var(--sf-text-2); margin:0 0 6px; }',
      '.sf-stage-entries .sf-entry { border-bottom:1px solid var(--sf-divider); padding:4px 0; }',
      '.sf-stage-entries .sf-entry:last-child { border-bottom:none; }',
      '.sf-ev-ok { color:var(--sf-ok); }',
      '.sf-ev-warn { color:var(--sf-warn); }',
      '.sf-ev-info { color:var(--sf-accent); }',
      // ===== 需求提出者工作区（Linear Porcelain · 无月牙边强调卡 · 防误触四动作） =====
      '.sf-ws { display:flex; flex-direction:column; gap:11px; }',
      '.sf-ws-bar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;',
      '  padding:9px 12px; background:var(--sf-surface); border:1px solid var(--sf-border); border-radius:var(--sf-r); }',
      '.sf-ws-bar-group { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }',
      '.sf-ws-bar select { border-radius:var(--sf-rb); padding:4.5px 8px; border:1px solid var(--sf-border-strong);',
      '  background:var(--sf-surface); color:var(--sf-text); font-size:12px; font-weight:600; max-width:220px; outline:none; }',
      '.sf-ws-bar select:focus, .sf-ws-bar input:focus { border-color:var(--sf-accent); }',
      '.sf-ws-bar input { border-radius:var(--sf-rb); padding:4.5px 9px; border:1px solid var(--sf-border-strong);',
      '  background:var(--sf-surface); color:var(--sf-text); font-size:12px; min-width:190px; outline:none; }',
      '.sf-ws-chips { display:flex; gap:7px; flex-wrap:wrap; align-items:center; padding:0 2px; }',
      '.sf-ws-card { background:var(--sf-surface); border:1px solid var(--sf-border);',
      '  border-radius:var(--sf-r); padding:12px 15px; box-shadow:var(--sf-shadow); }',
      // 无月牙边强调卡①：待决策卡（1px 语义框 + 齐平柔和标头带）
      '.sf-ws-card-decide { padding:0; overflow:hidden; border-color:color-mix(in srgb, var(--sf-warn) 34%, var(--sf-border)); }',
      '.sf-card-cap { padding:9px 15px; background:color-mix(in srgb, var(--sf-warn-soft) 68%, var(--sf-surface));',
      '  border-bottom:1px solid color-mix(in srgb, var(--sf-warn) 18%, var(--sf-border));',
      '  display:flex; align-items:center; justify-content:space-between; gap:8px; }',
      '.sf-card-cap-title { display:flex; align-items:center; gap:7px; font-size:13px; font-weight:700; color:var(--sf-text); }',
      '.sf-card-cap-body { padding:4px 15px 6px; }',
      '.sf-dec-row { padding:9px 0; border-bottom:1px solid var(--sf-divider); display:flex; flex-direction:column; gap:7px; }',
      '.sf-dec-row:last-child { border-bottom:0; }',
      '.sf-dec-top { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; }',
      '.sf-dec-text { flex:1; min-width:200px; font-size:12.5px; color:var(--sf-text); line-height:1.5; }',
      '.sf-dec-stage { font-family:ui-monospace,monospace; font-weight:700; color:var(--sf-warn); margin-right:6px; }',
      '.sf-dec-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }',
      '.sf-dec-sep { width:1px; height:14px; background:var(--sf-border-strong); margin:0 2px; }',
      '.sf-dec-rej { padding-top:7px; border-top:1px dashed var(--sf-border-strong); display:flex; align-items:center; gap:6px; flex-wrap:wrap; }',
      '.sf-reject-reason { flex:1; min-width:190px; border-radius:var(--sf-rb); padding:5px 9px; font-size:12px;',
      '  border:1px solid var(--sf-border-strong); background:var(--sf-surface); color:var(--sf-text); outline:none; }',
      '.sf-reject-reason:focus { border-color:var(--sf-danger); }',
      // 无月牙边强调卡②：当前置顶步骤卡（1px 靛蓝细框 + 抬升投影 + 标题左侧 .sf-vbar）
      '.sf-ws-card-active { border-color:var(--sf-accent-line); box-shadow:var(--sf-shadow-elev); }',
      '.sf-ws-card h4 { margin:0 0 6px; font-size:13.5px; font-weight:700; display:flex; align-items:center; gap:7px; color:var(--sf-text); flex-wrap:wrap; }',
      '.sf-ws-card .sf-ws-note { font-size:12px; color:var(--sf-text-2); margin:4px 0; }',
      '.sf-ws-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; }',
      '.sf-ws-state { font-size:11px; font-weight:600; padding:1.5px 8px; border-radius:999px; background:var(--sf-bg-subtle); color:var(--sf-muted); }',
      '.sf-ws-state[data-s="ok"] { background:var(--sf-ok-soft); color:var(--sf-ok); }',
      '.sf-ws-state[data-s="gone"] { opacity:.65; }',
      '.sf-ws-state[data-s="pending"] { background:var(--sf-accent-soft); color:var(--sf-accent); }',
      '.sf-ws-state[data-s="none"] { background:var(--sf-bg-subtle); color:var(--sf-muted); }',
      '.sf-ws-hidden-bar { font-size:11.5px; color:var(--sf-muted); padding:6px 10px; border-radius:7px;',
      '  background:var(--sf-bg-subtle); border:1px dashed var(--sf-border-strong); }',
      '.sf-ws-matrix { display:flex; flex-direction:column; margin-top:6px; border-top:1px solid var(--sf-divider); }',
      '.sf-ws-matrix-row { display:flex; gap:10px; align-items:baseline; font-size:12px; flex-wrap:wrap; padding:5px 0;',
      '  border-bottom:1px solid var(--sf-divider); color:var(--sf-text-2); }',
      '.sf-ws-matrix-row:last-child { border-bottom:0; }',
      '.sf-ws-matrix-row b { min-width:76px; color:var(--sf-text); }',
      // 缩放查看弹窗（100% 不透明实色表面 + 拖动条 accent-color）
      '.sf-ws-modal-mask { position:fixed; inset:0; background:rgba(12,15,24,.5); backdrop-filter:blur(4px);',
      '  display:flex; align-items:center; justify-content:center; z-index:1000; padding:18px; }',
      '.sf-ws-modal { background:var(--sf-surface); color:var(--sf-text); border-radius:12px; padding:14px 18px;',
      '  width:min(860px, 92vw); max-height:86vh; display:flex; flex-direction:column; gap:10px;',
      '  border:1px solid var(--sf-border-strong); box-shadow:0 24px 60px rgba(0,0,0,.3); }',
      '.sf-ws-modal-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap;',
      '  padding-bottom:10px; border-bottom:1px solid var(--sf-border); }',
      '.sf-ws-modal-head .sf-ws-modal-title { font-weight:700; font-size:14px; margin-right:auto; }',
      '.sf-ws-modal-head input[type="range"] { width:120px; accent-color:var(--sf-accent); cursor:pointer; }',
      '.sf-ws-modal-pct { font-family:ui-monospace,monospace; font-size:11.5px; min-width:38px; color:var(--sf-text-2); }',
      '.sf-ws-modal-body { overflow:auto; flex:1; }',
      '.sf-ws-modal-body pre { white-space:pre-wrap; word-break:break-word; margin:0; font-family:inherit; line-height:1.65;',
      '  border:1px solid var(--sf-border); background:var(--sf-bg); border-radius:8px; padding:12px 14px; color:var(--sf-text); }',
      '.sf-ws-filetabs { display:flex; gap:6px; flex-wrap:wrap; }',
      '.sf-ws-check { display:flex; gap:6px; align-items:center; font-size:12px; }',
      '.sf-ws-navmsg { font-size:12px; border-radius:7px; padding:6px 10px; font-weight:550; }',
      '.sf-ws-navmsg[data-ok="1"] { color:var(--sf-ok); background:var(--sf-ok-soft); border:1px solid color-mix(in srgb, var(--sf-ok) 28%, transparent); }',
      '.sf-ws-navmsg[data-ok="0"] { color:var(--sf-danger); background:var(--sf-danger-soft); border:1px solid color-mix(in srgb, var(--sf-danger) 30%, transparent); }',
      '.sf-ws-delete:hover:not(:disabled) { border-color:color-mix(in srgb, var(--sf-danger) 45%, transparent); color:var(--sf-danger); background:var(--sf-danger-soft); }',
      '.sf-ws-head-actions { display:flex; gap:6px; margin-left:auto; }',
      '@media (max-width: 720px) {',
      '  .sf-bl-wrap { flex-direction:column; }',
      '  .sf-bl-axis { width:100%; flex-direction:row; overflow-x:auto; }',
      '  .sf-bl-axis-node { flex-shrink:0; }',
      '  .sf-art-detail { flex-direction:column; }',
      '  .sf-art-rail { width:100%; flex-direction:row; border-right:0; border-bottom:1px solid var(--sf-divider); padding:0 0 6px; }',
      '  .sf-art-tile { width:130px; flex-shrink:0; }',
      '}',
    ].join('\n');

    // 自动探测 DSH 宿主浅/深色主题（读宿主背景亮度 + data-theme/class + prefers-color-scheme）
    function detectHostTheme(el) {
      try {
        const html = document.documentElement;
        const body = document.body;
        const attr = (html && (html.getAttribute('data-theme') || html.getAttribute('data-color-scheme')))
          || (body && (body.getAttribute('data-theme') || body.getAttribute('data-color-scheme'))) || '';
        if (/dark/i.test(attr)) return 'dark';
        if (/light/i.test(attr)) return 'light';
        if ((html && html.classList && html.classList.contains('dark'))
          || (body && body.classList && body.classList.contains('dark'))) return 'dark';
        const probe = (el && el.parentElement) || body || html;
        if (probe && typeof window !== 'undefined' && window.getComputedStyle) {
          const bg = window.getComputedStyle(probe).backgroundColor || '';
          const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(bg);
          if (m && (m[4] === undefined || Number(m[4]) > 0.1)) {
            const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
            return lum < 128 ? 'dark' : 'light';
          }
        }
        if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
          return 'dark';
        }
      } catch (err) { /* 默认浅色瓷白 */ }
      return 'light';
    }

    function useHostTheme(rootRef) {
      const [theme, setTheme] = React.useState(() => detectHostTheme(null));
      React.useEffect(() => {
        const update = () => setTheme(detectHostTheme(rootRef.current));
        update();
        let mo = null;
        if (typeof MutationObserver !== 'undefined' && document.documentElement) {
          mo = new MutationObserver(update);
          mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'style'] });
          if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'style'] });
        }
        const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
        if (mq && mq.addEventListener) mq.addEventListener('change', update);
        return () => {
          if (mo) mo.disconnect();
          if (mq && mq.removeEventListener) mq.removeEventListener('change', update);
        };
      }, [rootRef]);
      return theme;
    }

    function SfIcon() {
      return h('svg', { viewBox: '0 0 64 64', width: 18, height: 18, 'aria-hidden': true },
        h('path', { d: 'M12 40 L22 40 L22 30 L32 30 L32 38 L42 38 L42 24 L52 24', fill: 'none', stroke: 'currentColor', strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function Chip(props) {
      const ok = props.ok;
      return h('span', { className: 'sf-chip', 'data-ok': ok === undefined || ok === null ? undefined : (ok ? '1' : '0') }, props.children);
    }

    function Section(props) {
      return h('div', { className: 'sf-sec' }, h('h4', null, props.title), props.children);
    }

    function FeedbackBox(props) {
      const [text, setText] = React.useState('');
      const [sent, setSent] = React.useState(null);
      const t = props.t;
      return h(React.Fragment, null,
        h('textarea', {
          className: 'sf-input', value: text, placeholder: t('feedbackPlaceholder'),
          onChange: ev => { setText(ev.target.value); setSent(null); },
        }),
        h('div', { className: 'sf-row' },
          h('button', {
            className: 'sf-btn', disabled: props.busy || !text.trim(),
            onClick: async () => {
              const result = await props.onAction('feedback', { text: text.trim() });
              if (result && result.ok) { setSent(t('ok')); setText(''); }
            },
          }, t('submitFeedback')),
          sent ? h('span', { className: 'sf-dim' }, sent) : null));
    }

    // ================= 需求提出者工作区（CR-004/REQ-026~036；预览 v0.2 布局；数据 = /sf/workspace 只读派生） =================

    const WS_MODULE_NUM = { requirement: '①', design: '②', code: '③', test: '④', acceptance: '⑤', change: '⑥' };
    // 查看动作 → 阶段（/sf/artifact 内容源）。代码生成结果不走产物弹窗——点击跳转代码目录（用户指令 2026-12-26）。
    const WS_VIEW_STAGE = { 'req-view': 'S01', 'design-view': 'S02', 'test-cases-view': 'S04', 'test-results': 'S04' };
    // 模块 → 工程视图式展开卡阶段（用户指令 2026-12-26 功能1：查看按钮=卡片转类工程视图设计）。
    const WS_MODULE_STAGE = { requirement: 'S01', design: 'S02', test: 'S04' };
    // 阶段按钮 → dispatch-stage 阶段 ID（dogfooding 修复 2；用户打包 spec 2026-12-27：
    // S01 对话原文 JSON / S02·CR 归纳 MD / S03·S04 不读对话只引用产物）。其余动作仍跳转对话（navigate-only）。
    const WS_ACTION_STAGE = {
      'req-generate': 'S01', 'design-generate': 'S02', 'code-generate': 'S03',
      'test-cases-generate': 'S04', 'change-new': 'CR',
    };
    // 按阶段 agentPreset（设计 §3.7；cordis_inspect 2026-12-27 核证：sf-requester=本插件注册的需求提出者
    // preset（只读 fs）；standard=DSH 内置编码 preset（dsh-web-app presets/standard.patch.yml）。
    // S01/S02/CR 为需求域对话→sf-requester；S03/S04/S05 需要写工具→standard（sf-requester 只读会挡死编码）。
    const WS_STAGE_PRESET = { S01: 'sf-requester', S02: 'sf-requester', CR: 'sf-requester', S03: 'standard', S04: 'standard', S05: 'standard' };
    // 项目/需求者会话导航绑定的 preset（B-2：设计 §3.7「新对话可绑定 SF 需求提出者 agentPreset」）。
    const WS_PROJECT_PRESET = 'sf-requester';
    const WHITELIST_LABELS = {
      'initial-chat': '初始聊天', requirement: '需求', design: '设计', code: '代码',
      preview: '体验版', feedback: '反馈', cr: 'CR', baseline: '基线', history: '历史',
    };
    // 导出类型映射（文件名 → export-markdown recordType；验收场景不在导出枚举内 → null）。
    function exportTypeOf(name) {
      if (/^需求卡/.test(name)) return 'requirement';
      if (/^设计说明/.test(name)) return 'design';
      if (/^测试记录/.test(name)) return 'test-record';
      if (/^验收/.test(name) && !/^验收场景/.test(name)) return 'acceptance';
      return null;
    }
    function exportIdOf(name) {
      const match = /-(WI-\d+)-v/.exec(name);
      return match ? match[1] : '';
    }
    // 当前工作项选择（用户指令 2026-12-29，与 core/current-workitem.ts 同规则）：声明清单（sf.json.workItems）优先，
    // 回退非 abandoned 中 updatedAt 最新——目录序尾部 abandoned 不再决定当前（视图与阶段对应）。
    function pickCurrentWorkItem(items, declared) {
      if (!items || items.length === 0) return null;
      const declaredList = (declared || []).filter(id => items.some(item => item.workItemId === id));
      if (declaredList.length > 0) {
        const hit = items.find(item => item.workItemId === declaredList[declaredList.length - 1]);
        if (hit) return hit;
      }
      const active = items.filter(item => item.state !== 'abandoned');
      const pool = active.length > 0 ? active : items;
      return [...pool].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0] ?? null;
    }

    // 缺陷②修复（2026-12-29）：未初始化面板 GUI 初始化入口——新机器/未初始化工作区开箱即用：
    // 项目名（默认目录名）+「在当前工作区初始化」（用记住的 ws 路径）或「选择目录初始化…」（宿主目录选择器）；
    // 初始化成功后 DSH 原生跳转工作区并开启新对话（同 create-project 链路），右侧面板自动重开。
    function InitCard(props) {
      const t = props.t;
      const [name, setName] = React.useState('');
      const [msg, setMsg] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const onInit = async (usePicker) => {
        setBusy(true);
        try {
          let target = readWsPath();
          if (usePicker || !target) {
            if (!dshCtx || !dshCtx.uiWorkspace || typeof dshCtx.uiWorkspace.pickDirectory !== 'function') {
              setMsg({ ok: false, text: t('wsNavFail') + '宿主目录选择服务不可用' });
              return;
            }
            target = await dshCtx.uiWorkspace.pickDirectory();
            if (!target) { setMsg(null); return; }
          }
          const result = await postAction('init-project', { rootPath: target, name: name.trim() || undefined });
          if (result && result.ok) {
            writeWsPath(target);
            setMsg({ ok: true, text: t('wsInitDone') + target });
            try {
              const view = await dshCtx.workspaces.create({ path: target });
              const wsId = view && view.workspaceId;
              if (wsId) {
                await dshCtx.uiWorkspace.openWorkspace(wsId, undefined, { agentPreset: WS_PROJECT_PRESET });
                const sr = dshCtx && dshCtx.sidebarRight;
                if (sr && typeof sr.openTab === 'function') sr.openTab(PANEL_ID);
              }
            } catch (navErr) {
              console.warn('sf: post-init navigation failed:', navErr);
            }
          } else {
            setMsg({ ok: false, text: String((result && result.message) || 'init failed') });
          }
        } catch (err) {
          setMsg({ ok: false, text: String(err && err.message ? err.message : err) });
        } finally {
          setBusy(false);
        }
      };
      return h('div', { className: 'sf-sec' },
        h('div', { className: 'sf-dim' }, t('notInitialized')),
        h('div', { className: 'sf-row' },
          h('input', {
            className: 'sf-input', style: { minHeight: 0 }, value: name,
            placeholder: t('wsInitNamePlaceholder'), onChange: ev => setName(ev.target.value),
          })),
        h('div', { className: 'sf-row' },
          h('button', { className: 'sf-btn', disabled: busy, onClick: () => onInit(false) }, t('wsInitHere')),
          h('button', { className: 'sf-btn', disabled: busy, onClick: () => onInit(true) }, t('wsInitPick'))),
        msg ? h('div', { className: msg.ok ? 'sf-dim' : 'sf-err' }, msg.text) : null);
    }

    /** 查看视图（REQ-029/030「可全部缩放」）：产物内容 50%~200% 缩放 + 按需导出（REQ-019）。 */
    function ZoomModal(props) {
      const t = props.t;
      const [files, setFiles] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [zoom, setZoom] = React.useState(100);
      const [selected, setSelected] = React.useState(0);
      React.useEffect(() => {
        let stopped = false;
        fetchArtifact(props.stage, props.projectId)
          .then(data => { if (!stopped) { setFiles(data.files || []); setError(null); } })
          .catch(err => { if (!stopped) setError(String(err && err.message ? err.message : err)); });
        return () => { stopped = true; };
      }, [props.stage, props.projectId]);
      const file = files && files.length > 0 ? files[Math.min(selected, files.length - 1)] : null;
      const type = file ? exportTypeOf(file.name) : null;
      return h('div', { className: 'sf-ws-modal-mask', onClick: props.onClose },
        h('div', { className: 'sf-ws-modal', onClick: ev => ev.stopPropagation() },
          h('div', { className: 'sf-ws-modal-head' },
            h('span', { className: 'sf-ws-modal-title' }, t('wsZoomTitle'), ' · ', props.stage),
            h('span', { className: 'sf-dim', style: { fontSize: 12 } }, t('wsZoom')),
            h('input', { type: 'range', min: 50, max: 200, step: 10, value: zoom, onChange: ev => setZoom(Number(ev.target.value)) }),
            h('span', { className: 'sf-ws-modal-pct' }, zoom, '%'),
            h('button', { className: 'sf-btn sf-btn-sm', onClick: () => setZoom(100) }, t('wsZoomReset')),
            file && type && exportIdOf(file.name) ? h('button', {
              className: 'sf-btn sf-btn-sm sf-btn-pri', disabled: props.busy,
              onClick: () => props.onAction('export-markdown', {
                recordType: type, id: exportIdOf(file.name), version: file.version, exporter: 'requester-workspace',
              }),
            }, t('exportMd')) : null,
            h('button', { className: 'sf-btn sf-btn-sm sf-btn-ghost', onClick: props.onClose }, t('wsZoomClose'))),
          files && files.length > 1 ? h('div', { className: 'sf-ws-filetabs' },
            files.map((f, i) => h('button', {
              key: f.name, className: 'sf-btn' + (i === selected ? ' active' : ''), onClick: () => setSelected(i),
            }, f.name))) : null,
          h('div', { className: 'sf-ws-modal-body' },
            error ? h('div', { className: 'sf-err' }, error) :
              !files ? h('div', { className: 'sf-dim' }, t('wsZoomLoading')) :
                !file ? h('div', { className: 'sf-dim' }, t('wsZoomEmpty')) :
                  h('pre', { style: { fontSize: (13 * zoom / 100) + 'px' } }, file.markdown || t('wsZoomEmpty')))));
    }

    /** 需求提出者工作区主视图（设计 §3.7；预览 v0.2——演示控制项不随产品发布）。 */
    function WorkspaceView(props) {
      const ws = props.workspace;
      const t = props.t;
      const onAction = props.onAction;
      const projectId = props.projectId || '';
      const [zoomStage, setZoomStage] = React.useState(null);
      const [newName, setNewName] = React.useState('');
      const [navMsg, setNavMsg] = React.useState(null);
      const [confirmDelete, setConfirmDelete] = React.useState(false);
      // 工程视图式展开卡（用户指令 2026-12-26 功能1）：查看按钮→卡片转换；收起→简洁版。
      const [expandedId, setExpandedId] = React.useState(null);
      const [overview, setOverview] = React.useState(null);
      const [overviewError, setOverviewError] = React.useState(null);
      const [expOpenCode, setExpOpenCode] = React.useState(null);
      // CR-007 待决策卡四动作：否决面板状态（打开节点 key + 理由草稿；空理由阻止并提示）。
      const [rejectKey, setRejectKey] = React.useState(null);
      const [rejectReason, setRejectReason] = React.useState('');
      const [matrixOpen, setMatrixOpen] = React.useState(false);
      if (!ws) return h('div', { className: 'sf-dim' }, t('wsZoomLoading'));
      const modulesById = {};
      for (const m of ws.modules || []) modulesById[m.id] = m;
      const hidden = (ws.modules || []).filter(m => !m.visible);
      // gone（有效期已过）不展示状态提示——按钮已消失即足（用户指令 2026-12-26：「入口已消失」无需提示）。
      const stateLabels = { ok: t('wsStateOk'), none: t('wsStateNone'), pending: t('wsStatePending') };
      const items = (props.state && props.state.workItems) || [];
      const currentWi = pickCurrentWorkItem(items, props.state && props.state.project && props.state.project.workItems);

      // DSH 原生工作区链路（设计 §3.7；2026-12-26 cordis_inspect 核实 + 缺陷修复：失败如实提示不静默）。
      const ensureProjectWorkspace = async (rootPath) => {
        if (!dshCtx || !dshCtx.workspaces || typeof dshCtx.workspaces.create !== 'function') {
          throw new Error('宿主工作区服务不可用（workspaces）——请更新插件后重载窗口');
        }
        if (!dshCtx.uiWorkspace) throw new Error('宿主工作区导航服务不可用（uiWorkspace）——请重载窗口');
        const view = await dshCtx.workspaces.create({ path: rootPath });
        const wsId = view && view.workspaceId;
        if (!wsId) throw new Error('工作区登记未返回 workspaceId');
        return wsId;
      };
      // 导航竞态容错（用户报告 2026-12-26 缺陷）：openWorkspace/connectBlank 经一元 RPC 创建会话，
      // 随后 replaceMain→retain 依赖客户端会话列表流——两流到达先后无保证（DSH ui-workspace README
      // 「已知限制」在案）。此处抛错会使整次导航判失败：会话已创建却不被打开、面板亦不重开
      // （用户观察到的「新建工作区但无新会话/面板不打开」）。等流 settle 后重试一次：connectBlank
      // 的 blank 查找会命中首试已创建的空白会话（createInWorkspace 复用，不重复创建）。
      const reportNav = async (navigate, okText, detail) => {
        const attempt = async () => {
          await navigate();
          setNavMsg({ text: okText, ok: true });
        };
        try {
          await attempt();
          return true;
        } catch (err) {
          console.warn('sf: workspace navigation failed, retrying once after settle:', err);
          await new Promise(resolve => window.setTimeout(resolve, 500));
          try {
            await attempt();
            return true;
          } catch (err2) {
            console.warn('sf: workspace navigation failed:', err2);
            const context = detail ? `（${detail}）` : '';
            setNavMsg({ text: t('wsNavFail') + context + String(err2 && err2.message ? err2.message : err2), ok: false });
            return false;
          }
        }
      };

      // 右侧边栏链路（用户澄清 2026-12-26：需求提出者视图应在右侧边栏加载显示，不是左侧边栏）：
      // openWorkspace 的 replaceMain 收尾 selectPanel(null)（回会话视图）——正是「进入新会话」的预期；
      // 导航成功后 ctx.sidebarRight.openTab(kind) 打开 SF 右侧 tab 并自动展开列（右面板 session 作用域，
      // 以屏上会话为目标——新建流程的新会话）。无屏上会话时 openTab 抛错（README：no surface without
      // a session），此处如实告警不静默。失败路径不切任何 seat：navMsg 留在用户当前面板内可见。
      const openRightTab = () => {
        const sr = dshCtx && dshCtx.sidebarRight;
        if (!sr || typeof sr.openTab !== 'function') {
          console.warn('sf: sidebarRight service unavailable — cannot open right sidebar tab after navigation');
          return;
        }
        try {
          sr.openTab(PANEL_ID);
        } catch (err) {
          console.warn('sf: sidebarRight.openTab failed:', err);
        }
      };

      // 展开卡数据（/sf/overview 工程视图聚合；按需加载一次，项目感知）。
      const ensureOverview = () => {
        if (overview || overviewError) return;
        fetchOverview(projectId)
          .then(data => { setOverview(data); setOverviewError(null); })
          .catch(err => setOverviewError(String(err && err.message ? err.message : err)));
      };

      // 新建项目（REQ-026/SC-017）：服务端建目录骨架+登记 → DSH 生成新工作区并开启新对话（用户指令 2026-12-26）。
      // 同名关联（用户缺陷修复 2）：名称命中既有项目 → 服务端不重复创建（created=false），此处跳转关联至该项目。
      // 激活项目（下拉/工程视图共用）→ 跳转 → 打开 SF 面板需求提出者视图（缺陷修复 2）。
      const onNewProject = async () => {
        const name = newName.trim();
        if (!name) return;
        const result = await onAction('create-project', { name: name });
        if (result && result.ok && result.project) {
          setNewName('');
          const created = result.created !== false;
          if (props.onActivateProject) props.onActivateProject(result.project.projectId);
          const rootPath = result.project.rootPath;
          writeWsPath(rootPath);
          const ok = await reportNav(async () => {
            const wsId = await ensureProjectWorkspace(rootPath);
            // 新工作区无既有会话 → openWorkspace 经 connectBlank 创建新会话并导航（生成工作区+新对话一步到位）。
            // B-2（设计 §3.7）：项目初始对话绑定 SF 需求提出者 preset（options 仅作用于连接创建/复用的会话）。
            await dshCtx.uiWorkspace.openWorkspace(wsId, undefined, { agentPreset: WS_PROJECT_PRESET });
          }, created ? t('wsNavCreated') : t('wsNavAssociated'), `项目 ${name} → ${rootPath}`);
          if (ok) openRightTab();
        } else {
          setNavMsg({ text: String((result && result.message) || 'create failed'), ok: false });
        }
      };

      // 项目选择（REQ-026）：服务端更新 lastOpenedAt+审计 → 跳转至项目对应工作区（用户指令 2026-12-26）。
      // 激活项目（缺陷修复 3/4：下拉显示当前项目+双视图数据跟随）→ 跳转 → 打开需求提出者视图。
      const onSelectProject = async (selectedId) => {
        if (!selectedId) return;
        const result = await onAction('select-project', { projectId: selectedId });
        if (result && result.ok && result.project) {
          if (props.onActivateProject) props.onActivateProject(selectedId);
          setConfirmDelete(false);
          const rootPath = result.project.rootPath;
          writeWsPath(rootPath);
          const ok = await reportNav(async () => {
            const wsId = await ensureProjectWorkspace(rootPath);
            // B-2（设计 §3.7）：项目工作区会话绑定 SF 需求提出者 preset（新建/复用的空白会话；既有会话不受影响）。
            await dshCtx.uiWorkspace.openWorkspace(wsId, undefined, { agentPreset: WS_PROJECT_PRESET });
          }, t('wsNavJumped'), `项目 ${result.project.name} → ${rootPath}`);
          if (ok) openRightTab();
        } else {
          setNavMsg({ text: String((result && result.message) || 'select failed'), ok: false });
        }
      };

      // ⑥ 变更（用户指令 2026-12-26）：跳转项目对应工作区并开启新对话——变更在对话中经 CR 流程发起；
      // 不是排序入口（变更域自动识别排序，无需人工设置）。跳转后打开需求提出者视图（缺陷修复 2）。
      // 对话执行操作（用户指令 2026-12-26 缺陷修复 3）：生成/修改/测试/验收等写操作经对话完成（REQ-016
      // 单写者调度）→ 点击即跳转项目工作区并开启新对话，与 change-new 同链路。
      const jumpToWorkspaceDialogue = async (okText) => {
        const project = ws.project;
        if (!project || !project.rootPath) { setNavMsg({ text: t('wsNoCurrentProject'), ok: false }); return; }
        const rootPath = project.rootPath;
        writeWsPath(rootPath);
        const ok = await reportNav(async () => {
          const wsId = await ensureProjectWorkspace(rootPath);
          const sessionId = await dshCtx.uiWorkspace.connectWorkspace(wsId);
          dshCtx.uiWorkspace.openSession(sessionId);
        }, okText, `项目 → ${rootPath}`);
        if (ok) openRightTab();
      };
      // 阶段按钮派发（dogfooding 修复 2；用户打包 spec 2026-12-27）：此前生成/变更按钮 navigate-only
      // （只跳转会话不派发阶段任务）。现在点击即：① POST /sf/action dispatch-stage——Host 读当前会话
      // 对话按按钮打包落盘 dialogue/（S01 原文 JSON；S02/CR 归纳 MD；S03/S04/S05 只引用产物）并产出播种
      // prompt；② uiWorkspace.startSession(wsId,{prompt,agentPreset}) 开启以该 prompt 播种的新会话
      // （prompt 写入输入框草稿，用户确认后发送——cordis_inspect 核证 StartSessionOptions）。
      // 按阶段 preset：S01/S02/CR→sf-requester（需求域，只读 fs 足够）；S03/S04→standard（编码/测试需写工具）。
      const dispatchStage = async (stageId, okText) => {
        const project = ws.project;
        if (!project || !project.rootPath) { setNavMsg({ text: t('wsNoCurrentProject'), ok: false }); return; }
        const rootPath = project.rootPath;
        let dispatch = null;
        try {
          dispatch = await postAction('dispatch-stage', {
            stageId: stageId,
            workItemId: currentWi ? currentWi.workItemId : undefined,
            projectId: projectId || undefined,
            ws: readWsPath() || undefined,
          });
        } catch (err) {
          setNavMsg({ text: t('wsDispatchFail') + String(err && err.message ? err.message : err), ok: false });
          return;
        }
        if (!dispatch || dispatch.ok !== true || !dispatch.prompt) {
          setNavMsg({ text: t('wsDispatchFail') + String((dispatch && dispatch.message) || 'no prompt'), ok: false });
          return;
        }
        const preset = WS_STAGE_PRESET[stageId];
        const ok = await reportNav(async () => {
          const wsId = await ensureProjectWorkspace(rootPath);
          dshCtx.uiWorkspace.startSession(
            wsId,
            preset ? { prompt: dispatch.prompt, agentPreset: preset } : { prompt: dispatch.prompt },
          );
        }, okText, `dispatch-stage ${stageId}`);
        if (ok) openRightTab();
      };
      // CR-007/REQ-039「其他建议」跳转：Host seed-suggestion 生成预制提示词（卡片上下文+框架模板）+留审计 →
      // DSH 原生 uiWorkspace.startSession(wsId,{prompt,agentPreset}) 开启工作区对话（preset sf-requester，设计 §3.9）；
      // 跳转后用户建议在对话中经澄清/决定流程记录（sf_dialogue），不静默写入产物；采纳与否由用户本人裁决（§2.4）。
      const onSuggestionJump = async (node) => {
        const project = ws.project;
        if (!project || !project.rootPath) { setNavMsg({ text: t('wsNoCurrentProject'), ok: false }); return; }
        const rootPath = project.rootPath;
        let seeded = null;
        try {
          seeded = await postAction('seed-suggestion', {
            stageId: node.stageId, node: node.node, description: node.description,
            workItemId: currentWi ? currentWi.workItemId : undefined,
            ws: readWsPath() || undefined,
            projectId: projectId || undefined,
          });
        } catch (err) {
          setNavMsg({ text: t('wsSuggestFail') + String(err && err.message ? err.message : err), ok: false });
          return;
        }
        if (!seeded || seeded.ok !== true || !seeded.prompt) {
          setNavMsg({ text: t('wsSuggestFail') + String((seeded && seeded.message) || 'no prompt'), ok: false });
          return;
        }
        const ok = await reportNav(async () => {
          const wsId = await ensureProjectWorkspace(rootPath);
          dshCtx.uiWorkspace.startSession(wsId, { prompt: seeded.prompt, agentPreset: WS_PROJECT_PRESET });
        }, t('wsSuggestJumped'), `seed-suggestion ${node.stageId}:${node.node}`);
        if (ok) openRightTab();
      };
      // CR-007 否决提交：理由必填（客户端门禁——空理由阻止并提示；服务端 reject-decision 二次门禁）。
      const onSubmitReject = async (node) => {
        const reason = rejectReason.trim();
        if (!reason) { setNavMsg({ text: t('wsRejectReasonRequired'), ok: false }); return; }
        const result = await onAction('reject-decision', {
          workItemId: currentWi.workItemId, stageId: node.stageId, user: '需求方（面板）', reason: reason,
        });
        if (result && result.ok) {
          setRejectKey(null); setRejectReason('');
          setNavMsg({ text: t('wsRejectDone'), ok: true });
        } else {
          setNavMsg({ text: String((result && result.message) || 'reject failed'), ok: false });
        }
      };
      const onChangeNew = () => dispatchStage('CR', t('wsStageSeed'));
      const onDialogueAction = () => jumpToWorkspaceDialogue(t('wsNavDialogue'));

      // 删除项目（用户指令 2026-12-26 缺陷修复 1/2）：仅注销登记（磁盘文件保留，REQ-017 红线）。
      // 删除后清空激活项目——reloadWorkspace 旧闭包会对已删项目 404；activeProjectId 变更触发
      // 轮询 effect 重取工作区，下拉即时反映登记表（已删项目立即消失，选项不再残留）。
      // 注：不在此处显式调 reloadWorkspace——此刻闭包里 activeProjectId 仍是已删项目（会 404）；
      // onActivateProject('') 触发 effect 用新闭包重取主工作区，列表即时更新（可连续删到 0）。
      const onDeleteProject = async () => {
        if (!projectId) return;
        const result = await onAction('delete-project', { projectId: projectId });
        setConfirmDelete(false);
        if (result && result.ok) {
          if (props.onActivateProject) props.onActivateProject('');
          setNavMsg({ text: t('wsDeleteDone'), ok: true });
        } else {
          setNavMsg({ text: String((result && result.message) || 'delete failed'), ok: false });
        }
      };

      // ③ 代码生成结果：点击直接跳转代码目录（用户指令 2026-12-26；Host open-code-dir → 系统文件管理器）。
      const onOpenCodeDir = async () => {
        const result = await onAction('open-code-dir', {});
        if (result && result.ok && result.codeDir) setNavMsg({ text: t('wsCodeDirLabel') + result.codeDir, ok: true });
        else setNavMsg({ text: t('wsCodeDirFail') + String((result && result.message) || 'failed'), ok: false });
      };

      return h('div', { className: 'sf-ws' },
        // 项目选择栏（REQ-026；用户指令 2026-12-26 缺陷修复 2/3）：仅列登记表项目——无「当前项目」占位项；
        // 无项目时空列表不显示任何项目；存在项目时选择某项目直接跳转至其工作区（并打开需求提出者视图）。
        // 删除仅对登记表中存在的项目可用（缺陷修复 2：删除后选项立即消失）。
        (() => {
          const projects = ws.projects || [];
          const activeInList = projects.some(p => p.projectId === projectId);
          return h('div', { className: 'sf-ws-bar' },
            h('div', { className: 'sf-ws-bar-group' },
              h('b', { style: { fontSize: 12 } }, t('wsProjectsLabel')),
              h('select', {
                value: activeInList ? projectId : '',
                disabled: projects.length === 0,
                onChange: ev => onSelectProject(ev.target.value),
              },
                projects.map(p => h('option', { key: p.projectId, value: p.projectId }, p.name || p.projectId))),
              h('button', {
                className: 'sf-btn sf-btn-sm sf-btn-danger-sub sf-ws-delete', disabled: props.busy || !projectId || !activeInList,
                onClick: () => setConfirmDelete(true),
              }, t('wsDeleteProject')),
              confirmDelete && projectId && activeInList
                ? h(React.Fragment, null,
                  h('span', { className: 'sf-dim', style: { fontSize: 11 } }, t('wsDeleteConfirm')),
                  h('button', { className: 'sf-btn sf-btn-sm sf-btn-danger-solid', disabled: props.busy, onClick: onDeleteProject }, t('confirmStage')),
                  h('button', { className: 'sf-btn sf-btn-sm sf-btn-ghost', disabled: props.busy, onClick: () => setConfirmDelete(false) }, t('wsDeleteCancel')))
                : null),
            h('div', { className: 'sf-ws-bar-group' },
              h('input', {
                value: newName, placeholder: t('wsProjectNamePlaceholder'),
                onChange: ev => setNewName(ev.target.value),
                onKeyDown: ev => { if (ev.key === 'Enter') onNewProject(); },
              }),
              h('button', { className: 'sf-btn sf-btn-sm sf-btn-pri', disabled: props.busy || !newName.trim(), onClick: onNewProject }, t('wsCreateProject'))));
        })(),
        navMsg ? h('div', { className: 'sf-ws-navmsg', 'data-ok': navMsg.ok ? '1' : '0' }, navMsg.text) : null,
        // 缺陷①产品加固（2026-12-29）：未索引已有文档卡——孤儿文档如实展示+一键索引（不伪造确认/基线态）。
        (ws.unindexed || []).length > 0
          ? h('div', { className: 'sf-ws-card' },
            h('h4', null, t('wsUnindexedTitle')),
            h('div', { className: 'sf-row sf-dim', style: { fontSize: 11 } }, t('wsUnindexedNote')),
            (ws.unindexed || []).map(orphan => h('div', { key: orphan.workItemId, className: 'sf-row' },
              h('span', null, orphan.workItemId, ' · ',
                (orphan.stages || []).map(s => `${s.stage} ${s.family}×${s.files}（${s.latestVersion}）`).join('、')))),
            h('div', { className: 'sf-row' },
              h('button', {
                className: 'sf-btn', disabled: props.busy,
                onClick: async () => {
                  const result = await onAction('index-artifacts', { projectId: projectId || undefined });
                  if (result && result.ok) {
                    setNavMsg({ text: t('wsIndexDone') + ((result.indexed || []).join('、') || ''), ok: true });
                    if (props.reloadWorkspace) props.reloadWorkspace();
                  } else {
                    setNavMsg({ text: String((result && result.message) || 'index failed'), ok: false });
                  }
                },
              }, t('wsIndexAll'))))
          : null,
        // 顶栏 chips（当前项目/流程位置/排序/变更域）
        h('div', { className: 'sf-ws-chips' },
          h('span', { className: 'sf-chip', 'data-kind': 'state' }, t('wsFlowPosition'), '：', ws.currentStage || t('wsStateNone')),
          h('span', { className: 'sf-chip' }, t('wsSortMode'), '：', (ws.activeDomains || []).length > 0 ? t('wsSortChange') : t('wsSortNormal')),
          (ws.activeDomains || []).length > 0
            ? h('span', { className: 'sf-chip' }, t('wsChangeDomains'), '：', ws.activeDomains.join('、'))
            : null,
          h('span', { className: 'sf-dim', style: { fontSize: 11 } }, t('wsDialogueHint'))),
        // 待决定（CR-007 四动作：查看/确定/否决/其他建议——REQ-039/SC-029，设计 §3.9；
        // 无月牙边强调卡：1px 细语义框 + 齐平柔和标头带；防误触左右动作分区）。
        (props.state && (props.state.pendingHumanNodes || []).length > 0 && currentWi)
          ? h('div', { className: 'sf-ws-card sf-ws-card-decide' },
            h('div', { className: 'sf-card-cap' },
              h('div', { className: 'sf-card-cap-title' },
                h('span', { className: 'sf-vbar sf-vbar-warn' }),
                h('span', null, t('secDecide')),
                h('span', { className: 'sf-chip', 'data-kind': 'warn' }, String(props.state.pendingHumanNodes.length))),
            ),
            h('div', { className: 'sf-card-cap-body' },
              props.state.pendingHumanNodes.map(node => {
                const nodeKey = node.stageId + ':' + node.node;
                const rejectOpen = rejectKey === nodeKey;
                return h('div', { key: nodeKey, className: 'sf-dec-row' },
                  h('div', { className: 'sf-dec-top' },
                    h('div', { className: 'sf-dec-text' },
                      h('span', { className: 'sf-dec-stage' }, node.stageId),
                      node.description),
                    h('div', { className: 'sf-dec-actions' },
                      /^S0[1-5]$/.test(node.stageId) ? h('button', {
                        className: 'sf-btn sf-btn-sm', disabled: props.busy,
                        onClick: () => setZoomStage({ stage: node.stageId, title: node.description }),
                      }, t('wsDecideView')) : null,
                      h('button', {
                        className: 'sf-btn sf-btn-sm sf-btn-ghost', disabled: props.busy,
                        onClick: () => onSuggestionJump(node),
                      }, t('wsDecideSuggest')),
                      h('span', { className: 'sf-dec-sep' }),
                      h('button', {
                        className: 'sf-btn sf-btn-sm ' + (rejectOpen ? 'sf-btn-danger-on' : 'sf-btn-danger-sub'),
                        disabled: props.busy,
                        onClick: () => { setRejectKey(rejectOpen ? null : nodeKey); setRejectReason(''); },
                      }, t('wsDecideReject')),
                      h('button', {
                        className: 'sf-btn sf-btn-sm sf-btn-ok', disabled: props.busy,
                        onClick: () => onAction('record-confirmation', {
                          workItemId: currentWi.workItemId, stageId: node.stageId, user: '需求方（面板）',
                        }),
                      }, t('confirmStage')))),
                  rejectOpen
                    ? h('div', { className: 'sf-dec-rej' },
                      h('input', {
                        className: 'sf-reject-reason', placeholder: t('wsDecideRejectReason'),
                        value: rejectReason, disabled: props.busy,
                        onChange: ev => setRejectReason(ev.target.value),
                        onKeyDown: ev => { if (ev.key === 'Enter') onSubmitReject(node); },
                      }),
                      h('button', {
                        className: 'sf-btn sf-btn-sm sf-btn-danger-solid', disabled: props.busy || !rejectReason.trim(),
                        onClick: () => onSubmitReject(node),
                      }, t('wsDecideRejectSubmit')),
                      h('button', {
                        className: 'sf-btn sf-btn-sm sf-btn-ghost', disabled: props.busy,
                        onClick: () => { setRejectKey(null); setRejectReason(''); },
                      }, t('wsDecideRejectCancel')),
                      !rejectReason.trim()
                        ? h('span', { className: 'sf-err', style: { fontSize: 11 } }, t('wsRejectReasonRequired'))
                        : null)
                    : null);
              })))
          : null,
        // 可以体验（保留既有功能：体验版知悉 REQ-020）
        (props.state && (props.state.previews || []).length > 0)
          ? h('div', { className: 'sf-ws-card' },
            h('h4', null, t('secPreview')),
            props.state.previews.map(pv => h('div', { key: pv.previewId, style: { marginBottom: 6 } },
              h('div', { className: 'sf-row' }, h(Chip, null, pv.buildId), ' ', pv.state,
                pv.userAcked ? null : h('button', {
                  className: 'sf-btn', disabled: props.busy,
                  onClick: () => onAction('ack-preview', { previewId: pv.previewId, user: '需求方（面板）' }),
                }, t('ackPreview'))),
              h('div', { className: 'sf-row sf-dim' }, t('openEntry'), '：', pv.entry),
              h('div', { className: 'sf-row sf-dim' }, t('validUntil'), '：', pv.validUntil || t('none')))))
          : null,
        // 六模块卡片（ws.order 显示序；未进行步骤不渲染卡片；有效期外按钮不渲染——用户指令 2026-12-26）
        (ws.order || []).map((id, idx) => {
          const m = modulesById[id];
          if (!m || !m.visible) return null;
          const isTopActive = idx === 0 && m.id !== 'change';
          // 工程视图式展开卡（用户指令 2026-12-26 功能1）：查看按钮将卡片转换为类工程视图设计；收起回简洁版。
          if (expandedId === m.id && WS_MODULE_STAGE[m.id]) {
            const stage = WS_MODULE_STAGE[m.id];
            const card = ((overview && overview.artifacts) || []).find(c => c.stageId === stage) || null;
            return h('div', { key: m.id, className: 'sf-art-card' + (expOpenCode ? ' idetail' : '') },
              h('div', { className: 'sf-art-head' },
                h('span', { className: 'sf-vbar ' + (card && card.statusKind === 'frozen' ? 'sf-vbar-ok' : '') }),
                h('span', { className: 'sf-art-stage' }, (WS_MODULE_NUM[m.id] || '') + ' ' + stage),
                h('span', { className: 'sf-art-name' }, m.label),
                h('span', { className: 'sf-st sf-st-' + (card ? card.statusKind : 'none') },
                  card ? card.status : (stateLabels[m.state] || m.state)),
                h('span', { className: 'sf-ws-head-actions' },
                  h('button', {
                    className: 'sf-btn sf-btn-sm', disabled: props.busy,
                    onClick: () => setZoomStage({ stage: stage, title: m.label }),
                  }, t('wsFullDoc')),
                  h('button', {
                    className: 'sf-btn sf-btn-sm sf-btn-ghost',
                    onClick: () => { setExpandedId(null); setExpOpenCode(null); },
                  }, t('wsCollapseCard'))),
              ),
              overviewError
                ? h('div', { className: 'sf-err' }, t('ovError'), overviewError)
                : !overview ? h('div', { className: 'sf-dim' }, t('wsExpandLoading'))
                  : card
                    ? h(StageArtBody, {
                      card: Object.assign({}, card, { name: m.label }),
                      t: t, openCode: expOpenCode,
                      onToggle: code => setExpOpenCode(code == null || code === expOpenCode ? null : code),
                    })
                    : h('div', { className: 'sf-art-empty' }, t('wsZoomEmpty')),
            );
          }
          return h('div', { key: m.id, className: 'sf-ws-card' + (isTopActive ? ' sf-ws-card-active' : '') },
            h('h4', null,
              isTopActive ? h('span', { className: 'sf-vbar' }) : null,
              WS_MODULE_NUM[m.id] || '', ' ', m.label, ' ',
              // gone（有效期已过）不渲染状态提示——入口消失即足。
              m.state === 'gone' ? null
                : h('span', { className: 'sf-ws-state', 'data-s': m.state }, stateLabels[m.state] || m.state)),
            m.note ? h('div', { className: 'sf-ws-note' }, m.note) : null,
            h('div', { className: 'sf-ws-actions' },
              (m.actions || []).filter(a => a.enabled).map(a => {
                if (a.id === 'code-view') {
                  return h('button', {
                    key: a.id, className: 'sf-btn sf-btn-sm', disabled: props.busy, title: a.note || '',
                    onClick: onOpenCodeDir,
                  }, a.label);
                }
                if (a.kind === 'view' && WS_VIEW_STAGE[a.id]) {
                  // 查看按钮=卡片转工程视图式设计（2026-12-26 功能1）；全文档缩放入口在展开卡头部。
                  return h('button', {
                    key: a.id, className: 'sf-btn sf-btn-sm', disabled: props.busy, title: a.note || '',
                    onClick: () => { setExpandedId(m.id); setExpOpenCode(null); ensureOverview(); },
                  }, a.label);
                }
                if (a.id === 'change-new') {
                  return h('button', {
                    key: a.id, className: 'sf-btn sf-btn-sm', disabled: props.busy, title: a.note || '',
                    onClick: onChangeNew,
                  }, a.label);
                }
                const stageId = WS_ACTION_STAGE[a.id];
                return h('button', {
                  key: a.id,
                  className: 'sf-btn sf-btn-sm' + (stageId && isTopActive ? ' sf-btn-pri' : ''),
                  disabled: props.busy,
                  title: a.note || t('wsDialogueHint'),
                  onClick: () => (stageId
                    ? dispatchStage(stageId, t('wsStageSeed'))
                    : onDialogueAction()),
                }, a.label);
              })));
        }),
        // 未进行提示条（REQ-034：未进行流程不渲染卡片，仅提示条列编号名称）
        hidden.length > 0
          ? h('div', { className: 'sf-ws-hidden-bar' },
            t('wsNotStarted'), '：', hidden.map(m => (WS_MODULE_NUM[m.id] || '') + ' ' + m.label).join(' · '))
          : null,
        // 资料调用权限矩阵（REQ-036 · Q9/Q10 已裁决版；默认紧凑收起，点击展开全部白名单规则）
        h('div', { className: 'sf-ws-card' },
          h('h4', { style: { marginBottom: matrixOpen ? 6 : 0, justifyContent: 'space-between' } },
            h('span', null, t('wsMaterialMatrix')),
            h('button', {
              className: 'sf-btn sf-btn-sm sf-btn-ghost',
              onClick: () => setMatrixOpen(!matrixOpen),
            }, matrixOpen ? t('wsMatrixCollapse') : t('wsMatrixExpand'))),
          matrixOpen ? h(React.Fragment, null,
            h('div', { className: 'sf-ws-matrix' },
              h('div', { className: 'sf-ws-matrix-row' }, h('b', null, t('wsMatrixInitialChat')), t('wsMatrixInitialChatNote')),
              (ws.materialMatrix || []).map(row => h('div', { key: row.step, className: 'sf-ws-matrix-row' },
                h('b', null, row.label),
                (row.whitelist || []).map(kind => WHITELIST_LABELS[kind] || kind).join('、')))),
            h('div', { className: 'sf-ws-note' }, t('wsMatrixDeniedNote'))) : null),
        // 反馈回流（保留既有功能）
        h('div', { className: 'sf-ws-card' },
          h('h4', null, t('secFeedback')),
          h(FeedbackBox, { t: t, onAction: onAction, busy: props.busy })),
        // 弹窗
        zoomStage
          ? h(ZoomModal, { stage: zoomStage.stage, t: t, onAction: onAction, busy: props.busy, projectId: projectId, onClose: () => setZoomStage(null) })
          : null);
    }

    function RequesterView(props) {
      const state = props.state;
      const t = props.t;
      const items = state.workItems || [];
      const current = items.length > 0 ? items[items.length - 1] : null;
      const pending = state.pendingHumanNodes || [];
      const previews = state.previews || [];
      const exportables = state.exportables || [];
      return h(React.Fragment, null,
        h(Section, { key: 'want', title: t('secWant') },
          items.length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            items.map(wi => h('div', { className: 'sf-row', key: wi.workItemId },
              h('b', null, wi.workItemId), ' ', wi.title, ' ', h(Chip, null, wi.state)))),
        h(Section, { key: 'decide', title: t('secDecide') },
          pending.length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            pending.map(node => h('div', { className: 'sf-row', key: node.stageId + ':' + node.node },
              h('span', null, node.stageId, ' · ', node.description),
              node.kind === 'confirm' && current ? h('button', {
                className: 'sf-btn', disabled: props.busy,
                onClick: () => props.onAction('record-confirmation', { workItemId: current.workItemId, stageId: node.stageId }),
              }, t('confirmStage')) : null))),
        h(Section, { key: 'preview', title: t('secPreview') },
          previews.length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            previews.map(pv => h('div', { key: pv.previewId, style: { marginBottom: 6 } },
              h('div', { className: 'sf-row' }, h(Chip, null, pv.buildId), ' ', pv.state,
                pv.userAcked ? null : h('button', {
                  className: 'sf-btn', disabled: props.busy,
                  onClick: () => props.onAction('ack-preview', { previewId: pv.previewId }),
                }, t('ackPreview'))),
              h('div', { className: 'sf-row sf-dim' }, t('openEntry'), ': ', pv.entry),
              h('div', { className: 'sf-row sf-dim' },
                t('validUntil'), ': ', pv.validUntil || t('none'), ' · ',
                t('knownLimits'), ': ', (pv.knownLimits || []).join('; ') || t('none')),
              (pv.changes || []).length > 0
                ? h('div', { className: 'sf-row sf-dim' },
                  'PreviewChange: ', pv.changes.map(c => c.fromBuild + '→' + c.toBuild).join(', '))
                : null))),
        h(Section, { key: 'history', title: t('secHistory') },
          h('div', { className: 'sf-row sf-dim' }, 'B: ', (state.baselines || []).map(b => b.baselineId).join(', ') || t('none')),
          h('div', { className: 'sf-row sf-dim' }, 'RL: ', (state.releases || []).map(r => r.releaseId).join(', ') || t('none'))),
        exportables.length > 0
          ? h(Section, { key: 'export', title: t('secExport') },
            h('div', { className: 'sf-row sf-dim' }, t('exportHint')),
            exportables.map(rec => h('div', { className: 'sf-row', key: rec.recordType + ':' + rec.id },
              rec.title || rec.id, ' ', h('span', { className: 'sf-dim' }, rec.version),
              h('button', {
                className: 'sf-btn', disabled: props.busy,
                onClick: () => props.onAction('export-markdown', { recordType: rec.recordType, id: rec.id, version: rec.version }),
              }, t('exportMd')))))
          : null,
        h(Section, { key: 'feedback', title: t('secFeedback') },
          h(FeedbackBox, { t: t, onAction: props.onAction, busy: props.busy })));
    }

    // ================= 过程总览 · 图交互纯逻辑（语义 = src/adapters/dsh/graph-interaction.ts 规范实现，测试覆盖） =================

    function buildAdjacency(nodeIds, edges) {
      const adjacency = {};
      for (const id of nodeIds) adjacency[id] = [];
      for (const edge of edges) {
        if (!adjacency[edge.from] || !adjacency[edge.to]) continue;
        adjacency[edge.from].push({ other: edge.to, rel: edge.rel, dir: 'down', planned: edge.planned, ink: edge.ink });
        adjacency[edge.to].push({ other: edge.from, rel: edge.rel, dir: 'up', planned: edge.planned, ink: edge.ink });
      }
      return adjacency;
    }

    // 一跳 + 可选同向级联（2 跳）：级联只沿同向延伸，交叉关联不点亮（v0.5 反馈④定稿）。
    function hopSet(adjacency, root, cascade) {
      const set = {};
      set[root] = 0;
      const firstLevel = [];
      for (const item of adjacency[root] || []) {
        if (!(item.other in set)) { set[item.other] = 1; firstLevel.push(item); }
      }
      if (!cascade) return set;
      for (const item of firstLevel) {
        for (const next of adjacency[item.other] || []) {
          if (next.dir === item.dir && !(next.other in set)) set[next.other] = 2;
        }
      }
      return set;
    }

    // 下级全量：传递下游闭包（v0.6 反馈⑤ desc-btn）。
    function descClosure(adjacency, root) {
      const set = {};
      set[root] = 0;
      let frontier = [root];
      while (frontier.length > 0) {
        const next = [];
        for (const current of frontier) {
          for (const item of adjacency[current] || []) {
            if (item.dir === 'down' && !(item.other in set)) { set[item.other] = 1; next.push(item.other); }
          }
        }
        frontier = next;
      }
      return set;
    }

    // 高亮集合合并（追加语义，用户确认 2026-12-26）：base 优先（保留跳数），extra 只补缺失成员。
    // 「下级全量」= hopSet ∪ descClosure：多选择该节点下级的所有节点，不取消上级与既有选择。
    function mergeHighlight(base, extra) {
      const merged = {};
      for (const id of Object.keys(base)) merged[id] = base[id];
      for (const id of Object.keys(extra)) {
        if (!(id in merged)) merged[id] = extra[id];
      }
      return merged;
    }

    // 上级全量：传递上游闭包（只沿 dir==='up'；与 descClosure 对称，节点全量用）。
    function upClosure(adjacency, root) {
      const set = {};
      set[root] = 0;
      let frontier = [root];
      while (frontier.length > 0) {
        const next = [];
        for (const current of frontier) {
          for (const item of adjacency[current] || []) {
            if (item.dir === 'up' && !(item.other in set)) { set[item.other] = 1; next.push(item.other); }
          }
        }
        frontier = next;
      }
      return set;
    }

    // 节点全量（用户确认 2026-12-26）：该节点的全部上级+全部下级都选择/点亮（传递上下游）。
    function nodeFullClosure(adjacency, root) {
      return mergeHighlight(upClosure(adjacency, root), descClosure(adjacency, root));
    }

    // ================= 过程总览五模块（CR-003/REQ-021~025；v0.6 定稿布局/交互） =================

    function OvChip(props) {
      return h('span', { className: 'sf-chip', 'data-kind': props.chip.kind || 'plain' }, props.chip.text);
    }

    function OvSmBar(props) {
      const nodes = (props.strip && props.strip.nodes) || [];
      return h('div', { className: 'sf-sm' },
        nodes.map((node, index) => h('div', { key: node.state, className: 'sf-sm-node ' + node.status },
          h('div', { className: 'sf-sm-dot' }, node.status === 'done' ? '✓' : node.status === 'current' ? '●' : String(index + 1)),
          h('div', { className: 'sf-sm-meta' },
            h('div', { className: 'sf-sm-name' }, node.label),
            h('div', { className: 'sf-sm-sub' }, node.note || '—'),
          ),
        )),
      );
    }

    // 模块⑤ 待办（REQ-025）：分组计数胶囊栏 + 按需抽屉（100% 保留全部条目与分组，避免长列表霸屏）。
    function OvTodoBlock(props) {
      const t = props.t;
      const [activeGroup, setActiveGroup] = React.useState(null);
      const [openId, setOpenId] = React.useState(null);
      const groups = (props.todos && props.todos.groups) || [];
      const total = groups.reduce((sum, group) => sum + group.items.length, 0);
      const visibleGroups = activeGroup === 'ALL'
        ? groups.filter(g => g.items.length > 0)
        : activeGroup ? groups.filter(g => g.group === activeGroup) : [];
      return h('div', { className: 'sf-card' },
        h('div', { className: 'sf-todo-head' },
          h('div', { className: 'sf-todo-head-left' },
            h('h2', null, t('ovTodoTitle')),
            h('span', { className: 'sf-chip', 'data-kind': total > 0 ? 'warn' : 'ok' },
              total === 0 ? t('ovNoTodos') : String(total)),
            total > 0 ? h('span', { className: 'sf-dim', style: { fontSize: 11.5 } }, t('ovTodoPillHint')) : null,
          ),
          total > 0 ? h('button', {
            className: 'sf-btn sf-btn-sm ' + (activeGroup === 'ALL' ? 'sf-btn-pri' : 'sf-btn-ghost'),
            onClick: () => { setActiveGroup(activeGroup === 'ALL' ? null : 'ALL'); setOpenId(null); },
          }, activeGroup === 'ALL' ? t('ovTodoCollapseAll') : t('ovTodoExpandAll')) : null,
        ),
        groups.length > 0 ? h('div', { className: 'sf-todo-pills' },
          groups.map(group => h('button', {
            key: group.group,
            type: 'button',
            className: 'sf-todo-pill' + (activeGroup === group.group ? ' active' : ''),
            onClick: () => { setActiveGroup(activeGroup === group.group ? null : group.group); setOpenId(null); },
          },
            h('span', null, group.group),
            h('span', { className: 'cnt' }, String(group.items.length)),
          )),
        ) : null,
        visibleGroups.length > 0 ? h('div', { className: 'sf-todo-drawer' },
          visibleGroups.map(group => h('div', { className: 'sf-todo-group', key: group.group },
            h('div', { className: 'sf-todo-group-head' }, group.group, h('span', { className: 'sf-todo-count' }, String(group.items.length))),
            group.items.length === 0
              ? h('div', { className: 'sf-todo-empty' }, t('none'))
              : group.items.map(item => h('div', { key: item.id },
                h('div', {
                  className: 'sf-todo-item ' + (item.kind || 'plain') + (openId === item.id ? ' open' : ''),
                  onClick: () => setOpenId(openId === item.id ? null : item.id),
                },
                  h('span', { className: 'sf-todo-dot' }),
                  h('span', null, item.title),
                ),
                h('div', { className: 'sf-todo-detail' + (openId === item.id ? ' open' : '') },
                  item.basis ? h('div', null, t('ovDetailBasis') + '：', item.basis) : null,
                  h('div', null, t('ovDetailSource') + '：', item.source),
                  h('div', null, item.note),
                ),
              )),
          )),
        ) : null,
      );
    }

    // 工程视图式卡片体（简述/条目列表/条目详情/来源——OvArtifacts 与需求提出者视图展开卡共用，单实现）。
    // v0.6 定稿：打开详情时卡内条目列表/标签/简述说明隐藏，内容区切换为竖排磁贴竖轴 + 详情框（idetail 规则）。
    function StageArtBody(props) {
      const t = props.t;
      const card = props.card;
      const items = card.items || [];
      const openCode = props.openCode || null;
      const selIndex = items.findIndex(item => item.code === openCode);
      return h(React.Fragment, null,
        // 空状态不渲染固定简述/标签块——内容随项目真实生成填充（用户指令 2026-12-26）。
        (card.brief && card.brief.length > 0)
          ? h('ul', { className: 'sf-brief' }, card.brief.map((line, i) => h('li', { key: i }, line)))
          : null,
        card.itemsLabel ? h('div', { className: 'sf-art-items-label' }, card.itemsLabel) : null,
        items.length === 0
          ? h('div', { className: 'sf-art-empty' }, t('ovUngenerated'), '——', card.note || '')
          : h('div', { className: 'sf-art-items' },
            items.map(item => h('div', {
              key: item.code,
              className: 'sf-art-row' + (openCode === item.code ? ' sel' : ''),
              onClick: () => props.onToggle(item.code),
            },
              h('span', { className: 'sf-art-code' }, item.code),
              h('span', { className: 'sf-art-nm' }, item.name),
              item.group ? h('span', { className: 'sf-art-grp' }, item.group) : null,
            )),
          ),
        openCode && selIndex >= 0 ? h('div', { className: 'sf-art-detail' },
          // v0.6 竖轴磁贴（code 块 + name 块纵排；active 高亮），非横排行。
          h('div', { className: 'sf-art-rail' },
            items.map(item => h('button', {
              key: item.code,
              type: 'button',
              className: 'sf-art-tile' + (openCode === item.code ? ' active' : ''),
              onClick: () => props.onToggle(item.code),
            },
              h('span', { className: 'c' }, item.code),
              h('span', { className: 'n' }, item.name),
            )),
          ),
          h('div', { className: 'sf-art-body' },
            h('div', { className: 'sf-art-idhead' },
              h('span', { className: 't' },
                h('b', null, items[selIndex].code), items[selIndex].name,
                items[selIndex].group ? h('span', { className: 'grp' }, ' · ' + items[selIndex].group) : null,
              ),
              h('button', {
                type: 'button', className: 'sf-art-close',
                onClick: () => props.onToggle(null),
              }, t('ovCloseDetail')),
            ),
            h('div', { className: 'sf-art-idtext' }, items[selIndex].text),
            h('div', { className: 'sf-art-issrc' }, t('ovSrcPrefix') + '：', ' ', h('code', null, items[selIndex].src)),
          ),
        ) : null,
        card.note && items.length > 0 ? h('div', { className: 'sf-art-note' }, card.note) : null,
        h('div', { className: 'sf-art-src' }, t('ovSrcPrefix') + ': ' + (card.src || '—')),
      );
    }

    function StageArtCard(props) {
      const card = props.card;
      const t = props.t;
      const openCode = props.openCode || null;
      const isCompact = (card.items || []).length === 0 && !(card.brief && card.brief.length > 0);
      return h('div', {
        className: 'sf-art-card' + (openCode ? ' idetail' : '') + (isCompact ? ' sf-art-compact' : ''),
        key: card.stageId,
      },
        h('div', { className: 'sf-art-head' },
          card.statusKind === 'frozen' ? h('span', { className: 'sf-vbar sf-vbar-ok' })
            : card.statusKind === 'warn' ? h('span', { className: 'sf-vbar sf-vbar-warn' }) : null,
          h('span', { className: 'sf-art-stage' }, card.stageId),
          h('span', { className: 'sf-art-name' }, card.name),
          h('span', { className: 'sf-st sf-st-' + card.statusKind }, card.status),
          props.extraHead || null,
        ),
        h(StageArtBody, { card: card, t: t, openCode: openCode, onToggle: props.onToggle }),
      );
    }

    // 模块① 阶段产物（REQ-021）：五卡全量 + 卡内条目详情预览（v0.6 定稿：打开详情时卡内条目列表隐藏、
    // 内容区切换为竖排磁贴竖轴 + 详情框同高 214px 框内滚动；✕退出/Esc/外点关闭——v0.3/v0.6）。
    function OvArtifacts(props) {
      const t = props.t;
      const list = props.cards || [];
      const [open, setOpen] = React.useState({});
      React.useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') setOpen({}); };
        const onDown = (event) => {
          const target = event.target;
          if (target && target.closest && (target.closest('.sf-art-detail') || target.closest('.sf-art-row'))) return;
          setOpen({});
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('mousedown', onDown);
        return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
      }, []);
      // v0.6 定稿：同屏仅一张卡处于条目详情态（toggle 先 closeAll）。
      const toggleFor = stageId => code => setOpen(
        code == null || code === (open[stageId] || null) ? {} : { [stageId]: code },
      );
      return h('div', { className: 'sf-art-grid' },
        list.map(card => h(StageArtCard, {
          key: card.stageId,
          card: card,
          t: t,
          openCode: open[card.stageId] || null,
          onToggle: toggleFor(card.stageId),
        })),
      );
    }

    // 模式提示文案映射（下级全量/节点全量 on/off）。
    const MODE_NOTICE_KEY = { descOn: 'ovDescModeOn', descOff: 'ovDescModeOff', chainOn: 'ovChainModeOn', chainOff: 'ovChainModeOff' };

    // 模块② 追溯图（REQ-022）：手写 SVG 零依赖渲染；详情卡置于图上方（v0.4 反馈③）；
    // 点击节点→一跳高亮（级联复选框=同向 2 跳）；下级全量=高亮模式开关（传递下游闭包——v0.6 反馈⑤）：
    // 切换模式不清除节点选择（缺陷修复：原实现 setSelected(null) 导致闭包永不点亮），模式跨节点点击保持；
    // 追加语义（用户确认 2026-12-26）：闭包与一跳/级联集合并集，不取消上级选择；
    // 节点全量（用户确认 2026-12-26）：该节点全部上级+全部下级都选择（传递上下游），与下级全量互斥；
    // 基线纳入边淡线、选中点亮。
    function OvTrace(props) {
      const t = props.t;
      const trace = props.trace || {};
      const nodes = trace.nodes || [];
      const edges = trace.edges || [];
      const [selected, setSelected] = React.useState(null);
      const [cascade, setCascade] = React.useState(false);
      const [descMode, setDescMode] = React.useState(false);
      const [chainMode, setChainMode] = React.useState(false);
      // 无选择时点下级全量/节点全量的模式提示（on/off）；选择变化或复位时清除。
      const [modeNotice, setModeNotice] = React.useState(null);
      const nodeById = React.useMemo(() => {
        const map = {};
        for (const node of nodes) map[node.id] = node;
        return map;
      }, [nodes]);
      const adjacency = React.useMemo(() => buildAdjacency(nodes.map(node => node.id), edges), [nodes, edges]);
      const highlight = React.useMemo(() => {
        if (!selected) return null;
        if (chainMode) {
          // 节点全量（用户确认 2026-12-26）：该节点全部上级+全部下级都选择（传递上下游）。
          return nodeFullClosure(adjacency, selected);
        }
        if (descMode) {
          // 下级全量（用户确认 2026-12-26）：追加传递下游闭包，与一跳/级联集合并集，
          // 保留上级选择（不取消上级点亮）。
          return mergeHighlight(hopSet(adjacency, selected, cascade), descClosure(adjacency, selected));
        }
        return hopSet(adjacency, selected, cascade);
      }, [selected, adjacency, cascade, descMode, chainMode]);
      const edgeState = React.useMemo(() => {
        const hl = new Set();
        const dim = new Set();
        if (highlight && selected) {
          edges.forEach((edge, index) => {
            const incident = edge.from === selected || edge.to === selected;
            const inSet = highlight[edge.from] !== undefined && highlight[edge.to] !== undefined;
            if (incident || inSet) hl.add(index); else dim.add(index);
          });
        }
        return { hl, dim };
      }, [edges, highlight, selected]);

      if (nodes.length === 0) {
        return h('div', { className: 'sf-trace-canvas' }, h('div', { className: 'sf-art-empty' }, t('ovTraceEmpty')));
      }

      const selNode = selected ? nodeById[selected] : null;
      const relItems = selected ? (adjacency[selected] || []) : [];
      const descLit = descMode && selected ? Math.max(0, Object.keys(descClosure(adjacency, selected)).length - 1) : 0;
      const chainUp = chainMode && selected ? Math.max(0, Object.keys(upClosure(adjacency, selected)).length - 1) : 0;
      const chainDown = chainMode && selected ? Math.max(0, Object.keys(descClosure(adjacency, selected)).length - 1) : 0;

      return h('div', null,
        h('div', { className: 'sf-trace-detail' },
          selNode ? h('div', null,
            h('div', { className: 'sf-td-head' },
              h('span', { className: 'sf-td-id' }, selNode.label),
              selNode.status ? h('span', { className: 'sf-td-status' }, selNode.status) : null,
            ),
            h('div', { className: 'sf-td-desc' }, selNode.desc || ''),
            h('div', { className: 'sf-td-src' }, t('ovSrcPrefix') + ': ' + (selNode.src || '—')),
            descMode ? h('div', { className: 'sf-td-src', style: { marginTop: 4, opacity: 0.8 } }, t('ovDescLit').replace('{n}', String(descLit)))
              : chainMode ? h('div', { className: 'sf-td-src', style: { marginTop: 4, opacity: 0.8 } }, t('ovChainLit').replace('{u}', String(chainUp)).replace('{d}', String(chainDown)))
              : null,
            relItems.length > 0 ? h('div', { className: 'sf-rel-chips' },
              relItems.map((item, index) => h('button', {
                key: index,
                className: 'sf-rel-chip',
                onClick: () => setSelected(item.other),
              },
                h('em', null, item.dir === 'up' ? '上游' : '下游'), item.rel, ' · ', (nodeById[item.other] ? nodeById[item.other].label : item.other),
              ))
            ) : null,
          ) : h('div', { className: 'sf-td-desc' },
            modeNotice ? t(MODE_NOTICE_KEY[modeNotice])
              : ['共 ', (trace.counts || {}).nodes, ' ', t('ovNodesSuffix'), '、', (trace.counts || {}).edges, ' ', t('ovEdgesSuffix'), '。', t('ovTraceHint')],
          ),
        ),
        h('div', { className: 'sf-trace-canvas' },
          h('div', { className: 'sf-trace-tools' },
            h('label', null,
              h('input', { type: 'checkbox', checked: cascade, onChange: (event) => setCascade(event.target.checked) }),
              t('ovCascade'),
            ),
            h('button', {
              className: 'sf-btn' + (descMode ? ' active' : ''),
              // 与节点全量互斥；模式开关保留选中节点——点亮其传递下游闭包；无选择时仅提示模式状态。
              onClick: () => {
                const next = !descMode;
                setDescMode(next);
                if (next) setChainMode(false);
                setModeNotice(next ? 'descOn' : 'descOff');
              },
            }, descMode ? t('ovDescOn') : t('ovDescBtn')),
            h('button', {
              className: 'sf-btn' + (chainMode ? ' active' : ''),
              // 节点全量（用户确认 2026-12-26）：该节点全部上级+全部下级都选择；与下级全量互斥。
              onClick: () => {
                const next = !chainMode;
                setChainMode(next);
                if (next) setDescMode(false);
                setModeNotice(next ? 'chainOn' : 'chainOff');
              },
            }, chainMode ? t('ovChainOn') : t('ovChainBtn')),
            h('button', { className: 'sf-btn', onClick: () => { setSelected(null); setDescMode(false); setChainMode(false); setModeNotice(null); } }, t('ovReset')),
          ),
          h('div', { className: 'sf-legend' },
            Object.entries(trace.nodeTypes || {}).map(entry =>
              h('span', { key: entry[0] }, h('i', { style: { background: entry[1].color } }), entry[1].name)),
          ),
          h('svg', { viewBox: '0 0 ' + trace.viewBox.width + ' ' + trace.viewBox.height },
            h('g', null, (trace.columns || []).map(column =>
              h('text', { key: column.label, className: 'sf-g-col', x: column.x, y: 30 }, column.label))),
            h('g', null, edges.map((edge, index) => {
              const from = nodeById[edge.from];
              const to = nodeById[edge.to];
              if (!from || !to) return null;
              const cls = ['sf-g-edge'];
              if (edge.planned) cls.push('planned');
              if (edge.ink) cls.push('bl-ink');
              if (edgeState.hl.has(index)) cls.push('hl');
              if (edgeState.dim.has(index)) cls.push('sf-g-dim');
              return h('path', {
                key: index,
                className: cls.join(' '),
                d: 'M' + from.x + ',' + from.y + ' C' + (from.x + 110) + ',' + from.y + ' ' + (to.x - 110) + ',' + to.y + ' ' + to.x + ',' + to.y,
              });
            })),
            h('g', null, nodes.map(node => {
              const cls = ['sf-g-node'];
              if (node.major) cls.push('major');
              if (highlight && highlight[node.id] === undefined) cls.push('sf-g-dim');
              return h('g', {
                key: node.id,
                className: cls.join(' '),
                // 模式跨节点点击保持（chainMode 优先于 descMode 与级联复选框）；仅清除模式提示。
                onClick: () => { setSelected(selected === node.id ? null : node.id); setModeNotice(null); },
              },
                h('circle', {
                  className: 'core', cx: node.x, cy: node.y, r: node.r,
                  fill: (trace.nodeTypes[node.type] || {}).color || '#64748b',
                  stroke: node.major ? 'rgba(128,128,128,.5)' : 'none',
                  strokeWidth: node.major ? 2 : 0,
                }),
                h('text', { x: node.x + node.r + 6, y: node.y + 4 }, node.label),
                h('title', null, node.label + '——' + (node.desc || '') + (node.status ? '（' + node.status + '）' : '') + '；' + (node.src || '')),
              );
            })),
          ),
        ),
        h('div', { className: 'sf-trace-hint' }, '数据源：', trace.source || '进程文件派生 ∪ TraceService'),
      );
    }

    // 模块③ 基线（REQ-023）：版本轴（默认当前基线——v0.2 反馈①）+ 纳入清单 + 相邻差异（可折叠）；只读。
    function OvBaselines(props) {
      const t = props.t;
      const baselines = props.baselines || {};
      const records = baselines.records || [];
      const [activeId, setActiveId] = React.useState(null);
      const [showAllDiffs, setShowAllDiffs] = React.useState(false);
      const currentId = baselines.current;
      const active = records.find(record => record.id === (activeId || currentId)) || records[records.length - 1] || null;
      if (records.length === 0) return h('div', { className: 'sf-art-empty' }, t('none'));
      const allDiffs = baselines.diffs || [];
      const visibleDiffs = showAllDiffs || allDiffs.length <= 3 ? allDiffs : allDiffs.slice(-3);
      return h('div', null,
        h('div', { className: 'sf-diff-box' },
          h('div', { className: 'sf-diff-head' },
            h('span', { className: 'sf-chip', 'data-kind': 'state' },
              t('ovBaselineCurrent') + '：' + currentId + ' · ' + t('ovViewing') + '：' + (active ? active.id : '—')),
            allDiffs.length > 3 ? h('button', {
              className: 'sf-btn sf-btn-sm sf-btn-ghost',
              onClick: () => setShowAllDiffs(!showAllDiffs),
            }, showAllDiffs ? t('ovDiffCollapse') : t('ovDiffExpandAll') + ' (' + allDiffs.length + ')') : null,
          ),
          visibleDiffs.map((diff, index) => h('div', { className: 'sf-diff-row', key: index },
            h('span', { className: 'sf-diff-tag' }, diff.tag), h('span', null, diff.text))),
        ),
        h('div', { className: 'sf-bl-wrap' },
          h('div', { className: 'sf-bl-axis' },
            records.map(record => h('button', {
              key: record.id,
              className: 'sf-bl-axis-node' + (record.id === currentId ? ' current' : '') + (record.id === (activeId || currentId) ? ' active' : ''),
              onClick: () => setActiveId(record.id),
            },
              h('span', { className: 'sf-bl-dot' }),
              h('span', { className: 'sf-bl-ver' }, record.id),
              h('span', { className: 'sf-bl-date' }, String(record.created || '').slice(5, 16).replace('T', ' ')),
            )),
          ),
          active ? h('div', { className: 'sf-bl-content' },
            h('div', { className: 'sf-bl-head' },
              h('span', { className: 'sf-bl-id' }, active.id),
              h('span', { className: 'sf-chip', 'data-kind': active.stateKind === 'current' ? 'state' : 'plain' }, active.state),
            ),
            h('div', { className: 'sf-entry' }, h('span', { className: 'sf-el' }, '类型'), h('span', { className: 'sf-ev' }, active.type)),
            h('div', { className: 'sf-entry' }, h('span', { className: 'sf-el' }, '创建'), h('span', { className: 'sf-ev' }, active.created + ' · ' + active.creator)),
            h('div', { className: 'sf-entry' }, h('span', { className: 'sf-el' }, '确认依据'), h('span', { className: 'sf-ev' }, active.basis)),
            h('div', { className: 'sf-entry' }, h('span', { className: 'sf-el' }, '纳入版本'),
              h('span', { className: 'sf-ev' },
                (active.included || []).map((ref, index) => h('span', { key: index },
                  index > 0 ? ' · ' : '', ref.artifactId + ' ' + ref.version,
                  ref.sha256 ? h('span', { className: 'sf-sha' }, ' sha256:' + ref.sha256) : null,
                ))),
            ),
            (active.related || []).length > 0
              ? h('div', { className: 'sf-entry' }, h('span', { className: 'sf-el' }, '关联冻结'),
                h('span', { className: 'sf-ev sf-ev-ok' }, active.related.join('；')))
              : null,
            h('div', { className: 'sf-entry' }, h('span', { className: 'sf-el' }, 'tag 锚定'), h('span', { className: 'sf-ev sf-ev-warn' }, active.tag)),
            h('div', { className: 'sf-art-src' }, t('ovSrcPrefix') + ': ' + (baselines.src || '—')),
          ) : null,
        ),
      );
    }

    // 模块④ 当前阶段（REQ-024）：状态机横条 + 阶段词条 + 来源；阶段迁移后随数据轮询自动更新。
    function OvStage(props) {
      const t = props.t;
      const detail = props.detail;
      if (!detail) return null;
      return h('div', { className: 'sf-card' },
        h('div', { className: 'sf-subtitle', style: { marginBottom: 10 } }, t('ovStageLabel')),
        props.strip ? h(OvSmBar, { strip: props.strip }) : null,
        h('div', { className: 'sf-stage-note' }, props.strip ? props.strip.summary : ''),
        h('div', { className: 'sf-stage-entries' },
          (detail.entries || []).map((entry, index) => h('div', { className: 'sf-entry', key: index },
            h('span', { className: 'sf-el' }, entry.label),
            h('span', { className: 'sf-ev sf-ev-' + (entry.kind || 'plain') }, entry.value),
          )),
        ),
        h('div', { className: 'sf-art-src' }, t('ovSrcPrefix') + ': ' + (detail.src || '—')),
      );
    }

    // 激活项目持久化（2026-12-26 缺陷修复 3/4）：需求提出者视图下拉显示与双视图取数共同跟随；跨窗口重载保留。
    const ACTIVE_PROJECT_KEY = 'dsh-plugin-softwarefactory:activeProject';
    function readActiveProject() {
      try { return (typeof localStorage !== 'undefined' && localStorage.getItem(ACTIVE_PROJECT_KEY)) || ''; } catch (err) { return ''; }
    }
    function writeActiveProject(id) {
      try {
        if (typeof localStorage === 'undefined') return;
        if (id) localStorage.setItem(ACTIVE_PROJECT_KEY, id);
        else localStorage.removeItem(ACTIVE_PROJECT_KEY);
      } catch (err) { /* 存储不可用忽略（降级为会话内记忆） */ }
    }

    function ProcessOverview(props) {
      const t = props.t;
      const [tab, setTab] = React.useState('artifacts');
      const [stageDetailOpen, setStageDetailOpen] = React.useState(false);
      if (props.error) {
        return h('div', { className: 'sf-dim' },
          t('ovError'), props.error === 'NO_ROUTE' ? t('ovNoOverview') : String(props.error));
      }
      if (!props.overview) {
        return h('div', { className: 'sf-dim' }, t('ovLoading'));
      }
      const overview = props.overview;
      // 移除与顶部常驻状态机冗余的「当前阶段」Tab（原作者 2026-12-29 反馈），预算/环境详情折叠在顶部常驻卡内。
      const tabs = [
        { id: 'artifacts', label: t('modArtifacts') },
        { id: 'trace', label: t('modTrace') },
        { id: 'baselines', label: t('modBaselines') },
      ];
      const hasStageDetail = !!(overview.stageDetail && (overview.stageDetail.entries || []).length > 0);
      return h('div', { className: 'sf-ov' },
        h('div', { className: 'sf-card sf-ov-hero' },
          h('div', { className: 'sf-topbar' },
            h('div', { className: 'sf-brand' },
              h('div', { className: 'sf-logo' }, 'SF'),
              h('div', null,
                h('div', { className: 'sf-title-lg' }, overview.topbar.title),
                h('div', { className: 'sf-subtitle' }, overview.topbar.subtitle),
              ),
            ),
            h('div', { className: 'sf-chips' },
              (overview.topbar.chips || []).map((chip, index) => h(OvChip, { key: index, chip: chip })),
            ),
          ),
          h('div', { className: 'sf-sm-wrap' },
            h('div', { className: 'sf-sm-head' },
              h('div', { className: 'sf-subtitle' }, t('ovStageLabel')),
              hasStageDetail ? h('button', {
                className: 'sf-btn sf-btn-sm ' + (stageDetailOpen ? 'active' : 'sf-btn-ghost'),
                onClick: () => setStageDetailOpen(!stageDetailOpen),
              }, t('ovStageDetailToggle'), stageDetailOpen ? ' ▴' : ' ▾') : null,
            ),
            h(OvSmBar, { strip: overview.stageStrip }),
            stageDetailOpen && hasStageDetail ? h('div', { className: 'sf-stage-drawer' },
              overview.stageStrip && overview.stageStrip.summary
                ? h('div', { className: 'sf-stage-note' }, overview.stageStrip.summary) : null,
              h('div', { className: 'sf-stage-entries' },
                (overview.stageDetail.entries || []).map((entry, index) => h('div', { className: 'sf-entry', key: index },
                  h('span', { className: 'sf-el' }, entry.label),
                  h('span', { className: 'sf-ev sf-ev-' + (entry.kind || 'plain') }, entry.value),
                )),
              ),
              overview.stageDetail.src
                ? h('div', { className: 'sf-art-src' }, t('ovSrcPrefix') + ': ' + overview.stageDetail.src) : null,
            ) : null,
          ),
        ),
        h(OvTodoBlock, { todos: overview.todos, t: t }),
        h('div', { className: 'sf-tabs' },
          tabs.map(item => h('button', {
            key: item.id,
            className: 'sf-tab' + (tab === item.id ? ' active' : ''),
            onClick: () => setTab(item.id),
          }, item.label)),
        ),
        tab === 'artifacts' ? h(OvArtifacts, { cards: overview.artifacts, t: t }) : null,
        tab === 'trace' ? h(OvTrace, { trace: overview.trace, t: t }) : null,
        tab === 'baselines' ? h(OvBaselines, { baselines: overview.baselines, t: t }) : null,
      );
    }

    function Panel() {
      const rootRef = React.useRef(null);
      const hostTheme = useHostTheme(rootRef);
      const [state, setState] = React.useState(null);
      const [view, setView] = React.useState('requester');
      const [error, setError] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [overview, setOverview] = React.useState(null);
      const [overviewError, setOverviewError] = React.useState(null);
      // 用户指令 2026-12-29：刷新与状态版本解耦——刷新只做即时重取（refreshTick 触发总览重取）。
      const [refreshTick, setRefreshTick] = React.useState(0);
      const [workspace, setWorkspace] = React.useState(null);
      const [workspaceError, setWorkspaceError] = React.useState(null);
      // 激活项目（2026-12-26 缺陷修复 2/3/4）：下拉显示、双视图取数、删除目标共同跟随；持久化跨重载。
      const [activeProjectId, setActiveProjectIdState] = React.useState(readActiveProject);
      const setActiveProject = React.useCallback(id => {
        writeActiveProject(id);
        setActiveProjectIdState(id);
      }, []);
      // 激活项目自愈（用户指令 2026-12-26 缺陷修复 2/3）：激活项目不可解析（如登记已删除）时切回主工程，
      // 避免陈旧 id 令全部 /sf/* 取数 404、错误与旧项目数据残留。
      const healStaleProject = React.useCallback(() => {
        writeActiveProject('');
        setActiveProjectIdState('');
      }, []);
      React.useEffect(() => {
        let stopped = false;
        const load = async () => {
          try {
            const next = await fetchState(activeProjectId);
            if (!stopped) { setState(next); setError(null); }
          } catch (err) {
            if (stopped) return;
            if (isUnknownProjectError(err)) { healStaleProject(); return; }
            setError(String(err && err.message ? err.message : err));
          }
        };
        load();
        const timer = setInterval(load, 5000);
        return () => { stopped = true; clearInterval(timer); };
      }, [activeProjectId]);
      // 需求提出者工作区数据（CR-004）：仅在需求者视图激活时轮询 /sf/workspace（Host 只读聚合；项目感知）。
      const reloadWorkspace = React.useCallback(async () => {
        try {
          const next = await fetchWorkspace(activeProjectId);
          setWorkspace(next);
          setWorkspaceError(null);
        } catch (err) {
          if (isUnknownProjectError(err)) { healStaleProject(); return; }
          setWorkspaceError(String(err && err.message ? err.message : err));
        }
      }, [activeProjectId, healStaleProject]);
      React.useEffect(() => {
        if (view !== 'requester') return undefined;
        reloadWorkspace();
        const timer = setInterval(reloadWorkspace, 5000);
        return () => clearInterval(timer);
      }, [view, reloadWorkspace]);
      // 过程总览数据（CR-003）：仅在工程视图激活时轮询 /sf/overview（Host 只读聚合；项目感知——缺陷修复 4）。
      React.useEffect(() => {
        if (view !== 'engineering') return undefined;
        let stopped = false;
        const loadOverview = async () => {
          try {
            const next = await fetchOverview(activeProjectId);
            if (!stopped) { setOverview(next); setOverviewError(null); }
          } catch (err) {
            if (stopped) return;
            if (isUnknownProjectError(err)) { healStaleProject(); return; }
            setOverviewError(String(err && err.message ? err.message : err));
          }
        };
        loadOverview();
        const timer = setInterval(loadOverview, 5000);
        return () => { stopped = true; clearInterval(timer); };
      }, [view, activeProjectId, refreshTick]);
      const translate = React.useCallback(key => {
        const lang = typeof navigator !== 'undefined' && navigator.language && navigator.language.startsWith('zh') ? 'zh' : 'en';
        const table = DICT[lang] || DICT.zh;
        return table[key] !== undefined ? table[key] : (DICT.zh[key] !== undefined ? DICT.zh[key] : key);
      }, []);
      const onAction = React.useCallback(async (action, payload) => {
        setBusy(true);
        try {
          // 缺陷修复（2026-12-29 导出 MD internal）：所有动作默认携带工作区/激活项目——服务端按 ws/projectId 解析目标运行时。
          const result = await postAction(action, Object.assign({
            ws: readWsPath() || undefined,
            projectId: activeProjectId || undefined,
          }, payload || {}));
          if (result && result.ok === false) setError(result.error || 'action failed');
          // 重取失败不掩盖动作结果（缺陷修复 2）：删除项目后旧 activeProjectId 不可解析（404），
          // 动作本身已成功；unknown-project 触发自愈，其余失败由轮询 effect 重取。
          try {
            setState(await fetchState(activeProjectId));
          } catch (err) {
            if (isUnknownProjectError(err)) healStaleProject();
          }
          return result;
        } catch (err) {
          setError(String(err && err.message ? err.message : err));
          return { ok: false };
        } finally {
          setBusy(false);
        }
      }, [activeProjectId]);
      // 用户指令 2026-12-29：刷新按钮=纯即时重取（state/workspace/总览），不再经 refresh 动作递增状态版本。
      const onRefresh = React.useCallback(async () => {
        try {
          setState(await fetchState(activeProjectId));
          setError(null);
        } catch (err) {
          if (isUnknownProjectError(err)) healStaleProject();
          else setError(String(err && err.message ? err.message : err));
        }
        if (view === 'requester') await reloadWorkspace();
        setRefreshTick(n => n + 1);
      }, [activeProjectId, reloadWorkspace, view, healStaleProject]);
      const t = translate;
      return h('div', { className: 'sf-root', ref: rootRef, 'data-sf-theme': hostTheme },
        h('style', null, CSS),
        h('div', { className: 'sf-head' },
          h('div', { className: 'sf-head-left' },
            h('span', { className: 'sf-logo-sm' }, h(SfIcon)),
            h('span', { className: 'sf-title' }, t('title')),
            h('div', { className: 'sf-toggle' },
              h('button', { 'data-active': view === 'requester' ? '1' : '0', onClick: () => setView('requester') }, t('viewRequester')),
              h('button', { 'data-active': view === 'engineering' ? '1' : '0', onClick: () => setView('engineering') }, t('viewEngineering')))),
          h('button', { className: 'sf-btn sf-btn-sm sf-btn-ghost', onClick: onRefresh }, t('refresh'))),
        error ? h('div', { className: 'sf-err' }, t('errorPrefix'), error) : null,
        state === null ? h('div', { className: 'sf-dim' }, t('loading')) :
          state.initialized === false ? h(InitCard, { t: t }) :
            view === 'requester'
              ? h(React.Fragment, null,
                workspaceError ? h('div', { className: 'sf-err' }, t('wsWorkspaceError'),
                  workspaceError === 'NO_ROUTE' ? t('wsNoWorkspace') : workspaceError) : null,
                h(WorkspaceView, {
                  workspace: workspace, state: state, t: t, onAction: onAction, busy: busy,
                  projectId: activeProjectId,
                  onRequesterView: () => setView('requester'),
                  onActivateProject: setActiveProject,
                  reloadWorkspace: reloadWorkspace,
                }))
              : h(ProcessOverview, { overview: overview, error: overviewError, t: t }));
    }

    return {
      // workspaces/uiWorkspace：项目跳转链路服务（2026-12-26 缺陷修复——此前未声明导致 ctx 服务不可见、跳转静默失败）。
      // layout：面板导航几何动作。sidebarRight/sidebarRightTabs：右侧边栏导航面与 tab 类型注册表
      // （cordis Context 接口扩展属性，受 inject 门控——未声明读取即抛错致激活失败，用户 console 实证）。
      inject: ['slots', 'locale', 'workspaces', 'uiWorkspace', 'layout', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        dshCtx = ctx; // 项目选择/新建/变更跳转的 DSH 原生链路（workspaces/uiWorkspace）——设计 §3.7；
        // inject 声明保证两服务就绪后才激活（缺失=宿主异常，面板不激活而非静默失败）。
        ctx.effect(() => ctx.locale.register(NS, DICT), 'sf: dictionaries');
        ctx.effect(() => {
          const t = ctx.locale.bind(NS);
          return ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id: PANEL_ID, order: 30, locale: NS, label: () => t('panel'),
          }, SfIcon));
        }, 'sf: sidebar panel icon');
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID, locale: NS,
        }, Panel)), 'sf: main panel');
        // 右侧边栏 tab（用户澄清 2026-12-26：需求提出者视图在右侧边栏加载显示；左侧边栏入口保留不动）：
        // 官方两段注册（dsh-client-ui-sidebar-right README「Extension seats」）：
        // ① 类型声明 ctx.sidebarRightTabs.register —— 必须在 apply 顶层调用：register() 会向调用方 fiber
        //    追加 effect，包源码（src/client/index.ts）警告在 ctx.effect 内调用会「stalls browser boot with
        //    no error at all」——2026-12-26 实测置于 ctx.effect 内致整插件激活挂起、左侧入口一并消失；
        // ② 主体注册到 keyed sidebar.right.pane.tab 槽（key=类型 id），复用 Panel 全视图（双视图+总览）。
        // guide 入口契约（tab-registry.ts SidebarRightGuideEntry）：id + order（必填）+ title thunk。
        // ctx.sidebarRight/sidebarRightTabs 为 cordis Context 接口扩展属性，受模块 inject 门控：
        // 未声明 inject 时读取即抛 "cannot get property without inject"（用户 console 实证 2026-12-26，
        // 曾致整插件激活失败、入口消失）。故模块 inject 声明二者 + package.json inject 保证加载序；
        // 类型注册仍用 effect 外顶层轮询重试兜底（register() 追加 effect 到调用方 fiber，定时器回调内
        // 无 effect 作用域，安全）；始终不可得时如实告警不静默、不拖垮激活。
        const tRight = ctx.locale.bind(NS);
        let disposeRightType = null;
        let rightTabDisposed = false;
        let rightTabAttempts = 0;
        const tryRegisterRightTab = () => {
          if (rightTabDisposed || disposeRightType) return;
          const tabs = dshCtx.sidebarRightTabs;
          if (!tabs || typeof tabs.register !== 'function') {
            if (rightTabAttempts++ < 20) window.setTimeout(tryRegisterRightTab, 300);
            else console.warn('sf: sidebarRightTabs unavailable after retries — right sidebar tab not registered');
            return;
          }
          try {
            disposeRightType = tabs.register({
              id: PANEL_ID,
              kind: PANEL_ID,
              title: () => tRight('panel'),
              guide: [{ id: PANEL_ID, order: 0, title: () => tRight('panel') }],
            });
          } catch (err) {
            console.warn('sf: sidebarRightTabs.register failed — right sidebar tab not registered:', err);
          }
        };
        tryRegisterRightTab();
        ctx.effect(() => {
          const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab', key: PANEL_ID,
          }, Panel));
          return () => {
            rightTabDisposed = true;
            disposeBody();
            if (disposeRightType) disposeRightType();
          };
        }, 'sf: right sidebar tab');
      },
    };
  },
});
