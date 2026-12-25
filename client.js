/**
 * Client 入口（bundle 根）：SF 面板最小双视图（Q4 决定）。
 * 需求提出者视图 + 工程视图，共用同一份状态（GET /sf/state，Host 投影，纯 JSON + stateVersion）。
 * 用户动作经 POST /sf/action 与 Agent 工具族共享同一领域服务（一操作两调用方，逻辑只实现一次）。
 * 不用 iframe、不替换应用根；样式用宿主主题令牌（带兜底值）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-softwarefactory',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const API = '/sf';
    const NS = 'dsh-plugin-softwarefactory';
    const PANEL_ID = 'software-factory';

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
      },
    };

    async function fetchState() {
      const res = await fetch(API + '/state', { headers: { accept: 'application/json' } });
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

    function EngineeringView(props) {
      const state = props.state;
      const t = props.t;
      const items = state.workItems || [];
      return h(React.Fragment, null,
        h(Section, { key: 'wi', title: t('secWorkitems') },
          items.length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            items.map(wi => h('div', { key: wi.workItemId, style: { marginBottom: 4 } },
              h('div', { className: 'sf-row' },
                h('b', null, wi.workItemId), ' ', h(Chip, null, wi.state),
                ' ', h('span', { className: 'sf-dim' }, 'stage ', wi.currentStage || '-'),
                ' ', h('span', { className: 'sf-dim' }, wi.riskLevel),
                ' ', h('span', { className: 'sf-dim' }, 'rounds ', (wi.budgetUsed && wi.budgetUsed.rounds) || 0)),
              h('div', { className: 'sf-row' },
                Object.keys(wi.stageStates || {}).map(sid =>
                  h(Chip, { key: sid }, sid + ':' + wi.stageStates[sid])))))),
        h(Section, { key: 'gates', title: t('secGates') },
          (state.gates || []).length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            state.gates.map(gate => h('div', { className: 'sf-row', key: gate.stageId },
              gate.stageId, ' ', h(Chip, { ok: gate.passed }, gate.passed ? 'PASS' : 'FAIL'), ' ',
              h('span', { className: 'sf-dim' }, (gate.items || []).map(item => item.id + ':' + item.status).join(' '))))),
        h(Section, { key: 'runs', title: t('secRuns') },
          (state.runs || []).length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            state.runs.slice(-8).map(run => h('div', { className: 'sf-row', key: run.runId },
              h(Chip, { ok: run.result === 'passed', okFailed: run.result === 'failed' }, run.result), ' ',
              run.runId, ' ', run.kind, ' ',
              h('span', { className: 'sf-dim' }, (run.stageId || '') + ' ' + (run.startedAt || ''))))),
        h(Section, { key: 'reviews', title: t('secReviews') },
          (state.reviews || []).length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            state.reviews.map(op => h('div', { className: 'sf-row', key: op.opinionId },
              h(Chip, null, op.severity), ' ', op.opinionId, ' ', op.stageId || '', ' ',
              h('span', { className: 'sf-dim' }, op.status + ' ' + (op.artifactId || ''))))),
        h(Section, { key: 'changes', title: t('secChanges') },
          (state.changes || []).length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            state.changes.map(cr => h('div', { className: 'sf-row', key: cr.crId },
              h(Chip, null, cr.riskLevel), ' ', cr.crId, ' ',
              h('span', { className: 'sf-dim' }, cr.status + ' ' + (cr.title || ''))))),
        h(Section, { key: 'gaps', title: t('secGaps') },
          (state.gaps || []).length === 0 ? h('div', { className: 'sf-dim' }, t('none')) :
            state.gaps.map((gap, index) => h('div', { className: 'sf-row sf-err', key: String(index) }, gap))));
    }

    function Panel() {
      const [state, setState] = React.useState(null);
      const [view, setView] = React.useState('requester');
      const [error, setError] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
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
              ? h(RequesterView, { state: state, t: t, onAction: onAction, busy: busy })
              : h(EngineeringView, { state: state, t: t }));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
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