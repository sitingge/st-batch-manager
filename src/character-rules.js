/**
 * SillyTavern 角色卡批量管理、聊天记录、重命名与整体更新/替换纯函数规则引擎
 * - 无浏览器 DOM 依赖，可直接用 Node.js node:test 全量单测
 * - 严格兼容 CCV1 / CCV2 / CCV3 JSON 与 PNG tEXt/iTXt（ccv3 / chara）块解析
 */

import { deepClone } from './rules.js';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const FORBIDDEN_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/;

/**
 * 校验通用重命名输入（世界书、预设、角色卡、聊天记录）。
 */
export function validateRenameInput(oldName, newName, existingNames = [], options = {}) {
  const oldTrim = String(oldName ?? '').trim();
  const nextTrim = String(newName ?? '').trim();
  const allowCaseOnly = Boolean(options.allowCaseOnly);

  if (!nextTrim) {
    return { valid: false, error: '新名称不能为空。', normalizedName: '' };
  }
  if (nextTrim === '.' || nextTrim === '..') {
    return { valid: false, error: '新名称不能为 "." 或 ".."。', normalizedName: '' };
  }
  if (FORBIDDEN_FILENAME_RE.test(nextTrim)) {
    return { valid: false, error: '新名称不能包含特殊路径字符（<>:"/\\|?*）。', normalizedName: '' };
  }
  if (nextTrim === oldTrim) {
    return { valid: false, error: '新名称与当前名称完全相同。', normalizedName: nextTrim };
  }
  if (!allowCaseOnly && nextTrim.toLowerCase() === oldTrim.toLowerCase()) {
    return { valid: false, error: '新名称不能仅在大小写上与原名称不同（Windows/ST 文件系统会冲突）。', normalizedName: nextTrim };
  }

  const existingSet = new Set(
    (existingNames || [])
      .map((n) => String(n ?? '').trim().toLowerCase())
      .filter((n) => n && n !== oldTrim.toLowerCase()),
  );
  if (existingSet.has(nextTrim.toLowerCase())) {
    return { valid: false, error: `已存在同名项目「${nextTrim}」，请换一个名称。`, normalizedName: nextTrim };
  }

  return { valid: true, error: null, normalizedName: nextTrim };
}

/**
 * 规范化聊天记录文件名（确保以 .jsonl 结尾，并校验重命名合法性）。
 */
export function normalizeChatFileName(name) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return '';
  return trimmed.toLowerCase().endsWith('.jsonl') ? trimmed : `${trimmed}.jsonl`;
}

/**
 * 统计角色卡绑定信息、局部正则数量与酒馆助手脚本摘要。
 */
export function summarizeCharacterCard(charObj, extraWorldbooks = []) {
  const data = charObj?.data && typeof charObj.data === 'object' ? charObj.data : charObj || {};
  const ext = data?.extensions && typeof data.extensions === 'object' ? data.extensions : {};

  const primaryWorld = String(ext.world ?? '').trim();
  const regexScripts = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];

  // 酒馆助手（Tavern Helper / JS-Slash-Runner）支持多种历史/当前扩展字段结构
  const tavernHelper = ext.tavern_helper ?? ext.TavernHelper ?? null;
  let tavernHelperScriptCount = 0;
  let hasTavernHelperVariables = false;
  if (Array.isArray(tavernHelper)) {
    // 某些导出格式将 tavern_helper 存为 [ ['scripts', [...]], ['variables', {...}] ] 元组数组
    for (const pair of tavernHelper) {
      if (Array.isArray(pair) && pair[0] === 'scripts' && Array.isArray(pair[1])) {
        tavernHelperScriptCount += countScriptTreeNodes(pair[1]);
      }
      if (Array.isArray(pair) && pair[0] === 'variables' && pair[1] && typeof pair[1] === 'object' && Object.keys(pair[1]).length > 0) {
        hasTavernHelperVariables = true;
      }
    }
  } else if (tavernHelper && typeof tavernHelper === 'object') {
    if (Array.isArray(tavernHelper.scripts)) {
      tavernHelperScriptCount = countScriptTreeNodes(tavernHelper.scripts);
    }
    if (tavernHelper.variables && typeof tavernHelper.variables === 'object' && Object.keys(tavernHelper.variables).length > 0) {
      hasTavernHelperVariables = true;
    }
  }

  const embeddedBook = data?.character_book && typeof data.character_book === 'object' ? data.character_book : null;
  const embeddedBookEntries = Array.isArray(embeddedBook?.entries)
    ? embeddedBook.entries.length
    : embeddedBook?.entries && typeof embeddedBook.entries === 'object'
      ? Object.keys(embeddedBook.entries).length
      : 0;

  const altGreetings = Array.isArray(data?.alternate_greetings) ? data.alternate_greetings : [];
  const avatar = String(charObj?.avatar ?? '').trim();

  return {
    name: String(charObj?.name || data?.name || avatar || '(未命名角色)').trim(),
    avatar,
    avatarStem: avatar.replace(/\.[^.]+$/, ''),
    primaryWorld,
    extraWorlds: Array.isArray(extraWorldbooks) ? [...extraWorldbooks] : [],
    regexCount: regexScripts.length,
    tavernHelperScriptCount,
    hasTavernHelper: Boolean(tavernHelper),
    hasTavernHelperVariables,
    embeddedBookName: String(embeddedBook?.name ?? '').trim(),
    embeddedBookEntries,
    alternateGreetingCount: altGreetings.length,
    spec: String(charObj?.spec || (charObj?.data ? 'chara_card_v2' : 'chara_card_v1')),
  };
}

