/**
 * SillyTavern 世界书与对话补全预设纯函数规则引擎（无 DOM/浏览器依赖，可直接单测）
 * 严格遵循 SillyTavern v1.12–v1.18 原生数据结构与校验规则。
 */

export const WORLDBOOK_POSITIONS = Object.freeze([
  { value: 0, label: '角色定义之前 (Before Char Defs)' },
  { value: 1, label: '角色定义之后 (After Char Defs · 默认)' },
  { value: 2, label: '作者注释顶部 (Top of AN)' },
  { value: 3, label: '作者注释底部 (Bottom of AN)' },
  { value: 4, label: '聊天内指定深度 (@ D / At Depth)' },
  { value: 5, label: '示例对话之前 (Before Example Messages)' },
  { value: 6, label: '示例对话之后 (After Example Messages)' },
  { value: 7, label: '命名插槽 (Outlet · 需填插槽名)' },
]);

export const WORLDBOOK_SELECTIVE_LOGICS = Object.freeze([
  { value: 0, code: 'AND_ANY', label: 'AND_ANY（含任意次级词）' },
  { value: 1, code: 'NOT_ALL', label: 'NOT_ALL（未全部命中次级词）' },
  { value: 2, code: 'NOT_ANY', label: 'NOT_ANY（不含任何次级词）' },
  { value: 3, code: 'AND_ALL', label: 'AND_ALL（命中全部次级词）' },
]);

export const WORLDBOOK_ROLES = Object.freeze([
  { value: 0, label: 'System (0)' },
  { value: 1, label: 'User (1)' },
  { value: 2, label: 'Assistant (2)' },
]);

export const GENERATION_TRIGGERS = Object.freeze([
  { value: 'normal', label: 'normal（常规生成）' },
  { value: 'continue', label: 'continue（继续）' },
  { value: 'impersonate', label: 'impersonate（扮演）' },
  { value: 'swipe', label: 'swipe（划动重生成）' },
  { value: 'regenerate', label: 'regenerate（重新生成）' },
  { value: 'quiet', label: 'quiet（静默生成）' },
]);

const VALID_TRIGGER_SET = new Set(GENERATION_TRIGGERS.map((item) => item.value));

export const SYSTEM_PRESET_IDENTIFIERS = Object.freeze([
  'main',
  'worldInfoBefore',
  'personaDescription',
  'charDescription',
  'charPersonality',
  'scenario',
  'worldInfoAfter',
  'dialogueExamples',
  'nsfw',
  'enhanceDefinitions',
  'chatHistory',
  'jailbreak',
]);

const SYSTEM_PRESET_ID_SET = new Set(SYSTEM_PRESET_IDENTIFIERS);

export const PRESET_ANCHOR_OPTIONS = Object.freeze([
  { value: 'main', label: 'Main Prompt (main)' },
  { value: 'worldInfoBefore', label: 'World Info ↑Char (worldInfoBefore)' },
  { value: 'personaDescription', label: 'Persona Description (personaDescription)' },
  { value: 'charDescription', label: 'Character Description (charDescription)' },
  { value: 'charPersonality', label: 'Character Personality (charPersonality)' },
  { value: 'scenario', label: 'Character Scenario (scenario)' },
  { value: 'worldInfoAfter', label: 'World Info ↓Char (worldInfoAfter)' },
  { value: 'dialogueExamples', label: 'Chat Examples (dialogueExamples)' },
  { value: 'nsfw', label: 'Auxiliary Prompt (nsfw)' },
  { value: 'enhanceDefinitions', label: 'Enhance Definitions (enhanceDefinitions)' },
  { value: 'chatHistory', label: 'Chat History (chatHistory)' },
  { value: 'jailbreak', label: 'Post-History Instructions (jailbreak)' },
]);

export const VALID_PROMPT_ROLES = Object.freeze(['system', 'user', 'assistant']);

export function deepClone(value) {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

/**
 * 解析世界书关键词字符串或数组：
 * - 普通词支持英文逗号 `,` 或中文逗号 `，` 分隔
 * - `/pattern/flags` 正则表达式内部的逗号与转义斜杠 `\/` 完整保留，不会被误拆
 */
export function parseWorldbookKeys(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  const text = String(raw ?? '');
  if (!text.trim()) {
    return [];
  }

  const result = [];
  let current = '';
  let inRegex = false;
  let inRegexFlags = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inRegex) {
      current += ch;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '/') {
        inRegex = false;
        inRegexFlags = true;
      }
      continue;
    }

    if (inRegexFlags) {
      if (/[a-zA-Z]/.test(ch)) {
        current += ch;
        continue;
      }
      inRegexFlags = false;
      if (ch === ',' || ch === '，') {
        const token = current.trim();
        if (token) result.push(token);
        current = '';
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === ',' || ch === '，') {
      const token = current.trim();
      if (token) result.push(token);
      current = '';
      continue;
    }

    if (ch === '/' && current.trim() === '') {
      inRegex = true;
      current += ch;
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) {
    result.push(tail);
  }
  return result;
}

/**
 * 将世界书的 entries 统一规范为以字符串 uid 为键的浅拷贝字典对象。
 */
export function normalizeWorldbookEntriesMap(worldbookData) {
  const rawEntries = worldbookData?.entries;
  const map = {};

  if (Array.isArray(rawEntries)) {
    rawEntries.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object') return;
      const uid = Number.isInteger(entry.uid) ? entry.uid : index;
      map[String(uid)] = deepClone(entry);
    });
    return map;
  }

  if (rawEntries && typeof rawEntries === 'object') {
    for (const [key, entry] of Object.entries(rawEntries)) {
      if (!entry || typeof entry !== 'object') continue;
      map[String(key)] = deepClone(entry);
    }
  }
  return map;
}

/**
 * 为新条目计算安全的 uid 与 displayIndex（避免与现有条目冲突）。
 */
