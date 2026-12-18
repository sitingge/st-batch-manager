/**
 * SillyTavern 宿主能力适配层
 * - 统一通过 SillyTavern.getContext() 访问宿主状态与接口
 * - 严格携带 getRequestHeaders()（含 CSRF Token）
 * - 对版本差异提供显式降级与自检报告，绝不静默假装成功
 */

import {
  applyEntryToWorldbook,
  applyPromptToPreset,
  classifyWorldbooks,
  normalizeWorldbookEntriesMap,
  unbindWorldbookFromCharLore,
  updatePresetPromptEntry,
  updateWorldbookEntry,
} from './rules.js';

export const EXTENSION_ID = 'st-batch-manager';
export const SETTINGS_KEY = 'stbm_settings';

export const DEFAULT_SETTINGS = Object.freeze({
  defaultUnbindOnDelete: true,
  defaultWorldbookConflictMode: 'append',
  defaultPresetConflictMode: 'skip_by_identifier',
});

export function getHostContext() {
  const st = globalThis.SillyTavern;
  if (!st || typeof st.getContext !== 'function') {
    return null;
  }
  try {
    return st.getContext();
  } catch {
    return null;
  }
}

export function getExtensionSettings() {
  const ctx = getHostContext();
  if (!ctx || !ctx.extensionSettings) {
    return { ...DEFAULT_SETTINGS };
  }
  if (!ctx.extensionSettings[SETTINGS_KEY] || typeof ctx.extensionSettings[SETTINGS_KEY] !== 'object') {
    ctx.extensionSettings[SETTINGS_KEY] = { ...DEFAULT_SETTINGS };
  }
  for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
    if (!Object.prototype.hasOwnProperty.call(ctx.extensionSettings[SETTINGS_KEY], key)) {
      ctx.extensionSettings[SETTINGS_KEY][key] = val;
    }
  }
  return ctx.extensionSettings[SETTINGS_KEY];
}

export function saveExtensionSettings() {
  const ctx = getHostContext();
  if (typeof ctx?.saveSettingsDebounced === 'function') {
    ctx.saveSettingsDebounced();
  }
}

function buildHeaders(ctx) {
  if (typeof ctx?.getRequestHeaders === 'function') {
    return {
      'Content-Type': 'application/json',
      ...ctx.getRequestHeaders(),
    };
  }
  return { 'Content-Type': 'application/json' };
}

