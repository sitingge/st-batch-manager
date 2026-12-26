/**
 * SillyTavern 世界书与对话补全预设批量管理面板 UI
 * - 左右双栏工作台：左侧列表常驻可随时点选，右侧支持多标签同时打开多个世界书/预设并查看详细条目与正文
 * - 支持在指定条目之前/之后、顶部/末尾、或按序号位置精准插入新条目（单本/单个或批量）
 * - 严格使用原生 DOM API + textContent 渲染所有数据，杜绝 XSS 注入
 */

import {
  GENERATION_TRIGGERS,
  PRESET_ANCHOR_OPTIONS,
  WORLDBOOK_POSITIONS,
  WORLDBOOK_ROLES,
  WORLDBOOK_SELECTIVE_LOGICS,
  getWorldbookPositionLabel,
  listPresetPromptsOrdered,
  listWorldbookEntriesOrdered,
  validatePresetPromptEditInput,
  validatePresetPromptInput,
  validateWorldbookEntryInput,
} from './rules.js';
import {
  batchAddPresetPrompt,
  batchAddWorldbookEntry,
  batchDeleteOpenAIPresets,
  batchDeleteWorldbooks,
  editPresetPromptEntry,
  editWorldbookEntry,
  exportBackupBundle,
  fetchOpenAIPresetData,
  fetchWorldbookData,
  getExtensionSettings,
  listCharactersWithDetails,
  listOpenAIPresets,
  listWorldbooksWithBindings,
  renameOpenAIPreset,
  renameWorldbook,
  runHostDiagnostics,
  saveExtensionSettings,
} from './host-adapter.js';
import { createCharactersTabController } from './characters-ui.js';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === undefined || val === null) continue;
    if (key === 'className') {
      node.className = val;
    } else if (key === 'text') {
      node.textContent = String(val);
    } else if (key === 'dataset' && typeof val === 'object') {
      for (const [dk, dv] of Object.entries(val)) {
        node.dataset[dk] = String(dv);
      }
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'checked' || key === 'disabled' || key === 'selected') {
      node[key] = Boolean(val);
    } else if (key === 'value') {
      node.value = String(val);
    } else {
      node.setAttribute(key, String(val));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

async function copyTextToClipboard(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(String(text ?? ''));
    return true;
  }
  return false;
}

function getWorldbookRoleLabel(role) {
  const found = WORLDBOOK_ROLES.find((r) => r.value === Number(role));
  return found ? found.label : String(role ?? '默认');
}

function getSelectiveLogicLabel(logic) {
  const found = WORLDBOOK_SELECTIVE_LOGICS.find((l) => l.value === Number(logic));
  return found ? found.label : String(logic ?? 0);
}