export function allocateWorldbookIndices(entriesMap) {
  let maxUid = -1;
  let maxDisplayIndex = -1;

  for (const [dictKey, entry] of Object.entries(entriesMap || {})) {
    const keyNum = Number(dictKey);
    if (Number.isInteger(keyNum) && keyNum > maxUid) {
      maxUid = keyNum;
    }
    const uidNum = Number(entry?.uid);
    if (Number.isInteger(uidNum) && uidNum > maxUid) {
      maxUid = uidNum;
    }
    const displayNum = Number(entry?.displayIndex);
    if (Number.isInteger(displayNum) && displayNum > maxDisplayIndex) {
      maxDisplayIndex = displayNum;
    }
  }

  const nextUid = maxUid + 1;
  const nextDisplayIndex = maxDisplayIndex >= 0 ? maxDisplayIndex + 1 : nextUid;
  return { uid: nextUid, displayIndex: nextDisplayIndex };
}

function parseNullableInt(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isInteger(num) ? num : NaN;
}

function parseNullableBool(val) {
  if (val === null || val === undefined || val === '' || val === 'inherit') return null;
  if (typeof val === 'boolean') return val;
  if (val === 'true') return true;
  if (val === 'false') return false;
  return null;
}

function sanitizeTriggers(triggers) {
  if (!Array.isArray(triggers)) return [];
  return triggers.map((item) => String(item).trim()).filter(Boolean);
}

/**
 * 校验世界书新条目表单输入是否符合 SillyTavern 原生规则。
 */