function countScriptTreeNodes(nodes) {
  if (!Array.isArray(nodes)) return 0;
  let total = 0;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.scripts)) {
      total += countScriptTreeNodes(node.scripts);
    } else if (Array.isArray(node.children)) {
      total += countScriptTreeNodes(node.children);
    } else {
      total += 1;
    }
  }
  return total;
}

/**
 * 规划角色卡批量删除方案（三档模式），自动识别并保护被其他存活角色共用的世界书！
 * @param {Array<object>} allCharacters 全部角色列表
 * @param {Array<string>} selectedAvatars 要删除的角色 avatar 文件名列表
 * @param {Array<object>} charLore ST 附加世界书配置数组
 * @param {{
 *   mode: 'card_only' | 'card_and_worldbook' | 'card_worldbook_chats',
 *   includeExtraWorldbooks?: boolean,
 *   deleteSharedWorldbooks?: boolean
 * }} options
 */
export function planCharacterBatchDelete(allCharacters = [], selectedAvatars = [], charLore = [], options = {}) {
  const mode = options.mode || 'card_only';
  const includeExtraWorldbooks = Boolean(options.includeExtraWorldbooks);
  const deleteSharedWorldbooks = Boolean(options.deleteSharedWorldbooks);

  const selectedSet = new Set(selectedAvatars.map((a) => String(a ?? '').trim()).filter(Boolean));
  const deleteChats = mode === 'card_worldbook_chats';
  const shouldDeleteWorldbooks = mode === 'card_and_worldbook' || mode === 'card_worldbook_chats';

  const charLoreByOwner = new Map();
  if (Array.isArray(charLore)) {
    for (const item of charLore) {
      const owner = String(item?.name ?? '').trim();
      if (!owner || !Array.isArray(item?.extraBooks)) continue;
      charLoreByOwner.set(owner, item.extraBooks.map((b) => String(b ?? '').trim()).filter(Boolean));
    }
  }

  function getExtraBooksForChar(char) {
    const avatar = String(char?.avatar ?? '').trim();
    const stem = avatar.replace(/\.[^.]+$/, '');
    const name = String(char?.name || char?.data?.name || '').trim();
    const collected = new Set([
      ...(charLoreByOwner.get(avatar) || []),
      ...(charLoreByOwner.get(stem) || []),
      ...(charLoreByOwner.get(name) || []),
    ]);
    return Array.from(collected);
  }

  // 统计哪些世界书仍被“不会被删除的存活角色”使用
  const survivingUsage = new Map(); // bookName -> string[] (surviving char names)
  const targetCharacters = [];

  for (const char of allCharacters || []) {
    if (!char || typeof char !== 'object') continue;
    const avatar = String(char.avatar ?? '').trim();
    if (!avatar) continue;
    const displayName = String(char.name || char.data?.name || avatar).trim();
    const primaryWorld = String(char?.data?.extensions?.world ?? '').trim();
    const extraWorlds = getExtraBooksForChar(char);

    if (selectedSet.has(avatar)) {
      targetCharacters.push({
        avatar,
        name: displayName,
        primaryWorld,
        extraWorlds,
      });
    } else {
      const usedBooks = new Set([primaryWorld, ...extraWorlds].filter(Boolean));
      for (const bookName of usedBooks) {
        if (!survivingUsage.has(bookName)) survivingUsage.set(bookName, []);
        survivingUsage.get(bookName).push(displayName);
      }
    }
  }

  const candidateBooks = new Set();
  if (shouldDeleteWorldbooks) {
    for (const target of targetCharacters) {
      if (target.primaryWorld) candidateBooks.add(target.primaryWorld);
      if (includeExtraWorldbooks) {
        for (const extra of target.extraWorlds) {
          candidateBooks.add(extra);
        }
      }
    }
  }

  const worldbooksToDelete = [];
  const sharedWorldbooksSkipped = [];

  for (const bookName of Array.from(candidateBooks).sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
    const survivingUsers = survivingUsage.get(bookName) || [];
    if (survivingUsers.length > 0 && !deleteSharedWorldbooks) {
      sharedWorldbooksSkipped.push({ name: bookName, usedBy: survivingUsers });
    } else {
      worldbooksToDelete.push({ name: bookName, sharedWith: survivingUsers });
    }
  }

  return {
    mode,
    deleteChats,
    shouldDeleteWorldbooks,
    targetCharacters,
    worldbooksToDelete,
    sharedWorldbooksSkipped,
  };
}

