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
  retargetWorldbookInCharLore,
  unbindWorldbookFromCharLore,
  updatePresetPromptEntry,
  updateWorldbookEntry,
} from './rules.js';
import {
  buildCharacterReplacementPayload,
  convertCharacterBookToWorldInfo,
  normalizeChatFileName,
  planCharacterBatchDelete,
  summarizeCharacterCard,
  validateRenameInput,
} from './character-rules.js';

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
      name: '角色列表刷新与内嵌世界书转换 (getCharacters / convertCharacterBook)',
      status: typeof ctx?.getCharacters === 'function' ? 'ok' : 'warn',
      detail: `getCharacters: ${typeof ctx?.getCharacters === 'function' ? '有' : '无'}，convertCharacterBook: ${typeof ctx?.convertCharacterBook === 'function' ? '有（原生）' : '使用内置兼容转换器'}`,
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
  triggerJsonDownload(blob, `st-batch-backup-${kind}`);

  return { exportedCount: Object.keys(items).length, failed };
}

function triggerJsonDownload(blob, prefix) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = url;
  a.download = `${prefix}-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 重命名世界书，并可选自动重链接所有绑定该世界书的角色主书与附加书（对齐 ST 1.18.0 renameWorldInfo 规则）。
 */
export async function renameWorldbook(oldName, newName, options = {}) {
  const updateCharacterLinks = options.updateCharacterLinks !== false;
  const ctx = getHostContext();
  const existingBooks = await listWorldbooksWithBindings();
  const check = validateRenameInput(
    oldName,
    newName,
    existingBooks.map((b) => b.name),
  );
  if (!check.valid) {
    throw new Error(check.error);
  }
  const targetName = check.normalizedName;

  const data = await fetchWorldbookData(oldName);
  await saveWorldbookData(targetName, data);

  if (typeof ctx?.deleteWorldInfo === 'function') {
    await ctx.deleteWorldInfo(oldName);
  } else {
    await postJson('/api/worldinfo/delete', { name: oldName });
  }

  const retargetNotes = [];
  if (updateCharacterLinks) {
    const matchedBook = existingBooks.find((b) => b.name === oldName);
    for (const charRef of matchedBook?.primaryCharacters || []) {
      if (typeof ctx?.writeExtensionField === 'function' && charRef.index >= 0) {
        await ctx.writeExtensionField(charRef.index, 'world', targetName);
      } else if (charRef.avatar) {
        await postJson('/api/characters/merge-attributes', {
          avatar: charRef.avatar,
          data: { extensions: { world: targetName } },
        });
      }
      if (ctx?.characters?.[charRef.index]?.data?.extensions) {
        ctx.characters[charRef.index].data.extensions.world = targetName;
      }
      retargetNotes.push(`主书重链接:${charRef.name}`);
    }

    const { container, list } = getCharLoreContainer(ctx);
    if (container && Array.isArray(list)) {
      const { changed, nextCharLore, affectedOwners } = retargetWorldbookInCharLore(list, oldName, targetName);
      if (changed) {
        container.charLore = nextCharLore;
        saveExtensionSettings();
        retargetNotes.push(`附加书重链接:${affectedOwners.join('、')}`);
      }
    }
  }

  if (typeof ctx?.updateWorldInfoList === 'function') {
    try {
      await ctx.updateWorldInfoList();
    } catch {
      // 不阻断返回
    }
  }

  return {
    oldName,
    newName: targetName,
    message:
      retargetNotes.length > 0
        ? `已重命名为「${targetName}」（${retargetNotes.join('；')}）`
        : `已重命名为「${targetName}」`,
  };
}

/**
 * 重命名对话补全预设（Chat Completion / openai），支持任意非当前预设安全改名。
 */
export async function renameOpenAIPreset(oldName, newName) {
  const ctx = getHostContext();
  const presetManager = typeof ctx?.getPresetManager === 'function' ? ctx.getPresetManager('openai') : null;
  const existing = await listOpenAIPresets();
  const check = validateRenameInput(
    oldName,
    newName,
    existing.map((p) => p.name),
  );
  if (!check.valid) {
    throw new Error(check.error);
  }
  const targetName = check.normalizedName;

  const data = await fetchOpenAIPresetData(oldName);
  if (!data || typeof data !== 'object') {
    throw new Error(`无法读取原预设「${oldName}」的内容。`);
  }

  await saveOpenAIPresetData(targetName, data);

  if (presetManager && typeof presetManager.deletePreset === 'function') {
    const ok = await presetManager.deletePreset(oldName);
    if (ok === false) {
      throw new Error(`已创建新预设「${targetName}」，但删除旧预设「${oldName}」失败。`);
    }
  } else {
    await postJson('/api/presets/delete', { apiId: 'openai', name: oldName });
  }

  return {
    oldName,
    newName: targetName,
    message: `已重命名为「${targetName}」`,
  };
}

/**
 * 列出全部角色卡及其世界书绑定、局部正则与酒馆助手摘要
 */
export async function listCharactersWithDetails() {
  const ctx = getHostContext();
  const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const { list: charLore } = getCharLoreContainer(ctx);

  const charLoreByOwner = new Map();
  if (Array.isArray(charLore)) {
    for (const item of charLore) {
      const owner = String(item?.name ?? '').trim();
      if (owner && Array.isArray(item?.extraBooks)) {
        charLoreByOwner.set(owner, item.extraBooks.map((b) => String(b ?? '').trim()).filter(Boolean));
      }
    }
  }

  return characters
    .map((char, index) => {
      if (!char || typeof char !== 'object' || !char.avatar) return null;
      const avatar = String(char.avatar).trim();
      const stem = avatar.replace(/\.[^.]+$/, '');
      const name = String(char.name || char.data?.name || '').trim();
      const extraBooks = Array.from(
        new Set([
          ...(charLoreByOwner.get(avatar) || []),
          ...(charLoreByOwner.get(stem) || []),
          ...(charLoreByOwner.get(name) || []),
        ]),
      );
      const summary = summarizeCharacterCard(char, extraBooks);
      const thumbnailUrl = typeof ctx?.getThumbnailUrl === 'function'
        ? ctx.getThumbnailUrl('avatar', avatar)
        : `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`;
      return {
        ...summary,
        index,
        thumbnailUrl,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

/**
 * 拉取完整（非 shallow）角色卡数据，确保 regex_scripts、tavern_helper、character_book 全部完整
 */
export async function fetchFullCharacterData(avatar) {
  return postJson('/api/characters/get', { avatar_url: avatar });
}

/**
 * 重命名角色卡（调用 ST 原生 /api/characters/rename，服务端自动同步角色 PNG 与聊天文件夹）
 */
export async function renameCharacterCard(avatar, newName) {
  const ctx = getHostContext();
  const chars = await listCharactersWithDetails();
  const current = chars.find((c) => c.avatar === avatar);
  if (!current) {
    throw new Error(`未找到角色卡：${avatar}`);
  }
  const check = validateRenameInput(current.name, newName, [], { allowCaseOnly: false });
  if (!check.valid) {
    throw new Error(check.error);
  }
  const targetName = check.normalizedName;

  const res = await postJson('/api/characters/rename', {
    avatar_url: avatar,
    new_name: targetName,
  });
  const newAvatar = String(res?.avatar || avatar);

  // 若内存中存在 charLore 附加世界书配置，同步更新旧文件名引用
  const { container, list } = getCharLoreContainer(ctx);
  if (container && Array.isArray(list)) {
    const oldStem = avatar.replace(/\.[^.]+$/, '');
    const newStem = newAvatar.replace(/\.[^.]+$/, '');
    let changed = false;
    for (const item of list) {
      if (item && (item.name === oldStem || item.name === avatar)) {
        item.name = newStem;
        changed = true;
      }
    }
    if (changed) saveExtensionSettings();
  }

  if (typeof ctx?.getCharacters === 'function') {
    await ctx.getCharacters();
  }

  return {
    oldAvatar: avatar,
    newAvatar,
    newName: targetName,
    message: `角色已重命名为「${targetName}」（新文件：${newAvatar}，聊天目录已自动同步）`,
  };
}

/**
 * 批量删除角色卡（支持三档：仅删角色卡 / 角色卡+世界书 / 角色卡+世界书+全部聊天记录）
 */
export async function batchDeleteCharacters(selectedAvatars, options = {}, onProgress = null) {
  const ctx = getHostContext();
  const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const { container, list: charLore } = getCharLoreContainer(ctx);

  const plan = planCharacterBatchDelete(characters, selectedAvatars, charLore, options);
  const results = [];
  const totalSteps = plan.targetCharacters.length + plan.worldbooksToDelete.length;
  let step = 0;

  for (const target of plan.targetCharacters) {
    step += 1;
    if (onProgress) onProgress(step, totalSteps, `角色卡：${target.name}`);
    try {
      await postJson('/api/characters/delete', {
        avatar_url: target.avatar,
        delete_chats: plan.deleteChats,
      });

      // 清理已删角色的 charLore 残留条目
      if (container && Array.isArray(container.charLore)) {
        const stem = target.avatar.replace(/\.[^.]+$/, '');
        const before = container.charLore.length;
        container.charLore = container.charLore.filter((item) => item?.name !== stem && item?.name !== target.avatar);
        if (container.charLore.length !== before) saveExtensionSettings();
      }

      results.push({
        name: `角色卡：${target.name}`,
        status: 'success',
        message: plan.deleteChats ? '已删除角色卡及全部聊天记录' : '已删除角色卡（保留聊天记录）',
      });
    } catch (error) {
      results.push({
        name: `角色卡：${target.name}`,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const book of plan.worldbooksToDelete) {
    step += 1;
    if (onProgress) onProgress(step, totalSteps, `世界书：${book.name}`);
    try {
      if (typeof ctx?.deleteWorldInfo === 'function') {
        await ctx.deleteWorldInfo(book.name);
      } else {
        await postJson('/api/worldinfo/delete', { name: book.name });
      }
      results.push({
        name: `世界书：${book.name}`,
        status: 'success',
        message: '已连带删除绑定世界书',
      });
    } catch (error) {
      results.push({
        name: `世界书：${book.name}`,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const skipped of plan.sharedWorldbooksSkipped) {
    results.push({
      name: `世界书：${skipped.name}`,
      status: 'skipped',
      message: `已被其他存活角色共用（${skipped.usedBy.join('、')}），已自动保护跳过`,
    });
  }

  if (typeof ctx?.getCharacters === 'function') {
    try {
      await ctx.getCharacters();
    } catch {
      // 不阻断回执
    }
  }
  if (plan.worldbooksToDelete.length > 0 && typeof ctx?.updateWorldInfoList === 'function') {
    try {
      await ctx.updateWorldInfoList();
    } catch {
      // 不阻断回执
    }
  }

  return results;
}

/**
 * 列出指定角色卡的全部聊天记录
 */
export async function listCharacterChats(avatar) {
  const payload = await postJson('/api/characters/chats', { avatar_url: avatar });
  if (!Array.isArray(payload)) {
    return [];
  }
  return payload
    .filter((item) => item && item.file_name)
    .map((item) => ({
      fileName: String(item.file_name),
      displayName: String(item.file_name).replace(/\.jsonl$/i, ''),
      chatItems: Number(item.chat_items ?? 0),
      fileSize: String(item.file_size ?? ''),
      lastMes: String(item.last_mes ?? ''),
      preview: String(item.mes ?? '').slice(0, 140),
    }))
    .sort((a, b) => b.lastMes.localeCompare(a.lastMes));
}

/**
 * 重命名单条聊天记录
 */
export async function renameCharacterChat(avatar, oldFileName, newBaseName, existingFileNames = []) {
  const oldNormalized = normalizeChatFileName(oldFileName);
  const newNormalized = normalizeChatFileName(newBaseName);
  const check = validateRenameInput(
    oldNormalized.replace(/\.jsonl$/i, ''),
    newNormalized.replace(/\.jsonl$/i, ''),
    existingFileNames.map((f) => String(f).replace(/\.jsonl$/i, '')),
  );
  if (!check.valid) {
    throw new Error(check.error);
  }
  const finalRenamed = normalizeChatFileName(check.normalizedName);

  const res = await postJson('/api/chats/rename', {
    is_group: false,
    avatar_url: avatar,
    original_file: oldNormalized,
    renamed_file: finalRenamed,
  });
  if (res?.error) {
    throw new Error('酒馆服务端拒绝重命名，请检查目标名称是否已存在。');
  }
  return {
    oldFileName: oldNormalized,
    newFileName: res?.sanitizedFileName ? normalizeChatFileName(res.sanitizedFileName) : finalRenamed,
    message: `聊天记录已重命名为「${res?.sanitizedFileName || check.normalizedName}」`,
  };
}

/**
 * 批量或单独删除指定角色的聊天记录
 */
export async function batchDeleteCharacterChats(avatar, chatFileNames, onProgress = null) {
  const results = [];
  for (let i = 0; i < chatFileNames.length; i += 1) {
    const fileName = normalizeChatFileName(chatFileNames[i]);
    if (onProgress) onProgress(i + 1, chatFileNames.length, fileName);
    try {
      await postJson('/api/chats/delete', {
        avatar_url: avatar,
        chatfile: fileName,
      });
      results.push({
        name: fileName,
        status: 'success',
        message: '已删除聊天记录',
      });
    } catch (error) {
      results.push({
        name: fileName,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

/**
 * 整体更新/替换角色卡（支持 PNG/JSON）：
 * - 完整更新角色本体、头像（可选）、内嵌世界书覆盖/重绑独立世界书、局部正则 regex_scripts、酒馆助手脚本 tavern_helper
 * - 严格保留原头像文件名与全部聊天记录
 */
export async function replaceCharacterFull(targetAvatar, uploadedFile, parsedNewCard, options = {}) {
  const ctx = getHostContext();
  const oldChar = await fetchFullCharacterData(targetAvatar);
  const { mergePayload, worldbookPlan } = buildCharacterReplacementPayload(oldChar, parsedNewCard, options);

  const notes = [];
  const isPngUpload = Boolean(uploadedFile && (options.isPngUpload || /\.png$/i.test(uploadedFile.name || '')));
  const replaceAvatar = options.replaceAvatar !== false;

  // 1. 若上传 PNG 且勾选替换头像，走 ST 原生 /api/characters/import + preserved_name 替换整张 PNG 并保留原文件名与聊天记录
  if (isPngUpload && replaceAvatar) {
    const formData = new FormData();
    formData.append('avatar', uploadedFile);
    formData.append('file_type', 'png');
    formData.append('user_name', String(ctx?.name1 || 'User'));
    formData.append('preserved_name', targetAvatar);

    const headers = typeof ctx?.getRequestHeaders === 'function'
      ? ctx.getRequestHeaders({ omitContentType: true })
      : {};

    const resp = await fetch('/api/characters/import', {
      method: 'POST',
      headers,
      body: formData,
      cache: 'no-cache',
    });
    if (!resp.ok) {
      throw new Error(`替换角色卡 PNG 失败：HTTP ${resp.status}`);
    }
    const importRes = await resp.json();
    if (importRes?.error) {
      throw new Error(`替换角色卡 PNG 失败：${importRes.error}`);
    }
    notes.push('已替换角色卡 PNG 与头像');
  }

  // 2. 精确写入合并后的角色数据（确保世界书绑定、局部正则、酒馆助手脚本严格按用户勾选生效）
  const unsetSentinel = ctx?.constants?.unset;
  if (unsetSentinel !== undefined && options.replaceTavernHelper !== false) {
    const hadTh = oldChar?.data?.extensions?.tavern_helper !== undefined;
    const hasNewTh = mergePayload.data?.extensions?.tavern_helper !== undefined;
    if (hadTh && !hasNewTh) {
      mergePayload.data.extensions.tavern_helper = unsetSentinel;
    }
  }

  await postJson('/api/characters/merge-attributes', mergePayload);
  notes.push('已写入角色本体、局部正则与酒馆助手扩展字段');

  // 3. 同步转换并写入角色世界书（解决 ST 原生替换不更新世界书的核心痛点）
  if (worldbookPlan.shouldWriteWorldbook && worldbookPlan.characterBook) {
    const convertedWorld = typeof ctx?.convertCharacterBook === 'function'
      ? ctx.convertCharacterBook(worldbookPlan.characterBook)
      : convertCharacterBookToWorldInfo(worldbookPlan.characterBook);

    await saveWorldbookData(worldbookPlan.targetWorldbookName, convertedWorld);
    notes.push(`已整体覆盖更新世界书「${worldbookPlan.targetWorldbookName}」（${Object.keys(convertedWorld.entries || {}).length} 条条目）`);

    // 若用户选择“使用新世界书名并删除旧世界书”，先检查是否还有其他角色共用旧世界书
    if (worldbookPlan.oldWorldbookToCleanup) {
      const otherUsers = (ctx?.characters || []).filter(
        (c) => c && c.avatar !== targetAvatar && c.data?.extensions?.world === worldbookPlan.oldWorldbookToCleanup,
      );
      if (otherUsers.length > 0) {
        notes.push(`旧世界书「${worldbookPlan.oldWorldbookToCleanup}」仍被其他角色使用，已跳过删除`);
      } else {
        if (typeof ctx?.deleteWorldInfo === 'function') {
          await ctx.deleteWorldInfo(worldbookPlan.oldWorldbookToCleanup);
        } else {
          await postJson('/api/worldinfo/delete', { name: worldbookPlan.oldWorldbookToCleanup });
        }
        notes.push(`已删除旧世界书「${worldbookPlan.oldWorldbookToCleanup}」`);
      }
    }
  }

  if (typeof ctx?.getCharacters === 'function') {
    await ctx.getCharacters();
  }
  if (worldbookPlan.shouldWriteWorldbook && typeof ctx?.updateWorldInfoList === 'function') {
    await ctx.updateWorldInfoList();
  }

  return {
    avatar: targetAvatar,
    targetWorldbookName: worldbookPlan.targetWorldbookName,
    message: notes.join('；'),
  };
}

/**
 * 导出所选角色卡（含其绑定的主世界书）为备份 JSON 文件
 */
export async function exportCharacterBackupBundle(avatars) {
  const characters = {};
  const worldbooks = {};
  const failed = [];

  for (const avatar of avatars) {
    try {
      const fullChar = await fetchFullCharacterData(avatar);
      characters[avatar] = fullChar;
      const primaryWorld = String(fullChar?.data?.extensions?.world ?? '').trim();
      if (primaryWorld && !worldbooks[primaryWorld]) {
        try {
          const wbData = await fetchWorldbookData(primaryWorld);
          worldbooks[primaryWorld] = { ...wbData, entries: normalizeWorldbookEntriesMap(wbData) };
        } catch (wbErr) {
          failed.push({ name: `世界书:${primaryWorld}`, error: wbErr instanceof Error ? wbErr.message : String(wbErr) });
        }
      }
    } catch (error) {
      failed.push({ name: avatar, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const payload = {
    exportedBy: EXTENSION_ID,
    exportedAt: new Date().toISOString(),
    kind: 'character_bundle',
    characterCount: Object.keys(characters).length,
    worldbookCount: Object.keys(worldbooks).length,
    failed,
    characters,
    worldbooks,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  triggerJsonDownload(blob, 'st-batch-backup-characters');
  return {
    characterCount: payload.characterCount,
    worldbookCount: payload.worldbookCount,
    failed,
  };
}