export function validateWorldbookEntryInput(input = {}) {
  const errors = [];
  const warnings = [];

  const keys = parseWorldbookKeys(input.key);
  const position = Number(input.position ?? 1);
  const selectiveLogic = Number(input.selectiveLogic ?? 0);
  const order = Number(input.order ?? 100);
  const probability = Number(input.probability ?? 100);
  const depth = Number(input.depth ?? 4);
  const role = Number(input.role ?? 0);
  const groupWeight = Number(input.groupWeight ?? 100);
  const sticky = Number(input.sticky ?? 0);
  const cooldown = Number(input.cooldown ?? 0);
  const delay = Number(input.delay ?? 0);
  const scanDepth = parseNullableInt(input.scanDepth);
  const constant = Boolean(input.constant);
  const vectorized = Boolean(input.vectorized);
  const outletName = String(input.outletName ?? '').trim();
  const content = String(input.content ?? '');
  const triggers = sanitizeTriggers(input.triggers);

  if (!Number.isInteger(position) || position < 0 || position > 7) {
    errors.push('插入位置（position）必须是 0 到 7 之间的整数。');
  }
  if (position === 7 && !outletName) {
    errors.push('插入位置选择了 Outlet（命名插槽）时，必须填写插槽名称（outletName）。');
  }
  if (!Number.isInteger(selectiveLogic) || selectiveLogic < 0 || selectiveLogic > 3) {
    errors.push('次级关键词逻辑（selectiveLogic）必须是 0 到 3 之间的整数。');
  }
  if (!Number.isFinite(order)) {
    errors.push('插入顺序（order）必须是有效数字。');
  }
  if (!Number.isFinite(probability) || probability < 0 || probability > 100) {
    errors.push('触发概率（probability）必须在 0 到 100 之间。');
  }
  if (position === 4) {
    if (!Number.isInteger(depth) || depth < 0) {
      errors.push('聊天内深度（depth）必须为大于等于 0 的整数。');
    }
    if (![0, 1, 2].includes(role)) {
      errors.push('深度插入角色（role）必须为 0(system)、1(user) 或 2(assistant)。');
    }
  }
  if (!Number.isFinite(groupWeight) || groupWeight < 0) {
    errors.push('分组权重（groupWeight）必须为大于等于 0 的数字。');
  }
  if (!Number.isInteger(sticky) || sticky < 0) {
    errors.push('粘滞回合数（sticky）必须为大于等于 0 的整数。');
  }
  if (!Number.isInteger(cooldown) || cooldown < 0) {
    errors.push('冷却回合数（cooldown）必须为大于等于 0 的整数。');
  }
  if (!Number.isInteger(delay) || delay < 0) {
    errors.push('延迟回合数（delay）必须为大于等于 0 的整数。');
  }
  if (scanDepth !== null && (Number.isNaN(scanDepth) || scanDepth < 0)) {
    errors.push('条目级扫描深度（scanDepth）留空表示继承全局，否则必须为大于等于 0 的整数。');
  }
  for (const trig of triggers) {
    if (!VALID_TRIGGER_SET.has(trig)) {
      errors.push(`触发类型（triggers）包含不支持的值：${trig}`);
    }
  }

  if (!constant && !vectorized && keys.length === 0) {
    warnings.push('当前条目为绿灯关键词触发，但主关键词为空，对话中不会通过关键词自动激活。');
  }
  if (!content.trim()) {
    warnings.push('条目注入正文为空。');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * 构建符合 SillyTavern 独立世界书规范的完整条目对象。
 */
export function buildWorldbookEntry(input = {}, existingEntriesMap = {}) {
  const validation = validateWorldbookEntryInput(input);
  if (!validation.valid) {
    throw new Error(validation.errors.join(' '));
  }

  const { uid, displayIndex } = allocateWorldbookIndices(existingEntriesMap);
  const keys = parseWorldbookKeys(input.key);
  const keysecondary = parseWorldbookKeys(input.keysecondary);
  const position = Number(input.position ?? 1);
  const hasSecondary = keysecondary.length > 0;
  const selective = input.selective === undefined ? hasSecondary : Boolean(input.selective);
  const probability = Math.round(Number(input.probability ?? 100));

  return {
    uid,
    key: keys,
    keysecondary,
    comment: String(input.comment ?? '').trim(),
    content: String(input.content ?? ''),
    constant: Boolean(input.constant),
    vectorized: Boolean(input.vectorized),
    selective,
    selectiveLogic: Number(input.selectiveLogic ?? 0),
    addMemo: input.addMemo === undefined ? true : Boolean(input.addMemo),
    order: Math.round(Number(input.order ?? 100)),
    position,
    disable: Boolean(input.disable),
    ignoreBudget: Boolean(input.ignoreBudget),
    excludeRecursion: Boolean(input.excludeRecursion),
    preventRecursion: Boolean(input.preventRecursion),
    delayUntilRecursion: input.delayUntilRecursion ? (Number(input.delayUntilRecursion) > 1 ? Number(input.delayUntilRecursion) : true) : false,
    probability,
    useProbability: input.useProbability === undefined ? true : Boolean(input.useProbability),
    depth: Math.round(Number(input.depth ?? 4)),
    group: String(input.group ?? '').trim(),
    groupOverride: Boolean(input.groupOverride),
    groupWeight: Math.round(Number(input.groupWeight ?? 100)),
    scanDepth: parseNullableInt(input.scanDepth),
    caseSensitive: parseNullableBool(input.caseSensitive),
    matchWholeWords: parseNullableBool(input.matchWholeWords),
    useGroupScoring: parseNullableBool(input.useGroupScoring),
    automationId: String(input.automationId ?? '').trim(),
    role: position === 4 ? Number(input.role ?? 0) : null,
    sticky: Math.round(Number(input.sticky ?? 0)),
    cooldown: Math.round(Number(input.cooldown ?? 0)),
    delay: Math.round(Number(input.delay ?? 0)),
    triggers: sanitizeTriggers(input.triggers),
    characterFilter: {
      isExclude: Boolean(input.characterFilter?.isExclude),
      names: Array.isArray(input.characterFilter?.names) ? [...input.characterFilter.names] : [],
      tags: Array.isArray(input.characterFilter?.tags) ? [...input.characterFilter.tags] : [],
    },
    outletName: position === 7 ? String(input.outletName ?? '').trim() : '',
    displayIndex,
  };
}

/**
 * 返回世界书插入位置编号的友好中文名称。
 */
export function getWorldbookPositionLabel(position) {
  const num = Number(position);
  const found = WORLDBOOK_POSITIONS.find((item) => item.value === num);
  return found ? found.label : `位置 #${position}`;
}

/**
 * 按酒馆编辑器显示顺序（displayIndex 优先，其次 uid）返回世界书条目列表。
 */
export function listWorldbookEntriesOrdered(worldbookData) {
  const entriesMap = normalizeWorldbookEntriesMap(worldbookData);
  const items = Object.entries(entriesMap).map(([dictKey, entry]) => {
    const uid = Number.isInteger(entry?.uid) ? entry.uid : Number(dictKey);
    const displayIndex = Number.isInteger(entry?.displayIndex) ? entry.displayIndex : uid;
    return {
      dictKey,
      uid: Number.isFinite(uid) ? uid : 0,
      displayIndex: Number.isFinite(displayIndex) ? displayIndex : 0,
      entry,
    };
  });

  items.sort((a, b) => {
    if (a.displayIndex !== b.displayIndex) return a.displayIndex - b.displayIndex;
    return a.uid - b.uid;
  });

  return items.map((item, listIndex) => ({
    ...item,
    listIndex,
  }));
}

/**
 * 将新条目按冲突策略与显示位置不可变写入世界书数据对象，完整保留原书所有未知字段与已有条目。
 * @param {object} worldbookData
 * @param {object} entryInput
 * @param {{
 *   conflictMode?: 'append' | 'skip_by_comment' | 'overwrite_by_comment',
 *   placement?: 'end' | 'start' | 'before_uid' | 'after_uid' | 'at_index',
 *   anchorUid?: number | string | null,
 *   insertIndex?: number | null
 * }} options
 */
export function applyEntryToWorldbook(worldbookData, entryInput, options = {}) {
  const conflictMode = options.conflictMode || 'append';
  const placement = options.placement || 'end';
  const anchorUid = options.anchorUid !== undefined && options.anchorUid !== null && options.anchorUid !== ''
    ? Number(options.anchorUid)
    : null;
  const insertIndex = options.insertIndex !== undefined && options.insertIndex !== null && options.insertIndex !== ''
    ? Number(options.insertIndex)
    : null;

  const baseData = worldbookData && typeof worldbookData === 'object' ? deepClone(worldbookData) : {};
  const entriesMap = normalizeWorldbookEntriesMap(baseData);
  const newEntry = buildWorldbookEntry(entryInput, entriesMap);

  const normalizedComment = newEntry.comment.trim();
  let matchedDictKey = null;

  if (normalizedComment && conflictMode !== 'append') {
    for (const [dictKey, existing] of Object.entries(entriesMap)) {
      if (String(existing?.comment ?? '').trim() === normalizedComment) {
        matchedDictKey = dictKey;
        break;
      }
    }
  }

  if (matchedDictKey !== null) {
    if (conflictMode === 'skip_by_comment') {
      baseData.entries = entriesMap;
      return {
        action: 'skipped',
        reason: `已存在同名备注条目「${normalizedComment}」`,
        uid: entriesMap[matchedDictKey].uid,
        fallbackUsed: false,
        data: baseData,
      };
    }

    if (conflictMode === 'overwrite_by_comment') {
      const prev = entriesMap[matchedDictKey];
      const preservedUid = Number.isInteger(prev?.uid) ? prev.uid : Number(matchedDictKey);
      const preservedDisplayIndex = Number.isInteger(prev?.displayIndex) ? prev.displayIndex : newEntry.displayIndex;
      entriesMap[matchedDictKey] = {
        ...prev,
        ...newEntry,
        uid: preservedUid,
        displayIndex: preservedDisplayIndex,
      };
      baseData.entries = entriesMap;
      return {
        action: 'overwritten',
        reason: `已覆盖同名备注条目「${normalizedComment}」（保留原 UID ${preservedUid}）`,
        uid: preservedUid,
        fallbackUsed: false,
        data: baseData,
      };
    }
  }

  // 计算编辑器列表显示顺序（displayIndex）插入位置
  const existingOrdered = listWorldbookEntriesOrdered({ entries: entriesMap });
  let targetPos = existingOrdered.length;
  let fallbackUsed = false;

  if (placement === 'start') {
    targetPos = 0;
  } else if (placement === 'at_index' && Number.isInteger(insertIndex)) {
    targetPos = Math.max(0, Math.min(existingOrdered.length, insertIndex));
  } else if ((placement === 'before_uid' || placement === 'after_uid') && Number.isInteger(anchorUid)) {
    const foundIdx = existingOrdered.findIndex((item) => item.uid === anchorUid);
    if (foundIdx !== -1) {
      targetPos = placement === 'before_uid' ? foundIdx : foundIdx + 1;
    } else {
      fallbackUsed = true;
      targetPos = existingOrdered.length;
    }
  }

  const newDictKey = String(newEntry.uid);
  entriesMap[newDictKey] = newEntry;

  if (targetPos < existingOrdered.length) {
    const nextSequence = existingOrdered.map((item) => item.dictKey);
    nextSequence.splice(targetPos, 0, newDictKey);
    nextSequence.forEach((dictKey, idx) => {
      if (entriesMap[dictKey]) {
        entriesMap[dictKey].displayIndex = idx;
      }
    });
  }

  baseData.entries = entriesMap;
  const posNote = fallbackUsed
    ? `（未找到参考条目 UID ${anchorUid}，已追加至列表末尾）`
    : placement === 'end'
      ? ''
      : `（列表第 ${targetPos + 1} 位）`;

  return {
    action: 'added',
    reason: `已新增条目（UID ${newEntry.uid}）${posNote}`,
    uid: newEntry.uid,
    displayIndex: entriesMap[newDictKey].displayIndex,
    fallbackUsed,
    data: baseData,
  };
}

/**
 * 编辑世界书中指定 UID 的现有条目（不可变），严格保留原 uid、displayIndex 与未知扩展字段。
 */
export function updateWorldbookEntry(worldbookData, targetUid, patchInput = {}) {
  const baseData = worldbookData && typeof worldbookData === 'object' ? deepClone(worldbookData) : {};
  const entriesMap = normalizeWorldbookEntriesMap(baseData);

  let matchedKey = null;
  const uidNum = Number(targetUid);
  for (const [dictKey, entry] of Object.entries(entriesMap)) {
    if (String(dictKey) === String(targetUid) || (Number.isInteger(uidNum) && Number(entry?.uid) === uidNum)) {
      matchedKey = dictKey;
      break;
    }
  }

  if (matchedKey === null) {
    throw new Error(`未找到 UID 为 ${targetUid} 的世界书条目。`);
  }

  const prev = entriesMap[matchedKey];
  const mergedInput = {
    comment: patchInput.comment !== undefined ? patchInput.comment : prev.comment,
    key: patchInput.key !== undefined ? patchInput.key : prev.key,
    keysecondary: patchInput.keysecondary !== undefined ? patchInput.keysecondary : prev.keysecondary,
    content: patchInput.content !== undefined ? patchInput.content : prev.content,
    constant: patchInput.constant !== undefined ? patchInput.constant : prev.constant,
    vectorized: patchInput.vectorized !== undefined ? patchInput.vectorized : prev.vectorized,
    selective: patchInput.selective !== undefined ? patchInput.selective : undefined,
    selectiveLogic: patchInput.selectiveLogic !== undefined ? patchInput.selectiveLogic : prev.selectiveLogic,
    addMemo: patchInput.addMemo !== undefined ? patchInput.addMemo : prev.addMemo,
    order: patchInput.order !== undefined ? patchInput.order : prev.order,
    position: patchInput.position !== undefined ? patchInput.position : prev.position,
    disable: patchInput.disable !== undefined ? patchInput.disable : prev.disable,
    ignoreBudget: patchInput.ignoreBudget !== undefined ? patchInput.ignoreBudget : prev.ignoreBudget,
    excludeRecursion: patchInput.excludeRecursion !== undefined ? patchInput.excludeRecursion : prev.excludeRecursion,
    preventRecursion: patchInput.preventRecursion !== undefined ? patchInput.preventRecursion : prev.preventRecursion,
    delayUntilRecursion: patchInput.delayUntilRecursion !== undefined ? patchInput.delayUntilRecursion : prev.delayUntilRecursion,
    probability: patchInput.probability !== undefined ? patchInput.probability : prev.probability,
    useProbability: patchInput.useProbability !== undefined ? patchInput.useProbability : prev.useProbability,
    depth: patchInput.depth !== undefined ? patchInput.depth : prev.depth,
    group: patchInput.group !== undefined ? patchInput.group : prev.group,
    groupOverride: patchInput.groupOverride !== undefined ? patchInput.groupOverride : prev.groupOverride,
    groupWeight: patchInput.groupWeight !== undefined ? patchInput.groupWeight : prev.groupWeight,
    scanDepth: patchInput.scanDepth !== undefined ? patchInput.scanDepth : prev.scanDepth,
    caseSensitive: patchInput.caseSensitive !== undefined ? patchInput.caseSensitive : prev.caseSensitive,
    matchWholeWords: patchInput.matchWholeWords !== undefined ? patchInput.matchWholeWords : prev.matchWholeWords,
    useGroupScoring: patchInput.useGroupScoring !== undefined ? patchInput.useGroupScoring : prev.useGroupScoring,
    automationId: patchInput.automationId !== undefined ? patchInput.automationId : prev.automationId,
    role: patchInput.role !== undefined ? patchInput.role : (prev.role ?? 0),
    sticky: patchInput.sticky !== undefined ? patchInput.sticky : prev.sticky,
    cooldown: patchInput.cooldown !== undefined ? patchInput.cooldown : prev.cooldown,
    delay: patchInput.delay !== undefined ? patchInput.delay : prev.delay,
    triggers: patchInput.triggers !== undefined ? patchInput.triggers : prev.triggers,
    characterFilter: patchInput.characterFilter !== undefined ? patchInput.characterFilter : prev.characterFilter,
    outletName: patchInput.outletName !== undefined ? patchInput.outletName : prev.outletName,
  };

  const rebuilt = buildWorldbookEntry(mergedInput, entriesMap);
  const preservedUid = Number.isInteger(prev?.uid) ? prev.uid : Number(matchedKey);
  const preservedDisplayIndex = Number.isInteger(prev?.displayIndex) ? prev.displayIndex : preservedUid;

  entriesMap[matchedKey] = {
    ...prev,
    ...rebuilt,
    uid: preservedUid,
    displayIndex: preservedDisplayIndex,
  };
  baseData.entries = entriesMap;

  return {
    action: 'updated',
    uid: preservedUid,
    reason: `已保存世界书条目「${rebuilt.comment || `UID ${preservedUid}`}」的修改`,
    data: baseData,
  };
}

/**
 * 识别所有世界书与角色的绑定关系：角色主世界书、角色附加世界书（charLore）、未绑定。
 */
export function classifyWorldbooks(worldNames = [], characters = [], charLore = []) {
  const primaryMap = new Map();
  const extraMap = new Map();
  const knownNames = new Set();

  for (const name of worldNames || []) {
    const clean = String(name ?? '').trim();
    if (clean) knownNames.add(clean);
  }

  const charByAvatar = new Map();
  const charByName = new Map();

  (characters || []).forEach((char, index) => {
    if (!char || typeof char !== 'object') return;
    const charName = String(char.name || char.data?.name || char.avatar || `角色#${index}`).trim();
    const avatar = String(char.avatar || '').trim();
    const avatarStem = avatar.replace(/\.[^.]+$/, '');
    const ref = { index, name: charName, avatar };
    if (avatar) charByAvatar.set(avatar, ref);
    if (avatarStem) charByAvatar.set(avatarStem, ref);
    if (charName && !charByName.has(charName)) charByName.set(charName, ref);

    const primaryWorld = String(char?.data?.extensions?.world ?? '').trim();
    if (primaryWorld) {
      knownNames.add(primaryWorld);
      if (!primaryMap.has(primaryWorld)) primaryMap.set(primaryWorld, []);
      primaryMap.get(primaryWorld).push(ref);
    }
  });

  if (Array.isArray(charLore)) {
    for (const item of charLore) {
      if (!item || !Array.isArray(item.extraBooks)) continue;
      const ownerKey = String(item.name || '').trim();
      const matchedChar = charByAvatar.get(ownerKey) || charByName.get(ownerKey) || {
        index: -1,
        name: ownerKey || '未知角色',
        avatar: ownerKey,
      };

      for (const extraBook of item.extraBooks) {
        const bookName = String(extraBook ?? '').trim();
        if (!bookName) continue;
        knownNames.add(bookName);
        if (!extraMap.has(bookName)) extraMap.set(bookName, []);
        extraMap.get(bookName).push(matchedChar);
      }
    }
  }

  return Array.from(knownNames)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .map((name) => {
      const primaryCharacters = primaryMap.get(name) || [];
      const extraCharacters = extraMap.get(name) || [];
      let bindingType = 'unbound';
      if (primaryCharacters.length > 0 && extraCharacters.length > 0) {
        bindingType = 'both';
      } else if (primaryCharacters.length > 0) {
        bindingType = 'primary';
      } else if (extraCharacters.length > 0) {
        bindingType = 'extra';
      }

      return {
        name,
        primaryCharacters,
        extraCharacters,
        bindingType,
        isCharacterBound: bindingType !== 'unbound',
      };
    });
}

/**
 * 从 charLore 数组中纯函数移除指定世界书的附加绑定。
 */
export function unbindWorldbookFromCharLore(charLore, bookName) {
  const target = String(bookName ?? '').trim();
  if (!Array.isArray(charLore) || !target) {
    return { changed: false, nextCharLore: Array.isArray(charLore) ? deepClone(charLore) : [], affectedOwners: [] };
  }

  const nextCharLore = deepClone(charLore);
  const affectedOwners = [];

  for (const item of nextCharLore) {
    if (!item || !Array.isArray(item.extraBooks)) continue;
    const beforeLen = item.extraBooks.length;
    item.extraBooks = item.extraBooks.filter((book) => String(book ?? '').trim() !== target);
    if (item.extraBooks.length !== beforeLen) {
      affectedOwners.push(String(item.name || '未知角色'));
    }
  }

  return {
    changed: affectedOwners.length > 0,
    nextCharLore,
    affectedOwners,
  };
}

/**
 * 将 charLore 中所有引用 oldBookName 的附加世界书重链接为 newBookName（纯函数，自动去重）。
 */
export function retargetWorldbookInCharLore(charLore, oldBookName, newBookName) {
  const from = String(oldBookName ?? '').trim();
  const to = String(newBookName ?? '').trim();
  if (!Array.isArray(charLore) || !from || !to || from === to) {
    return { changed: false, nextCharLore: Array.isArray(charLore) ? deepClone(charLore) : [], affectedOwners: [] };
  }

  const nextCharLore = deepClone(charLore);
  const affectedOwners = [];

  for (const item of nextCharLore) {
    if (!item || !Array.isArray(item.extraBooks)) continue;
    if (!item.extraBooks.includes(from)) continue;
    const replaced = [];
    const seen = new Set();
    for (const name of item.extraBooks) {
      const mapped = name === from ? to : name;
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped);
        replaced.push(mapped);
      }
    }
    item.extraBooks = replaced;
    affectedOwners.push(String(item.name || '未知角色'));
  }

  return {
    changed: affectedOwners.length > 0,
    nextCharLore,
    affectedOwners,
  };
}