export function createBatchManagerModal() {
  const settings = getExtensionSettings();

  const state = {
    open: false,
    busy: false,
    activeTab: 'worldbooks', // 'characters' | 'worldbooks' | 'presets' | 'diagnostics'
    mobilePane: 'list', // 'list' | 'detail' (仅 <=820px 窄屏单栏切换生效)

    worldbooks: [],
    worldbookFilter: 'all', // 'all' | 'bound' | 'primary' | 'extra' | 'unbound'
    worldbookSearch: '',
    selectedWorldbooks: new Set(),
    worldbookPanel: 'none', // 'none' | 'add' | 'delete'
    worldbookInsertDraft: null,
    // 多标签同时打开：Map<name, { data, loading, error, query, expandedUids: Set }>
    openWorldbooks: new Map(),
    activeWorldbookName: null,

    presets: [],
    presetSearch: '',
    selectedPresets: new Set(),
    presetPanel: 'none', // 'none' | 'add' | 'delete'
    presetInsertDraft: null,
    // 多标签同时打开：Map<name, { data, loading, error, query, groupId, expandedIds: Set }>
    openPresets: new Map(),
    activePresetName: null,

    characters: [],
    characterFilter: 'all', // 'all' | 'with_wb' | 'with_regex' | 'with_th'
    characterSearch: '',
    selectedCharacters: new Set(),
    characterPanel: 'none', // 'none' | 'delete'
    characterDeleteMode: 'card_and_worldbook',
    characterDeleteIncludeExtra: false,
    openCharacters: new Map(),
    activeCharacterAvatar: null,

    diagnostics: null,
    logs: [],
    statusBanner: null,
    progressText: '',
  };

  let overlayEl = null;
  let bodyEl = null;
  let tabButtons = {};
  let keydownHandler = null;
  let lastRenderContext = null;

  // 记忆各标签页及详情面板的滚动位置，避免勾选/选中重绘时跳回顶部
  const scrollMemory = {
    listTop: new Map(), // tabId -> scrollTop
    rightTop: new Map(), // rightKey -> scrollTop
    filterLeft: new Map(), // tabId -> scrollLeft
    openTabsLeft: new Map(), // tabId -> scrollLeft
    diagTop: 0,
  };

  function getRightScrollKey(tabId = state.activeTab) {
    if (tabId === 'characters') return `characters:${state.activeCharacterAvatar || '__none__'}`;
    if (tabId === 'worldbooks') return `worldbooks:${state.activeWorldbookName || '__none__'}`;
    if (tabId === 'presets') return `presets:${state.activePresetName || '__none__'}`;
    return tabId;
  }

  function captureScrollPositions() {
    if (!bodyEl || !lastRenderContext) return;
    const { tab, rightKey, mobilePane } = lastRenderContext;

    const listEl = bodyEl.querySelector('.stbm-list');
    // 移动端在 detail 视图时 .stbm-pane-left 被 display:none，此时 scrollTop 为 0，不能覆盖已记忆的列表位置
    if (listEl && listEl.offsetParent !== null) {
      scrollMemory.listTop.set(tab, listEl.scrollTop);
    }

    const rightEl = bodyEl.querySelector('.stbm-pane-right');
    if (rightEl && rightEl.offsetParent !== null) {
      scrollMemory.rightTop.set(rightKey, rightEl.scrollTop);
    }

    const filterEl = bodyEl.querySelector('.stbm-filter-bar');
    if (filterEl && filterEl.offsetParent !== null) {
      scrollMemory.filterLeft.set(tab, filterEl.scrollLeft);
    }

    const openTabsEl = bodyEl.querySelector('.stbm-open-tabs');
    if (openTabsEl && openTabsEl.offsetParent !== null) {
      scrollMemory.openTabsLeft.set(tab, openTabsEl.scrollLeft);
    }

    const diagEl = bodyEl.querySelector('.stbm-diag-scroll');
    if (diagEl && diagEl.offsetParent !== null) {
      scrollMemory.diagTop = diagEl.scrollTop;
    }

    void mobilePane;
  }

  function restoreScrollPositions(options = {}) {
    if (!bodyEl) return;
    const tab = state.activeTab;
    const rightKey = getRightScrollKey(tab);

    const applyOnce = () => {
      if (!bodyEl) return;

      const listEl = bodyEl.querySelector('.stbm-list');
      if (listEl && listEl.offsetParent !== null) {
        listEl.scrollTop = scrollMemory.listTop.get(tab) || 0;
      }

      const rightEl = bodyEl.querySelector('.stbm-pane-right');
      if (rightEl && rightEl.offsetParent !== null) {
        const targetTop = options.scrollRightToTop ? 0 : (scrollMemory.rightTop.get(rightKey) || 0);
        rightEl.scrollTop = targetTop;
        if (options.scrollRightToTop) {
          scrollMemory.rightTop.set(rightKey, 0);
        }
      }

      const filterEl = bodyEl.querySelector('.stbm-filter-bar');
      if (filterEl && filterEl.offsetParent !== null) {
        filterEl.scrollLeft = scrollMemory.filterLeft.get(tab) || 0;
      }

      const openTabsEl = bodyEl.querySelector('.stbm-open-tabs');
      if (openTabsEl && openTabsEl.offsetParent !== null) {
        openTabsEl.scrollLeft = scrollMemory.openTabsLeft.get(tab) || 0;
      }

      const diagEl = bodyEl.querySelector('.stbm-diag-scroll');
      if (diagEl && diagEl.offsetParent !== null) {
        diagEl.scrollTop = scrollMemory.diagTop || 0;
      }
    };

    applyOnce();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(applyOnce);
    }
  }

  function pushLog(title, results) {
    const summary = {
      total: results.length,
      success: results.filter((r) => r.status === 'success').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      error: results.filter((r) => r.status === 'error').length,
    };
    state.logs.unshift({
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      title,
      summary,
      results,
    });
    if (state.logs.length > 30) {
      state.logs.length = 30;
    }
    const bannerType = summary.error > 0 ? (summary.success > 0 ? 'warn' : 'error') : 'success';
    state.statusBanner = {
      type: bannerType,
      title: `${title}：成功 ${summary.success}，跳过 ${summary.skipped}，失败 ${summary.error}（共 ${summary.total} 项）`,
      details: results.slice(0, 12).map((r) => `[${r.status}] ${r.name} — ${r.message}`),
    };
  }

  function setSimpleBanner(type, title, details = []) {
    state.statusBanner = { type, title, details };
    renderBody();
  }

  async function inspectWorldbook(name, { forceReload = false } = {}) {
    if (!name) return;
    let record = state.openWorldbooks.get(name);
    state.activeWorldbookName = name;
    state.mobilePane = 'detail';

    if (record && !forceReload && (record.data || record.loading)) {
      renderBody();
      return;
    }

    if (!record) {
      record = {
        data: null,
        loading: true,
        error: null,
        query: '',
        expandedUids: new Set(),
        editingUid: null,
      };
      state.openWorldbooks.set(name, record);
    } else {
      record.loading = true;
      record.error = null;
    }

    renderBody();
    try {
      const data = await fetchWorldbookData(name);
      const latest = state.openWorldbooks.get(name);
      if (latest) {
        latest.data = data;
        latest.error = null;
      }
    } catch (error) {
      const latest = state.openWorldbooks.get(name);
      if (latest) {
        latest.data = null;
        latest.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      const latest = state.openWorldbooks.get(name);
      if (latest) {
        latest.loading = false;
      }
      renderBody();
    }
  }

  function closeWorldbookTab(name) {
    state.openWorldbooks.delete(name);
    if (state.activeWorldbookName === name) {
      const remaining = Array.from(state.openWorldbooks.keys());
      state.activeWorldbookName = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      if (!state.activeWorldbookName && state.worldbookPanel === 'none') {
        state.mobilePane = 'list';
      }
    }
    renderBody();
  }

  async function inspectPreset(name, { forceReload = false } = {}) {
    if (!name) return;
    let record = state.openPresets.get(name);
    state.activePresetName = name;
    state.mobilePane = 'detail';

    if (record && !forceReload && (record.data || record.loading)) {
      renderBody();
      return;
    }

    if (!record) {
      record = {
        data: null,
        loading: true,
        error: null,
        query: '',
        groupId: null,
        expandedIds: new Set(),
        editingId: null,
      };
      state.openPresets.set(name, record);
    } else {
      record.loading = true;
      record.error = null;
    }

    renderBody();
    try {
      const data = await fetchOpenAIPresetData(name);
      const latest = state.openPresets.get(name);
      if (latest) {
        latest.data = data;
        latest.error = null;
      }
    } catch (error) {
      const latest = state.openPresets.get(name);
      if (latest) {
        latest.data = null;
        latest.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      const latest = state.openPresets.get(name);
      if (latest) {
        latest.loading = false;
      }
      renderBody();
    }
  }

  function closePresetTab(name) {
    state.openPresets.delete(name);
    if (state.activePresetName === name) {
      const remaining = Array.from(state.openPresets.keys());
      state.activePresetName = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      if (!state.activePresetName && state.presetPanel === 'none') {
        state.mobilePane = 'list';
      }
    }
    renderBody();
  }

  async function refreshAllData() {
    state.diagnostics = runHostDiagnostics();
    try {
      state.worldbooks = await listWorldbooksWithBindings();
      const existingWb = new Set(state.worldbooks.map((b) => b.name));
      state.selectedWorldbooks = new Set([...state.selectedWorldbooks].filter((n) => existingWb.has(n)));
      for (const openName of Array.from(state.openWorldbooks.keys())) {
        if (!existingWb.has(openName)) state.openWorldbooks.delete(openName);
      }
      if (state.activeWorldbookName && !state.openWorldbooks.has(state.activeWorldbookName)) {
        const rest = Array.from(state.openWorldbooks.keys());
        state.activeWorldbookName = rest.length > 0 ? rest[rest.length - 1] : null;
      }
    } catch (error) {
      state.worldbooks = [];
      setSimpleBanner('error', `读取世界书列表失败：${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      state.presets = await listOpenAIPresets();
      const existingPresets = new Set(state.presets.map((p) => p.name));
      state.selectedPresets = new Set([...state.selectedPresets].filter((n) => existingPresets.has(n)));
      for (const openName of Array.from(state.openPresets.keys())) {
        if (!existingPresets.has(openName)) state.openPresets.delete(openName);
      }
      if (state.activePresetName && !state.openPresets.has(state.activePresetName)) {
        const rest = Array.from(state.openPresets.keys());
        state.activePresetName = rest.length > 0 ? rest[rest.length - 1] : null;
      }
    } catch (error) {
      state.presets = [];
      setSimpleBanner('error', `读取对话补全预设列表失败：${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      state.characters = await listCharactersWithDetails();
      const existingAvatars = new Set(state.characters.map((c) => c.avatar));
      state.selectedCharacters = new Set([...state.selectedCharacters].filter((a) => existingAvatars.has(a)));
      for (const openAvatar of Array.from(state.openCharacters.keys())) {
        if (!existingAvatars.has(openAvatar)) state.openCharacters.delete(openAvatar);
      }
      if (state.activeCharacterAvatar && !state.openCharacters.has(state.activeCharacterAvatar)) {
        const rest = Array.from(state.openCharacters.keys());
        state.activeCharacterAvatar = rest.length > 0 ? rest[rest.length - 1] : null;
      }
    } catch (error) {
      state.characters = [];
      setSimpleBanner('error', `读取角色卡列表失败：${error instanceof Error ? error.message : String(error)}`);
    }

    renderBody();

    if (state.activeWorldbookName) {
      await inspectWorldbook(state.activeWorldbookName, { forceReload: true });
    }
    if (state.activePresetName) {
      await inspectPreset(state.activePresetName, { forceReload: true });
    }
    if (state.activeCharacterAvatar) {
      await charactersTab.inspectCharacter(state.activeCharacterAvatar, { forceReload: true });
    }
  }

  const charactersTab = createCharactersTabController({
    state,
    renderBody,
    pushLog,
    setSimpleBanner,
    refreshAllData,
  });

  function getFilteredWorldbooks() {
    const q = state.worldbookSearch.trim().toLowerCase();
    return state.worldbooks.filter((book) => {
      if (state.worldbookFilter === 'bound' && !book.isCharacterBound) return false;
      if (state.worldbookFilter === 'primary' && book.primaryCharacters.length === 0) return false;
      if (state.worldbookFilter === 'extra' && book.extraCharacters.length === 0) return false;
      if (state.worldbookFilter === 'unbound' && book.isCharacterBound) return false;

      if (!q) return true;
      if (book.name.toLowerCase().includes(q)) return true;
      const charNames = [
        ...book.primaryCharacters.map((c) => c.name),
        ...book.extraCharacters.map((c) => c.name),
      ];
      return charNames.some((n) => n.toLowerCase().includes(q));
    });
  }

  function getFilteredPresets() {
    const q = state.presetSearch.trim().toLowerCase();
    return state.presets.filter((preset) => {
      if (!q) return true;
      return preset.name.toLowerCase().includes(q);
    });
  }

  function renderStatusBanner() {
    const wrapper = el('div', { className: 'stbm-banner-wrap' });
    if (state.busy && state.progressText) {
      wrapper.appendChild(
        el('div', { className: 'stbm-banner stbm-banner-info' }, [
          el('div', { className: 'stbm-banner-title', text: `执行中：${state.progressText}` }),
        ]),
      );
    }
    if (state.statusBanner) {
      const box = el('div', { className: `stbm-banner stbm-banner-${state.statusBanner.type}` }, [
        el('div', { className: 'stbm-banner-head' }, [
          el('div', { className: 'stbm-banner-title', text: state.statusBanner.title }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '关闭提示',
            onclick: () => {
              state.statusBanner = null;
              renderBody();
            },
          }),
        ]),
      ]);
      if (state.statusBanner.details?.length) {
        const ul = el('ul', { className: 'stbm-banner-list' });
        state.statusBanner.details.forEach((line) => ul.appendChild(el('li', { text: line })));
        box.appendChild(ul);
      }
      wrapper.appendChild(box);
    }
    return wrapper;
  }

  function renderTriggerCheckboxes(namePrefix, initialValues = []) {
    const selectedSet = new Set(Array.isArray(initialValues) ? initialValues : []);
    const box = el('div', { className: 'stbm-check-grid' });
    const inputs = [];
    for (const trig of GENERATION_TRIGGERS) {
      const cb = el('input', {
        type: 'checkbox',
        value: trig.value,
        checked: selectedSet.has(trig.value),
        id: `${namePrefix}_trig_${trig.value}`,
      });
      inputs.push(cb);
      box.appendChild(
        el('label', { className: 'stbm-inline-check' }, [cb, el('span', { text: trig.label })]),
      );
    }
    return {
      container: box,
      getSelected: () => inputs.filter((cb) => cb.checked).map((cb) => cb.value),
    };
  }

  function openWorldbookInsertPanel(draft = null) {
    state.worldbookInsertDraft = draft;
    state.worldbookPanel = 'add';
    state.mobilePane = 'detail';
    renderBody({ scrollRightToTop: true });
  }

  function openPresetInsertPanel(draft = null) {
    state.presetInsertDraft = draft;
    state.presetPanel = 'add';
    state.mobilePane = 'detail';
    renderBody({ scrollRightToTop: true });
  }

  function renderMobilePaneSwitcher(listLabel, detailLabel) {
    return el('div', { className: 'stbm-mobile-viewbar' }, [
      el('button', {
        type: 'button',
        className: `stbm-mobile-viewbtn ${state.mobilePane === 'list' ? 'is-active' : ''}`,
        text: listLabel,
        onclick: () => {
          state.mobilePane = 'list';
          renderBody();
        },
      }),
      el('button', {
        type: 'button',
        className: `stbm-mobile-viewbtn ${state.mobilePane === 'detail' ? 'is-active' : ''}`,
        text: detailLabel,
        onclick: () => {
          state.mobilePane = 'detail';
          renderBody();
        },
      }),
    ]);
  }

  function renderWorldbookAddPanel() {
    const draft = state.worldbookInsertDraft || {};
    const activeName = draft.targetName || state.activeWorldbookName || null;
    const activeRec = activeName ? state.openWorldbooks.get(activeName) : null;
    const inspectedEntries = activeRec?.data ? listWorldbookEntriesOrdered(activeRec.data) : [];

    const batchNames = Array.from(state.selectedWorldbooks);
    const canChooseScope = Boolean(activeName && batchNames.length > 0);
    let targetScope = draft.targetMode || (batchNames.length > 0 && !draft.targetName ? 'batch' : 'single');
    if (targetScope === 'batch' && batchNames.length === 0 && activeName) targetScope = 'single';
    if (targetScope === 'single' && !activeName && batchNames.length > 0) targetScope = 'batch';

    function getTargetNames() {
      if (targetScope === 'single' && activeName) return [activeName];
      return batchNames;
    }

    const card = el('div', { className: 'stbm-subpanel' });
    const titleNode = el('h4');

    function updateHeaderAndSubmitText() {
      const names = getTargetNames();
      const targetLabel = targetScope === 'single' && activeName
        ? `世界书「${activeName}」`
        : `${names.length} 本已勾选世界书`;
      titleNode.textContent = `向 ${targetLabel} 插入新条目（遵循 SillyTavern 原生规则）`;
      submitBtn.textContent = `立即写入 ${targetLabel}`;
      submitBtn.disabled = state.busy || names.length === 0;
    }

    card.appendChild(
      el('div', { className: 'stbm-subpanel-head' }, [
        titleNode,
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '收起',
          onclick: () => {
            state.worldbookPanel = 'none';
            state.worldbookInsertDraft = null;
            renderBody();
          },
        }),
      ]),
    );

    const scopeSelect = canChooseScope
      ? el('select', { className: 'stbm-select' }, [
          el('option', { value: 'single', text: `仅写入当前查看的世界书「${activeName}」`, selected: targetScope === 'single' }),
          el('option', { value: 'batch', text: `批量写入全部已勾选的 ${batchNames.length} 本世界书`, selected: targetScope === 'batch' }),
        ])
      : null;

    const defaultPlacement = draft.placement || 'end';
    const placementSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'end', text: '追加到列表末尾（默认）', selected: defaultPlacement === 'end' }),
      el('option', { value: 'start', text: '插入到列表最顶部（第 1 位）', selected: defaultPlacement === 'start' }),
      el('option', { value: 'before_uid', text: '插入到指定条目之前', selected: defaultPlacement === 'before_uid', disabled: inspectedEntries.length === 0 }),
      el('option', { value: 'after_uid', text: '插入到指定条目之后', selected: defaultPlacement === 'after_uid', disabled: inspectedEntries.length === 0 }),
      el('option', { value: 'at_index', text: '按列表序号位置插入（第 N 位）', selected: defaultPlacement === 'at_index' }),
    ]);

    const anchorUidSelect = el(
      'select',
      { className: 'stbm-select' },
      inspectedEntries.map((item) => {
        const label = `#${item.listIndex + 1} [UID ${item.uid}] ${item.entry?.comment || '(无备注)'}`;
        return el('option', {
          value: String(item.uid),
          text: label,
          selected: draft.anchorUid !== undefined && draft.anchorUid !== null && Number(draft.anchorUid) === item.uid,
        });
      }),
    );

    const insertPosNumInput = el('input', {
      type: 'number',
      className: 'stbm-input',
      min: '1',
      value: String(draft.insertIndex !== undefined && draft.insertIndex !== null ? Number(draft.insertIndex) + 1 : 1),
    });

    const commentInput = el('input', { type: 'text', className: 'stbm-input', placeholder: '例如：全局叙事规范（可选，用于界面备注与冲突检查）' });
    const strategySelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'selective', text: '🟢 绿灯：关键词触发（默认）', selected: true }),
      el('option', { value: 'constant', text: '🔵 蓝灯：常驻激活（Constant，无需关键词）' }),
      el('option', { value: 'vectorized', text: '🔗 链条：向量化触发（Vectorized）' }),
    ]);
    const keyInput = el('input', {
      type: 'text',
      className: 'stbm-input',
      placeholder: '逗号分隔，支持正则如 /\\x01{{user}}:.*武器/i（正则内逗号不会被误拆）',
    });

    const defaultPos = Number.isInteger(draft.position) ? draft.position : 1;
    const positionSelect = el(
      'select',
      { className: 'stbm-select' },
      WORLDBOOK_POSITIONS.map((p) => el('option', { value: p.value, text: p.label, selected: p.value === defaultPos })),
    );
    const orderInput = el('input', {
      type: 'number',
      className: 'stbm-input',
      value: String(Number.isFinite(draft.order) ? draft.order : 100),
    });
    const probInput = el('input', { type: 'number', className: 'stbm-input', value: '100', min: '0', max: '100' });
    const depthInput = el('input', {
      type: 'number',
      className: 'stbm-input',
      value: String(Number.isInteger(draft.depth) ? draft.depth : 4),
      min: '0',
    });
    const defaultRole = Number.isInteger(draft.role) ? draft.role : 0;
    const roleSelect = el(
      'select',
      { className: 'stbm-select' },
      WORLDBOOK_ROLES.map((r) => el('option', { value: r.value, text: r.label, selected: r.value === defaultRole })),
    );
    const outletInput = el('input', {
      type: 'text',
      className: 'stbm-input',
      value: draft.outletName || '',
      placeholder: '例如：MySlot（在正文用 {{outlet::MySlot}} 引用）',
    });
    const disableCheckbox = el('input', { type: 'checkbox' });
    const conflictSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'append', text: '始终追加新条目（自动分配新 UID）', selected: settings.defaultWorldbookConflictMode === 'append' }),
      el('option', { value: 'skip_by_comment', text: '若已存在同名备注（comment）则跳过', selected: settings.defaultWorldbookConflictMode === 'skip_by_comment' }),
      el('option', { value: 'overwrite_by_comment', text: '若已存在同名备注则覆盖更新（保留原 UID）', selected: settings.defaultWorldbookConflictMode === 'overwrite_by_comment' }),
    ]);
    const contentTextarea = el('textarea', {
      className: 'stbm-textarea',
      rows: '5',
      placeholder: '输入要注入的条目正文，支持 {{char}}、{{user}} 等 SillyTavern 宏...',
    });

    // 高级字段
    const keySecInput = el('input', { type: 'text', className: 'stbm-input', placeholder: '次级关键词（逗号分隔，填了自动启用次级过滤）' });
    const logicSelect = el(
      'select',
      { className: 'stbm-select' },
      WORLDBOOK_SELECTIVE_LOGICS.map((l) => el('option', { value: l.value, text: l.label, selected: l.value === 0 })),
    );
    const wholeWordsSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'inherit', text: '继承全局（中文关键词建议选“关闭”）', selected: true }),
      el('option', { value: 'false', text: '关闭全词匹配（推荐中文/日文）' }),
      el('option', { value: 'true', text: '开启全词匹配（仅适合英文词）' }),
    ]);
    const caseSensitiveSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'inherit', text: '继承全局', selected: true }),
      el('option', { value: 'false', text: '不区分大小写' }),
      el('option', { value: 'true', text: '区分大小写' }),
    ]);
    const scanDepthInput = el('input', { type: 'number', className: 'stbm-input', placeholder: '留空继承全局', min: '0' });
    const groupInput = el('input', { type: 'text', className: 'stbm-input', placeholder: 'Inclusion Group 分组名（可选）' });
    const groupWeightInput = el('input', { type: 'number', className: 'stbm-input', value: '100', min: '0' });
    const groupOverrideCheckbox = el('input', { type: 'checkbox' });
    const stickyInput = el('input', { type: 'number', className: 'stbm-input', value: '0', min: '0' });
    const cooldownInput = el('input', { type: 'number', className: 'stbm-input', value: '0', min: '0' });
    const delayInput = el('input', { type: 'number', className: 'stbm-input', value: '0', min: '0' });
    const ignoreBudgetCheckbox = el('input', { type: 'checkbox' });
    const excludeRecCheckbox = el('input', { type: 'checkbox' });
    const preventRecCheckbox = el('input', { type: 'checkbox' });
    const delayRecCheckbox = el('input', { type: 'checkbox' });
    const triggerGroup = renderTriggerCheckboxes('stbm_wb');

    const anchorUidWrap = el('label', { className: 'stbm-field stbm-hidden' }, [
      el('span', { text: '参考条目（来自当前查看的世界书，其它书无该 UID 时回退末尾）' }),
      anchorUidSelect,
    ]);
    const insertIndexWrap = el('label', { className: 'stbm-field stbm-field-sm stbm-hidden' }, [
      el('span', { text: '插入到第几位（从 1 起）' }),
      insertPosNumInput,
    ]);

    const depthRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
      el('label', { className: 'stbm-field' }, [el('span', { text: '聊天内深度（depth，0=最末尾）' }), depthInput]),
      el('label', { className: 'stbm-field' }, [el('span', { text: '注入角色（role）' }), roleSelect]),
    ]);
    const outletRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
      el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '插槽名称（outletName，Outlet 必填）' }), outletInput]),
    ]);

    const validationBox = el('div', { className: 'stbm-validation-box' });

    function collectInput() {
      const strategy = strategySelect.value;
      return {
        comment: commentInput.value,
        key: keyInput.value,
        keysecondary: keySecInput.value,
        content: contentTextarea.value,
        constant: strategy === 'constant',
        vectorized: strategy === 'vectorized',
        selectiveLogic: Number(logicSelect.value),
        position: Number(positionSelect.value),
        order: Number(orderInput.value),
        probability: Number(probInput.value),
        depth: Number(depthInput.value),
        role: Number(roleSelect.value),
        outletName: outletInput.value,
        disable: disableCheckbox.checked,
        matchWholeWords: wholeWordsSelect.value,
        caseSensitive: caseSensitiveSelect.value,
        scanDepth: scanDepthInput.value,
        group: groupInput.value,
        groupWeight: Number(groupWeightInput.value),
        groupOverride: groupOverrideCheckbox.checked,
        sticky: Number(stickyInput.value),
        cooldown: Number(cooldownInput.value),
        delay: Number(delayInput.value),
        ignoreBudget: ignoreBudgetCheckbox.checked,
        excludeRecursion: excludeRecCheckbox.checked,
        preventRecursion: preventRecCheckbox.checked,
        delayUntilRecursion: delayRecCheckbox.checked,
        triggers: triggerGroup.getSelected(),
      };
    }

    function updateDynamicFieldsAndValidation() {
      const pos = Number(positionSelect.value);
      depthRow.classList.toggle('stbm-hidden', pos !== 4);
      outletRow.classList.toggle('stbm-hidden', pos !== 7);

      const pl = placementSelect.value;
      anchorUidWrap.classList.toggle('stbm-hidden', !(pl === 'before_uid' || pl === 'after_uid'));
      insertIndexWrap.classList.toggle('stbm-hidden', pl !== 'at_index');

      const check = validateWorldbookEntryInput(collectInput());
      validationBox.textContent = '';
      check.errors.forEach((msg) => validationBox.appendChild(el('div', { className: 'stbm-val-err', text: `❌ ${msg}` })));
      check.warnings.forEach((msg) => validationBox.appendChild(el('div', { className: 'stbm-val-warn', text: `⚠️ ${msg}` })));
      if (check.valid && check.warnings.length === 0) {
        validationBox.appendChild(el('div', { className: 'stbm-val-ok', text: '✅ 规则校验通过，将保留各世界书原有条目与未知字段。' }));
      }
      return check;
    }

    [placementSelect, positionSelect, strategySelect, keyInput, outletInput, orderInput, probInput, depthInput, roleSelect, contentTextarea].forEach((node) => {
      node.addEventListener('input', updateDynamicFieldsAndValidation);
      node.addEventListener('change', updateDynamicFieldsAndValidation);
    });

    const submitBtn = el('button', {
      type: 'button',
      className: 'stbm-btn stbm-btn-primary',
      onclick: async () => {
        const check = updateDynamicFieldsAndValidation();
        if (!check.valid) return;
        const targetNames = getTargetNames();
        if (targetNames.length === 0) return;

        settings.defaultWorldbookConflictMode = conflictSelect.value;
        saveExtensionSettings();

        const pl = placementSelect.value;
        const rawOneBased = Number(insertPosNumInput.value);
        const zeroBasedIndex = Number.isInteger(rawOneBased) && rawOneBased >= 1 ? rawOneBased - 1 : 0;

        state.busy = true;
        state.progressText = `准备写入 ${targetNames.length} 本世界书...`;
        renderBody();
        try {
          const results = await batchAddWorldbookEntry(
            targetNames,
            collectInput(),
            {
              conflictMode: conflictSelect.value,
              placement: pl,
              anchorUid: pl === 'before_uid' || pl === 'after_uid' ? Number(anchorUidSelect.value) : null,
              insertIndex: pl === 'at_index' ? zeroBasedIndex : null,
            },
            (curr, total, name) => {
              state.progressText = `正在写入世界书 (${curr}/${total})：${name}`;
              renderBody();
            },
          );
          pushLog('写入世界书新条目', results);
          // 标记受影响的已打开世界书需要刷新
          for (const writtenName of targetNames) {
            const openRec = state.openWorldbooks.get(writtenName);
            if (openRec) openRec.data = null;
          }
          state.worldbookPanel = 'none';
          state.worldbookInsertDraft = null;
        } finally {
          state.busy = false;
          state.progressText = '';
          await refreshAllData();
        }
      },
    });

    if (scopeSelect) {
      scopeSelect.addEventListener('change', () => {
        targetScope = scopeSelect.value;
        updateHeaderAndSubmitText();
      });
    }

    const formChildren = [];
    if (draft.anchorLabel) {
      formChildren.push(
        el('div', {
          className: 'stbm-val-ok',
          text: `📍 已选插入参照：${draft.anchorLabel}（同时已预填该条目的 Prompt 插入位置与排序参考，可按需微调）`,
        }),
      );
    }
    if (scopeSelect) {
      formChildren.push(
        el('div', { className: 'stbm-form-row' }, [
          el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '写入范围' }), scopeSelect]),
        ]),
      );
    }

    formChildren.push(
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '列表显示插入位置（displayIndex）' }), placementSelect]),
        anchorUidWrap,
        insertIndexWrap,
      ]),
      el('div', {
        className: 'stbm-hint',
        text: '提示：列表位置（displayIndex）决定在世界书编辑器中排在哪条前后；实际注入 AI 提示词的前后位置由下方「Prompt 插入位置」和「排序权重 (order)」决定。',
      }),
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '条目备注 / 标题（comment）' }), commentInput]),
        el('label', { className: 'stbm-field' }, [el('span', { text: '激活策略' }), strategySelect]),
      ]),
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '主关键词（key）' }), keyInput]),
      ]),
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: 'Prompt 插入位置（position）' }), positionSelect]),
        el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '排序权重（order）' }), orderInput]),
        el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '触发概率（0-100）' }), probInput]),
      ]),
      depthRow,
      outletRow,
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '同名备注冲突策略' }), conflictSelect]),
        el('label', { className: 'stbm-inline-check stbm-align-end' }, [disableCheckbox, el('span', { text: '新增时默认禁用（disable）' })]),
      ]),
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '注入正文内容（content）' }), contentTextarea]),
      ]),
      el('details', { className: 'stbm-details' }, [
        el('summary', { text: '展开高级规则参数（次级关键词、全词匹配、递归、分组、时效、生成类型过滤）' }),
        el('div', { className: 'stbm-details-body' }, [
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field' }, [el('span', { text: '次级关键词（keysecondary）' }), keySecInput]),
            el('label', { className: 'stbm-field' }, [el('span', { text: '次级过滤逻辑（selectiveLogic）' }), logicSelect]),
          ]),
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field' }, [el('span', { text: '全词匹配（matchWholeWords）' }), wholeWordsSelect]),
            el('label', { className: 'stbm-field' }, [el('span', { text: '大小写敏感（caseSensitive）' }), caseSensitiveSelect]),
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '扫描深度（scanDepth）' }), scanDepthInput]),
          ]),
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field' }, [el('span', { text: 'Inclusion Group 分组' }), groupInput]),
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '分组权重' }), groupWeightInput]),
            el('label', { className: 'stbm-inline-check stbm-align-end' }, [groupOverrideCheckbox, el('span', { text: '优先包含（groupOverride）' })]),
          ]),
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '粘滞（sticky）' }), stickyInput]),
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '冷却（cooldown）' }), cooldownInput]),
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '延迟（delay）' }), delayInput]),
          ]),
          el('div', { className: 'stbm-check-grid' }, [
            el('label', { className: 'stbm-inline-check' }, [ignoreBudgetCheckbox, el('span', { text: '忽略 Token 预算（ignoreBudget）' })]),
            el('label', { className: 'stbm-inline-check' }, [excludeRecCheckbox, el('span', { text: '不参与递归扫描（excludeRecursion）' })]),
            el('label', { className: 'stbm-inline-check' }, [preventRecCheckbox, el('span', { text: '禁止触发其他条目递归（preventRecursion）' })]),
            el('label', { className: 'stbm-inline-check' }, [delayRecCheckbox, el('span', { text: '延迟到递归才激活（delayUntilRecursion）' })]),
          ]),
          el('div', { className: 'stbm-field stbm-field-full' }, [
            el('span', { text: '限制生成类型（triggers，留空 = 所有类型均生效）' }),
            triggerGroup.container,
          ]),
        ]),
      ]),
      validationBox,
      el('div', { className: 'stbm-subpanel-actions' }, [submitBtn]),
    );

    card.appendChild(el('div', { className: 'stbm-form' }, formChildren));
    updateHeaderAndSubmitText();
    updateDynamicFieldsAndValidation();
    return card;
  }

  function renderWorldbookDeletePanel() {
    const selectedBooks = state.worldbooks.filter((b) => state.selectedWorldbooks.has(b.name));
    const affectedChars = new Set();
    selectedBooks.forEach((b) => {
      b.primaryCharacters.forEach((c) => affectedChars.add(`${c.name}（主世界书）`));
      b.extraCharacters.forEach((c) => affectedChars.add(`${c.name}（附加世界书）`));
    });

    const unbindCheckbox = el('input', { type: 'checkbox', checked: settings.defaultUnbindOnDelete });
    unbindCheckbox.addEventListener('change', () => {
      settings.defaultUnbindOnDelete = unbindCheckbox.checked;
      saveExtensionSettings();
    });

    return el('div', { className: 'stbm-subpanel stbm-subpanel-danger' }, [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `确认批量删除 ${selectedBooks.length} 本世界书（不可撤销）` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '取消',
          onclick: () => {
            state.worldbookPanel = 'none';
            renderBody();
          },
        }),
      ]),
      el('p', { className: 'stbm-hint', text: '以下世界书文件将从 SillyTavern 服务端永久删除，建议先导出备份：' }),
      el(
        'div',
        { className: 'stbm-tag-list' },
        selectedBooks.map((b) => el('span', { className: 'stbm-tag stbm-tag-danger', text: b.name })),
      ),
      affectedChars.size > 0
        ? el('div', { className: 'stbm-val-warn', text: `⚠️ 涉及已绑定角色（${affectedChars.size} 处）：${Array.from(affectedChars).join('、')}` })
        : el('div', { className: 'stbm-val-ok', text: '所选世界书当前未绑定任何角色卡。' }),
      el('label', { className: 'stbm-inline-check' }, [
        unbindCheckbox,
        el('span', { text: '删除时同步解除受影响角色卡的主/附加世界书绑定（推荐开启）' }),
      ]),
      el('div', { className: 'stbm-subpanel-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary',
          disabled: state.busy,
          text: '先导出所选备份 JSON',
          onclick: async () => {
            try {
              const res = await exportBackupBundle('worldbook', selectedBooks.map((b) => b.name));
              setSimpleBanner('success', `已导出 ${res.exportedCount} 本世界书备份 JSON${res.failed.length ? `（${res.failed.length} 本导出失败）` : ''}`);
            } catch (error) {
              setSimpleBanner('error', `导出备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-danger',
          disabled: state.busy || selectedBooks.length === 0,
          text: `确认永久删除 ${selectedBooks.length} 本世界书`,
          onclick: async () => {
            state.busy = true;
            state.progressText = `准备删除 ${selectedBooks.length} 本世界书...`;
            renderBody();
            try {
              const results = await batchDeleteWorldbooks(
                selectedBooks,
                { unbindCharacters: unbindCheckbox.checked },
                (curr, total, name) => {
                  state.progressText = `正在删除世界书 (${curr}/${total})：${name}`;
                  renderBody();
                },
              );
              pushLog('批量删除世界书', results);
              state.selectedWorldbooks.clear();
              state.worldbookPanel = 'none';
            } finally {
              state.busy = false;
              state.progressText = '';
              await refreshAllData();
            }
          },
        }),
      ]),
    ]);
  }

  function renderWorldbookInspector() {
    const openNames = Array.from(state.openWorldbooks.keys());
    if (openNames.length === 0 || !state.activeWorldbookName) {
      return el('div', { className: 'stbm-inspector-empty' }, [
        el('div', { className: 'stbm-inspector-empty-title', text: '点击左侧任意世界书，在此查看全部条目与正文内容' }),
        el('div', {
          className: 'stbm-hint',
          text: '支持同时点开多个世界书在顶部切换查看；点左侧复选框可执行批量添加条目、导出备份或批量删除。',
        }),
      ]);
    }

    const bookName = state.activeWorldbookName;
    const rec = state.openWorldbooks.get(bookName);
    if (!rec) return null;

    const entries = rec.data ? listWorldbookEntriesOrdered(rec.data) : [];
    const card = el('div', { className: 'stbm-inspector' });

    // 多标签栏：允许同时打开多个世界书来回切换
    const openTabsBar = el('div', { className: 'stbm-open-tabs' }, [
      ...openNames.map((tabName) => {
        const isActive = tabName === bookName;
        return el(
          'div',
          {
            className: `stbm-open-tab ${isActive ? 'is-active' : ''}`,
            onclick: () => {
              state.activeWorldbookName = tabName;
              renderBody();
            },
          },
          [
            el('span', { className: 'stbm-open-tab-label', text: tabName, title: tabName }),
            el('button', {
              type: 'button',
              className: 'stbm-open-tab-close',
              title: '关闭此标签',
              text: '×',
              onclick: (e) => {
                e.stopPropagation();
                closeWorldbookTab(tabName);
              },
            }),
          ],
        );
      }),
      openNames.length > 1
        ? el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '关闭全部标签',
            onclick: () => {
              state.openWorldbooks.clear();
              state.activeWorldbookName = null;
              renderBody();
            },
          })
        : null,
    ]);
    card.appendChild(openTabsBar);

    card.appendChild(
      el('div', { className: 'stbm-inspector-head' }, [
        el('div', { className: 'stbm-inspector-title-wrap' }, [
          el('h4', { text: bookName }),
          el('span', {
            className: 'stbm-hint',
            text: rec.loading ? '正在加载条目...' : `共 ${entries.length} 条条目 · 点条目展开完整正文，或点「↑/↓ 插入」就地选位新增`,
          }),
        ]),
        el('div', { className: 'stbm-toolbar-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-primary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: '+ 插到顶部',
            onclick: () => openWorldbookInsertPanel({
              targetMode: 'single',
              targetName: bookName,
              placement: 'start',
              anchorLabel: `世界书「${bookName}」列表最顶部`,
            }),
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: '+ 插到末尾',
            onclick: () => openWorldbookInsertPanel({
              targetMode: 'single',
              targetName: bookName,
              placement: 'end',
              anchorLabel: `世界书「${bookName}」列表最末尾`,
            }),
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: rec.renaming ? '取消重命名' : '重命名世界书',
            onclick: () => {
              rec.renaming = !rec.renaming;
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            disabled: rec.loading,
            text: '刷新条目',
            onclick: () => inspectWorldbook(bookName, { forceReload: true }),
          }),
        ]),
      ]),
    );

    if (rec.renaming) {
      const renameInput = el('input', { type: 'text', className: 'stbm-input', value: bookName, placeholder: '输入新世界书名称...' });
      const relinkCb = el('input', { type: 'checkbox', checked: true });
      const renameErr = el('div', { className: 'stbm-val-err' });
      const renameOkBtn = el('button', {
        type: 'button',
        className: 'stbm-btn stbm-btn-primary stbm-btn-xs',
        text: '确认重命名',
        onclick: async () => {
          renameErr.textContent = '';
          renameOkBtn.disabled = true;
          renameOkBtn.textContent = '重命名中...';
          try {
            const res = await renameWorldbook(bookName, renameInput.value, { updateCharacterLinks: relinkCb.checked });
            state.openWorldbooks.delete(bookName);
            state.selectedWorldbooks.delete(bookName);
            state.activeWorldbookName = res.newName;
            pushLog('重命名世界书', [{ name: bookName, status: 'success', message: res.message }]);
            await refreshAllData();
            await inspectWorldbook(res.newName, { forceReload: true });
          } catch (error) {
            renameErr.textContent = error instanceof Error ? error.message : String(error);
            renameOkBtn.disabled = false;
            renameOkBtn.textContent = '确认重命名';
          }
        },
      });
      card.appendChild(
        el('div', { className: 'stbm-subpanel' }, [
          el('div', { className: 'stbm-inline-bar' }, [renameInput, renameOkBtn]),
          el('label', { className: 'stbm-inline-check' }, [relinkCb, el('span', { text: '同步更新所有绑定该世界书的角色主书与附加书链接（推荐）' })]),
          renameErr,
        ]),
      );
    }

    if (rec.loading) {
      card.appendChild(el('div', { className: 'stbm-empty', text: '正在从酒馆读取世界书条目内容...' }));
      return card;
    }

    if (rec.error) {
      card.appendChild(el('div', { className: 'stbm-val-err', text: `读取世界书失败：${rec.error}` }));
      return card;
    }

    const entriesHost = el('div', { className: 'stbm-entry-list' });

    function buildWorldbookInlineEditor(item) {
      const entry = item.entry || {};
      const initialStrategy = entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'selective';
      const initialPos = Number.isInteger(Number(entry.position)) ? Number(entry.position) : 1;
      const initialRole = Number.isInteger(Number(entry.role)) ? Number(entry.role) : 0;
      const initialLogic = Number.isInteger(Number(entry.selectiveLogic)) ? Number(entry.selectiveLogic) : 0;

      const commentInput = el('input', { type: 'text', className: 'stbm-input', value: String(entry.comment ?? '') });
      const strategySelect = el('select', { className: 'stbm-select' }, [
        el('option', { value: 'selective', text: '🟢 绿灯：关键词触发', selected: initialStrategy === 'selective' }),
        el('option', { value: 'constant', text: '🔵 蓝灯：常驻激活 (Constant)', selected: initialStrategy === 'constant' }),
        el('option', { value: 'vectorized', text: '🔗 链条：向量化触发 (Vectorized)', selected: initialStrategy === 'vectorized' }),
      ]);
      const keyInput = el('input', {
        type: 'text',
        className: 'stbm-input',
        value: Array.isArray(entry.key) ? entry.key.join(', ') : String(entry.key ?? ''),
        placeholder: '逗号分隔，支持 /regex/flags 正则',
      });
      const posSelect = el(
        'select',
        { className: 'stbm-select' },
        WORLDBOOK_POSITIONS.map((p) => el('option', { value: p.value, text: p.label, selected: p.value === initialPos })),
      );
      const orderInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.order ?? 100) });
      const probInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.probability ?? 100), min: '0', max: '100' });
      const depthInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.depth ?? 4), min: '0' });
      const roleSelect = el(
        'select',
        { className: 'stbm-select' },
        WORLDBOOK_ROLES.map((r) => el('option', { value: r.value, text: r.label, selected: r.value === initialRole })),
      );
      const outletInput = el('input', { type: 'text', className: 'stbm-input', value: String(entry.outletName ?? '') });
      const disableCheckbox = el('input', { type: 'checkbox', checked: Boolean(entry.disable) });
      const contentTextarea = el('textarea', { className: 'stbm-textarea stbm-textarea-lg', rows: '8', value: String(entry.content ?? '') });

      const keySecInput = el('input', {
        type: 'text',
        className: 'stbm-input',
        value: Array.isArray(entry.keysecondary) ? entry.keysecondary.join(', ') : String(entry.keysecondary ?? ''),
      });
      const logicSelect = el(
        'select',
        { className: 'stbm-select' },
        WORLDBOOK_SELECTIVE_LOGICS.map((l) => el('option', { value: l.value, text: l.label, selected: l.value === initialLogic })),
      );
      const nullableBoolVal = (v) => (v === true ? 'true' : v === false ? 'false' : 'inherit');
      const wholeWordsSelect = el('select', { className: 'stbm-select' }, [
        el('option', { value: 'inherit', text: '继承全局', selected: nullableBoolVal(entry.matchWholeWords) === 'inherit' }),
        el('option', { value: 'false', text: '关闭全词匹配（推荐中文）', selected: nullableBoolVal(entry.matchWholeWords) === 'false' }),
        el('option', { value: 'true', text: '开启全词匹配', selected: nullableBoolVal(entry.matchWholeWords) === 'true' }),
      ]);
      const caseSensitiveSelect = el('select', { className: 'stbm-select' }, [
        el('option', { value: 'inherit', text: '继承全局', selected: nullableBoolVal(entry.caseSensitive) === 'inherit' }),
        el('option', { value: 'false', text: '不区分大小写', selected: nullableBoolVal(entry.caseSensitive) === 'false' }),
        el('option', { value: 'true', text: '区分大小写', selected: nullableBoolVal(entry.caseSensitive) === 'true' }),
      ]);
      const scanDepthInput = el('input', {
        type: 'number',
        className: 'stbm-input',
        value: entry.scanDepth === null || entry.scanDepth === undefined ? '' : String(entry.scanDepth),
        placeholder: '留空继承全局',
        min: '0',
      });
      const groupInput = el('input', { type: 'text', className: 'stbm-input', value: String(entry.group ?? '') });
      const groupWeightInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.groupWeight ?? 100), min: '0' });
      const groupOverrideCheckbox = el('input', { type: 'checkbox', checked: Boolean(entry.groupOverride) });
      const stickyInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.sticky ?? 0), min: '0' });
      const cooldownInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.cooldown ?? 0), min: '0' });
      const delayInput = el('input', { type: 'number', className: 'stbm-input', value: String(entry.delay ?? 0), min: '0' });
      const ignoreBudgetCheckbox = el('input', { type: 'checkbox', checked: Boolean(entry.ignoreBudget) });
      const excludeRecCheckbox = el('input', { type: 'checkbox', checked: Boolean(entry.excludeRecursion) });
      const preventRecCheckbox = el('input', { type: 'checkbox', checked: Boolean(entry.preventRecursion) });
      const delayRecCheckbox = el('input', { type: 'checkbox', checked: Boolean(entry.delayUntilRecursion) });
      const triggerGroup = renderTriggerCheckboxes(`stbm_wbe_${item.uid}`, entry.triggers);

      const depthRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '聊天内深度（depth）' }), depthInput]),
        el('label', { className: 'stbm-field' }, [el('span', { text: '注入角色（role）' }), roleSelect]),
      ]);
      const outletRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
        el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '插槽名称（outletName，必填）' }), outletInput]),
      ]);
      const valBox = el('div', { className: 'stbm-validation-box' });
      const errBox = el('div', { className: 'stbm-val-err' });

      function collectPatch() {
        const strat = strategySelect.value;
        return {
          comment: commentInput.value,
          key: keyInput.value,
          keysecondary: keySecInput.value,
          content: contentTextarea.value,
          constant: strat === 'constant',
          vectorized: strat === 'vectorized',
          selectiveLogic: Number(logicSelect.value),
          position: Number(posSelect.value),
          order: Number(orderInput.value),
          probability: Number(probInput.value),
          depth: Number(depthInput.value),
          role: Number(roleSelect.value),
          outletName: outletInput.value,
          disable: disableCheckbox.checked,
          matchWholeWords: wholeWordsSelect.value,
          caseSensitive: caseSensitiveSelect.value,
          scanDepth: scanDepthInput.value,
          group: groupInput.value,
          groupWeight: Number(groupWeightInput.value),
          groupOverride: groupOverrideCheckbox.checked,
          sticky: Number(stickyInput.value),
          cooldown: Number(cooldownInput.value),
          delay: Number(delayInput.value),
          ignoreBudget: ignoreBudgetCheckbox.checked,
          excludeRecursion: excludeRecCheckbox.checked,
          preventRecursion: preventRecCheckbox.checked,
          delayUntilRecursion: delayRecCheckbox.checked,
          triggers: triggerGroup.getSelected(),
        };
      }

      function runVal() {
        const p = Number(posSelect.value);
        depthRow.classList.toggle('stbm-hidden', p !== 4);
        outletRow.classList.toggle('stbm-hidden', p !== 7);
        const check = validateWorldbookEntryInput(collectPatch());
        valBox.textContent = '';
        check.errors.forEach((m) => valBox.appendChild(el('div', { className: 'stbm-val-err', text: `❌ ${m}` })));
        check.warnings.forEach((m) => valBox.appendChild(el('div', { className: 'stbm-val-warn', text: `⚠️ ${m}` })));
        return check;
      }

      [posSelect, strategySelect, keyInput, outletInput, orderInput, probInput, depthInput, roleSelect, contentTextarea].forEach((n) => {
        n.addEventListener('input', runVal);
        n.addEventListener('change', runVal);
      });

      const saveBtn = el('button', {
        type: 'button',
        className: 'stbm-btn stbm-btn-primary stbm-btn-sm',
        text: '保存修改',
        onclick: async (e) => {
          e.stopPropagation();
          const check = runVal();
          if (!check.valid) return;
          saveBtn.disabled = true;
          saveBtn.textContent = '保存中...';
          errBox.textContent = '';
          try {
            const updated = await editWorldbookEntry(bookName, item.uid, collectPatch());
            rec.data = updated.data;
            rec.editingUid = null;
            rec.expandedUids.add(item.uid);
            pushLog('编辑世界书条目', [{ name: `${bookName} #UID ${item.uid}`, status: 'success', message: updated.reason }]);
            renderBody();
          } catch (error) {
            errBox.textContent = `保存失败：${error instanceof Error ? error.message : String(error)}`;
            saveBtn.disabled = false;
            saveBtn.textContent = '保存修改';
          }
        },
      });

      const editorWrap = el('div', { className: 'stbm-entry-editor', onclick: (e) => e.stopPropagation() }, [
        el('div', { className: 'stbm-form' }, [
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field' }, [el('span', { text: '备注标题（comment）' }), commentInput]),
            el('label', { className: 'stbm-field' }, [el('span', { text: '激活策略' }), strategySelect]),
          ]),
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '主关键词（key）' }), keyInput]),
          ]),
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field' }, [el('span', { text: 'Prompt 插入位置（position）' }), posSelect]),
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '排序权重（order）' }), orderInput]),
            el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '概率（0-100）' }), probInput]),
            el('label', { className: 'stbm-inline-check stbm-align-end' }, [disableCheckbox, el('span', { text: '禁用此条目' })]),
          ]),
          depthRow,
          outletRow,
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '条目正文内容（content）' }), contentTextarea]),
          ]),
          el('details', { className: 'stbm-details' }, [
            el('summary', { text: '高级规则参数（次级关键词、全词匹配、分组、递归、时效、生成类型）' }),
            el('div', { className: 'stbm-details-body' }, [
              el('div', { className: 'stbm-form-row' }, [
                el('label', { className: 'stbm-field' }, [el('span', { text: '次级关键词（keysecondary）' }), keySecInput]),
                el('label', { className: 'stbm-field' }, [el('span', { text: '次级逻辑（selectiveLogic）' }), logicSelect]),
              ]),
              el('div', { className: 'stbm-form-row' }, [
                el('label', { className: 'stbm-field' }, [el('span', { text: '全词匹配' }), wholeWordsSelect]),
                el('label', { className: 'stbm-field' }, [el('span', { text: '大小写敏感' }), caseSensitiveSelect]),
                el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '扫描深度' }), scanDepthInput]),
              ]),
              el('div', { className: 'stbm-form-row' }, [
                el('label', { className: 'stbm-field' }, [el('span', { text: 'Inclusion Group' }), groupInput]),
                el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: '权重' }), groupWeightInput]),
                el('label', { className: 'stbm-inline-check stbm-align-end' }, [groupOverrideCheckbox, el('span', { text: '优先覆盖' })]),
              ]),
              el('div', { className: 'stbm-form-row' }, [
                el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: 'sticky' }), stickyInput]),
                el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: 'cooldown' }), cooldownInput]),
                el('label', { className: 'stbm-field stbm-field-sm' }, [el('span', { text: 'delay' }), delayInput]),
              ]),
              el('div', { className: 'stbm-check-grid' }, [
                el('label', { className: 'stbm-inline-check' }, [ignoreBudgetCheckbox, el('span', { text: '忽略预算' })]),
                el('label', { className: 'stbm-inline-check' }, [excludeRecCheckbox, el('span', { text: '不参与递归' })]),
                el('label', { className: 'stbm-inline-check' }, [preventRecCheckbox, el('span', { text: '禁止触发递归' })]),
                el('label', { className: 'stbm-inline-check' }, [delayRecCheckbox, el('span', { text: '延迟到递归激活' })]),
              ]),
              el('div', { className: 'stbm-field stbm-field-full' }, [
                el('span', { text: '限制生成类型（triggers）' }),
                triggerGroup.container,
              ]),
            ]),
          ]),
          valBox,
          errBox,
          el('div', { className: 'stbm-subpanel-actions' }, [
            el('button', {
              type: 'button',
              className: 'stbm-btn stbm-btn-ghost stbm-btn-sm',
              text: '取消',
              onclick: (e) => {
                e.stopPropagation();
                rec.editingUid = null;
                renderEntries();
              },
            }),
            saveBtn,
          ]),
        ]),
      ]);

      runVal();
      return editorWrap;
    }

    function renderEntries() {
      const q = rec.query.trim().toLowerCase();
      const visible = entries.filter((item) => {
        if (!q) return true;
        const e = item.entry || {};
        const haystack = [
          String(item.uid),
          e.comment || '',
          Array.isArray(e.key) ? e.key.join(' ') : '',
          Array.isArray(e.keysecondary) ? e.keysecondary.join(' ') : '',
          e.content || '',
        ]
          .join('\n')
          .toLowerCase();
        return haystack.includes(q);
      });

      entriesHost.textContent = '';
      if (visible.length === 0) {
        entriesHost.appendChild(
          el('div', {
            className: 'stbm-empty',
            text: entries.length === 0 ? '这本世界书目前还没有条目，可点击上方「+ 插到顶部」直接添加。' : '没有匹配的条目。',
          }),
        );
        return;
      }

      const frag = document.createDocumentFragment();
      for (const item of visible) {
        const entry = item.entry || {};
        const isEditing = rec.editingUid === item.uid;
        const expanded = isEditing || rec.expandedUids.has(item.uid);
        const title = String(entry.comment || '').trim() || '(无备注标题)';
        const keys = Array.isArray(entry.key) ? entry.key : [];
        const keysSecondary = Array.isArray(entry.keysecondary) ? entry.keysecondary : [];
        const strategyLabel = entry.disable
          ? '⛔ 已禁用'
          : entry.constant
            ? '🔵 常驻'
            : entry.vectorized
              ? '🔗 向量'
              : '🟢 关键词';

        const posText = Number(entry.position) === 4
          ? `@ D=${entry.depth ?? 4} (${getWorldbookRoleLabel(entry.role ?? 0)})`
          : Number(entry.position) === 7
            ? `Outlet: ${entry.outletName || '(未命名)'}`
            : getWorldbookPositionLabel(entry.position ?? 1);

        const toggleExpand = () => {
          if (isEditing) return;
          if (rec.expandedUids.has(item.uid)) rec.expandedUids.delete(item.uid);
          else rec.expandedUids.add(item.uid);
          renderEntries();
        };

        const openRelativeInsert = (placement, e) => {
          e.stopPropagation();
          const refOrder = Number.isFinite(Number(entry.order)) ? Number(entry.order) : 100;
          openWorldbookInsertPanel({
            targetMode: 'single',
            targetName: bookName,
            placement,
            anchorUid: item.uid,
            anchorLabel: `插在 #${item.listIndex + 1}「${title}」(UID ${item.uid}) ${placement === 'before_uid' ? '之前' : '之后'}`,
            position: Number.isInteger(Number(entry.position)) ? Number(entry.position) : 1,
            depth: Number.isInteger(Number(entry.depth)) ? Number(entry.depth) : 4,
            role: Number.isInteger(Number(entry.role)) ? Number(entry.role) : 0,
            outletName: entry.outletName || '',
            order: placement === 'before_uid' ? refOrder + 1 : Math.max(0, refOrder - 1),
          });
        };

        const header = el('div', { className: 'stbm-entry-head', onclick: toggleExpand }, [
          el('div', { className: 'stbm-entry-meta-main' }, [
            el('div', { className: 'stbm-entry-title-row' }, [
              el('span', { className: 'stbm-index-pill', text: `#${item.listIndex + 1}` }),
              el('span', { className: 'stbm-badge stbm-badge-muted', text: `UID ${item.uid}` }),
              el('span', { className: `stbm-badge ${entry.disable ? 'stbm-badge-danger' : 'stbm-badge-primary'}`, text: strategyLabel }),
              el('span', { className: 'stbm-entry-title', text: title }),
            ]),
            el('div', { className: 'stbm-entry-sub' }, [
              el('span', { text: `位置：${posText}` }),
              el('span', { text: `排序 order：${entry.order ?? 100}` }),
              keys.length > 0 ? el('span', { text: `主关键词：${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ' ...' : ''}` }) : null,
            ]),
          ]),
          el('div', { className: 'stbm-entry-actions' }, [
            el('button', {
              type: 'button',
              className: `stbm-btn ${isEditing ? 'stbm-btn-ghost' : 'stbm-btn-primary'} stbm-btn-xs`,
              text: isEditing ? '取消编辑' : '编辑',
              onclick: (e) => {
                e.stopPropagation();
                rec.editingUid = isEditing ? null : item.uid;
                renderEntries();
              },
            }),
            el('button', {
              type: 'button',
              className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
              text: expanded && !isEditing ? '收起内容' : '查看内容',
              onclick: (e) => {
                e.stopPropagation();
                if (isEditing) {
                  rec.editingUid = null;
                  rec.expandedUids.add(item.uid);
                  renderEntries();
                } else {
                  toggleExpand();
                }
              },
            }),
            el('button', {
              type: 'button',
              className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
              title: '在此条目之前插入新条目',
              text: '↑ 插在此前',
              onclick: (e) => openRelativeInsert('before_uid', e),
            }),
            el('button', {
              type: 'button',
              className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
              title: '在此条目之后插入新条目',
              text: '↓ 插在此后',
              onclick: (e) => openRelativeInsert('after_uid', e),
            }),
          ]),
        ]);

        const entryCard = el('div', { className: `stbm-entry-card ${expanded ? 'is-expanded' : ''} ${isEditing ? 'is-editing' : ''}` }, [header]);

        if (isEditing) {
          entryCard.appendChild(buildWorldbookInlineEditor(item));
        } else if (expanded) {
          const metaPairs = [
            `主关键词：${keys.length > 0 ? keys.join(', ') : '(无)'}`,
            keysSecondary.length > 0
              ? `次级关键词（${getSelectiveLogicLabel(entry.selectiveLogic)}）：${keysSecondary.join(', ')}`
              : null,
            `触发概率：${entry.probability ?? 100}% ｜ displayIndex：${item.displayIndex}`,
            entry.group ? `Inclusion Group：${entry.group}（权重 ${entry.groupWeight ?? 100}，优先覆盖 ${entry.groupOverride ? '开' : '关'}）` : null,
            (entry.sticky || entry.cooldown || entry.delay)
              ? `时效：sticky=${entry.sticky || 0} / cooldown=${entry.cooldown || 0} / delay=${entry.delay || 0}`
              : null,
            Array.isArray(entry.triggers) && entry.triggers.length > 0 ? `限制触发类型：${entry.triggers.join(', ')}` : null,
          ].filter(Boolean);

          const copyBtn = el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '复制正文',
            onclick: async (e) => {
              e.stopPropagation();
              const ok = await copyTextToClipboard(entry.content || '');
              copyBtn.textContent = ok ? '已复制' : '浏览器不支持复制';
              setTimeout(() => {
                copyBtn.textContent = '复制正文';
              }, 1500);
            },
          });

          const body = el('div', { className: 'stbm-entry-body' }, [
            el(
              'div',
              { className: 'stbm-entry-kv' },
              metaPairs.map((line) => el('div', { text: line })),
            ),
            el('div', { className: 'stbm-content-head' }, [
              el('span', { text: `正文内容（${String(entry.content || '').length} 字符）` }),
              copyBtn,
            ]),
            el('pre', {
              className: 'stbm-content-pre',
              text: String(entry.content || '') || '(正文为空)',
            }),
          ]);
          entryCard.appendChild(body);
        }

        frag.appendChild(entryCard);
      }
      entriesHost.appendChild(frag);
    }

    const filterRow = el('div', { className: 'stbm-toolbar' }, [
      el('input', {
        type: 'search',
        className: 'stbm-input stbm-search',
        placeholder: '在当前世界书内搜索备注、关键词、UID 或正文内容...',
        value: rec.query,
        oninput: (e) => {
          rec.query = e.target.value;
          renderEntries();
        },
      }),
      el('div', { className: 'stbm-toolbar-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '全部展开',
          onclick: () => {
            entries.forEach((item) => rec.expandedUids.add(item.uid));
            renderEntries();
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '全部收起',
          onclick: () => {
            rec.expandedUids.clear();
            renderEntries();
          },
        }),
      ]),
    ]);

    card.appendChild(filterRow);
    renderEntries();
    card.appendChild(entriesHost);
    return card;
  }

  function renderWorldbooksTab() {
    const container = el('div', {
      className: `stbm-tab-content ${state.mobilePane === 'detail' ? 'stbm-mobile-in-detail' : ''}`,
    });

    const filters = [
      { id: 'all', label: `全部 (${state.worldbooks.length})` },
      { id: 'bound', label: `角色已绑定 (${state.worldbooks.filter((b) => b.isCharacterBound).length})` },
      { id: 'primary', label: `角色主书 (${state.worldbooks.filter((b) => b.primaryCharacters.length > 0).length})` },
      { id: 'extra', label: `角色附加书 (${state.worldbooks.filter((b) => b.extraCharacters.length > 0).length})` },
      { id: 'unbound', label: `未绑定 (${state.worldbooks.filter((b) => !b.isCharacterBound).length})` },
    ];

    const selectedCount = state.selectedWorldbooks.size;
    const topRow = el('div', { className: 'stbm-top-strip' }, [
      el(
        'div',
        { className: 'stbm-filter-bar' },
        filters.map((f) =>
          el('button', {
            type: 'button',
            className: `stbm-chip ${state.worldbookFilter === f.id ? 'is-active' : ''}`,
            text: f.label,
            onclick: () => {
              state.worldbookFilter = f.id;
              renderBody();
            },
          }),
        ),
      ),
      el('div', { className: 'stbm-toolbar-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `导出备份 (${selectedCount})`,
          onclick: async () => {
            try {
              const res = await exportBackupBundle('worldbook', Array.from(state.selectedWorldbooks));
              setSimpleBanner('success', `已导出 ${res.exportedCount} 本世界书备份 JSON`);
            } catch (error) {
              setSimpleBanner('error', `导出备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-primary stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `批量添加条目 (${selectedCount})`,
          onclick: () => {
            if (state.worldbookPanel === 'add' && !state.worldbookInsertDraft) {
              state.worldbookPanel = 'none';
              renderBody();
            } else {
              openWorldbookInsertPanel(null);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-danger stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `批量删除 (${selectedCount})`,
          onclick: () => {
            state.worldbookPanel = state.worldbookPanel === 'delete' ? 'none' : 'delete';
            if (state.worldbookPanel === 'delete') state.mobilePane = 'detail';
            renderBody({ scrollRightToTop: state.worldbookPanel === 'delete' });
          },
        }),
      ]),
    ]);

    const listEl = el('div', { className: 'stbm-list' });

    function renderWorldbookListItems() {
      const currentFiltered = getFilteredWorldbooks();
      listEl.textContent = '';
      if (currentFiltered.length === 0) {
        listEl.appendChild(el('div', { className: 'stbm-empty', text: '没有匹配的世界书。请检查筛选条件或点击右上角“刷新列表”。' }));
        return;
      }
      const frag = document.createDocumentFragment();
      for (const book of currentFiltered) {
        const checked = state.selectedWorldbooks.has(book.name);
        const isOpen = state.openWorldbooks.has(book.name);
        const isActive = state.activeWorldbookName === book.name;
        const cb = el('input', { type: 'checkbox', checked, title: '勾选用于批量操作' });
        cb.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.selectedWorldbooks.has(book.name)) state.selectedWorldbooks.delete(book.name);
          else state.selectedWorldbooks.add(book.name);
          renderBody();
        });

        const badges = el('div', { className: 'stbm-badges' });
        if (isActive) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-active', text: '当前查看' }));
        } else if (isOpen) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-extra', text: '已打开标签' }));
        }
        if (book.primaryCharacters.length > 0) {
          badges.appendChild(
            el('span', {
              className: 'stbm-badge stbm-badge-primary',
              text: `主书 · ${book.primaryCharacters.map((c) => c.name).join('、')}`,
            }),
          );
        }
        if (book.extraCharacters.length > 0) {
          badges.appendChild(
            el('span', {
              className: 'stbm-badge stbm-badge-extra',
              text: `附加书 · ${book.extraCharacters.map((c) => c.name).join('、')}`,
            }),
          );
        }
        if (!book.isCharacterBound) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-muted', text: '未绑定 / 全局' }));
        }

        const row = el(
          'div',
          {
            className: `stbm-list-item ${checked ? 'is-selected' : ''} ${isActive ? 'is-inspecting' : ''}`,
            onclick: () => inspectWorldbook(book.name),
          },
          [
            cb,
            el('div', { className: 'stbm-item-main' }, [
              el('div', { className: 'stbm-item-title', text: book.name }),
              badges,
            ]),
          ],
        );
        frag.appendChild(row);
      }
      listEl.appendChild(frag);
    }

    const leftPane = el('div', { className: 'stbm-pane-left' }, [
      el('div', { className: 'stbm-pane-controls' }, [
        el('input', {
          type: 'search',
          className: 'stbm-input',
          placeholder: '搜索世界书或角色名（点名称打开，点框多选）...',
          value: state.worldbookSearch,
          oninput: (e) => {
            state.worldbookSearch = e.target.value;
            renderWorldbookListItems();
          },
        }),
        el('div', { className: 'stbm-mini-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '全选当前',
            onclick: () => {
              getFilteredWorldbooks().forEach((b) => state.selectedWorldbooks.add(b.name));
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '反选',
            onclick: () => {
              getFilteredWorldbooks().forEach((b) => {
                if (state.selectedWorldbooks.has(b.name)) state.selectedWorldbooks.delete(b.name);
                else state.selectedWorldbooks.add(b.name);
              });
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '清空勾选',
            onclick: () => {
              state.selectedWorldbooks.clear();
              if (state.worldbookPanel === 'delete') state.worldbookPanel = 'none';
              renderBody();
            },
          }),
        ]),
      ]),
      listEl,
    ]);

    const rightChildren = [];
    if (state.worldbookPanel === 'add' && (selectedCount > 0 || state.worldbookInsertDraft?.targetName || state.activeWorldbookName)) {
      rightChildren.push(renderWorldbookAddPanel());
    } else if (state.worldbookPanel === 'delete' && selectedCount > 0) {
      rightChildren.push(renderWorldbookDeletePanel());
    }
    rightChildren.push(renderWorldbookInspector());

    const rightPane = el('div', { className: 'stbm-pane-right' }, rightChildren);
    const mobileBar = renderMobilePaneSwitcher(
      `← 世界书列表 (${state.worldbooks.length})`,
      `详情 / 操作${state.openWorldbooks.size ? ` (${state.openWorldbooks.size})` : ''}`,
    );

    renderWorldbookListItems();
    container.appendChild(topRow);
    container.appendChild(mobileBar);
    container.appendChild(
      el('div', { className: `stbm-split stbm-mobile-pane-${state.mobilePane}` }, [leftPane, rightPane]),
    );
    return container;
  }

  function renderPresetAddPanel() {
    const draft = state.presetInsertDraft || {};
    const activeName = draft.targetName || state.activePresetName || null;
    const activeRec = activeName ? state.openPresets.get(activeName) : null;
    const inspectedInfo = activeRec?.data ? listPresetPromptsOrdered(activeRec.data, activeRec.groupId) : null;

    const batchNames = Array.from(state.selectedPresets);
    const canChooseScope = Boolean(activeName && batchNames.length > 0);
    let targetScope = draft.targetMode || (batchNames.length > 0 && !draft.targetName ? 'batch' : 'single');
    if (targetScope === 'batch' && batchNames.length === 0 && activeName) targetScope = 'single';
    if (targetScope === 'single' && !activeName && batchNames.length > 0) targetScope = 'batch';

    function getTargetNames() {
      if (targetScope === 'single' && activeName) return [activeName];
      return batchNames;
    }

    const card = el('div', { className: 'stbm-subpanel' });
    const titleNode = el('h4');

    function updateHeaderAndSubmitText() {
      const names = getTargetNames();
      const targetLabel = targetScope === 'single' && activeName
        ? `预设「${activeName}」`
        : `${names.length} 个已勾选预设`;
      titleNode.textContent = `向 ${targetLabel} 插入新提示词条目（遵循 Prompt Manager 规则）`;
      submitBtn.textContent = `立即写入 ${targetLabel}`;
      submitBtn.disabled = state.busy || names.length === 0;
    }

    card.appendChild(
      el('div', { className: 'stbm-subpanel-head' }, [
        titleNode,
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '收起',
          onclick: () => {
            state.presetPanel = 'none';
            state.presetInsertDraft = null;
            renderBody();
          },
        }),
      ]),
    );

    const scopeSelect = canChooseScope
      ? el('select', { className: 'stbm-select' }, [
          el('option', { value: 'single', text: `仅写入当前查看的预设「${activeName}」`, selected: targetScope === 'single' }),
          el('option', { value: 'batch', text: `批量写入全部已勾选的 ${batchNames.length} 个预设`, selected: targetScope === 'batch' }),
        ])
      : null;

    const nameInput = el('input', { type: 'text', className: 'stbm-input', placeholder: '必填，例如：文风与防抢话约束' });
    const idInput = el('input', { type: 'text', className: 'stbm-input', placeholder: '留空自动生成唯一标识（不能与 main / jailbreak 等系统标识重名）' });
    const roleSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'system', text: 'system（系统提示词·默认）', selected: true }),
      el('option', { value: 'user', text: 'user（用户身份）' }),
      el('option', { value: 'assistant', text: 'assistant（助手身份）' }),
    ]);
    const enabledCheckbox = el('input', { type: 'checkbox', checked: true });
    const forbidOverrideCheckbox = el('input', { type: 'checkbox', checked: false });
    const injPosSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: '0', text: '0 · 相对位置（Relative，按 prompt_order 排列）', selected: true }),
      el('option', { value: '1', text: '1 · 聊天内深度插入（Absolute / In-Chat）' }),
    ]);
    const injDepthInput = el('input', { type: 'number', className: 'stbm-input', value: '4', min: '0' });
    const injOrderInput = el('input', { type: 'number', className: 'stbm-input', value: '100' });

    const defaultPlacement = draft.placement || 'end';
    const placementSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'end', text: '追加到 prompt_order 末尾', selected: defaultPlacement === 'end' }),
      el('option', { value: 'start', text: '插入到 prompt_order 最顶部（第 1 位）', selected: defaultPlacement === 'start' }),
      el('option', { value: 'before_anchor', text: '插入到指定条目之前', selected: defaultPlacement === 'before_anchor' }),
      el('option', { value: 'after_anchor', text: '插入到指定条目之后', selected: defaultPlacement === 'after_anchor' }),
      el('option', { value: 'at_index', text: '按 prompt_order 序号位置插入（第 N 位）', selected: defaultPlacement === 'at_index' }),
    ]);

    const anchorOptions = [];
    const seenAnchorIds = new Set();
    if (inspectedInfo) {
      for (const item of inspectedInfo.orderedEntries) {
        if (seenAnchorIds.has(item.identifier)) continue;
        seenAnchorIds.add(item.identifier);
        const labelName = item.prompt?.name || item.identifier;
        anchorOptions.push({
          value: item.identifier,
          label: `#${item.orderIndex + 1} ${labelName} (${item.identifier})`,
        });
      }
    }
    for (const sysOpt of PRESET_ANCHOR_OPTIONS) {
      if (seenAnchorIds.has(sysOpt.value)) continue;
      seenAnchorIds.add(sysOpt.value);
      anchorOptions.push(sysOpt);
    }
    if (draft.anchorIdentifier && !seenAnchorIds.has(draft.anchorIdentifier)) {
      anchorOptions.unshift({ value: draft.anchorIdentifier, label: `${draft.anchorIdentifier}` });
    }

    const defaultAnchor = draft.anchorIdentifier || anchorOptions[0]?.value || 'jailbreak';
    const anchorSelect = el(
      'select',
      { className: 'stbm-select' },
      anchorOptions.map((a) => el('option', { value: a.value, text: a.label, selected: a.value === defaultAnchor })),
    );
    const customAnchorInput = el('input', {
      type: 'text',
      className: 'stbm-input',
      placeholder: '可选：手填其他自定义 identifier 覆盖左侧下拉框',
    });
    const insertPosNumInput = el('input', {
      type: 'number',
      className: 'stbm-input',
      min: '1',
      value: String(draft.insertIndex !== undefined && draft.insertIndex !== null ? Number(draft.insertIndex) + 1 : 1),
    });

    const conflictSelect = el('select', { className: 'stbm-select' }, [
      el('option', { value: 'skip_by_identifier', text: '同标识已存在则跳过（推荐）', selected: settings.defaultPresetConflictMode === 'skip_by_identifier' }),
      el('option', { value: 'overwrite_by_identifier', text: '同标识已存在则覆盖更新（保留原排序位置）', selected: settings.defaultPresetConflictMode === 'overwrite_by_identifier' }),
      el('option', { value: 'append_new_id', text: '同标识冲突时自动生成新标识追加', selected: settings.defaultPresetConflictMode === 'append_new_id' }),
    ]);
    const contentTextarea = el('textarea', {
      className: 'stbm-textarea',
      rows: '5',
      placeholder: '输入提示词正文，支持 {{char}}、{{user}} 等宏...',
    });
    const triggerGroup = renderTriggerCheckboxes('stbm_preset');

    const depthRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
      el('label', { className: 'stbm-field' }, [el('span', { text: '聊天内深度（injection_depth，0=最末尾）' }), injDepthInput]),
      el('label', { className: 'stbm-field' }, [el('span', { text: '同深度排序（injection_order，越小越靠前）' }), injOrderInput]),
    ]);
    const anchorRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
      el('label', { className: 'stbm-field' }, [el('span', { text: '目标锚点条目（支持当前预设自定义条目与系统锚点）' }), anchorSelect]),
      el('label', { className: 'stbm-field' }, [el('span', { text: '或手填自定义锚点 identifier' }), customAnchorInput]),
    ]);
    const insertIndexWrap = el('label', { className: 'stbm-field stbm-field-sm stbm-hidden' }, [
      el('span', { text: '插入到第几位（从 1 起）' }),
      insertPosNumInput,
    ]);
    const validationBox = el('div', { className: 'stbm-validation-box' });

    function collectInput() {
      return {
        name: nameInput.value,
        identifier: idInput.value,
        role: roleSelect.value,
        enabled: enabledCheckbox.checked,
        forbid_overrides: forbidOverrideCheckbox.checked,
        injection_position: Number(injPosSelect.value),
        injection_depth: Number(injDepthInput.value),
        injection_order: Number(injOrderInput.value),
        content: contentTextarea.value,
        injection_trigger: triggerGroup.getSelected(),
      };
    }

    function updateDynamicAndValidate() {
      depthRow.classList.toggle('stbm-hidden', Number(injPosSelect.value) !== 1);
      const pl = placementSelect.value;
      const needsAnchor = pl === 'before_anchor' || pl === 'after_anchor';
      anchorRow.classList.toggle('stbm-hidden', !needsAnchor);
      insertIndexWrap.classList.toggle('stbm-hidden', pl !== 'at_index');

      const check = validatePresetPromptInput(collectInput());
      validationBox.textContent = '';
      check.errors.forEach((msg) => validationBox.appendChild(el('div', { className: 'stbm-val-err', text: `❌ ${msg}` })));
      check.warnings.forEach((msg) => validationBox.appendChild(el('div', { className: 'stbm-val-warn', text: `⚠️ ${msg}` })));
      if (check.valid && check.warnings.length === 0) {
        validationBox.appendChild(
          el('div', {
            className: 'stbm-val-ok',
            text: '✅ 规则校验通过：自动固定 system_prompt=false、marker=false，并同步更新 prompts 与 prompt_order。',
          }),
        );
      }
      return check;
    }

    [nameInput, idInput, roleSelect, injPosSelect, injDepthInput, injOrderInput, placementSelect, anchorSelect, customAnchorInput, contentTextarea].forEach((node) => {
      node.addEventListener('input', updateDynamicAndValidate);
      node.addEventListener('change', updateDynamicAndValidate);
    });

    const submitBtn = el('button', {
      type: 'button',
      className: 'stbm-btn stbm-btn-primary',
      onclick: async () => {
        const check = updateDynamicAndValidate();
        if (!check.valid) return;
        const targetNames = getTargetNames();
        if (targetNames.length === 0) return;

        settings.defaultPresetConflictMode = conflictSelect.value;
        saveExtensionSettings();

        const pl = placementSelect.value;
        const resolvedAnchor = customAnchorInput.value.trim() || anchorSelect.value;
        const rawOneBased = Number(insertPosNumInput.value);
        const zeroBasedIndex = Number.isInteger(rawOneBased) && rawOneBased >= 1 ? rawOneBased - 1 : 0;

        state.busy = true;
        state.progressText = `准备写入 ${targetNames.length} 个预设...`;
        renderBody();
        try {
          const results = await batchAddPresetPrompt(
            targetNames,
            collectInput(),
            {
              conflictMode: conflictSelect.value,
              placement: pl,
              anchorIdentifier: resolvedAnchor,
              insertIndex: pl === 'at_index' ? zeroBasedIndex : null,
            },
            (curr, total, name) => {
              state.progressText = `正在写入预设 (${curr}/${total})：${name}`;
              renderBody();
            },
          );
          pushLog('写入对话补全预设新条目', results);
          for (const writtenName of targetNames) {
            const openRec = state.openPresets.get(writtenName);
            if (openRec) openRec.data = null;
          }
          state.presetPanel = 'none';
          state.presetInsertDraft = null;
        } finally {
          state.busy = false;
          state.progressText = '';
          await refreshAllData();
        }
      },
    });

    if (scopeSelect) {
      scopeSelect.addEventListener('change', () => {
        targetScope = scopeSelect.value;
        updateHeaderAndSubmitText();
      });
    }

    const formChildren = [];
    if (draft.anchorLabel) {
      formChildren.push(el('div', { className: 'stbm-val-ok', text: `📍 已选插入位置：${draft.anchorLabel}` }));
    }
    if (scopeSelect) {
      formChildren.push(
        el('div', { className: 'stbm-form-row' }, [
          el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '写入范围' }), scopeSelect]),
        ]),
      );
    }

    formChildren.push(
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '提示词显示名（name · 必填）' }), nameInput]),
        el('label', { className: 'stbm-field' }, [el('span', { text: '唯一标识（identifier · 可留空）' }), idInput]),
      ]),
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '发送角色（role）' }), roleSelect]),
        el('label', { className: 'stbm-field' }, [el('span', { text: '注入模式（injection_position）' }), injPosSelect]),
      ]),
      depthRow,
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: 'prompt_order 插入位置' }), placementSelect]),
        insertIndexWrap,
      ]),
      anchorRow,
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '同 identifier 冲突策略' }), conflictSelect]),
        el('div', { className: 'stbm-check-row stbm-align-end' }, [
          el('label', { className: 'stbm-inline-check' }, [enabledCheckbox, el('span', { text: '默认启用（enabled）' })]),
          el('label', { className: 'stbm-inline-check' }, [forbidOverrideCheckbox, el('span', { text: '禁止角色卡覆盖' })]),
        ]),
      ]),
      el('div', { className: 'stbm-form-row' }, [
        el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '提示词正文（content）' }), contentTextarea]),
      ]),
      el('details', { className: 'stbm-details' }, [
        el('summary', { text: '展开高级选项（生成类型过滤 injection_trigger）' }),
        el('div', { className: 'stbm-details-body' }, [
          el('div', { className: 'stbm-field stbm-field-full' }, [
            el('span', { text: '留空表示所有生成类型均触发；勾选后仅对所选类型生效：' }),
            triggerGroup.container,
          ]),
        ]),
      ]),
      validationBox,
      el('div', { className: 'stbm-subpanel-actions' }, [submitBtn]),
    );

    card.appendChild(el('div', { className: 'stbm-form' }, formChildren));
    updateHeaderAndSubmitText();
    updateDynamicAndValidate();
    return card;
  }

  function renderPresetDeletePanel() {
    const selectedItems = state.presets.filter((p) => state.selectedPresets.has(p.name));
    const hasActive = selectedItems.some((p) => p.isActive);
    const hasDefault = selectedItems.some((p) => p.isDefault);

    return el('div', { className: 'stbm-subpanel stbm-subpanel-danger' }, [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `确认批量删除 ${selectedItems.length} 个对话补全预设（不可撤销）` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '取消',
          onclick: () => {
            state.presetPanel = 'none';
            renderBody();
          },
        }),
      ]),
      el('p', { className: 'stbm-hint', text: '以下 Chat Completion (openai) 预设文件将被永久删除，建议先导出备份：' }),
      el(
        'div',
        { className: 'stbm-tag-list' },
        selectedItems.map((p) =>
          el('span', {
            className: 'stbm-tag stbm-tag-danger',
            text: `${p.name}${p.isActive ? ' [当前使用]' : ''}${p.isDefault ? ' [Default]' : ''}`,
          }),
        ),
      ),
      hasActive ? el('div', { className: 'stbm-val-err', text: '⚠️ 警告：待删列表中包含【当前正在使用的预设】！删除后酒馆可能自动切换到其他预设。' }) : null,
      hasDefault ? el('div', { className: 'stbm-val-warn', text: '⚠️ 提醒：待删列表中包含 Default 预设，请确认确实需要删除。' }) : null,
      el('div', { className: 'stbm-subpanel-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary',
          disabled: state.busy,
          text: '先导出所选备份 JSON',
          onclick: async () => {
            try {
              const res = await exportBackupBundle('preset', selectedItems.map((p) => p.name));
              setSimpleBanner('success', `已导出 ${res.exportedCount} 个预设备份 JSON${res.failed.length ? `（${res.failed.length} 个导出失败）` : ''}`);
            } catch (error) {
              setSimpleBanner('error', `导出备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-danger',
          disabled: state.busy || selectedItems.length === 0,
          text: `确认永久删除 ${selectedItems.length} 个预设`,
          onclick: async () => {
            state.busy = true;
            state.progressText = `准备删除 ${selectedItems.length} 个预设...`;
            renderBody();
            try {
              const results = await batchDeleteOpenAIPresets(
                selectedItems.map((p) => p.name),
                (curr, total, name) => {
                  state.progressText = `正在删除预设 (${curr}/${total})：${name}`;
                  renderBody();
                },
              );
              pushLog('批量删除对话补全预设', results);
              state.selectedPresets.clear();
              state.presetPanel = 'none';
            } finally {
              state.busy = false;
              state.progressText = '';
              await refreshAllData();
            }
          },
        }),
      ]),
    ]);
  }

  function renderPresetInspector() {
    const openNames = Array.from(state.openPresets.keys());
    if (openNames.length === 0 || !state.activePresetName) {
      return el('div', { className: 'stbm-inspector-empty' }, [
        el('div', { className: 'stbm-inspector-empty-title', text: '点击左侧任意对话补全预设，在此查看全部提示词条目与正文' }),
        el('div', {
          className: 'stbm-hint',
          text: '支持同时点开多个预设在顶部切换查看；点左侧复选框可执行批量添加条目、导出备份或批量删除。',
        }),
      ]);
    }

    const presetName = state.activePresetName;
    const rec = state.openPresets.get(presetName);
    if (!rec) return null;

    const parsed = rec.data ? listPresetPromptsOrdered(rec.data, rec.groupId) : null;
    const card = el('div', { className: 'stbm-inspector' });

    const openTabsBar = el('div', { className: 'stbm-open-tabs' }, [
      ...openNames.map((tabName) => {
        const isActive = tabName === presetName;
        return el(
          'div',
          {
            className: `stbm-open-tab ${isActive ? 'is-active' : ''}`,
            onclick: () => {
              state.activePresetName = tabName;
              renderBody();
            },
          },
          [
            el('span', { className: 'stbm-open-tab-label', text: tabName, title: tabName }),
            el('button', {
              type: 'button',
              className: 'stbm-open-tab-close',
              title: '关闭此标签',
              text: '×',
              onclick: (e) => {
                e.stopPropagation();
                closePresetTab(tabName);
              },
            }),
          ],
        );
      }),
      openNames.length > 1
        ? el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '关闭全部标签',
            onclick: () => {
              state.openPresets.clear();
              state.activePresetName = null;
              renderBody();
            },
          })
        : null,
    ]);
    card.appendChild(openTabsBar);

    const subtitleText = rec.loading
      ? '正在加载预设条目...'
      : parsed
        ? `队列内 ${parsed.orderedEntries.length} 条${parsed.unorderedEntries.length ? ` · 未入队列 ${parsed.unorderedEntries.length} 条` : ''} · 点条目展开完整正文，或点「↑/↓ 插入」就地选位新增`
        : '';

    card.appendChild(
      el('div', { className: 'stbm-inspector-head' }, [
        el('div', { className: 'stbm-inspector-title-wrap' }, [
          el('h4', { text: presetName }),
          el('span', { className: 'stbm-hint', text: subtitleText }),
        ]),
        el('div', { className: 'stbm-toolbar-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-primary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: '+ 插到顶部',
            onclick: () => openPresetInsertPanel({
              targetMode: 'single',
              targetName: presetName,
              placement: 'start',
              anchorLabel: `预设「${presetName}」prompt_order 最顶部`,
            }),
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: '+ 插到末尾',
            onclick: () => openPresetInsertPanel({
              targetMode: 'single',
              targetName: presetName,
              placement: 'end',
              anchorLabel: `预设「${presetName}」prompt_order 最末尾`,
            }),
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: rec.renaming ? '取消重命名' : '重命名预设',
            onclick: () => {
              rec.renaming = !rec.renaming;
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            disabled: rec.loading,
            text: '刷新条目',
            onclick: () => inspectPreset(presetName, { forceReload: true }),
          }),
        ]),
      ]),
    );

    if (rec.renaming) {
      const renameInput = el('input', { type: 'text', className: 'stbm-input', value: presetName, placeholder: '输入新预设名称...' });
      const renameErr = el('div', { className: 'stbm-val-err' });
      const renameOkBtn = el('button', {
        type: 'button',
        className: 'stbm-btn stbm-btn-primary stbm-btn-xs',
        text: '确认重命名',
        onclick: async () => {
          renameErr.textContent = '';
          renameOkBtn.disabled = true;
          renameOkBtn.textContent = '重命名中...';
          try {
            const res = await renameOpenAIPreset(presetName, renameInput.value);
            state.openPresets.delete(presetName);
            state.selectedPresets.delete(presetName);
            state.activePresetName = res.newName;
            pushLog('重命名对话补全预设', [{ name: presetName, status: 'success', message: res.message }]);
            await refreshAllData();
            await inspectPreset(res.newName, { forceReload: true });
          } catch (error) {
            renameErr.textContent = error instanceof Error ? error.message : String(error);
            renameOkBtn.disabled = false;
            renameOkBtn.textContent = '确认重命名';
          }
        },
      });
      card.appendChild(
        el('div', { className: 'stbm-subpanel' }, [
          el('div', { className: 'stbm-inline-bar' }, [renameInput, renameOkBtn]),
          renameErr,
        ]),
      );
    }

    if (rec.loading) {
      card.appendChild(el('div', { className: 'stbm-empty', text: '正在从酒馆读取预设详细条目与内容...' }));
      return card;
    }

    if (rec.error) {
      card.appendChild(el('div', { className: 'stbm-val-err', text: `读取预设失败：${rec.error}` }));
      return card;
    }

    if (!parsed) return card;

    const entriesHost = el('div', { className: 'stbm-entry-list' });

    function buildPresetInlineEditor(item) {
      const p = item.prompt || {};
      const isMarker = Boolean(p.marker);
      const isSystem = Boolean(p.system_prompt);

      const nameInput = el('input', { type: 'text', className: 'stbm-input', value: String(p.name ?? item.identifier) });
      const enabledCheckbox = el('input', { type: 'checkbox', checked: Boolean(item.enabled) });
      const syncAllGroupsCheckbox = el('input', { type: 'checkbox', checked: true });

      const roleSelect = el('select', { className: 'stbm-select' }, [
        el('option', { value: 'system', text: 'system（系统提示词）', selected: (p.role || 'system') === 'system' }),
        el('option', { value: 'user', text: 'user（用户身份）', selected: p.role === 'user' }),
        el('option', { value: 'assistant', text: 'assistant（助手身份）', selected: p.role === 'assistant' }),
      ]);
      const forbidCheckbox = el('input', { type: 'checkbox', checked: Boolean(p.forbid_overrides) });
      const injPosVal = Number(p.injection_position) === 1 ? 1 : 0;
      const injPosSelect = el('select', { className: 'stbm-select' }, [
        el('option', { value: '0', text: '0 · 相对顺序（Relative）', selected: injPosVal === 0 }),
        el('option', { value: '1', text: '1 · 聊天内深度（In-Chat）', selected: injPosVal === 1 }),
      ]);
      const injDepthInput = el('input', { type: 'number', className: 'stbm-input', value: String(p.injection_depth ?? 4), min: '0' });
      const injOrderInput = el('input', { type: 'number', className: 'stbm-input', value: String(p.injection_order ?? 100) });
      const contentTextarea = el('textarea', { className: 'stbm-textarea stbm-textarea-lg', rows: '8', value: String(p.content ?? '') });
      const triggerGroup = renderTriggerCheckboxes(`stbm_pe_${item.identifier}`, p.injection_trigger);

      const depthRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
        el('label', { className: 'stbm-field' }, [el('span', { text: '聊天内深度（injection_depth）' }), injDepthInput]),
        el('label', { className: 'stbm-field' }, [el('span', { text: '同深度排序（injection_order）' }), injOrderInput]),
      ]);
      const valBox = el('div', { className: 'stbm-validation-box' });
      const errBox = el('div', { className: 'stbm-val-err' });

      function collectPatch() {
        if (isMarker) {
          return {
            name: nameInput.value,
            enabled: enabledCheckbox.checked,
          };
        }
        return {
          name: nameInput.value,
          enabled: enabledCheckbox.checked,
          role: roleSelect.value,
          forbid_overrides: forbidCheckbox.checked,
          injection_position: Number(injPosSelect.value),
          injection_depth: Number(injDepthInput.value),
          injection_order: Number(injOrderInput.value),
          content: contentTextarea.value,
          injection_trigger: triggerGroup.getSelected(),
        };
      }

      function runVal() {
        if (!isMarker) {
          depthRow.classList.toggle('stbm-hidden', Number(injPosSelect.value) !== 1);
        }
        const check = validatePresetPromptEditInput(collectPatch(), p);
        valBox.textContent = '';
        check.errors.forEach((m) => valBox.appendChild(el('div', { className: 'stbm-val-err', text: `❌ ${m}` })));
        check.warnings.forEach((m) => valBox.appendChild(el('div', { className: 'stbm-val-warn', text: `⚠️ ${m}` })));
        return check;
      }

      [nameInput, roleSelect, injPosSelect, injDepthInput, injOrderInput, contentTextarea].forEach((n) => {
        n.addEventListener('input', runVal);
        n.addEventListener('change', runVal);
      });

      const saveBtn = el('button', {
        type: 'button',
        className: 'stbm-btn stbm-btn-primary stbm-btn-sm',
        text: '保存修改',
        onclick: async (e) => {
          e.stopPropagation();
          const check = runVal();
          if (!check.valid) return;
          saveBtn.disabled = true;
          saveBtn.textContent = '保存中...';
          errBox.textContent = '';
          try {
            const updated = await editPresetPromptEntry(presetName, item.identifier, collectPatch(), {
              characterId: parsed.activeCharacterId,
              syncAllGroups: syncAllGroupsCheckbox.checked,
            });
            rec.data = updated.data;
            rec.editingId = null;
            rec.expandedIds.add(item.identifier);
            const activeMeta = state.presets.find((x) => x.name === presetName);
            const extraHint = activeMeta?.isActive ? '（若右侧原生 Prompt Manager 未自动刷新，重新选中此预设或刷新页面即可同步）' : '';
            pushLog('编辑对话补全预设条目', [{ name: `${presetName} / ${item.identifier}`, status: 'success', message: `${updated.reason}${extraHint}` }]);
            renderBody();
          } catch (error) {
            errBox.textContent = `保存失败：${error instanceof Error ? error.message : String(error)}`;
            saveBtn.disabled = false;
            saveBtn.textContent = '保存修改';
          }
        },
      });

      const formItems = [];
      if (isMarker) {
        formItems.push(
          el('div', {
            className: 'stbm-val-warn',
            text: 'ℹ️ 此条目为 SillyTavern 内置动态占位符（marker），正文由酒馆在发送请求时自动填充，不能修改正文；仅支持调整名称与启用开关。',
          }),
        );
      } else if (isSystem) {
        formItems.push(
          el('div', {
            className: 'stbm-val-ok',
            text: `🔒 系统提示词条目（identifier: ${item.identifier}）：保存时会自动保留系统标识与 system_prompt=true 保护属性。`,
          }),
        );
      }

      formItems.push(
        el('div', { className: 'stbm-form-row' }, [
          el('label', { className: 'stbm-field' }, [el('span', { text: '条目显示名称（name · 必填）' }), nameInput]),
          el('div', { className: 'stbm-check-row stbm-align-end' }, [
            el('label', { className: 'stbm-inline-check' }, [enabledCheckbox, el('span', { text: '启用此条目（同步 prompt_order）' })]),
            parsed.groups.length > 1
              ? el('label', { className: 'stbm-inline-check' }, [syncAllGroupsCheckbox, el('span', { text: '同步所有分组开关' })])
              : null,
          ]),
        ]),
      );

      if (!isMarker) {
        formItems.push(
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field' }, [el('span', { text: '发送角色（role）' }), roleSelect]),
            el('label', { className: 'stbm-field' }, [el('span', { text: '注入模式（injection_position）' }), injPosSelect]),
            el('label', { className: 'stbm-inline-check stbm-align-end' }, [forbidCheckbox, el('span', { text: '禁止角色卡覆盖' })]),
          ]),
          depthRow,
          el('div', { className: 'stbm-form-row' }, [
            el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '提示词正文（content）' }), contentTextarea]),
          ]),
          el('details', { className: 'stbm-details' }, [
            el('summary', { text: '生成类型过滤（injection_trigger，留空 = 全部生效）' }),
            el('div', { className: 'stbm-details-body' }, [triggerGroup.container]),
          ]),
        );
      }

      formItems.push(
        valBox,
        errBox,
        el('div', { className: 'stbm-subpanel-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-sm',
            text: '取消',
            onclick: (e) => {
              e.stopPropagation();
              rec.editingId = null;
              renderEntries();
            },
          }),
          saveBtn,
        ]),
      );

      const editorWrap = el('div', { className: 'stbm-entry-editor', onclick: (e) => e.stopPropagation() }, [
        el('div', { className: 'stbm-form' }, formItems),
      ]);
      runVal();
      return editorWrap;
    }

    function buildPromptEntryCard(item) {
      const p = item.prompt || {};
      const isEditing = rec.editingId === item.identifier;
      const expanded = isEditing || rec.expandedIds.has(item.identifier);
      const displayName = String(p.name || item.identifier).trim();
      const isMarker = Boolean(p.marker);
      const isSystem = Boolean(p.system_prompt);
      const isInChat = Number(p.injection_position) === 1;

      const toggleExpand = () => {
        if (isEditing) return;
        if (rec.expandedIds.has(item.identifier)) rec.expandedIds.delete(item.identifier);
        else rec.expandedIds.add(item.identifier);
        renderEntries();
      };

      const openRelativeInsert = (placement, e) => {
        e.stopPropagation();
        openPresetInsertPanel({
          targetMode: 'single',
          targetName: presetName,
          placement,
          anchorIdentifier: item.identifier,
          anchorLabel: `插在 ${item.inOrder ? `#${item.orderIndex + 1} ` : ''}「${displayName}」(${item.identifier}) ${placement === 'before_anchor' ? '之前' : '之后'}`,
        });
      };

      const badges = [
        item.inOrder
          ? el('span', { className: 'stbm-index-pill', text: `#${item.orderIndex + 1}` })
          : el('span', { className: 'stbm-badge stbm-badge-muted', text: '未在顺序队列' }),
        el('span', {
          className: `stbm-badge ${item.enabled ? 'stbm-badge-active' : 'stbm-badge-muted'}`,
          text: item.enabled ? '已启用' : '已关闭',
        }),
        el('span', { className: 'stbm-entry-title', text: displayName }),
      ];

      const subItems = [
        el('span', { text: `identifier：${item.identifier}` }),
        p.role ? el('span', { text: `role：${p.role}` }) : null,
        isMarker ? el('span', { className: 'stbm-badge stbm-badge-extra', text: '占位符 marker' }) : null,
        isSystem ? el('span', { className: 'stbm-badge stbm-badge-primary', text: '系统受保护' }) : null,
        isInChat ? el('span', { className: 'stbm-badge stbm-badge-primary', text: `In-Chat @D=${p.injection_depth ?? 4} (order=${p.injection_order ?? 100})` }) : null,
        item.missingPrompt ? el('span', { className: 'stbm-val-warn', text: '（仅在 prompt_order 中，prompts 无定义）' }) : null,
      ];

      const actionBtns = [];
      if (!item.missingPrompt) {
        actionBtns.push(
          el('button', {
            type: 'button',
            className: `stbm-btn ${isEditing ? 'stbm-btn-ghost' : 'stbm-btn-primary'} stbm-btn-xs`,
            text: isEditing ? '取消编辑' : '编辑',
            onclick: (e) => {
              e.stopPropagation();
              rec.editingId = isEditing ? null : item.identifier;
              renderEntries();
            },
          }),
        );
      }
      actionBtns.push(
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: expanded && !isEditing ? '收起内容' : '查看内容',
          onclick: (e) => {
            e.stopPropagation();
            if (isEditing) {
              rec.editingId = null;
              rec.expandedIds.add(item.identifier);
              renderEntries();
            } else {
              toggleExpand();
            }
          },
        }),
      );
      if (item.inOrder) {
        actionBtns.push(
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            title: '在此条目之前插入新条目',
            text: '↑ 插在此前',
            onclick: (e) => openRelativeInsert('before_anchor', e),
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            title: '在此条目之后插入新条目',
            text: '↓ 插在此后',
            onclick: (e) => openRelativeInsert('after_anchor', e),
          }),
        );
      }

      const cardNode = el('div', { className: `stbm-entry-card ${expanded ? 'is-expanded' : ''} ${isEditing ? 'is-editing' : ''}` }, [
        el('div', { className: 'stbm-entry-head', onclick: toggleExpand }, [
          el('div', { className: 'stbm-entry-meta-main' }, [
            el('div', { className: 'stbm-entry-title-row' }, badges),
            el('div', { className: 'stbm-entry-sub' }, subItems),
          ]),
          el('div', { className: 'stbm-entry-actions' }, actionBtns),
        ]),
      ]);

      if (isEditing) {
        cardNode.appendChild(buildPresetInlineEditor(item));
      } else if (expanded) {
        const metaLines = [
          `注入模式：${isInChat ? `1 · 聊天内深度（depth=${p.injection_depth ?? 4}, order=${p.injection_order ?? 100}）` : '0 · 相对顺序（按 prompt_order 排列）'}`,
          `禁止角色卡覆盖（forbid_overrides）：${p.forbid_overrides ? '是' : '否'}`,
          Array.isArray(p.injection_trigger) && p.injection_trigger.length > 0
            ? `限制生成类型（injection_trigger）：${p.injection_trigger.join(', ')}`
            : '生成类型过滤：全部生效',
        ];

        const contentStr = String(p.content ?? '');
        const copyBtn = el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '复制正文',
          onclick: async (e) => {
            e.stopPropagation();
            const ok = await copyTextToClipboard(contentStr);
            copyBtn.textContent = ok ? '已复制' : '浏览器不支持复制';
            setTimeout(() => {
              copyBtn.textContent = '复制正文';
            }, 1500);
          },
        });

        cardNode.appendChild(
          el('div', { className: 'stbm-entry-body' }, [
            el(
              'div',
              { className: 'stbm-entry-kv' },
              metaLines.map((line) => el('div', { text: line })),
            ),
            el('div', { className: 'stbm-content-head' }, [
              el('span', { text: `提示词内容（${contentStr.length} 字符）` }),
              contentStr ? copyBtn : null,
            ]),
            el('pre', {
              className: 'stbm-content-pre',
              text: contentStr || (isMarker ? '（这是 SillyTavern 内置动态占位符 marker，实际内容由酒馆在发送请求时自动填充）' : '(正文为空)'),
            }),
          ]),
        );
      }

      return cardNode;
    }

    function renderEntries() {
      const q = rec.query.trim().toLowerCase();
      const matchItem = (item) => {
        if (!q) return true;
        const p = item.prompt || {};
        const hay = [item.identifier, p.name || '', p.content || '', p.role || ''].join('\n').toLowerCase();
        return hay.includes(q);
      };

      const visibleOrdered = parsed.orderedEntries.filter(matchItem);
      const visibleUnordered = parsed.unorderedEntries.filter(matchItem);

      entriesHost.textContent = '';
      if (visibleOrdered.length === 0 && visibleUnordered.length === 0) {
        entriesHost.appendChild(
          el('div', {
            className: 'stbm-empty',
            text: parsed.totalPrompts === 0 ? '该预设内没有任何提示词条目。' : '没有匹配的预设条目。',
          }),
        );
        return;
      }

      const frag = document.createDocumentFragment();
      for (const item of visibleOrdered) {
        frag.appendChild(buildPromptEntryCard(item));
      }

      if (visibleUnordered.length > 0) {
        frag.appendChild(
          el('div', {
            className: 'stbm-section-divider',
            text: `以下 ${visibleUnordered.length} 条存在于 prompts 中，但未出现在当前 prompt_order 分组：`,
          }),
        );
        for (const item of visibleUnordered) {
          frag.appendChild(buildPromptEntryCard(item));
        }
      }
      entriesHost.appendChild(frag);
    }

    const groupSelect = parsed.groups.length > 1
      ? el(
          'select',
          {
            className: 'stbm-select stbm-group-select',
            onchange: (e) => {
              rec.groupId = e.target.value;
              renderBody();
            },
          },
          parsed.groups.map((g) =>
            el('option', {
              value: String(g.characterId),
              text: `${g.label} · ${g.count} 条`,
              selected: String(g.characterId) === String(parsed.activeCharacterId),
            }),
          ),
        )
      : null;

    const filterRow = el('div', { className: 'stbm-toolbar' }, [
      el('input', {
        type: 'search',
        className: 'stbm-input stbm-search',
        placeholder: '在当前预设内搜索条目名称、identifier 或正文内容...',
        value: rec.query,
        oninput: (e) => {
          rec.query = e.target.value;
          renderEntries();
        },
      }),
      groupSelect,
      el('div', { className: 'stbm-toolbar-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '全部展开',
          onclick: () => {
            [...parsed.orderedEntries, ...parsed.unorderedEntries].forEach((item) => rec.expandedIds.add(item.identifier));
            renderEntries();
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '全部收起',
          onclick: () => {
            rec.expandedIds.clear();
            renderEntries();
          },
        }),
      ]),
    ]);

    card.appendChild(filterRow);
    renderEntries();
    card.appendChild(entriesHost);
    return card;
  }

  function renderPresetsTab() {
    const container = el('div', {
      className: `stbm-tab-content ${state.mobilePane === 'detail' ? 'stbm-mobile-in-detail' : ''}`,
    });
    const selectedCount = state.selectedPresets.size;

    const topRow = el('div', { className: 'stbm-top-strip' }, [
      el('span', { className: 'stbm-hint', text: `共 ${state.presets.length} 个对话补全预设 · 点左侧名称可同时打开多个预设查看条目` }),
      el('div', { className: 'stbm-toolbar-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `导出备份 (${selectedCount})`,
          onclick: async () => {
            try {
              const res = await exportBackupBundle('preset', Array.from(state.selectedPresets));
              setSimpleBanner('success', `已导出 ${res.exportedCount} 个预设备份 JSON`);
            } catch (error) {
              setSimpleBanner('error', `导出备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-primary stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `批量添加条目 (${selectedCount})`,
          onclick: () => {
            if (state.presetPanel === 'add' && !state.presetInsertDraft) {
              state.presetPanel = 'none';
              renderBody();
            } else {
              openPresetInsertPanel(null);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-danger stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `批量删除 (${selectedCount})`,
          onclick: () => {
            state.presetPanel = state.presetPanel === 'delete' ? 'none' : 'delete';
            if (state.presetPanel === 'delete') state.mobilePane = 'detail';
            renderBody({ scrollRightToTop: state.presetPanel === 'delete' });
          },
        }),
      ]),
    ]);

    const listEl = el('div', { className: 'stbm-list' });

    function renderPresetListItems() {
      const currentFiltered = getFilteredPresets();
      listEl.textContent = '';
      if (currentFiltered.length === 0) {
        listEl.appendChild(el('div', { className: 'stbm-empty', text: '没有匹配的对话补全预设。请确认酒馆已加载 Chat Completion 预设并点击右上角刷新。' }));
        return;
      }
      const frag = document.createDocumentFragment();
      for (const preset of currentFiltered) {
        const checked = state.selectedPresets.has(preset.name);
        const isOpen = state.openPresets.has(preset.name);
        const isActive = state.activePresetName === preset.name;
        const cb = el('input', { type: 'checkbox', checked, title: '勾选用于批量操作' });
        cb.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.selectedPresets.has(preset.name)) state.selectedPresets.delete(preset.name);
          else state.selectedPresets.add(preset.name);
          renderBody();
        });

        const badges = el('div', { className: 'stbm-badges' });
        if (isActive) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-active', text: '当前查看' }));
        } else if (isOpen) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-extra', text: '已打开标签' }));
        }
        if (preset.isActive) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-primary', text: '当前使用中' }));
        }
        if (preset.isDefault) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-extra', text: 'Default' }));
        }
        if (preset.promptCount !== null) {
          badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-muted', text: `${preset.promptCount} 条 prompts` }));
        }

        const row = el(
          'div',
          {
            className: `stbm-list-item ${checked ? 'is-selected' : ''} ${isActive ? 'is-inspecting' : ''}`,
            onclick: () => inspectPreset(preset.name),
          },
          [
            cb,
            el('div', { className: 'stbm-item-main' }, [
              el('div', { className: 'stbm-item-title', text: preset.name }),
              badges,
            ]),
          ],
        );
        frag.appendChild(row);
      }
      listEl.appendChild(frag);
    }

    const leftPane = el('div', { className: 'stbm-pane-left' }, [
      el('div', { className: 'stbm-pane-controls' }, [
        el('input', {
          type: 'search',
          className: 'stbm-input',
          placeholder: '搜索预设名称（点名称打开，点框多选）...',
          value: state.presetSearch,
          oninput: (e) => {
            state.presetSearch = e.target.value;
            renderPresetListItems();
          },
        }),
        el('div', { className: 'stbm-mini-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '全选当前',
            onclick: () => {
              getFilteredPresets().forEach((p) => state.selectedPresets.add(p.name));
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '反选',
            onclick: () => {
              getFilteredPresets().forEach((p) => {
                if (state.selectedPresets.has(p.name)) state.selectedPresets.delete(p.name);
                else state.selectedPresets.add(p.name);
              });
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '清空勾选',
            onclick: () => {
              state.selectedPresets.clear();
              if (state.presetPanel === 'delete') state.presetPanel = 'none';
              renderBody();
            },
          }),
        ]),
      ]),
      listEl,
    ]);

    const rightChildren = [];
    if (state.presetPanel === 'add' && (selectedCount > 0 || state.presetInsertDraft?.targetName || state.activePresetName)) {
      rightChildren.push(renderPresetAddPanel());
    } else if (state.presetPanel === 'delete' && selectedCount > 0) {
      rightChildren.push(renderPresetDeletePanel());
    }
    rightChildren.push(renderPresetInspector());

    const rightPane = el('div', { className: 'stbm-pane-right' }, rightChildren);
    const mobileBar = renderMobilePaneSwitcher(
      `← 预设列表 (${state.presets.length})`,
      `详情 / 操作${state.openPresets.size ? ` (${state.openPresets.size})` : ''}`,
    );

    renderPresetListItems();
    container.appendChild(topRow);
    container.appendChild(mobileBar);
    container.appendChild(
      el('div', { className: `stbm-split stbm-mobile-pane-${state.mobilePane}` }, [leftPane, rightPane]),
    );
    return container;
  }

  function renderDiagnosticsTab() {
    const diag = state.diagnostics || runHostDiagnostics();
    const container = el('div', { className: 'stbm-tab-content stbm-diag-scroll' });

    const diagCard = el('div', { className: 'stbm-subpanel' }, [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `酒馆宿主环境自检（最近检测：${diag.checkedAt}）` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
          text: '重新检测',
          onclick: () => {
            state.diagnostics = runHostDiagnostics();
            renderBody();
          },
        }),
      ]),
      el(
        'div',
        { className: 'stbm-diag-list' },
        diag.items.map((item) =>
          el('div', { className: `stbm-diag-item stbm-diag-${item.status}` }, [
            el('div', { className: 'stbm-diag-name', text: item.name }),
            el('div', { className: 'stbm-diag-detail', text: item.detail }),
          ]),
        ),
      ),
    ]);

    const logCard = el('div', { className: 'stbm-subpanel' }, [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `本次会话操作回执日志（${state.logs.length} 条）` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          disabled: state.logs.length === 0,
          text: '清空日志',
          onclick: () => {
            state.logs = [];
            renderBody();
          },
        }),
      ]),
    ]);

    if (state.logs.length === 0) {
      logCard.appendChild(el('div', { className: 'stbm-empty', text: '暂无批量操作记录。执行删除或批量添加后，每条成功/跳过/失败回执都会记在这里。' }));
    } else {
      for (const entry of state.logs) {
        const block = el('details', { className: 'stbm-details' }, [
          el('summary', {
            text: `[${entry.time}] ${entry.title} — 成功 ${entry.summary.success} / 跳过 ${entry.summary.skipped} / 失败 ${entry.summary.error}`,
          }),
          el(
            'ul',
            { className: 'stbm-log-list' },
            entry.results.map((r) => el('li', { className: `stbm-log-${r.status}`, text: `[${r.status}] ${r.name}：${r.message}` })),
          ),
        ]);
        logCard.appendChild(block);
      }
    }

    container.appendChild(diagCard);
    container.appendChild(logCard);
    return container;
  }

  function updateTabActiveStyles() {
    for (const [id, btn] of Object.entries(tabButtons)) {
      btn.classList.toggle('is-active', state.activeTab === id);
    }
  }

  function renderBody(options = {}) {
    if (!bodyEl) return;
    captureScrollPositions();
    updateTabActiveStyles();
    bodyEl.textContent = '';
    const banner = renderStatusBanner();
    if (banner.childNodes.length > 0) {
      bodyEl.appendChild(banner);
    }

    if (state.activeTab === 'characters') {
      bodyEl.appendChild(charactersTab.renderCharactersTab());
    } else if (state.activeTab === 'worldbooks') {
      bodyEl.appendChild(renderWorldbooksTab());
    } else if (state.activeTab === 'presets') {
      bodyEl.appendChild(renderPresetsTab());
    } else {
      bodyEl.appendChild(renderDiagnosticsTab());
    }

    lastRenderContext = {
      tab: state.activeTab,
      rightKey: getRightScrollKey(state.activeTab),
      mobilePane: state.mobilePane,
    };
    restoreScrollPositions(options);
  }

  function ensureMounted() {
    if (overlayEl) return;

    const tabs = [
      { id: 'characters', label: '角色卡批量管理' },
      { id: 'worldbooks', label: '世界书批量管理' },
      { id: 'presets', label: '对话补全预设管理' },
      { id: 'diagnostics', label: '日志与环境自检' },
    ];

    tabButtons = {};
    const tabBar = el(
      'div',
      { className: 'stbm-tabs', role: 'tablist' },
      tabs.map((t) => {
        const btn = el('button', {
          type: 'button',
          role: 'tab',
          className: 'stbm-tab',
          text: t.label,
          onclick: () => {
            state.activeTab = t.id;
            state.mobilePane = 'list';
            renderBody();
          },
        });
        tabButtons[t.id] = btn;
        return btn;
      }),
    );

    bodyEl = el('div', { className: 'stbm-body' });

    const dialog = el('div', { className: 'stbm-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '世界书与预设批量管理' }, [
      el('div', { className: 'stbm-header' }, [
        el('div', { className: 'stbm-header-title-wrap' }, [
          el('h3', { className: 'stbm-title', text: '角色卡、世界书与预设批量管理' }),
          el('span', { className: 'stbm-subtitle', text: '角色卡整体更新/三档批量删除/聊天记录管理 · 世界书与预设多标签查看、重命名、编辑与选位插入' }),
        ]),
        el('div', { className: 'stbm-header-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-sm',
            text: '刷新列表',
            onclick: () => {
              if (!state.busy) refreshAllData();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-sm',
            text: '关闭',
            onclick: () => close(),
          }),
        ]),
      ]),
      tabBar,
      bodyEl,
    ]);

    overlayEl = el(
      'div',
      {
        id: 'stbm_modal_overlay',
        className: 'stbm-overlay stbm-hidden',
        onclick: (e) => {
          if (e.target === overlayEl) close();
        },
      },
      [dialog],
    );

    document.body.appendChild(overlayEl);

    keydownHandler = (e) => {
      if (e.key === 'Escape' && state.open) {
        close();
      }
    };
    document.addEventListener('keydown', keydownHandler);
  }

  async function open(initialTab = null) {
    ensureMounted();
    if (initialTab && ['characters', 'worldbooks', 'presets', 'diagnostics'].includes(initialTab)) {
      state.activeTab = initialTab;
    }
    state.open = true;
    overlayEl.classList.remove('stbm-hidden');
    await refreshAllData();
  }

  function close() {
    if (state.busy) return;
    state.open = false;
    if (overlayEl) {
      overlayEl.classList.add('stbm-hidden');
    }
  }

  function destroy() {
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler);
      keydownHandler = null;
    }
    if (overlayEl) {
      overlayEl.remove();
      overlayEl = null;
    }
    bodyEl = null;
    tabButtons = {};
    state.open = false;
  }

  return {
    open,
    close,
    destroy,
    refreshAllData,
  };
}