function decodeBase64Utf8(base64Str) {
  const clean = String(base64Str ?? '').replace(/\s+/g, '');
  let bytes;
  if (typeof globalThis.Buffer === 'function') {
    bytes = Uint8Array.from(globalThis.Buffer.from(clean, 'base64'));
  } else if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(clean);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
  } else {
    throw new Error('当前环境不支持 Base64 解码。');
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * 纯 JS 解析 PNG 文件中的 SillyTavern 角色卡 tEXt/iTXt 元数据块（优先 ccv3，回退 chara）。
 * @param {Uint8Array | ArrayBuffer} inputBytes
 */
export function parsePngCharacterCard(inputBytes) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.length < 8) {
    throw new Error('PNG 文件过小，不是有效的 PNG 角色卡。');
  }
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('文件头不符合 PNG 签名，请确认上传的是标准 PNG 角色卡。');
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin1 = new TextDecoder('latin1');
  const utf8 = new TextDecoder('utf-8');

  let ccv3Raw = null;
  let charaRaw = null;
  let offset = 8;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = latin1.decode(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    if (type === 'tEXt') {
      const chunkData = bytes.subarray(dataStart, dataEnd);
      const sep = chunkData.indexOf(0);
      if (sep !== -1) {
        const keyword = latin1.decode(chunkData.subarray(0, sep)).toLowerCase();
        const text = latin1.decode(chunkData.subarray(sep + 1));
        if (keyword === 'ccv3') ccv3Raw = text;
        else if (keyword === 'chara') charaRaw = text;
      }
    } else if (type === 'iTXt') {
      const chunkData = bytes.subarray(dataStart, dataEnd);
      const sep1 = chunkData.indexOf(0);
      if (sep1 !== -1 && sep1 + 3 <= chunkData.length) {
        const keyword = latin1.decode(chunkData.subarray(0, sep1)).toLowerCase();
        const compressionFlag = chunkData[sep1 + 1];
        if (compressionFlag === 0) {
          // keyword\0 + compFlag(1) + compMethod(1) + langTag\0 + translatedKeyword\0 + text
          const sep2 = chunkData.indexOf(0, sep1 + 3);
          const sep3 = sep2 !== -1 ? chunkData.indexOf(0, sep2 + 1) : -1;
          if (sep3 !== -1) {
            const text = utf8.decode(chunkData.subarray(sep3 + 1));
            if (keyword === 'ccv3') ccv3Raw = text;
            else if (keyword === 'chara') charaRaw = text;
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  const chosen = ccv3Raw || charaRaw;
  if (!chosen) {
    throw new Error('该 PNG 图片中未找到 chara 或 ccv3 角色卡数据块。');
  }

  const jsonText = decodeBase64Utf8(chosen);
  return normalizeCharacterCardJson(JSON.parse(jsonText));
}

/**
 * 将 CCV1 / CCV2 / CCV3 角色卡 JSON 规范化为统一的 { spec, spec_version, data, ... } 结构。
 */
export function normalizeCharacterCardJson(rawCard) {
  if (!rawCard || typeof rawCard !== 'object') {
    throw new Error('角色卡 JSON 无效：顶层必须是对象。');
  }

  const cloned = deepClone(rawCard);
  if (cloned.data && typeof cloned.data === 'object') {
    if (!cloned.data.extensions || typeof cloned.data.extensions !== 'object') {
      cloned.data.extensions = {};
    }
    return cloned;
  }

  // CCV1 扁平格式升级为 CCV2 视图
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    name: cloned.name || '',
    description: cloned.description || '',
    personality: cloned.personality || '',
    scenario: cloned.scenario || '',
    first_mes: cloned.first_mes || '',
    mes_example: cloned.mes_example || '',
    data: {
      name: cloned.name || '',
      description: cloned.description || '',
      personality: cloned.personality || '',
      scenario: cloned.scenario || '',
      first_mes: cloned.first_mes || '',
      mes_example: cloned.mes_example || '',
      creator_notes: cloned.creatorcomment || cloned.creator_notes || '',
      system_prompt: cloned.system_prompt || '',
      post_history_instructions: cloned.post_history_instructions || '',
      alternate_greetings: Array.isArray(cloned.alternate_greetings) ? cloned.alternate_greetings : [],
      tags: Array.isArray(cloned.tags) ? cloned.tags : [],
      creator: cloned.creator || '',
      character_version: cloned.character_version || '',
      extensions: cloned.extensions && typeof cloned.extensions === 'object' ? cloned.extensions : {},
      character_book: cloned.character_book || undefined,
    },
  };
}

/**
 * 将角色卡内嵌的 data.character_book 转换为 SillyTavern 独立世界书（World Info）JSON 结构。
 * 对齐 ST 1.18.0 world-info.js 的 convertCharacterBook 规则。
 */
export function convertCharacterBookToWorldInfo(characterBook) {
  if (!characterBook || typeof characterBook !== 'object') {
    throw new Error('角色卡不包含有效的 character_book 数据。');
  }

  const clonedBook = deepClone(characterBook);
  const rawEntries = Array.isArray(clonedBook.entries)
    ? clonedBook.entries
    : clonedBook.entries && typeof clonedBook.entries === 'object'
      ? Object.values(clonedBook.entries)
      : [];

  const entries = {};
  rawEntries.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const uid = Number.isInteger(entry.id)
      ? entry.id
      : Number.isInteger(entry.uid)
        ? entry.uid
        : index;
    const ext = entry.extensions && typeof entry.extensions === 'object' ? entry.extensions : {};
    const position = ext.position !== undefined
      ? Number(ext.position)
      : entry.position === 'before_char'
        ? 0
        : Number.isInteger(entry.position)
          ? entry.position
          : 1;

    entries[String(uid)] = {
      uid,
      key: Array.isArray(entry.keys) ? [...entry.keys] : Array.isArray(entry.key) ? [...entry.key] : [],
      keysecondary: Array.isArray(entry.secondary_keys)
        ? [...entry.secondary_keys]
        : Array.isArray(entry.keysecondary)
          ? [...entry.keysecondary]
          : [],
      comment: String(entry.comment ?? entry.name ?? ''),
      content: String(entry.content ?? ''),
      constant: Boolean(entry.constant),
      vectorized: Boolean(ext.vectorized ?? entry.vectorized ?? false),
      selective: entry.selective !== undefined ? Boolean(entry.selective) : true,
      selectiveLogic: Number(ext.selectiveLogic ?? entry.selectiveLogic ?? 0),
      addMemo: Boolean(entry.comment ?? entry.name ?? true),
      order: Number(entry.insertion_order ?? entry.order ?? 100),
      position,
      disable: entry.enabled !== undefined ? !entry.enabled : Boolean(entry.disable),
      ignoreBudget: Boolean(ext.ignore_budget ?? entry.ignoreBudget ?? false),
      excludeRecursion: Boolean(ext.exclude_recursion ?? entry.excludeRecursion ?? false),
      preventRecursion: Boolean(ext.prevent_recursion ?? entry.preventRecursion ?? false),
      delayUntilRecursion: ext.delay_until_recursion ?? entry.delayUntilRecursion ?? false,
      probability: Number(ext.probability ?? entry.probability ?? 100),
      useProbability: ext.useProbability !== undefined ? Boolean(ext.useProbability) : true,
      depth: Number(ext.depth ?? entry.depth ?? 4),
      group: String(ext.group ?? entry.group ?? ''),
      groupOverride: Boolean(ext.group_override ?? entry.groupOverride ?? false),
      groupWeight: Number(ext.group_weight ?? entry.groupWeight ?? 100),
      scanDepth: ext.scan_depth ?? entry.scanDepth ?? null,
      caseSensitive: entry.case_sensitive ?? ext.case_sensitive ?? entry.caseSensitive ?? null,
      matchWholeWords: ext.match_whole_words ?? entry.matchWholeWords ?? null,
      useGroupScoring: ext.use_group_scoring ?? entry.useGroupScoring ?? null,
      automationId: String(ext.automation_id ?? entry.automationId ?? ''),
      role: position === 4 ? Number(ext.role ?? entry.role ?? 0) : (ext.role ?? entry.role ?? null),
      sticky: Number(ext.sticky ?? entry.sticky ?? 0),
      cooldown: Number(ext.cooldown ?? entry.cooldown ?? 0),
      delay: Number(ext.delay ?? entry.delay ?? 0),
      triggers: Array.isArray(ext.triggers) ? [...ext.triggers] : Array.isArray(entry.triggers) ? [...entry.triggers] : [],
      characterFilter: ext.character_filter && typeof ext.character_filter === 'object'
        ? deepClone(ext.character_filter)
        : { isExclude: false, names: [], tags: [] },
      outletName: String(ext.outlet_name ?? entry.outletName ?? ''),
      displayIndex: Number.isInteger(ext.display_index)
        ? ext.display_index
        : Number.isInteger(entry.displayIndex)
          ? entry.displayIndex
          : index,
    };
  });

  return {
    entries,
    originalData: clonedBook,
  };
}

/**
 * 构建整体更新/替换角色卡的最终 merge-attributes 载荷与世界书同步计划。
 * - 完整保留用户选择不替换的部分（例如不替换正则或酒馆助手脚本时保留旧卡原值）
 * - 显式控制 data.extensions.world 指向目标世界书名，解决 ST 原生替换不更新世界书的问题
 */
export function buildCharacterReplacementPayload(oldChar, newCardRaw, options = {}) {
  const newCard = normalizeCharacterCardJson(newCardRaw);
  const oldData = oldChar?.data && typeof oldChar.data === 'object' ? deepClone(oldChar.data) : {};
  const oldExt = oldData.extensions && typeof oldData.extensions === 'object' ? deepClone(oldExtSafe(oldData)) : {};
  const newData = deepClone(newCard.data);
  const newExt = newData.extensions && typeof newData.extensions === 'object' ? deepClone(newData.extensions) : {};

  const replaceCore = options.replaceCore !== false;
  const replaceRegex = options.replaceRegex !== false;
  const replaceTavernHelper = options.replaceTavernHelper !== false;
  const replaceWorldbook = options.replaceWorldbook !== false;
  const worldbookMode = options.worldbookMode || 'overwrite_existing'; // 'overwrite_existing' | 'use_new_name'

  const mergedData = replaceCore ? { ...oldData, ...newData } : { ...oldData };
  const mergedExt = replaceCore ? { ...oldExt, ...newExt } : { ...oldExt };

  // 1. 局部正则（regex_scripts）
  if (replaceRegex) {
    mergedExt.regex_scripts = Array.isArray(newExt.regex_scripts) ? deepClone(newExt.regex_scripts) : [];
  } else if (oldExt.regex_scripts !== undefined) {
    mergedExt.regex_scripts = deepClone(oldExt.regex_scripts);
  }

  // 2. 酒馆助手脚本与变量（tavern_helper / TavernHelper）
  if (replaceTavernHelper) {
    if (newExt.tavern_helper !== undefined) {
      mergedExt.tavern_helper = deepClone(newExt.tavern_helper);
    } else {
      delete mergedExt.tavern_helper;
    }
    if (newExt.TavernHelper !== undefined) {
      mergedExt.TavernHelper = deepClone(newExt.TavernHelper);
    } else if (newExt.tavern_helper !== undefined) {
      delete mergedExt.TavernHelper;
    }
  } else {
    if (oldExt.tavern_helper !== undefined) mergedExt.tavern_helper = deepClone(oldExt.tavern_helper);
    if (oldExt.TavernHelper !== undefined) mergedExt.TavernHelper = deepClone(oldExt.TavernHelper);
  }

  // 3. 世界书替换计划
  const oldPrimaryWorld = String(oldExt.world ?? '').trim();
  const hasNewBook = Boolean(newData.character_book && typeof newData.character_book === 'object');
  const newBookNameCandidate = String(
    options.customWorldbookName || newData.character_book?.name || newExt.world || newData.name || oldChar?.name || '',
  ).trim();

  let targetWorldbookName = oldPrimaryWorld;
  let shouldWriteWorldbook = false;
  let oldWorldbookToCleanup = null;

  if (replaceWorldbook && hasNewBook) {
    shouldWriteWorldbook = true;
    if (worldbookMode === 'overwrite_existing' && oldPrimaryWorld) {
      targetWorldbookName = oldPrimaryWorld;
    } else {
      targetWorldbookName = newBookNameCandidate || oldPrimaryWorld || `${mergedData.name || 'character'}_world`;
      if (oldPrimaryWorld && oldPrimaryWorld !== targetWorldbookName && options.deleteOldWorldbook) {
        oldWorldbookToCleanup = oldPrimaryWorld;
      }
    }
    mergedExt.world = targetWorldbookName;
    mergedData.character_book = deepClone(newData.character_book);
  } else {
    // 不替换世界书时，务必保留原角色绑定的主世界书名（防止新卡把 extensions.world 冲掉！）
    if (oldPrimaryWorld) {
      mergedExt.world = oldPrimaryWorld;
    }
    if (!replaceWorldbook && oldData.character_book !== undefined) {
      mergedData.character_book = deepClone(oldData.character_book);
    }
  }

  // 保留原角色收藏/健谈度等本地元数据（若新卡未显式设置）
  if (oldExt.fav !== undefined && newExt.fav === undefined) mergedExt.fav = oldExt.fav;
  if (oldExt.talkativeness !== undefined && newExt.talkativeness === undefined) mergedExt.talkativeness = oldExt.talkativeness;

  mergedData.extensions = mergedExt;

  const avatar = String(oldChar?.avatar ?? '').trim();
  const finalName = String(mergedData.name || oldChar?.name || '').trim();

  return {
    avatar,
    mergePayload: {
      avatar,
      name: finalName,
      description: mergedData.description ?? '',
      personality: mergedData.personality ?? '',
      scenario: mergedData.scenario ?? '',
      first_mes: mergedData.first_mes ?? '',
      mes_example: mergedData.mes_example ?? '',
      tags: Array.isArray(mergedData.tags) ? mergedData.tags : [],
      creatorcomment: mergedData.creator_notes ?? '',
      data: mergedData,
    },
    worldbookPlan: {
      shouldWriteWorldbook,
      targetWorldbookName,
      oldPrimaryWorld,
      oldWorldbookToCleanup,
      characterBook: hasNewBook ? deepClone(newData.character_book) : null,
    },
  };
}

function oldExtSafe(oldData) {
  return oldData?.extensions && typeof oldData.extensions === 'object' ? oldData.extensions : {};
}