/**
 * 为对话补全预设生成不冲突且非系统保留的提示词 identifier。
 */
export function generatePromptIdentifier(existingIdentifiers = new Set(), prefix = 'stbm') {
  const taken = existingIdentifiers instanceof Set ? existingIdentifiers : new Set(existingIdentifiers || []);
  const cleanPrefix = String(prefix || 'stbm').replace(/[^a-zA-Z0-9_-]/g, '') || 'stbm';

  for (let attempt = 0; attempt < 20; attempt += 1) {
    let randomPart;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      randomPart = globalThis.crypto.randomUUID().slice(0, 8);
    } else {
      randomPart = Math.random().toString(36).slice(2, 10);
    }
    const candidate = `${cleanPrefix}_${Date.now().toString(36)}_${randomPart}`;
    if (!taken.has(candidate) && !SYSTEM_PRESET_ID_SET.has(candidate)) {
      return candidate;
    }
  }
  return `${cleanPrefix}_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
}

/**
 * 校验对话补全预设新提示词条目是否符合 SillyTavern Prompt Manager 规则。
 */
export function validatePresetPromptInput(input = {}) {
  const errors = [];
  const warnings = [];

  const name = String(input.name ?? '').trim();
  const rawIdentifier = String(input.identifier ?? '').trim();
  const role = String(input.role ?? 'system').trim();
  const injectionPosition = Number(input.injection_position ?? 0);
  const injectionDepth = Number(input.injection_depth ?? 4);
  const injectionOrder = Number(input.injection_order ?? 100);
  const content = String(input.content ?? '');
  const triggers = sanitizeTriggers(input.injection_trigger);

  if (!name) {
    errors.push('预设提示词条目名称（name）不能为空。');
  }
  if (rawIdentifier) {
    if (SYSTEM_PRESET_ID_SET.has(rawIdentifier)) {
      errors.push(`标识（identifier）「${rawIdentifier}」属于 SillyTavern 系统保留标识，禁止新建或覆盖。`);
    }
    if (/\s/.test(rawIdentifier)) {
      errors.push('标识（identifier）不能包含空格或换行符。');
    }
  }
  if (!VALID_PROMPT_ROLES.includes(role)) {
    errors.push('角色（role）必须为 system、user 或 assistant。');
  }
  if (![0, 1].includes(injectionPosition)) {
    errors.push('注入模式（injection_position）必须为 0（相对顺序）或 1（聊天内深度）。');
  }
  if (!Number.isInteger(injectionDepth) || injectionDepth < 0) {
    errors.push('注入深度（injection_depth）必须为大于等于 0 的整数。');
  }
  if (!Number.isFinite(injectionOrder)) {
    errors.push('同深度排序（injection_order）必须为有效数字。');
  }
  for (const trig of triggers) {
    if (!VALID_TRIGGER_SET.has(trig)) {
      errors.push(`触发类型（injection_trigger）包含不支持的值：${trig}`);
    }
  }
  if (!content.trim()) {
    warnings.push('提示词正文内容为空。');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * 构建符合 SillyTavern Prompt Manager 规则的提示词条目对象。
 * 强制 system_prompt = false、marker = false、extension = false。
 */
export function buildPresetPromptEntry(input = {}, existingPrompts = []) {
  const validation = validatePresetPromptInput(input);
  if (!validation.valid) {
    throw new Error(validation.errors.join(' '));
  }

  const existingIds = new Set(
    (existingPrompts || [])
      .map((item) => String(item?.identifier ?? '').trim())
      .filter(Boolean),
  );
  const rawIdentifier = String(input.identifier ?? '').trim();
  const identifier = rawIdentifier || generatePromptIdentifier(existingIds);

  return {
    identifier,
    name: String(input.name).trim(),
    content: String(input.content ?? ''),
    role: String(input.role ?? 'system').trim(),
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    system_prompt: false,
    marker: false,
    injection_position: Number(input.injection_position ?? 0),
    injection_depth: Math.round(Number(input.injection_depth ?? 4)),
    injection_order: Math.round(Number(input.injection_order ?? 100)),
    forbid_overrides: Boolean(input.forbid_overrides),
    extension: false,
    injection_trigger: sanitizeTriggers(input.injection_trigger),
  };
}

/**
 * 按 prompt_order 实际生效顺序整理对话补全预设的所有条目与详细内容，并附带未列入顺序表的条目。
 */
export function listPresetPromptsOrdered(presetData, preferredCharacterId = null) {
  const prompts = Array.isArray(presetData?.prompts) ? presetData.prompts : [];
  const promptById = new Map();
  for (const p of prompts) {
    const id = String(p?.identifier ?? '').trim();
    if (id && !promptById.has(id)) {
      promptById.set(id, p);
    }
  }

  const rawGroups = Array.isArray(presetData?.prompt_order)
    ? presetData.prompt_order.filter((g) => g && typeof g === 'object' && Array.isArray(g.order))
    : [];

  const groups = rawGroups.map((g) => ({
    characterId: g.character_id,
    count: g.order.length,
    label:
      g.character_id === 100001
        ? '全局默认分组 (100001)'
        : g.character_id === 100000
          ? '内置默认分组 (100000)'
          : `角色分组 (${g.character_id})`,
  }));

  let activeGroup = null;
  if (preferredCharacterId !== null && preferredCharacterId !== undefined) {
    activeGroup = rawGroups.find((g) => String(g.character_id) === String(preferredCharacterId)) || null;
  }
  if (!activeGroup) {
    activeGroup = rawGroups.find((g) => g.character_id === 100001) || rawGroups[0] || null;
  }

  const seenInOrder = new Set();
  const orderedEntries = [];

  if (activeGroup) {
    activeGroup.order.forEach((orderEntry, orderIndex) => {
      const id = String(orderEntry?.identifier ?? '').trim();
      if (!id) return;
      seenInOrder.add(id);
      const promptObj = promptById.get(id) || null;
      orderedEntries.push({
        orderIndex,
        identifier: id,
        enabled: orderEntry?.enabled !== false,
        inOrder: true,
        prompt: promptObj,
        missingPrompt: !promptObj,
      });
    });
  }

  const unorderedEntries = [];
  for (const p of prompts) {
    const id = String(p?.identifier ?? '').trim();
    if (!id || seenInOrder.has(id)) continue;
    unorderedEntries.push({
      orderIndex: null,
      identifier: id,
      enabled: p?.enabled !== false,
      inOrder: false,
      prompt: p,
      missingPrompt: false,
    });
  }

  return {
    groups,
    activeCharacterId: activeGroup ? activeGroup.character_id : null,
    orderedEntries,
    unorderedEntries,
    totalPrompts: prompts.length,
  };
}

function insertIntoOrderArray(orderList, orderItem, placement, anchorIdentifier, insertIndex = null) {
  const cleaned = orderList.filter((entry) => entry?.identifier !== orderItem.identifier);
  let fallbackUsed = false;

  if (placement === 'start') {
    cleaned.unshift(orderItem);
    return { nextOrder: cleaned, fallbackUsed };
  }

  if (placement === 'at_index' && Number.isInteger(insertIndex)) {
    const clamped = Math.max(0, Math.min(cleaned.length, insertIndex));
    cleaned.splice(clamped, 0, orderItem);
    return { nextOrder: cleaned, fallbackUsed };
  }

  if ((placement === 'before_anchor' || placement === 'after_anchor') && anchorIdentifier) {
    const idx = cleaned.findIndex((entry) => entry?.identifier === anchorIdentifier);
    if (idx !== -1) {
      const insertAt = placement === 'before_anchor' ? idx : idx + 1;
      cleaned.splice(insertAt, 0, orderItem);
      return { nextOrder: cleaned, fallbackUsed };
    }
    fallbackUsed = true;
  }

  cleaned.push(orderItem);
  return { nextOrder: cleaned, fallbackUsed };
}

/**
 * 将新提示词条目按 Prompt Manager 规则不可变写入 Chat Completion 预设对象：
 * - 保留所有采样参数与未知顶层字段
 * - 强制不修改系统预设/占位符条目
 * - 同步更新所有 prompt_order 分组（缺失时自动初始化 character_id: 100001 分组），绝不重复插入
 *
 * @param {object} presetData
 * @param {object} promptInput
 * @param {{
 *   conflictMode?: 'skip_by_identifier' | 'overwrite_by_identifier' | 'append_new_id',
 *   placement?: 'end' | 'start' | 'before_anchor' | 'after_anchor' | 'at_index',
 *   anchorIdentifier?: string,
 *   insertIndex?: number | null
 * }} options
 */
export function applyPromptToPreset(presetData, promptInput, options = {}) {
  const conflictMode = options.conflictMode || 'skip_by_identifier';
  const placement = options.placement || 'end';
  const anchorIdentifier = String(options.anchorIdentifier ?? '').trim();
  const insertIndex = options.insertIndex !== undefined && options.insertIndex !== null && options.insertIndex !== ''
    ? Number(options.insertIndex)
    : null;

  const cloned = presetData && typeof presetData === 'object' ? deepClone(presetData) : {};
  const prompts = Array.isArray(cloned.prompts) ? cloned.prompts : [];
  const candidate = buildPresetPromptEntry(promptInput, prompts);

  const existingIds = new Set(prompts.map((item) => String(item?.identifier ?? '').trim()).filter(Boolean));
  const matchIndex = prompts.findIndex((item) => String(item?.identifier ?? '').trim() === candidate.identifier);

  let action = 'added';
  let finalEntry = candidate;

  if (matchIndex !== -1) {
    const matched = prompts[matchIndex];
    if (matched?.system_prompt === true || matched?.marker === true) {
      throw new Error(`目标预设中的「${candidate.identifier}」是系统受保护条目或占位符，禁止覆盖。`);
    }

    if (conflictMode === 'skip_by_identifier') {
      cloned.prompts = prompts;
      return {
        action: 'skipped',
        reason: `已存在相同标识条目「${candidate.identifier}」`,
        identifier: candidate.identifier,
        fallbackUsed: false,
        data: cloned,
      };
    }

    if (conflictMode === 'overwrite_by_identifier') {
      finalEntry = {
        ...matched,
        ...candidate,
        system_prompt: false,
        marker: false,
        extension: false,
      };
      prompts[matchIndex] = finalEntry;
      action = 'overwritten';
    } else if (conflictMode === 'append_new_id') {
      const derivedId = generatePromptIdentifier(existingIds, candidate.identifier);
      finalEntry = {
        ...candidate,
        identifier: derivedId,
      };
      prompts.push(finalEntry);
      action = 'added';
    }
  } else {
    prompts.push(finalEntry);
  }

  cloned.prompts = prompts;

  // 同步更新 prompt_order
  const orderItem = {
    identifier: finalEntry.identifier,
    enabled: Boolean(finalEntry.enabled),
  };

  let fallbackUsed = false;
  if (!Array.isArray(cloned.prompt_order) || cloned.prompt_order.length === 0) {
    const seedOrder = [];
    const seen = new Set();
    for (const p of prompts) {
      const id = String(p?.identifier ?? '').trim();
      if (!id || id === finalEntry.identifier || seen.has(id)) continue;
      seen.add(id);
      seedOrder.push({ identifier: id, enabled: p?.enabled !== false });
    }
    const inserted = insertIntoOrderArray(seedOrder, orderItem, placement, anchorIdentifier, insertIndex);
    fallbackUsed = inserted.fallbackUsed;
    cloned.prompt_order = [
      {
        character_id: 100001,
        order: inserted.nextOrder,
      },
    ];
  } else {
    cloned.prompt_order = cloned.prompt_order.map((group) => {
      if (!group || typeof group !== 'object' || !Array.isArray(group.order)) {
        return group;
      }

      const existingOrderIdx = group.order.findIndex((item) => item?.identifier === finalEntry.identifier);
      if (action === 'overwritten' && existingOrderIdx !== -1) {
        const nextOrder = group.order.map((item, idx) =>
          idx === existingOrderIdx ? { ...item, enabled: orderItem.enabled } : item,
        );
        return { ...group, order: nextOrder };
      }

      const inserted = insertIntoOrderArray(group.order, orderItem, placement, anchorIdentifier, insertIndex);
      if (inserted.fallbackUsed) fallbackUsed = true;
      return { ...group, order: inserted.nextOrder };
    });
  }

  const reason =
    action === 'overwritten'
      ? `已覆盖标识「${finalEntry.identifier}」并同步 prompt_order 启用状态`
      : fallbackUsed
        ? `已新增标识「${finalEntry.identifier}」（目标预设不含锚点 ${anchorIdentifier}，已自动追加至 prompt_order 末尾）`
        : `已新增标识「${finalEntry.identifier}」并同步写入 prompt_order`;

  return {
    action,
    reason,
    identifier: finalEntry.identifier,
    fallbackUsed,
    data: cloned,
  };
}

/**
 * 校验编辑已有预设提示词条目时的表单输入（保留原 identifier / system_prompt / marker 保护规则）。
 */
export function validatePresetPromptEditInput(input = {}, existingEntry = null) {
  const errors = [];
  const warnings = [];
  const isMarker = Boolean(existingEntry?.marker);

  const name = String(input.name ?? existingEntry?.name ?? '').trim();
  if (!name) {
    errors.push('预设提示词条目名称（name）不能为空。');
  }

  if (!isMarker) {
    const role = String(input.role ?? existingEntry?.role ?? 'system').trim();
    const injectionPosition = Number(input.injection_position ?? existingEntry?.injection_position ?? 0);
    const injectionDepth = Number(input.injection_depth ?? existingEntry?.injection_depth ?? 4);
    const injectionOrder = Number(input.injection_order ?? existingEntry?.injection_order ?? 100);
    const content = String(input.content ?? existingEntry?.content ?? '');
    const triggers = sanitizeTriggers(input.injection_trigger ?? existingEntry?.injection_trigger ?? []);

    if (!VALID_PROMPT_ROLES.includes(role)) {
      errors.push('角色（role）必须为 system、user 或 assistant。');
    }
    if (![0, 1].includes(injectionPosition)) {
      errors.push('注入模式（injection_position）必须为 0（相对顺序）或 1（聊天内深度）。');
    }
    if (!Number.isInteger(injectionDepth) || injectionDepth < 0) {
      errors.push('注入深度（injection_depth）必须为大于等于 0 的整数。');
    }
    if (!Number.isFinite(injectionOrder)) {
      errors.push('同深度排序（injection_order）必须为有效数字。');
    }
    for (const trig of triggers) {
      if (!VALID_TRIGGER_SET.has(trig)) {
        errors.push(`触发类型（injection_trigger）包含不支持的值：${trig}`);
      }
    }
    if (!content.trim()) {
      warnings.push('提示词正文内容为空。');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * 编辑对话补全预设中指定 identifier 的已有条目（不可变）：
 * - 严格保留原 identifier、system_prompt、marker、extension 与所有未知字段
 * - 占位符（marker=true）仅允许修改启用状态与显示名称，不改正文与角色
 * - 同步更新 prompt_order 中的启用状态
 */
export function updatePresetPromptEntry(presetData, targetIdentifier, patchInput = {}, options = {}) {
  const cleanId = String(targetIdentifier ?? '').trim();
  if (!cleanId) {
    throw new Error('缺少要编辑的预设条目 identifier。');
  }

  const cloned = presetData && typeof presetData === 'object' ? deepClone(presetData) : {};
  const prompts = Array.isArray(cloned.prompts) ? cloned.prompts : [];
  const matchIndex = prompts.findIndex((item) => String(item?.identifier ?? '').trim() === cleanId);

  if (matchIndex === -1) {
    throw new Error(`目标预设中未找到标识为「${cleanId}」的条目定义。`);
  }

  const prev = prompts[matchIndex];
  const validation = validatePresetPromptEditInput(patchInput, prev);
  if (!validation.valid) {
    throw new Error(validation.errors.join(' '));
  }

  const nextEnabled = patchInput.enabled !== undefined ? Boolean(patchInput.enabled) : prev.enabled !== false;

  if (prev.marker === true) {
    prompts[matchIndex] = {
      ...prev,
      name: patchInput.name !== undefined ? String(patchInput.name).trim() : prev.name,
      enabled: nextEnabled,
      identifier: prev.identifier,
      marker: true,
    };
  } else {
    prompts[matchIndex] = {
      ...prev,
      identifier: prev.identifier,
      name: String(patchInput.name !== undefined ? patchInput.name : prev.name).trim(),
      content: String(patchInput.content !== undefined ? patchInput.content : (prev.content ?? '')),
      role: String(patchInput.role !== undefined ? patchInput.role : (prev.role ?? 'system')).trim(),
      enabled: nextEnabled,
      system_prompt: Boolean(prev.system_prompt),
      marker: false,
      injection_position: Number(
        patchInput.injection_position !== undefined ? patchInput.injection_position : (prev.injection_position ?? 0),
      ),
      injection_depth: Math.round(
        Number(patchInput.injection_depth !== undefined ? patchInput.injection_depth : (prev.injection_depth ?? 4)),
      ),
      injection_order: Math.round(
        Number(patchInput.injection_order !== undefined ? patchInput.injection_order : (prev.injection_order ?? 100)),
      ),
      forbid_overrides:
        patchInput.forbid_overrides !== undefined ? Boolean(patchInput.forbid_overrides) : Boolean(prev.forbid_overrides),
      extension: Boolean(prev.extension),
      injection_trigger: sanitizeTriggers(
        patchInput.injection_trigger !== undefined ? patchInput.injection_trigger : (prev.injection_trigger ?? []),
      ),
    };
  }

  cloned.prompts = prompts;

  const syncAllGroups = options.syncAllGroups !== false;
  const targetGroupId = options.characterId !== undefined && options.characterId !== null ? String(options.characterId) : null;

  if (Array.isArray(cloned.prompt_order)) {
    cloned.prompt_order = cloned.prompt_order.map((group) => {
      if (!group || typeof group !== 'object' || !Array.isArray(group.order)) return group;
      if (!syncAllGroups && targetGroupId !== null && String(group.character_id) !== targetGroupId) {
        return group;
      }
      const nextOrder = group.order.map((item) =>
        item?.identifier === cleanId ? { ...item, enabled: nextEnabled } : item,
      );
      return { ...group, order: nextOrder };
    });
  }

  return {
    action: 'updated',
    identifier: cleanId,
    reason: `已保存预设条目「${prompts[matchIndex].name || cleanId}」的修改并同步启用状态`,
    data: cloned,
  };
}