async function postJson(url, body) {
  const ctx = getHostContext();
  const response = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(ctx),
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let detail = '';
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
    throw new Error(`HTTP ${response.status}${detail ? `: ${detail.slice(0, 180)}` : ''}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json();
  }
  const text = await response.text();
  if (!text.trim()) return { ok: true };
  try {
    return JSON.parse(text);
  } catch {
    return { ok: true, text };
  }
}

/**
 * 运行时宿主能力自检报告（明确区分可用、降级、缺失）
 */
export function runHostDiagnostics() {
  const ctx = getHostContext();
  const presetManager = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;

  const items = [
    {
      name: 'SillyTavern.getContext()',
      status: ctx ? 'ok' : 'error',
      detail: ctx ? '已连接酒馆宿主上下文' : '未检测到 SillyTavern.getContext()，无法执行宿主操作',
    },
    {
      name: 'CSRF / 请求头 (getRequestHeaders)',
      status: typeof ctx?.getRequestHeaders === 'function' ? 'ok' : 'warn',
      detail:
        typeof ctx?.getRequestHeaders === 'function'
          ? '已就绪，写入请求将携带宿主认证与 CSRF 头'
          : '未暴露 getRequestHeaders，将回退到普通 JSON 请求头（若服务端开启 CSRF 校验可能导致写入被拒）',
    },
    {
      name: '世界书绑定读取 (characters)',
      status: Array.isArray(ctx?.characters) ? 'ok' : 'warn',
      detail: Array.isArray(ctx?.characters)
        ? `已读取 ${ctx.characters.length} 张角色卡用于识别主/附加世界书绑定`
        : '当前上下文未提供角色列表，角色绑定识别可能不完整',
    },
    {
      name: '角色主书解绑 (writeExtensionField)',
      status: typeof ctx?.writeExtensionField === 'function' ? 'ok' : 'warn',
      detail:
        typeof ctx?.writeExtensionField === 'function'
          ? '支持通过原生 writeExtensionField 解除角色主世界书绑定'
          : '将降级调用 /api/characters/merge-attributes 解除主书绑定',
    },
    {
      name: '对话补全预设管理器 (getPresetManager("openai"))',
      status: presetManager ? 'ok' : 'warn',
      detail: presetManager
        ? `已连接 openai PresetManager（deletePreset: ${typeof presetManager.deletePreset === 'function' ? '有' : '无'}，savePreset: ${typeof presetManager.savePreset === 'function' ? '有' : '无'}）`
        : '未检测到 openai PresetManager，将降级调用同源 /api/presets/* 接口',
    },
    {
      name: '斜杠命令 (/batch-manager)',
      status: ctx?.SlashCommandParser ? 'ok' : 'warn',
      detail: ctx?.SlashCommandParser
        ? '支持通过 /batch-manager 命令快速打开面板'
        : '当前酒馆版本未暴露 SlashCommandParser，可使用扩展菜单或设置抽屉打开',
    },
  ];

  return {
    checkedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    ready: Boolean(ctx),
    items,
  };
}

function getCharLoreContainer(ctx) {
  if (Array.isArray(ctx?.worldInfoSettings?.charLore)) {
    return { container: ctx.worldInfoSettings, list: ctx.worldInfoSettings.charLore };
  }
  if (Array.isArray(ctx?.world_info?.charLore)) {
    return { container: ctx.world_info, list: ctx.world_info.charLore };
  }
  if (Array.isArray(globalThis.world_info?.charLore)) {
    return { container: globalThis.world_info, list: globalThis.world_info.charLore };
  }
  return { container: null, list: [] };
}

/**
 * 读取全部世界书名称并结合角色卡信息分类
 */
export async function listWorldbooksWithBindings() {
  const ctx = getHostContext();
  const names = new Set();

  if (typeof ctx?.getWorldInfoNames === 'function') {
    const officialNames = ctx.getWorldInfoNames();
    if (Array.isArray(officialNames)) {
      officialNames.forEach((n) => n && names.add(String(n)));
    }
  }
  if (Array.isArray(ctx?.worldNames)) {
    ctx.worldNames.forEach((n) => n && names.add(String(n)));
  }

  // 兜底：从酒馆原生世界书下拉框读取（几乎所有 1.12–1.18 版本都存在）
  if (typeof document !== 'undefined') {
    const select = document.querySelector('#world_editor_select');
    if (select) {
      Array.from(select.options || []).forEach((opt) => {
        const text = String(opt.textContent || '').trim();
        const val = String(opt.value || '').trim();
        if (val && text && text !== '--- Pick to edit ---' && !text.startsWith('---')) {
          names.add(text);
        }
      });
    }
  }

  // 再兜底：从 /api/settings/get 拉取 world_names
  if (names.size === 0 && ctx) {
    try {
      const settingsPayload = await postJson('/api/settings/get', {});
      const serverWorlds = settingsPayload?.world_names;
      if (Array.isArray(serverWorlds)) {
        serverWorlds.forEach((n) => n && names.add(String(n)));
      }
    } catch {
      // 保留已有列表并在 UI 提示
    }
  }

  const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const { list: charLore } = getCharLoreContainer(ctx);
  return classifyWorldbooks(Array.from(names), characters, charLore);
}

export async function fetchWorldbookData(name) {
  const ctx = getHostContext();
  if (typeof ctx?.loadWorldInfo === 'function') {
    const loaded = await ctx.loadWorldInfo(name);
    if (loaded && typeof loaded === 'object') {
      return loaded;
    }
  }
  return postJson('/api/worldinfo/get', { name });
}

export async function saveWorldbookData(name, data) {
  const ctx = getHostContext();
  if (typeof ctx?.saveWorldInfo === 'function') {
    await ctx.saveWorldInfo(name, data, true);
    if (typeof ctx?.reloadWorldInfoEditor === 'function') {
      try {
        ctx.reloadWorldInfoEditor(name, true);
      } catch {
        // 忽略非当前编辑器的刷新异常
      }
    }
    return;
  }
  await postJson('/api/worldinfo/edit', { name, data });
  if (ctx?.eventSource && ctx?.event_types?.WORLDINFO_UPDATED) {
    try {
      ctx.eventSource.emit(ctx.event_types.WORLDINFO_UPDATED, name, data);
    } catch {
      // 忽略事件监听方异常
    }
  }
}

async function unbindPrimaryWorldbook(charRef) {
  const ctx = getHostContext();
  if (typeof ctx?.writeExtensionField === 'function' && charRef.index >= 0) {
    await ctx.writeExtensionField(charRef.index, 'world', '');
    if (ctx.characters?.[charRef.index]?.data?.extensions) {
      ctx.characters[charRef.index].data.extensions.world = '';
    }
    return;
  }

  if (charRef.avatar) {
    await postJson('/api/characters/merge-attributes', {
      avatar: charRef.avatar,
      data: {
        extensions: {
          world: '',
        },
      },
    });
    if (ctx?.characters?.[charRef.index]?.data?.extensions) {
      ctx.characters[charRef.index].data.extensions.world = '';
    }
    return;
  }
  throw new Error(`无法解除角色「${charRef.name}」的主世界书绑定：缺少 writeExtensionField 与角色头像标识。`);
}

/**
 * 批量删除世界书（可选先解除角色主书和附加书绑定）
 */
export async function batchDeleteWorldbooks(selectedBooks, options = {}, onProgress = null) {
  const unbindCharacters = options.unbindCharacters !== false;
  const ctx = getHostContext();
  const results = [];

  for (let i = 0; i < selectedBooks.length; i += 1) {
    const book = selectedBooks[i];
    if (onProgress) onProgress(i + 1, selectedBooks.length, book.name);

    try {
      const notes = [];

      if (unbindCharacters) {
        for (const charRef of book.primaryCharacters || []) {
          await unbindPrimaryWorldbook(charRef);
          notes.push(`已解除主书绑定:${charRef.name}`);
        }

        const { container, list } = getCharLoreContainer(ctx);
        if (container && Array.isArray(list)) {
          const { changed, nextCharLore, affectedOwners } = unbindWorldbookFromCharLore(list, book.name);
          if (changed) {
            container.charLore = nextCharLore;
            saveExtensionSettings();
            notes.push(`已解除附加书绑定:${affectedOwners.join('、')}`);
          }
        }
      }

      if (typeof ctx?.deleteWorldInfo === 'function') {
        await ctx.deleteWorldInfo(book.name);
      } else {
        await postJson('/api/worldinfo/delete', { name: book.name });
      }

      // 尽量同步前端 worldNames 缓存与原生下拉框
      if (Array.isArray(ctx?.worldNames)) {
        const idx = ctx.worldNames.indexOf(book.name);
        if (idx !== -1) ctx.worldNames.splice(idx, 1);
      }

      results.push({
        name: book.name,
        status: 'success',
        message: notes.length > 0 ? `已删除（${notes.join('；')}）` : '已删除',
      });
    } catch (error) {
      results.push({
        name: book.name,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (typeof ctx?.updateWorldInfoList === 'function') {
    try {
      await ctx.updateWorldInfoList();
    } catch {
      // 不阻断结果回执
    }
  }

  return results;
}

/**
 * 批量给多本世界书按 SillyTavern 原生规则添加新条目
 */
export async function batchAddWorldbookEntry(bookNames, entryInput, options = {}, onProgress = null) {
  const results = [];

  for (let i = 0; i < bookNames.length; i += 1) {
    const name = bookNames[i];
    if (onProgress) onProgress(i + 1, bookNames.length, name);

    try {
      const currentData = await fetchWorldbookData(name);
      const applied = applyEntryToWorldbook(currentData, entryInput, {
        conflictMode: options.conflictMode || 'append',
        placement: options.placement || 'end',
        anchorUid: options.anchorUid ?? null,
        insertIndex: options.insertIndex ?? null,
      });

      if (applied.action === 'skipped') {
        results.push({
          name,
          status: 'skipped',
          message: applied.reason,
        });
        continue;
      }

      await saveWorldbookData(name, applied.data);
      results.push({
        name,
        status: 'success',
        message: applied.reason,
      });
    } catch (error) {
      results.push({
        name,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return results;
}

/**
 * 编辑单本世界书中指定 UID 的条目并立即保存到 SillyTavern
 */
export async function editWorldbookEntry(bookName, targetUid, patchInput) {
  const currentData = await fetchWorldbookData(bookName);
  const updated = updateWorldbookEntry(currentData, targetUid, patchInput);
  await saveWorldbookData(bookName, updated.data);
  return updated;
}

/**
 * 读取全部 Chat Completion (openai) 预设列表
 */
export async function listOpenAIPresets() {
  const ctx = getHostContext();
  const presetManager = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;
  const activeName =
    typeof presetManager?.getSelectedPresetName === 'function'
      ? String(presetManager.getSelectedPresetName() || '')
      : '';

  const presetsMap = new Map();

  if (presetManager && typeof presetManager.getPresetList === 'function') {
    const listObj = presetManager.getPresetList();
    // SillyTavern getPresetList() 常见返回 { presets, preset_names }
    const rawNames = listObj?.preset_names;
    const rawPresets = listObj?.presets;

    if (Array.isArray(rawNames)) {
      rawNames.forEach((name, idx) => {
        if (name) {
          presetsMap.set(String(name), Array.isArray(rawPresets) ? rawPresets[idx] : rawPresets?.[name] || null);
        }
      });
    } else if (rawNames && typeof rawNames === 'object') {
      // SillyTavern openai preset_names 可能是 { "PresetName": index } 对象映射
      for (const [name, index] of Object.entries(rawNames)) {
        const presetData = Array.isArray(rawPresets) ? rawPresets[index] : rawPresets?.[name] || null;
        presetsMap.set(String(name), presetData);
      }
    }
  }

  if (presetsMap.size === 0 && typeof presetManager?.getAllPresets === 'function') {
    const allNames = presetManager.getAllPresets();
    if (Array.isArray(allNames)) {
      allNames.forEach((name) => name && presetsMap.set(String(name), null));
    }
  }

  // DOM 兜底读取 #settings_preset_openai
  if (presetsMap.size === 0 && typeof document !== 'undefined') {
    const select = document.querySelector('#settings_preset_openai');
    if (select) {
      Array.from(select.options || []).forEach((opt) => {
        const name = String(opt.textContent || '').trim();
        if (name) presetsMap.set(name, null);
      });
    }
  }

  return Array.from(presetsMap.entries())
    .sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))
    .map(([name, cachedData]) => ({
      name,
      isActive: Boolean(activeName && name === activeName),
      isDefault: name.toLowerCase() === 'default',
      promptCount: Array.isArray(cachedData?.prompts) ? cachedData.prompts.length : null,
      cachedData,
    }));
}

export async function fetchOpenAIPresetData(name) {
  const ctx = getHostContext();
  const presetManager = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;

  if (presetManager && typeof presetManager.getCompletionPresetByName === 'function') {
    const data = presetManager.getCompletionPresetByName(name);
    if (data && typeof data === 'object') {
      return data;
    }
  }

  if (presetManager && typeof presetManager.getPresetList === 'function') {
    const listObj = presetManager.getPresetList();
    const rawNames = listObj?.preset_names;
    const rawPresets = listObj?.presets;
    if (rawNames && typeof rawNames === 'object' && !Array.isArray(rawNames) && Object.prototype.hasOwnProperty.call(rawNames, name)) {
      const idx = rawNames[name];
      if (rawPresets?.[idx]) return rawPresets[idx];
    }
    if (Array.isArray(rawNames)) {
      const idx = rawNames.indexOf(name);
      if (idx !== -1 && rawPresets?.[idx]) return rawPresets[idx];
    }
  }

  return postJson('/api/presets/get', { apiId: 'openai', name });
}

export async function saveOpenAIPresetData(name, presetData) {
  const ctx = getHostContext();
  const presetManager = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;

  if (presetManager && typeof presetManager.savePreset === 'function') {
    await presetManager.savePreset(name, presetData, { skipUpdate: false });
    return;
  }

  await postJson('/api/presets/save', {
    apiId: 'openai',
    name,
    preset: presetData,
  });
}

/**
 * 批量删除整个 Chat Completion (openai) 预设文件
 */
export async function batchDeleteOpenAIPresets(presetNames, onProgress = null) {
  const ctx = getHostContext();
  const presetManager = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;
  const results = [];

  for (let i = 0; i < presetNames.length; i += 1) {
    const name = presetNames[i];
    if (onProgress) onProgress(i + 1, presetNames.length, name);

    try {
      if (presetManager && typeof presetManager.deletePreset === 'function') {
        const deleted = await presetManager.deletePreset(name);
        if (deleted === false) {
          throw new Error('PresetManager.deletePreset 返回 false，可能被宿主拒绝或预设不存在');
        }
      } else {
        await postJson('/api/presets/delete', { apiId: 'openai', name });
        if (ctx?.eventSource && ctx?.event_types?.PRESET_DELETED) {
          try {
            ctx.eventSource.emit(ctx.event_types.PRESET_DELETED, { apiId: 'openai', name });
          } catch {
            // 忽略监听方异常
          }
        }
      }

      results.push({
        name,
        status: 'success',
        message: '已删除预设',
      });
    } catch (error) {
      results.push({
        name,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return results;
}

/**
 * 批量给多个 Chat Completion 预设按 Prompt Manager 规则添加新提示词条目
 */
export async function batchAddPresetPrompt(presetNames, promptInput, options = {}, onProgress = null) {
  const results = [];

  for (let i = 0; i < presetNames.length; i += 1) {
    const name = presetNames[i];
    if (onProgress) onProgress(i + 1, presetNames.length, name);

    try {
      const currentPreset = await fetchOpenAIPresetData(name);
      if (!currentPreset || typeof currentPreset !== 'object') {
        throw new Error('无法读取预设内容，请确认预设存在且为有效 JSON');
      }

      const applied = applyPromptToPreset(currentPreset, promptInput, {
        conflictMode: options.conflictMode || 'skip_by_identifier',
        placement: options.placement || 'end',
        anchorIdentifier: options.anchorIdentifier || '',
        insertIndex: options.insertIndex ?? null,
      });

      if (applied.action === 'skipped') {
        results.push({
          name,
          status: 'skipped',
          message: applied.reason,
        });
        continue;
      }

      await saveOpenAIPresetData(name, applied.data);
      results.push({
        name,
        status: 'success',
        message: applied.reason,
      });
    } catch (error) {
      results.push({
        name,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return results;
}

/**
 * 编辑单个对话补全预设中指定 identifier 的条目并立即保存到 SillyTavern
 */
export async function editPresetPromptEntry(presetName, targetIdentifier, patchInput, options = {}) {
  const currentPreset = await fetchOpenAIPresetData(presetName);
  if (!currentPreset || typeof currentPreset !== 'object') {
    throw new Error('无法读取预设内容，请确认预设存在且为有效 JSON');
  }
  const updated = updatePresetPromptEntry(currentPreset, targetIdentifier, patchInput, options);
  await saveOpenAIPresetData(presetName, updated.data);
  return updated;
}

/**
 * 导出所选世界书或预设为单个 JSON 备份包下载（防误删）
 */
export async function exportBackupBundle(kind, names) {
  const items = {};
  const failed = [];

  for (const name of names) {
    try {
      const data = kind === 'worldbook' ? await fetchWorldbookData(name) : await fetchOpenAIPresetData(name);
      items[name] = kind === 'worldbook' ? { ...data, entries: normalizeWorldbookEntriesMap(data) } : data;
    } catch (error) {
      failed.push({ name, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const payload = {
    exportedBy: EXTENSION_ID,
    exportedAt: new Date().toISOString(),
    kind,
    count: Object.keys(items).length,
    failed,
    items,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = url;
  a.download = `st-batch-backup-${kind}-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return { exportedCount: Object.keys(items).length, failed };
}
