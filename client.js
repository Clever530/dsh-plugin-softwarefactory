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

    // DSH Client 上下文（apply 捕获）——新建项目/项目选择原生链路（设计 §3.7，2026-12-26T15:44 cordis_inspect 核实）：
    // ctx.workspaces.create({path}) → ctx.uiWorkspace.startSession/openWorkspace/connectWorkspace；不可用时优雅降级（服务端登记已生效）。
    let dshCtx = null;

    const DICT = {
      zh: {
        panel: '软件工厂',
        title: '软件工厂 SF',
        stateVersion: '状态版本',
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
        wsCurrentProject: '当前项目',
        wsNewProject: '＋ 新建项目',
        wsProjectNamePlaceholder: '新项目名（工作区根下创建→登记→自动开启新对话）',
        wsCreateProject: '创建',
        wsFlowPosition: '流程位置',
        wsSortMode: '排序',
        wsSortNormal: '常态',
        wsSortChange: '变更态',
        wsChangeDomains: '变更域',
        wsNotStarted: '未进行',
        wsStateOk: '可用',
        wsStateGone: '入口已消失',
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
        wsChangeDomainsTitle: '变更域设置（REQ-035 排序依据）',
        wsChangeDomainsNone: '暂无 CR——变更经工作区新建对话发起（⑥ 变更模块）。',
        wsChangeDomainsSave: '保存变更域',
        wsDialogueHint: '生成/修改/测试等写操作经对话完成（单写者调度 REQ-016）；左侧对话为 DSH 原生会话视图。',
        wsWorkspaceError: '工作区读取失败：',
        wsNoWorkspace: '宿主未提供 /sf/workspace 路由（请更新插件版本后重载窗口）。',
      },
      en: {
        panel: 'Software Factory',
        title: 'Software Factory',
        stateVersion: 'State version',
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
        wsCurrentProject: 'Current project',
        wsNewProject: '+ New project',
        wsProjectNamePlaceholder: 'New project name (created under workspace root → registered → new conversation)',
        wsCreateProject: 'Create',
        wsFlowPosition: 'Flow position',
        wsSortMode: 'Order',
        wsSortNormal: 'Normal',
        wsSortChange: 'Change mode',
        wsChangeDomains: 'Change domains',
        wsNotStarted: 'Not started',
        wsStateOk: 'Available',
        wsStateGone: 'Entry consumed',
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
        wsChangeDomainsTitle: 'Change domains (REQ-035 ordering basis)',
        wsChangeDomainsNone: 'No CR yet — changes start via a new workspace conversation (module ⑥).',
        wsChangeDomainsSave: 'Save domains',
        wsDialogueHint: 'Generate/modify/test writes happen via dialogue (single-writer REQ-016); left pane is the DSH native session view.',
        wsWorkspaceError: 'Workspace fetch failed: ',
        wsNoWorkspace: 'Host does not serve /sf/workspace (update the plugin and reload the window).',
      },
    };

    async function fetchState() {
      const res = await fetch(API + '/state', { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    async function fetchOverview() {
      const res = await fetch(API + '/overview', { headers: { accept: 'application/json' } });
      if (res.status === 404) throw new Error('NO_ROUTE');
      if (!res.ok) throw new Error('HTTP ' + res.status);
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
    async function fetchWorkspace() {
      const res = await fetch(API + '/workspace', { headers: { accept: 'application/json' } });
      if (res.status === 404) throw new Error('NO_ROUTE');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    async function fetchArtifact(stage) {
      const res = await fetch(API + '/artifact?stage=' + encodeURIComponent(stage), { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }

    const CSS = [
      '.sf-root { display:flex; flex-direction:column; gap:10px; height:100%; overflow:auto;',
      '  padding:12px; font-size:13px; color:var(--dsw-alias-text-primary, inherit); }',
      '.sf-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.sf-title { font-weight:600; font-size:14px; }',
      '.sf-toggle { display:inline-flex; border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4));',
      '  border-radius:8px; overflow:hidden; }',
      '.sf-toggle button { padding:4px 10px; border:0; cursor:pointer; font-size:12px;',
      '  background:transparent; color:inherit; }',
      '.sf-toggle button[data-active="1"] { background:var(--dsw-alias-bg-active, rgba(128,128,128,.25)); }',
      '.sf-sec { border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3));',
      '  border-radius:10px; padding:8px 10px; }',
      '.sf-sec h4 { margin:0 0 6px; font-size:12px; opacity:.75; font-weight:600; }',
      '.sf-row { display:flex; gap:6px; align-items:baseline; flex-wrap:wrap; padding:2px 0; }',
      '.sf-chip { display:inline-block; padding:1px 7px; border-radius:999px; font-size:11px;',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4)); }',
      '.sf-chip[data-ok="1"] { border-color:rgba(52,211,153,.7); }',
      '.sf-chip[data-ok="0"] { border-color:rgba(248,113,113,.7); }',
      '.sf-btn { padding:3px 10px; border-radius:8px; cursor:pointer; font-size:12px;',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4));',
      '  background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.12)); color:inherit; }',
      '.sf-input { width:100%; box-sizing:border-box; border-radius:8px; padding:6px;',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4));',
      '  background:transparent; color:inherit; resize:vertical; min-height:48px; }',
      '.sf-dim { opacity:.65; }',
      '.sf-err { color:rgb(248,113,113); }',
      // ===== 过程总览（v0.6 定稿布局；主题自适应：表面/边框用宿主令牌，强调色保留定稿色相；与基础类冲突者以 .sf-ov 作用域覆盖） =====
      '.sf-ov { display:flex; flex-direction:column; gap:12px; }',
      '.sf-ov .sf-btn { border-radius:6px; font-family:inherit; padding:3px 10px; }',
      '.sf-ov .sf-btn.active { background:rgba(37,99,235,.15); border-color:rgba(37,99,235,.5); color:#3b82f6; font-weight:600; }',
      '.sf-ov .sf-btn:disabled { opacity:.5; cursor:default; }',
      '.sf-card { background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.06));',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:12px; padding:14px 18px; }',
      '.sf-topbar { display:flex; justify-content:space-between; align-items:center; gap:16px; flex-wrap:wrap; }',
      '.sf-brand { display:flex; align-items:center; gap:12px; }',
      '.sf-logo { width:42px; height:42px; border-radius:10px; background:linear-gradient(135deg,#2563eb,#7c3aed);',
      '  color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:16px; letter-spacing:.5px; flex-shrink:0; }',
      '.sf-title-lg { font-size:17px; font-weight:700; }',
      '.sf-subtitle { font-size:12px; opacity:.6; }',
      '.sf-chips { display:flex; gap:6px; flex-wrap:wrap; }',
      '.sf-ov .sf-chip { font-size:12px; padding:3px 10px; border-radius:999px; white-space:nowrap;',
      '  background:rgba(128,128,128,.1); border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); }',
      '.sf-ov .sf-chip[data-kind="state"] { background:rgba(37,99,235,.12); border-color:rgba(37,99,235,.4); color:#3b82f6; font-weight:600; }',
      '.sf-ov .sf-chip[data-kind="warn"] { background:rgba(217,119,6,.12); border-color:rgba(217,119,6,.4); color:#d97706; font-weight:600; }',
      '.sf-sm { display:flex; align-items:center; gap:0; flex-wrap:wrap; }',
      '.sf-sm-node { display:flex; flex-direction:column; align-items:center; gap:4px; min-width:96px; }',
      '.sf-sm-dot { width:26px; height:26px; border-radius:50%; border:2px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.35));',
      '  display:flex; align-items:center; justify-content:center; font-size:12px; opacity:.8; background:transparent; }',
      '.sf-sm-node.done .sf-sm-dot { background:rgba(5,150,105,.15); border-color:#059669; color:#059669; opacity:1; }',
      '.sf-sm-node.current .sf-sm-dot { background:#2563eb; border-color:#2563eb; color:#fff; font-weight:700; opacity:1;',
      '  box-shadow:0 0 0 4px rgba(37,99,235,.18); }',
      '.sf-sm-name { font-size:12px; opacity:.6; }',
      '.sf-sm-node.done .sf-sm-name, .sf-sm-node.current .sf-sm-name { font-weight:600; opacity:1; }',
      '.sf-sm-sub { font-size:11px; color:#d97706; min-height:14px; }',
      '.sf-sm-link { flex:1; height:2px; background:var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); min-width:18px; margin:0 2px 20px; }',
      '.sf-sm-link.done { background:#059669; }',
      '.sf-todo-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }',
      '.sf-todo-head h2 { font-size:15px; margin:0; }',
      '.sf-lv1 { font-size:11px; color:#3b82f6; background:rgba(37,99,235,.12); border:1px solid rgba(37,99,235,.35);',
      '  border-radius:999px; padding:1px 8px; margin-left:6px; vertical-align:2px; font-weight:600; }',
      '.sf-todo-group { margin-bottom:10px; }',
      '.sf-todo-group-head { display:flex; align-items:center; gap:8px; margin-bottom:4px; font-size:13px; font-weight:600; }',
      '.sf-todo-count { font-size:11px; border-radius:999px; padding:0 7px; background:rgba(128,128,128,.15); }',
      '.sf-todo-item { display:flex; gap:8px; align-items:baseline; padding:5px 8px; border-radius:8px; cursor:pointer;',
      '  border:1px solid transparent; font-size:12.5px; }',
      '.sf-todo-item:hover { background:rgba(128,128,128,.08); }',
      '.sf-todo-item.open { border-color:rgba(37,99,235,.4); background:rgba(37,99,235,.08); }',
      '.sf-todo-item.warn { color:#d97706; }',
      '.sf-todo-item.info { color:#3b82f6; }',
      '.sf-todo-dot { width:7px; height:7px; border-radius:50%; background:currentColor; flex-shrink:0; transform:translateY(-1px); }',
      '.sf-todo-detail { display:none; margin:2px 8px 6px 23px; font-size:12px; border-left:2px solid rgba(37,99,235,.4); padding:2px 10px; }',
      '.sf-todo-detail.open { display:block; }',
      '.sf-todo-detail div { padding:2px 0; }',
      '.sf-todo-empty { font-size:12px; opacity:.55; padding:2px 8px; }',
      '.sf-tabs { display:flex; gap:6px; border-bottom:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); padding-bottom:8px; flex-wrap:wrap; }',
      '.sf-tab { border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); background:transparent; color:inherit;',
      '  border-radius:8px; padding:5px 14px; font-size:13px; cursor:pointer; font-family:inherit; }',
      '.sf-tab.active { background:rgba(37,99,235,.12); border-color:rgba(37,99,235,.5); color:#3b82f6; font-weight:600; }',
      '.sf-art-grid { display:flex; flex-direction:column; gap:12px; margin-top:10px; }',
      '.sf-art-card { background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.06));',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:12px; padding:14px 18px; }',
      '.sf-art-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px; }',
      '.sf-art-stage { font-family:Consolas,monospace; font-weight:800; font-size:14px; color:#3b82f6;',
      '  background:rgba(37,99,235,.12); border-radius:8px; padding:2px 8px; }',
      '.sf-art-name { font-size:15px; font-weight:700; }',
      '.sf-st { font-size:11.5px; border-radius:999px; padding:2px 9px; font-weight:600; margin-left:auto; white-space:nowrap; }',
      '.sf-st-frozen { background:rgba(5,150,105,.14); color:#059669; }',
      '.sf-st-warn { background:rgba(217,119,6,.14); color:#d97706; }',
      '.sf-st-none { background:rgba(128,128,128,.14); opacity:.7; }',
      '.sf-brief { margin:0 0 10px; padding-left:18px; font-size:12.5px; }',
      '.sf-brief li { margin:2px 0; }',
      '.sf-art-items-label { font-size:12px; font-weight:600; opacity:.7; margin-bottom:6px; }',
      '.sf-art-items { display:flex; flex-direction:column; max-height:214px; overflow:auto; }',
      '.sf-art-row { display:flex; align-items:center; gap:8px; padding:5px 8px; border-radius:8px; cursor:pointer; font-size:12.5px; }',
      '.sf-art-row:hover { background:rgba(128,128,128,.08); }',
      '.sf-art-row.sel { background:rgba(37,99,235,.1); }',
      '.sf-art-code { font-family:Consolas,monospace; font-weight:700; font-size:11.5px; color:#3b82f6; white-space:nowrap; }',
      '.sf-art-nm { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
      '.sf-art-grp { font-size:10.5px; opacity:.55; white-space:nowrap; }',
      // v0.6 定稿（用户确认稿）：条目详情 = 竖排磁贴竖轴（118px）+ 详情框（idhead/✕退出 + idtext + issrc），
      // 打开详情时卡内条目列表/标签/简述说明隐藏，内容区整体切换为预览形态（v0.6 .art-card.idetail 规则）。
      '.sf-art-detail { display:flex; gap:12px; margin-top:4px; }',
      '.sf-art-rail { display:flex; flex-direction:column; gap:6px; width:118px; flex-shrink:0;',
      '  max-height:214px; overflow-y:auto; padding-right:4px; }',
      '.sf-art-tile { border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); border-radius:8px;',
      '  background:transparent; cursor:pointer; padding:4px 8px; font-family:inherit; text-align:left; width:100%; color:inherit; }',
      '.sf-art-tile:hover { border-color:rgba(37,99,235,.5); }',
      '.sf-art-tile .c { font-family:Consolas,monospace; font-weight:700; font-size:11.5px; opacity:.65;',
      '  display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.sf-art-tile .n { font-size:10.5px; opacity:.65; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }',
      '.sf-art-tile.active { border-color:rgba(37,99,235,.5); background:rgba(37,99,235,.08); }',
      '.sf-art-tile.active .c { color:#3b82f6; opacity:1; }',
      '.sf-art-body { flex:1; min-width:0; max-height:214px; overflow-y:auto;',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25));',
      '  border-radius:8px; padding:10px 14px; background:rgba(128,128,128,.05); }',
      '.sf-art-idhead { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:6px; }',
      '.sf-art-idhead .t { font-size:13.5px; font-weight:700; }',
      '.sf-art-idhead .t b { color:#3b82f6; font-family:Consolas,monospace; margin-right:6px; }',
      '.sf-art-idhead .grp { font-weight:400; opacity:.6; font-size:12px; }',
      '.sf-art-close { border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); border-radius:8px;',
      '  padding:3px 10px; font-size:12px; cursor:pointer; font-family:inherit; background:transparent; color:inherit; }',
      '.sf-art-close:hover { border-color:rgba(248,113,113,.6); color:rgb(248,113,113); }',
      '.sf-art-idtext { font-size:13px; }',
      '.sf-art-issrc { margin-top:8px; font-size:11.5px; opacity:.55; }',
      '.sf-art-issrc code { font-family:Consolas,monospace; }',
      '.sf-art-card.idetail .sf-art-items-label, .sf-art-card.idetail .sf-art-items,',
      '.sf-art-card.idetail .sf-art-note { display:none; }',
      '.sf-entry { display:flex; gap:8px; padding:3px 0; font-size:12.5px; align-items:baseline; }',
      '.sf-el { flex-shrink:0; font-weight:600; opacity:.65; min-width:64px; }',
      '.sf-ev { min-width:0; word-break:break-all; }',
      '.sf-art-note { font-size:12px; opacity:.65; margin-top:8px; border-top:1px dashed var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); padding-top:6px; }',
      '.sf-art-src { font-size:11px; opacity:.5; margin-top:4px; font-family:Consolas,monospace; word-break:break-all; }',
      '.sf-art-empty { font-size:12.5px; opacity:.55; padding:6px 2px; }',
      '.sf-trace-detail { background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.06));',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:12px; padding:12px 16px; margin-bottom:10px; }',
      '.sf-td-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:6px; }',
      '.sf-td-id { font-family:Consolas,monospace; font-weight:800; font-size:14px; }',
      '.sf-td-status { font-size:11px; border-radius:999px; padding:1px 8px; background:rgba(128,128,128,.14); }',
      '.sf-td-desc { font-size:12.5px; margin-bottom:4px; }',
      '.sf-td-src { font-size:11px; opacity:.5; font-family:Consolas,monospace; word-break:break-all; }',
      '.sf-rel-chips { display:flex; flex-wrap:wrap; gap:5px; margin-top:6px; }',
      '.sf-rel-chip { font-size:11.5px; border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); border-radius:999px;',
      '  padding:2px 8px; cursor:pointer; background:transparent; color:inherit; font-family:inherit; }',
      '.sf-rel-chip:hover { border-color:#3b82f6; color:#3b82f6; }',
      '.sf-rel-chip em { font-style:normal; opacity:.55; margin-right:3px; }',
      '.sf-trace-canvas { background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.06));',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:12px; padding:10px; overflow:auto; }',
      '.sf-trace-tools { display:flex; align-items:center; gap:14px; flex-wrap:wrap; padding:4px 8px 8px; font-size:12.5px; opacity:.8; }',
      '.sf-trace-tools label { display:flex; align-items:center; gap:5px; cursor:pointer; }',
      '.sf-legend { display:flex; gap:10px; flex-wrap:wrap; padding:0 8px 6px; }',
      '.sf-legend span { display:flex; align-items:center; gap:4px; font-size:11.5px; opacity:.7; }',
      '.sf-legend i { width:10px; height:10px; border-radius:50%; display:inline-block; }',
      '.sf-ov svg { width:100%; height:auto; display:block; min-width:1080px; }',
      '.sf-g-col { font-size:13px; font-weight:700; fill:currentColor; opacity:.5; }',
      '.sf-g-node { cursor:pointer; transition:opacity .18s; }',
      '.sf-g-node text { font-size:12px; fill:currentColor; pointer-events:none; }',
      '.sf-g-node.major text { font-size:13px; font-weight:700; }',
      '.sf-g-edge { stroke:#94a3b8; stroke-width:1.2; opacity:.4; transition:all .18s; fill:none; }',
      '.sf-g-edge.planned { stroke-dasharray:5 4; }',
      '.sf-g-edge.bl-ink { opacity:.16; }',
      '.sf-g-edge.hl { stroke-width:2.4; opacity:1; }',
      '.sf-g-dim { opacity:.1; }',
      '.sf-g-edge.bl-ink.sf-g-dim { opacity:.05; }',
      '.sf-trace-hint { font-size:12px; opacity:.7; margin-top:10px; padding:8px 10px; background:rgba(37,99,235,.08); border-radius:8px; }',
      '.sf-bl-wrap { display:flex; gap:20px; align-items:flex-start; margin-top:4px; }',
      '.sf-bl-axis { display:flex; flex-direction:column; gap:8px; width:210px; flex-shrink:0; position:relative; padding:2px 0; }',
      '.sf-bl-axis::before { content:""; position:absolute; left:16px; top:12px; bottom:12px; width:2px;',
      '  background:var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); }',
      '.sf-bl-axis-node { position:relative; display:flex; flex-direction:row; align-items:center; gap:8px; background:none;',
      '  border:none; cursor:pointer; padding:2px 6px 2px 0; font-family:inherit; text-align:left; border-radius:8px; color:inherit; }',
      '.sf-bl-axis-node:hover { background:rgba(128,128,128,.08); }',
      '.sf-bl-dot { width:14px; height:14px; border-radius:50%; background:transparent; border:3px solid #94a3b8; margin-left:10px; z-index:1; flex-shrink:0; }',
      '.sf-bl-axis-node.current .sf-bl-dot { border-color:#059669; }',
      '.sf-bl-axis-node.active .sf-bl-dot { border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.18); }',
      '.sf-bl-ver { font-family:Consolas,monospace; font-weight:800; font-size:13.5px; opacity:.75; }',
      '.sf-bl-axis-node.active .sf-bl-ver { color:#3b82f6; opacity:1; }',
      '.sf-bl-axis-node.current .sf-bl-ver { color:#059669; opacity:1; }',
      '.sf-bl-date { font-size:11px; opacity:.55; }',
      '.sf-bl-content { flex:1; min-width:0; border-left:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); padding-left:20px; }',
      '.sf-bl-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:6px; }',
      '.sf-bl-id { font-size:18px; font-weight:800; font-family:Consolas,monospace; }',
      '.sf-sha { font-family:Consolas,monospace; font-size:11px; opacity:.55; }',
      '.sf-diff-box { background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.06));',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:12px; padding:14px 18px; margin-bottom:12px; }',
      '.sf-diff-row { display:flex; gap:10px; padding:6px 0; border-bottom:1px dashed var(--dsw-alias-border-secondary, rgba(128,128,128,.25));',
      '  font-size:13px; flex-wrap:wrap; }',
      '.sf-diff-row:last-child { border-bottom:none; }',
      '.sf-diff-tag { font-family:Consolas,monospace; font-weight:700; color:#3b82f6; white-space:nowrap; }',
      '.sf-stage-note { font-size:12px; opacity:.65; margin:8px 0; }',
      '.sf-stage-entries { margin-top:10px; }',
      '.sf-stage-entries .sf-entry { border-bottom:1px dashed var(--dsw-alias-border-secondary, rgba(128,128,128,.2)); padding:5px 0; }',
      '.sf-stage-entries .sf-entry:last-child { border-bottom:none; }',
      '.sf-ev-ok { color:#059669; }',
      '.sf-ev-warn { color:#d97706; }',
      '.sf-ev-info { color:#3b82f6; }',
      // ===== 需求提出者工作区（CR-004；预览 v0.2 布局；复用宿主令牌与 .sf-ov 基础类） =====
      '.sf-ws { display:flex; flex-direction:column; gap:12px; }',
      '.sf-ws-bar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
      '.sf-ws-bar select { border-radius:8px; padding:4px 8px; border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4));',
      '  background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.12)); color:inherit; font-size:12px; max-width:220px; }',
      '.sf-ws-bar input { border-radius:8px; padding:4px 8px; border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4));',
      '  background:transparent; color:inherit; font-size:12px; min-width:180px; }',
      '.sf-ws-chips { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }',
      '.sf-ws-card { background:var(--dsw-alias-bg-secondary, rgba(128,128,128,.06));',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:12px; padding:12px 16px; }',
      '.sf-ws-card h4 { margin:0 0 6px; font-size:13px; font-weight:700; display:flex; align-items:center; gap:8px; }',
      '.sf-ws-card .sf-ws-note { font-size:12px; opacity:.65; margin:4px 0; }',
      '.sf-ws-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:6px; }',
      '.sf-ws-state { font-size:11px; padding:1px 8px; border-radius:999px; border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.4)); }',
      '.sf-ws-state[data-s="ok"] { border-color:rgba(52,211,153,.7); color:#34d399; }',
      '.sf-ws-state[data-s="gone"] { border-color:rgba(128,128,128,.5); opacity:.7; }',
      '.sf-ws-state[data-s="pending"] { border-color:rgba(37,99,235,.6); color:#3b82f6; }',
      '.sf-ws-state[data-s="none"] { opacity:.6; }',
      '.sf-ws-hidden-bar { font-size:12px; opacity:.7; padding:6px 10px; border-radius:8px;',
      '  border:1px dashed var(--dsw-alias-border-secondary, rgba(128,128,128,.35)); }',
      '.sf-ws-matrix { display:flex; flex-direction:column; gap:4px; }',
      '.sf-ws-matrix-row { display:flex; gap:8px; align-items:baseline; font-size:12px; flex-wrap:wrap; }',
      '.sf-ws-matrix-row b { min-width:72px; }',
      '.sf-ws-modal-mask { position:fixed; inset:0; background:rgba(0,0,0,.45); display:flex; align-items:center;',
      '  justify-content:center; z-index:1000; }',
      '.sf-ws-modal { background:var(--dsw-alias-bg-primary, #fff); border-radius:12px; padding:14px 18px;',
      '  max-width:min(860px, 92vw); max-height:86vh; display:flex; flex-direction:column; gap:8px;',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3)); }',
      '.sf-ws-modal-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }',
      '.sf-ws-modal-head .sf-ws-modal-title { font-weight:700; font-size:14px; }',
      '.sf-ws-modal-body { overflow:auto; flex:1; }',
      '.sf-ws-modal-body pre { white-space:pre-wrap; word-break:break-word; margin:0; font-family:inherit;',
      '  border:1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25)); border-radius:8px; padding:10px; }',
      '.sf-ws-filetabs { display:flex; gap:6px; flex-wrap:wrap; }',
      '.sf-ws-check { display:flex; gap:6px; align-items:center; font-size:12px; }',
    ].join('\n');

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
    // 查看动作 → 阶段（/sf/artifact 内容源）；变更域弹窗由 ⑥ 变更模块触发。
    const WS_VIEW_STAGE = { 'req-view': 'S01', 'design-view': 'S02', 'code-view': 'S03', 'test-cases-view': 'S04', 'test-results': 'S04' };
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

    /** 查看视图（REQ-029/030「可全部缩放」）：产物内容 50%~200% 缩放 + 按需导出（REQ-019）。 */
    function ZoomModal(props) {
      const t = props.t;
      const [files, setFiles] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [zoom, setZoom] = React.useState(100);
      const [selected, setSelected] = React.useState(0);
      React.useEffect(() => {
        let stopped = false;
        fetchArtifact(props.stage)
          .then(data => { if (!stopped) { setFiles(data.files || []); setError(null); } })
          .catch(err => { if (!stopped) setError(String(err && err.message ? err.message : err)); });
        return () => { stopped = true; };
      }, [props.stage]);
      const file = files && files.length > 0 ? files[Math.min(selected, files.length - 1)] : null;
      const type = file ? exportTypeOf(file.name) : null;
      return h('div', { className: 'sf-ws-modal-mask', onClick: props.onClose },
        h('div', { className: 'sf-ws-modal', onClick: ev => ev.stopPropagation() },
          h('div', { className: 'sf-ws-modal-head' },
            h('span', { className: 'sf-ws-modal-title' }, t('wsZoomTitle'), ' · ', props.stage),
            h('span', { className: 'sf-dim' }, t('wsZoom'), ':'),
            h('input', { type: 'range', min: 50, max: 200, step: 10, value: zoom, onChange: ev => setZoom(Number(ev.target.value)) }),
            h('span', null, zoom, '%'),
            h('button', { className: 'sf-btn', onClick: () => setZoom(100) }, t('wsZoomReset')),
            file && type && exportIdOf(file.name) ? h('button', {
              className: 'sf-btn', disabled: props.busy,
              onClick: () => props.onAction('export-markdown', {
                recordType: type, id: exportIdOf(file.name), version: file.version, exporter: 'requester-workspace',
              }),
            }, t('exportMd')) : null,
            h('button', { className: 'sf-btn', onClick: props.onClose }, t('wsZoomClose'))),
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

    /** 变更域设置（REQ-035）：勾选域 → CR.domains → 服务端重排序（保存后工作区重读）。 */
    function ChangeDomainsModal(props) {
      const t = props.t;
      const active = (props.changes || []).filter(c => c.status !== 'closed' && c.status !== 'rejected' && c.status !== 'cancelled');
      const [crId, setCrId] = React.useState(active.length > 0 ? active[0].crId : '');
      const [domains, setDomains] = React.useState([]);
      const options = ['requirement', 'design', 'code', 'test', 'acceptance'];
      const toggle = id => setDomains(prev => (prev.includes(id) ? prev.filter(d => d !== id) : prev.concat(id)));
      return h('div', { className: 'sf-ws-modal-mask', onClick: props.onClose },
        h('div', { className: 'sf-ws-modal', onClick: ev => ev.stopPropagation() },
          h('div', { className: 'sf-ws-modal-head' },
            h('span', { className: 'sf-ws-modal-title' }, t('wsChangeDomainsTitle')),
            h('button', { className: 'sf-btn', onClick: props.onClose }, t('wsZoomClose'))),
          active.length === 0 ? h('div', { className: 'sf-dim' }, t('wsChangeDomainsNone')) :
            h(React.Fragment, null,
              h('div', { className: 'sf-ws-bar' },
                h('select', { value: crId, onChange: ev => setCrId(ev.target.value) },
                  active.map(c => h('option', { key: c.crId, value: c.crId }, c.crId, ' · ', c.title, ' · ', c.status)))),
              h('div', { className: 'sf-ws-actions' },
                options.map(id => h('label', { key: id, className: 'sf-ws-check' },
                  h('input', { type: 'checkbox', checked: domains.includes(id), onChange: () => toggle(id) }),
                  WHITELIST_LABELS[id] || id))),
              h('div', { className: 'sf-ws-actions' },
                h('button', {
                  className: 'sf-btn', disabled: props.busy || !crId,
                  onClick: async () => { await props.onAction('set-cr-domains', { crId: crId, domains: domains }); props.onClose(); },
                }, t('wsChangeDomainsSave'))))));
    }

    /** 需求提出者工作区主视图（设计 §3.7；预览 v0.2——演示控制项不随产品发布）。 */
    function WorkspaceView(props) {
      const ws = props.workspace;
      const t = props.t;
      const onAction = props.onAction;
      const [zoomStage, setZoomStage] = React.useState(null);
      const [showDomains, setShowDomains] = React.useState(false);
      const [newName, setNewName] = React.useState('');
      const [projMsg, setProjMsg] = React.useState(null);
      if (!ws) return h('div', { className: 'sf-dim' }, t('wsZoomLoading'));
      const modulesById = {};
      for (const m of ws.modules || []) modulesById[m.id] = m;
      const hidden = (ws.modules || []).filter(m => !m.visible);
      const stateLabels = { ok: t('wsStateOk'), gone: t('wsStateGone'), none: t('wsStateNone'), pending: t('wsStatePending') };
      const items = (props.state && props.state.workItems) || [];
      const currentWi = items.length > 0 ? items[items.length - 1] : null;

      // 新建项目（REQ-026/SC-017）：服务端建目录骨架+登记 → DSH 原生链路开启绑定工作区的新对话。
      const onNewProject = async () => {
        const name = newName.trim();
        if (!name) return;
        const result = await onAction('create-project', { name: name });
        if (result && result.ok && result.project) {
          setNewName('');
          setProjMsg(result.project.projectId + ' → ' + result.project.rootPath);
          try {
            if (dshCtx && dshCtx.workspaces && typeof dshCtx.workspaces.create === 'function') {
              const view = await dshCtx.workspaces.create({ path: result.project.rootPath });
              const wsId = view && (view.workspaceId || view.id);
              if (wsId && dshCtx.uiWorkspace && typeof dshCtx.uiWorkspace.startSession === 'function') {
                dshCtx.uiWorkspace.startSession(wsId, {});
              }
            }
          } catch (err) { /* 链路不可用不阻断——项目已创建并登记（服务端审计已记） */ }
        } else {
          setProjMsg(String((result && result.message) || 'create failed'));
        }
      };

      // 项目选择（REQ-026）：服务端更新 lastOpenedAt+审计 → DSH 原生切换工作区。
      const onSelectProject = async (projectId) => {
        if (!projectId) return;
        const result = await onAction('select-project', { projectId: projectId });
        if (result && result.ok && result.project) {
          setProjMsg(null);
          try {
            if (dshCtx && dshCtx.workspaces && typeof dshCtx.workspaces.create === 'function') {
              const view = await dshCtx.workspaces.create({ path: result.project.rootPath });
              const wsId = view && (view.workspaceId || view.id);
              if (wsId && dshCtx.uiWorkspace && typeof dshCtx.uiWorkspace.openWorkspace === 'function') {
                await dshCtx.uiWorkspace.openWorkspace(wsId);
              }
            }
          } catch (err) { /* 优雅降级：服务端选择已记录，用户可手动导航 */ }
        }
      };

      return h('div', { className: 'sf-ws' },
        // 项目选择栏（REQ-026）
        h('div', { className: 'sf-ws-bar' },
          h('b', null, t('wsCurrentProject'), '：'),
          h('select', {
            value: '',
            onChange: ev => { const v = ev.target.value; ev.target.value = ''; onSelectProject(v); },
          },
            h('option', { value: '', disabled: true }, '— ' + t('wsCurrentProject') + ' —'),
            (ws.projects || []).map(p => h('option', { key: p.projectId, value: p.projectId }, p.name || p.projectId))),
          h('input', {
            value: newName, placeholder: t('wsProjectNamePlaceholder'),
            onChange: ev => setNewName(ev.target.value),
            onKeyDown: ev => { if (ev.key === 'Enter') onNewProject(); },
          }),
          h('button', { className: 'sf-btn', disabled: props.busy || !newName.trim(), onClick: onNewProject }, t('wsCreateProject')),
          projMsg ? h('span', { className: 'sf-dim' }, projMsg) : null),
        // 顶栏 chips（当前项目/流程位置/排序/变更域）
        h('div', { className: 'sf-ws-chips' },
          h('span', { className: 'sf-chip', 'data-kind': 'state' }, t('wsFlowPosition'), '：', ws.currentStage || t('wsStateNone')),
          h('span', { className: 'sf-chip' }, t('wsSortMode'), '：', (ws.activeDomains || []).length > 0 ? t('wsSortChange') : t('wsSortNormal')),
          (ws.activeDomains || []).length > 0
            ? h('span', { className: 'sf-chip' }, t('wsChangeDomains'), '：', ws.activeDomains.join('、'))
            : null,
          h('span', { className: 'sf-dim', style: { fontSize: 11 } }, t('wsDialogueHint'))),
        // 待决定（保留既有功能：人工节点确认——面板按钮=用户本人）
        (props.state && (props.state.pendingHumanNodes || []).length > 0 && currentWi)
          ? h('div', { className: 'sf-ws-card' },
            h('h4', null, t('secDecide')),
            props.state.pendingHumanNodes.map(node => h('div', { key: node.stageId + ':' + node.node, className: 'sf-row' },
              h('span', null, node.stageId, ' · ', node.description),
              h('button', {
                className: 'sf-btn', disabled: props.busy,
                onClick: () => onAction('record-confirmation', {
                  workItemId: currentWi.workItemId, stageId: node.stageId, user: '需求方（面板）',
                }),
              }, t('confirmStage')))))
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
        // 六模块卡片（ws.order 显示序；未进行步骤不渲染卡片）
        (ws.order || []).map(id => {
          const m = modulesById[id];
          if (!m || !m.visible) return null;
          return h('div', { key: m.id, className: 'sf-ws-card' },
            h('h4', null,
              WS_MODULE_NUM[m.id] || '', ' ', m.label, ' ',
              h('span', { className: 'sf-ws-state', 'data-s': m.state }, stateLabels[m.state] || m.state)),
            m.note ? h('div', { className: 'sf-ws-note' }, m.note) : null,
            h('div', { className: 'sf-ws-actions' },
              (m.actions || []).map(a => {
                if (a.kind === 'view' && WS_VIEW_STAGE[a.id]) {
                  return h('button', {
                    key: a.id, className: 'sf-btn', disabled: !a.enabled || props.busy, title: a.note || '',
                    onClick: () => setZoomStage({ stage: WS_VIEW_STAGE[a.id], title: a.label }),
                  }, a.label);
                }
                if (a.id === 'change-new') {
                  return h('button', {
                    key: a.id, className: 'sf-btn', disabled: props.busy, title: a.note || '',
                    onClick: () => setShowDomains(true),
                  }, a.label);
                }
                return h('button', {
                  key: a.id, className: 'sf-btn', disabled: !a.enabled || props.busy,
                  title: a.note || t('wsDialogueHint'),
                }, a.label);
              })));
        }),
        // 未进行提示条（REQ-034：未进行流程不渲染卡片，仅提示条列编号名称）
        hidden.length > 0
          ? h('div', { className: 'sf-ws-hidden-bar' },
            t('wsNotStarted'), '：', hidden.map(m => (WS_MODULE_NUM[m.id] || '') + ' ' + m.label).join(' · '))
          : null,
        // 资料调用权限矩阵（REQ-036 · Q9/Q10 已裁决版）
        h('div', { className: 'sf-ws-card' },
          h('h4', null, t('wsMaterialMatrix')),
          h('div', { className: 'sf-ws-matrix' },
            h('div', { className: 'sf-ws-matrix-row' }, h('b', null, t('wsMatrixInitialChat')), t('wsMatrixInitialChatNote')),
            (ws.materialMatrix || []).map(row => h('div', { key: row.step, className: 'sf-ws-matrix-row' },
              h('b', null, row.label),
              (row.whitelist || []).map(kind => WHITELIST_LABELS[kind] || kind).join('、')))),
          h('div', { className: 'sf-ws-note' }, t('wsMatrixDeniedNote'))),
        // 反馈回流（保留既有功能）
        h('div', { className: 'sf-ws-card' },
          h('h4', null, t('secFeedback')),
          h(FeedbackBox, { t: t, onAction: onAction, busy: props.busy })),
        // 弹窗
        zoomStage
          ? h(ZoomModal, { stage: zoomStage.stage, t: t, onAction: onAction, busy: props.busy, onClose: () => setZoomStage(null) })
          : null,
        showDomains
          ? h(ChangeDomainsModal, { changes: ws.changes, t: t, onAction: onAction, busy: props.busy, onClose: () => setShowDomains(false) })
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
      const children = [];
      nodes.forEach((node, index) => {
        if (index > 0) children.push(h('div', { key: 'link-' + index, className: 'sf-sm-link' + (node.status === 'done' ? ' done' : '') }));
        children.push(h('div', { key: node.state, className: 'sf-sm-node ' + node.status },
          h('div', { className: 'sf-sm-dot' }, node.status === 'done' ? '✓' : node.status === 'current' ? '●' : ''),
          h('div', { className: 'sf-sm-name' }, node.label),
          h('div', { className: 'sf-sm-sub' }, node.note || ''),
        ));
      });
      return h('div', { className: 'sf-sm' }, children);
    }

    // 模块⑤ 待办（REQ-025）：一级页面区块；分组聚合；点击单开详情（依据/来源/说明——v0.4 反馈①）。
    function OvTodoBlock(props) {
      const t = props.t;
      const [openId, setOpenId] = React.useState(null);
      const groups = (props.todos && props.todos.groups) || [];
      const total = groups.reduce((sum, group) => sum + group.items.length, 0);
      return h('div', { className: 'sf-card' },
        h('div', { className: 'sf-todo-head' },
          h('h2', null, t('ovTodoTitle'), h('span', { className: 'sf-lv1' }, t('ovTodoLv1'))),
          h('span', { className: 'sf-dim' }, total === 0 ? t('ovNoTodos') : String(total)),
        ),
        groups.map(group => h('div', { className: 'sf-todo-group', key: group.group },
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
      return h('div', { className: 'sf-art-grid' },
        list.map(card => {
          const items = card.items || [];
          const openCode = open[card.stageId] || null;
          const selIndex = items.findIndex(item => item.code === openCode);
          // v0.6 定稿：同屏仅一张卡处于条目详情态（openItemDetail 先 closeAllItemDetail）。
          const openOnly = code => setOpen(code === openCode ? {} : { [card.stageId]: code });
          return h('div', { className: 'sf-art-card' + (openCode ? ' idetail' : ''), key: card.stageId },
            h('div', { className: 'sf-art-head' },
              h('span', { className: 'sf-art-stage' }, card.stageId),
              h('span', { className: 'sf-art-name' }, card.name),
              h('span', { className: 'sf-st sf-st-' + card.statusKind }, card.status),
            ),
            h('ul', { className: 'sf-brief' }, (card.brief || []).map((line, i) => h('li', { key: i }, line))),
            h('div', { className: 'sf-art-items-label' }, card.itemsLabel || t('ovClickItem')),
            items.length === 0
              ? h('div', { className: 'sf-art-empty' }, t('ovUngenerated'), '——', card.note || '')
              : h('div', { className: 'sf-art-items' },
                items.map(item => h('div', {
                  key: item.code,
                  className: 'sf-art-row' + (openCode === item.code ? ' sel' : ''),
                  onClick: () => openOnly(item.code),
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
                  onClick: () => openOnly(item.code),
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
                    onClick: () => setOpen({}),
                  }, t('ovCloseDetail')),
                ),
                h('div', { className: 'sf-art-idtext' }, items[selIndex].text),
                h('div', { className: 'sf-art-issrc' }, t('ovSrcPrefix') + '：', ' ', h('code', null, items[selIndex].src)),
              ),
            ) : null,
            card.note && items.length > 0 ? h('div', { className: 'sf-art-note' }, card.note) : null,
            h('div', { className: 'sf-art-src' }, t('ovSrcPrefix') + ': ' + (card.src || '—')),
          );
        }),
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

    // 模块③ 基线（REQ-023）：版本轴（默认当前基线——v0.2 反馈①）+ 纳入清单 + 相邻差异；只读。
    function OvBaselines(props) {
      const t = props.t;
      const baselines = props.baselines || {};
      const records = baselines.records || [];
      const [activeId, setActiveId] = React.useState(null);
      const currentId = baselines.current;
      const active = records.find(record => record.id === (activeId || currentId)) || records[records.length - 1] || null;
      if (records.length === 0) return h('div', { className: 'sf-art-empty' }, t('none'));
      return h('div', null,
        h('div', { className: 'sf-diff-box' },
          (baselines.diffs || []).map((diff, index) => h('div', { className: 'sf-diff-row', key: index },
            h('span', { className: 'sf-diff-tag' }, diff.tag), h('span', null, diff.text))),
          h('div', { className: 'sf-diff-row' },
            h('span', { className: 'sf-diff-tag' }, t('ovBaselineCurrent') + '：' + currentId),
            h('span', null, '· ', t('ovViewing') + '：', active ? active.id : '—'),
          ),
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

    function ProcessOverview(props) {
      const t = props.t;
      const [tab, setTab] = React.useState('artifacts');
      if (props.error) {
        return h('div', { className: 'sf-dim' },
          t('ovError'), props.error === 'NO_ROUTE' ? t('ovNoOverview') : String(props.error));
      }
      if (!props.overview) {
        return h('div', { className: 'sf-dim' }, t('ovLoading'));
      }
      const overview = props.overview;
      const tabs = [
        { id: 'artifacts', label: t('modArtifacts') },
        { id: 'trace', label: t('modTrace') },
        { id: 'baselines', label: t('modBaselines') },
        { id: 'stage', label: t('modStage') },
      ];
      return h('div', { className: 'sf-ov' },
        h('div', { className: 'sf-card sf-topbar' },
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
        h('div', { className: 'sf-card' },
          h('div', { className: 'sf-subtitle', style: { marginBottom: 10 } }, t('ovStageLabel')),
          h(OvSmBar, { strip: overview.stageStrip }),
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
        tab === 'stage' ? h(OvStage, { detail: overview.stageDetail, strip: overview.stageStrip, t: t }) : null,
      );
    }

    function Panel() {
      const [state, setState] = React.useState(null);
      const [view, setView] = React.useState('requester');
      const [error, setError] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [overview, setOverview] = React.useState(null);
      const [overviewError, setOverviewError] = React.useState(null);
      const [workspace, setWorkspace] = React.useState(null);
      const [workspaceError, setWorkspaceError] = React.useState(null);
      React.useEffect(() => {
        let stopped = false;
        const load = async () => {
          try {
            const next = await fetchState();
            if (!stopped) { setState(next); setError(null); }
          } catch (err) {
            if (!stopped) setError(String(err && err.message ? err.message : err));
          }
        };
        load();
        const timer = setInterval(load, 5000);
        return () => { stopped = true; clearInterval(timer); };
      }, []);
      // 需求提出者工作区数据（CR-004）：仅在需求者视图激活时轮询 /sf/workspace（Host 只读聚合）。
      React.useEffect(() => {
        if (view !== 'requester') return undefined;
        let stopped = false;
        const loadWorkspace = async () => {
          try {
            const next = await fetchWorkspace();
            if (!stopped) { setWorkspace(next); setWorkspaceError(null); }
          } catch (err) {
            if (!stopped) setWorkspaceError(String(err && err.message ? err.message : err));
          }
        };
        loadWorkspace();
        const timer = setInterval(loadWorkspace, 5000);
        return () => { stopped = true; clearInterval(timer); };
      }, [view]);
      // 过程总览数据（CR-003）：仅在工程视图激活时轮询 /sf/overview（Host 只读聚合）。
      React.useEffect(() => {
        if (view !== 'engineering') return undefined;
        let stopped = false;
        const loadOverview = async () => {
          try {
            const next = await fetchOverview();
            if (!stopped) { setOverview(next); setOverviewError(null); }
          } catch (err) {
            if (!stopped) setOverviewError(String(err && err.message ? err.message : err));
          }
        };
        loadOverview();
        const timer = setInterval(loadOverview, 5000);
        return () => { stopped = true; clearInterval(timer); };
      }, [view]);
      const translate = React.useCallback(key => {
        const lang = typeof navigator !== 'undefined' && navigator.language && navigator.language.startsWith('zh') ? 'zh' : 'en';
        const table = DICT[lang] || DICT.zh;
        return table[key] !== undefined ? table[key] : (DICT.zh[key] !== undefined ? DICT.zh[key] : key);
      }, []);
      const onAction = React.useCallback(async (action, payload) => {
        setBusy(true);
        try {
          const result = await postAction(action, payload);
          if (result && result.ok === false) setError(result.error || 'action failed');
          setState(await fetchState());
          return result;
        } catch (err) {
          setError(String(err && err.message ? err.message : err));
          return { ok: false };
        } finally {
          setBusy(false);
        }
      }, []);
      const t = translate;
      return h('div', { className: 'sf-root' },
        h('style', null, CSS),
        h('div', { className: 'sf-head' },
          h(SfIcon),
          h('span', { className: 'sf-title' }, t('title')),
          h('div', { className: 'sf-toggle' },
            h('button', { 'data-active': view === 'requester' ? '1' : '0', onClick: () => setView('requester') }, t('viewRequester')),
            h('button', { 'data-active': view === 'engineering' ? '1' : '0', onClick: () => setView('engineering') }, t('viewEngineering'))),
          state ? h('span', { className: 'sf-dim' }, t('stateVersion'), ': ', state.stateVersion) : null,
          h('button', { className: 'sf-btn', onClick: () => onAction('refresh', {}) }, t('refresh'))),
        error ? h('div', { className: 'sf-err' }, t('errorPrefix'), error) : null,
        state === null ? h('div', { className: 'sf-dim' }, t('loading')) :
          state.initialized === false ? h('div', { className: 'sf-dim' }, t('notInitialized')) :
            view === 'requester'
              ? h(React.Fragment, null,
                workspaceError ? h('div', { className: 'sf-err' }, t('wsWorkspaceError'),
                  workspaceError === 'NO_ROUTE' ? t('wsNoWorkspace') : workspaceError) : null,
                h(WorkspaceView, { workspace: workspace, state: state, t: t, onAction: onAction, busy: busy }))
              : h(ProcessOverview, { overview: overview, error: overviewError, t: t }));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        dshCtx = ctx; // 新建项目/项目选择的 DSH 原生链路（workspaces/uiWorkspace）——设计 §3.7。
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
      },
    };
  },
});
