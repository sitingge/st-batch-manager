import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SYSTEM_PRESET_IDENTIFIERS,
  applyEntryToWorldbook,
  applyPromptToPreset,
  buildPresetPromptEntry,
  buildWorldbookEntry,
  classifyWorldbooks,
  listPresetPromptsOrdered,
  listWorldbookEntriesOrdered,
  parseWorldbookKeys,
  unbindWorldbookFromCharLore,
  updatePresetPromptEntry,
  updateWorldbookEntry,
  validatePresetPromptEditInput,
  validatePresetPromptInput,
  validateWorldbookEntryInput,
} from '../src/rules.js';

test('parseWorldbookKeys 支持普通词、中文逗号，且完整保留正则内逗号与转义斜杠', () => {
  const input = '骑士，魔法, /\\x01{{user}}:[^\\x01]*?(火球,冰箭)\\/技能/gi, 圣剑';
  const parsed = parseWorldbookKeys(input);
  assert.deepEqual(parsed, [
    '骑士',
    '魔法',
    '/\\x01{{user}}:[^\\x01]*?(火球,冰箭)\\/技能/gi',
    '圣剑',
  ]);
});

test('validateWorldbookEntryInput 校验 Outlet 必填名称、概率与深度边界', () => {
  const outletErr = validateWorldbookEntryInput({ position: 7, outletName: '   ', content: 'abc' });
  assert.equal(outletErr.valid, false);
  assert.ok(outletErr.errors.some((e) => e.includes('outletName')));

  const probErr = validateWorldbookEntryInput({ position: 1, probability: 120, constant: true, content: 'abc' });
  assert.equal(probErr.valid, false);

  const depthErr = validateWorldbookEntryInput({ position: 4, depth: -1, role: 0, constant: true, content: 'abc' });
  assert.equal(depthErr.valid, false);

  const warnEmptyKey = validateWorldbookEntryInput({ position: 1, constant: false, vectorized: false, key: '', content: '正文' });
  assert.equal(warnEmptyKey.valid, true);
  assert.ok(warnEmptyKey.warnings.some((w) => w.includes('主关键词为空')));
});

test('buildWorldbookEntry 与 applyEntryToWorldbook 自动分配不冲突 UID、保留原书未知字段并支持冲突策略', () => {
  const originalBook = {
    originalMeta: { keepMe: true },
    entries: {
      '0': { uid: 0, comment: '已有条目', key: ['旧词'], content: '旧内容', displayIndex: 0, customExtra: 'stay' },
      '5': { uid: 5, comment: '高编号', key: ['高'], content: '高内容', displayIndex: 9 },
    },
  };

  // 1. 默认 append：新 UID 应为 6，displayIndex 为 10，且不修改原对象
  const added = applyEntryToWorldbook(
    originalBook,
    {
      comment: '新规则',
      key: '规则, /测试,1/i',
      keysecondary: '排除词',
      selectiveLogic: 2,
      position: 4,
      depth: 2,
      role: 1,
      content: '保持自然对话',
      matchWholeWords: 'false',
    },
    { conflictMode: 'append' },
  );

  assert.equal(added.action, 'added');
  assert.equal(added.uid, 6);
  assert.equal(added.data.entries['6'].uid, 6);
  assert.equal(added.data.entries['6'].displayIndex, 10);
  assert.equal(added.data.entries['6'].selective, true);
  assert.equal(added.data.entries['6'].selectiveLogic, 2);
  assert.equal(added.data.entries['6'].role, 1);
  assert.equal(added.data.entries['6'].matchWholeWords, false);
  assert.deepEqual(added.data.originalMeta, { keepMe: true });
  assert.equal(originalBook.entries['6'], undefined); // 不可变性

  // 2. skip_by_comment：命中同名备注应跳过
  const skipped = applyEntryToWorldbook(
    originalBook,
    { comment: '已有条目', constant: true, content: '覆盖尝试' },
    { conflictMode: 'skip_by_comment' },
  );
  assert.equal(skipped.action, 'skipped');
  assert.equal(skipped.data.entries['0'].content, '旧内容');

  // 3. overwrite_by_comment：覆盖时应保留原 UID、displayIndex 与条目级未知字段
  const overwritten = applyEntryToWorldbook(
    originalBook,
    { comment: '已有条目', constant: true, content: '已更新内容', position: 1 },
    { conflictMode: 'overwrite_by_comment' },
  );
  assert.equal(overwritten.action, 'overwritten');
  assert.equal(overwritten.uid, 0);
  assert.equal(overwritten.data.entries['0'].content, '已更新内容');
  assert.equal(overwritten.data.entries['0'].displayIndex, 0);
  assert.equal(overwritten.data.entries['0'].customExtra, 'stay');
  assert.equal(overwritten.data.entries['0'].role, null); // 非 position 4 时 role 应为 null
});

test('classifyWorldbooks 与 unbindWorldbookFromCharLore 正确识别主书/附加书/未绑定并解绑', () => {
  const worldNames = ['Alice主书', '共用附加书', '全局书'];
  const characters = [
    { name: 'Alice', avatar: 'alice.png', data: { extensions: { world: 'Alice主书' } } },
    { name: 'Bob', avatar: 'bob.png', data: { extensions: { world: '共用附加书' } } },
  ];
  const charLore = [
    { name: 'alice', extraBooks: ['共用附加书'] },
  ];

  const classified = classifyWorldbooks(worldNames, characters, charLore);
  const byName = new Map(classified.map((c) => [c.name, c]));

  assert.equal(byName.get('Alice主书').bindingType, 'primary');
  assert.equal(byName.get('共用附加书').bindingType, 'both');
  assert.equal(byName.get('共用附加书').extraCharacters[0].name, 'Alice');
  assert.equal(byName.get('全局书').bindingType, 'unbound');

  const unbound = unbindWorldbookFromCharLore(charLore, '共用附加书');
  assert.equal(unbound.changed, true);
  assert.deepEqual(unbound.affectedOwners, ['alice']);
  assert.deepEqual(unbound.nextCharLore[0].extraBooks, []);
  assert.deepEqual(charLore[0].extraBooks, ['共用附加书']); // 原数组不被就地修改
});

test('validatePresetPromptInput 与 buildPresetPromptEntry 拦截系统保留 identifier 且强制 system_prompt=false, marker=false', () => {
  for (const sysId of SYSTEM_PRESET_IDENTIFIERS) {
    const res = validatePresetPromptInput({ name: '测试', identifier: sysId, content: 'hello' });
    assert.equal(res.valid, false, `系统标识 ${sysId} 必须被拦截`);
  }

  const entry = buildPresetPromptEntry(
    {
      name: '自定义风格',
      content: '请用简洁白话回复',
      role: 'system',
      system_prompt: true, // 即便传入 true 也必须强制为 false
      marker: true,
      injection_position: 1,
      injection_depth: 2,
      injection_order: 50,
    },
    [],
  );

  assert.equal(entry.system_prompt, false);
  assert.equal(entry.marker, false);
  assert.equal(entry.extension, false);
  assert.ok(entry.identifier.startsWith('stbm_'));
  assert.equal(entry.injection_depth, 2);
});

test('applyPromptToPreset 严格同步 prompts 与 prompt_order，支持锚点插入、去重、缺失初始化与未知参数保留', () => {
  const samplePreset = {
    temperature: 0.85,
    top_p: 0.92,
    custom_sampler_flag: 'preserve_me',
    prompts: [
      { identifier: 'main', name: 'Main Prompt', content: '...', role: 'system', system_prompt: true, marker: false },
      { identifier: 'chatHistory', name: 'Chat History', marker: true },
      { identifier: 'jailbreak', name: 'PHI', content: '...', role: 'system', system_prompt: true, marker: false },
    ],
    prompt_order: [
      {
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'jailbreak', enabled: true },
        ],
      },
      {
        character_id: 100001,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'chatHistory', enabled: true },
        ],
      },
    ],
  };

  // 插入到 jailbreak 之前：100000 有 jailbreak 应插在其前；100001 无 jailbreak 应安全回退末尾
  const added = applyPromptToPreset(
    samplePreset,
    { name: '防出戏规则', identifier: 'anti_ooc', content: '保持人设', role: 'system', enabled: true },
    { conflictMode: 'skip_by_identifier', placement: 'before_anchor', anchorIdentifier: 'jailbreak' },
  );

  assert.equal(added.action, 'added');
  assert.equal(added.fallbackUsed, true);
  assert.equal(added.data.temperature, 0.85);
  assert.equal(added.data.custom_sampler_flag, 'preserve_me');
  assert.deepEqual(
    added.data.prompt_order[0].order.map((x) => x.identifier),
    ['main', 'chatHistory', 'anti_ooc', 'jailbreak'],
  );
  assert.deepEqual(
    added.data.prompt_order[1].order.map((x) => x.identifier),
    ['main', 'chatHistory', 'anti_ooc'],
  );

  // 重复同标识 + skip_by_identifier 应跳过
  const skipped = applyPromptToPreset(
    added.data,
    { name: '防出戏规则2', identifier: 'anti_ooc', content: '新版', role: 'system' },
    { conflictMode: 'skip_by_identifier' },
  );
  assert.equal(skipped.action, 'skipped');

  // overwrite_by_identifier 应更新正文与 enabled，同时保留在 100000 中原位置且不重复
  const overwritten = applyPromptToPreset(
    added.data,
    { name: '防出戏规则V2', identifier: 'anti_ooc', content: '更新后的规则', role: 'user', enabled: false },
    { conflictMode: 'overwrite_by_identifier', placement: 'start' },
  );
  assert.equal(overwritten.action, 'overwritten');
  const updatedPrompt = overwritten.data.prompts.find((p) => p.identifier === 'anti_ooc');
  assert.equal(updatedPrompt.content, '更新后的规则');
  assert.equal(updatedPrompt.role, 'user');
  assert.equal(overwritten.data.prompt_order[0].order[2].identifier, 'anti_ooc');
  assert.equal(overwritten.data.prompt_order[0].order[2].enabled, false);
  assert.equal(overwritten.data.prompt_order[0].order.length, 4);

  // 缺失 prompt_order 的旧预设应自动初始化 character_id: 100001 分组
  const legacyPreset = {
    temperature: 1,
    prompts: [{ identifier: 'main', name: 'Main', system_prompt: true, enabled: true }],
  };
  const migrated = applyPromptToPreset(
    legacyPreset,
    { name: '顶置规则', identifier: 'top_rule', content: '顶部内容' },
    { placement: 'start' },
  );
  assert.equal(migrated.data.prompt_order.length, 1);
  assert.equal(migrated.data.prompt_order[0].character_id, 100001);
  assert.deepEqual(
    migrated.data.prompt_order[0].order.map((x) => x.identifier),
    ['top_rule', 'main'],
  );
});

test('listWorldbookEntriesOrdered 与 applyEntryToWorldbook 支持按顶部/条目之前/条目之后/序号定位插入并重排 displayIndex', () => {
  const book = {
    entries: {
      '10': { uid: 10, comment: '第一条', content: 'A', displayIndex: 0, extraKeep: 'k1' },
      '2': { uid: 2, comment: '第二条', content: 'B', displayIndex: 1 },
      '7': { uid: 7, comment: '第三条', content: 'C', displayIndex: 2 },
    },
  };

  assert.deepEqual(
    listWorldbookEntriesOrdered(book).map((item) => item.uid),
    [10, 2, 7],
  );

  // 插在 UID 2 之前 -> 顺序应变为 [10, 11(新), 2, 7]，原 UID 与扩展字段不变
  const beforeSecond = applyEntryToWorldbook(
    book,
    { comment: '插在第二条之前', constant: true, content: 'NEW1' },
    { placement: 'before_uid', anchorUid: 2 },
  );
  assert.equal(beforeSecond.action, 'added');
  assert.equal(beforeSecond.uid, 11);
  assert.equal(beforeSecond.fallbackUsed, false);
  assert.deepEqual(
    listWorldbookEntriesOrdered(beforeSecond.data).map((item) => item.uid),
    [10, 11, 2, 7],
  );
  assert.equal(beforeSecond.data.entries['10'].extraKeep, 'k1');
  assert.equal(beforeSecond.data.entries['11'].displayIndex, 1);

  // 插在 UID 2 之后 -> 顺序应变为 [10, 11, 2, 12(新), 7]
  const afterSecond = applyEntryToWorldbook(
    beforeSecond.data,
    { comment: '插在第二条之后', constant: true, content: 'NEW2' },
    { placement: 'after_uid', anchorUid: 2 },
  );
  assert.deepEqual(
    listWorldbookEntriesOrdered(afterSecond.data).map((item) => item.uid),
    [10, 11, 2, 12, 7],
  );

  // 插到顶部（start）与按序号（at_index）
  const atTop = applyEntryToWorldbook(
    book,
    { comment: '顶置', constant: true, content: 'TOP' },
    { placement: 'start' },
  );
  assert.deepEqual(
    listWorldbookEntriesOrdered(atTop.data).map((item) => item.uid),
    [11, 10, 2, 7],
  );

  const atIndex = applyEntryToWorldbook(
    book,
    { comment: '插第3位', constant: true, content: 'IDX2' },
    { placement: 'at_index', insertIndex: 2 },
  );
  assert.deepEqual(
    listWorldbookEntriesOrdered(atIndex.data).map((item) => item.uid),
    [10, 2, 11, 7],
  );

  // 不存在的 anchorUid 应回退末尾并标记 fallbackUsed
  const missingAnchor = applyEntryToWorldbook(
    book,
    { comment: '回退末尾', constant: true, content: 'TAIL' },
    { placement: 'before_uid', anchorUid: 999 },
  );
  assert.equal(missingAnchor.fallbackUsed, true);
  assert.deepEqual(
    listWorldbookEntriesOrdered(missingAnchor.data).map((item) => item.uid),
    [10, 2, 7, 11],
  );
});

test('listPresetPromptsOrdered 与 applyPromptToPreset 支持按自定义条目锚点及指定序号位置插入', () => {
  const preset = {
    prompts: [
      { identifier: 'main', name: 'Main Prompt', content: '主提示词', role: 'system', system_prompt: true },
      { identifier: 'custom_style', name: '文风条目', content: '保持古风', role: 'system', system_prompt: false },
      { identifier: 'chatHistory', name: 'Chat History', marker: true },
      { identifier: 'orphan_prompt', name: '未排序备用条目', content: '备用正文', role: 'system' },
    ],
    prompt_order: [
      {
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'chatHistory', enabled: true },
        ],
      },
      {
        character_id: 100001,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'custom_style', enabled: false },
          { identifier: 'chatHistory', enabled: true },
        ],
      },
    ],
  };

  // 默认优先选 100001 分组，并完整列出有序条目内容 + 未入队列条目
  const inspected = listPresetPromptsOrdered(preset);
  assert.equal(inspected.activeCharacterId, 100001);
  assert.equal(inspected.groups.length, 2);
  assert.deepEqual(
    inspected.orderedEntries.map((e) => [e.identifier, e.enabled, e.prompt?.content]),
    [
      ['main', true, '主提示词'],
      ['custom_style', false, '保持古风'],
      ['chatHistory', true, undefined],
    ],
  );
  assert.deepEqual(
    inspected.unorderedEntries.map((e) => e.identifier),
    ['orphan_prompt'],
  );

  // 指定在自定义条目 custom_style 之后插入
  const afterCustom = applyPromptToPreset(
    preset,
    { name: '跟在文风后面', identifier: 'after_style', content: '细节要求' },
    { placement: 'after_anchor', anchorIdentifier: 'custom_style' },
  );
  assert.deepEqual(
    afterCustom.data.prompt_order[1].order.map((x) => x.identifier),
    ['main', 'custom_style', 'after_style', 'chatHistory'],
  );
  // 100000 分组没有 custom_style，应安全回退末尾
  assert.equal(afterCustom.fallbackUsed, true);
  assert.deepEqual(
    afterCustom.data.prompt_order[0].order.map((x) => x.identifier),
    ['main', 'chatHistory', 'after_style'],
  );

  // 按指定序号（at_index = 1，即第 2 位）插入
  const atSecond = applyPromptToPreset(
    preset,
    { name: '插在第2位', identifier: 'slot_2', content: '第二位正文' },
    { placement: 'at_index', insertIndex: 1 },
  );
  assert.deepEqual(
    atSecond.data.prompt_order[1].order.map((x) => x.identifier),
    ['main', 'slot_2', 'custom_style', 'chatHistory'],
  );
});

test('updateWorldbookEntry 编辑世界书条目时保留原 uid、displayIndex 与未知扩展字段并校验规则', () => {
  const book = {
    metaKeep: { author: 'tester' },
    entries: {
      '3': {
        uid: 3,
        displayIndex: 1,
        comment: '旧备注',
        key: ['旧词'],
        content: '旧正文',
        position: 1,
        order: 100,
        disable: false,
        customVendorProp: 'keep-me',
      },
    },
  };

  const updated = updateWorldbookEntry(book, 3, {
    comment: '新备注',
    key: '新词, /\\x01{{user}}:.*(剑,盾)/i',
    content: '新正文内容',
    position: 4,
    depth: 2,
    role: 1,
    disable: true,
  });

  assert.equal(updated.action, 'updated');
  assert.equal(updated.uid, 3);
  const e = updated.data.entries['3'];
  assert.equal(e.uid, 3);
  assert.equal(e.displayIndex, 1);
  assert.equal(e.comment, '新备注');
  assert.deepEqual(e.key, ['新词', '/\\x01{{user}}:.*(剑,盾)/i']);
  assert.equal(e.content, '新正文内容');
  assert.equal(e.position, 4);
  assert.equal(e.depth, 2);
  assert.equal(e.role, 1);
  assert.equal(e.disable, true);
  assert.equal(e.customVendorProp, 'keep-me');
  assert.deepEqual(updated.data.metaKeep, { author: 'tester' });
  assert.equal(book.entries['3'].comment, '旧备注'); // 不可变性

  assert.throws(
    () => updateWorldbookEntry(book, 3, { position: 7, outletName: '' }),
    /outletName/,
  );
});

test('updatePresetPromptEntry 支持编辑自定义与系统提示词、保护占位符 marker 并同步 prompt_order', () => {
  const preset = {
    temperature: 0.7,
    prompts: [
      { identifier: 'main', name: 'Main Prompt', content: '原主提示词', role: 'system', enabled: true, system_prompt: true, marker: false, extraTag: 'sys' },
      { identifier: 'chatHistory', name: 'Chat History', marker: true, enabled: true },
      { identifier: 'my_rule', name: '自定义规则', content: '旧规则', role: 'system', enabled: true, system_prompt: false, marker: false, customMeta: 42 },
    ],
    prompt_order: [
      {
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'my_rule', enabled: true },
        ],
      },
      {
        character_id: 100001,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'my_rule', enabled: true },
        ],
      },
    ],
  };

  // 1. 编辑系统提示词 main：可改正文，但 system_prompt 必须保持 true
  const editedMain = updatePresetPromptEntry(preset, 'main', {
    name: '主系统提示词',
    content: '更新后的主提示词',
    role: 'system',
    enabled: false,
  });
  const mainEntry = editedMain.data.prompts.find((p) => p.identifier === 'main');
  assert.equal(mainEntry.content, '更新后的主提示词');
  assert.equal(mainEntry.system_prompt, true);
  assert.equal(mainEntry.extraTag, 'sys');
  assert.equal(editedMain.data.prompt_order[0].order[0].enabled, false);
  assert.equal(editedMain.data.prompt_order[1].order[0].enabled, false);

  // 2. 编辑占位符 chatHistory：禁止写入正文，保持 marker=true，仅更新名称与启用状态
  const editedMarker = updatePresetPromptEntry(preset, 'chatHistory', {
    name: '聊天记录占位',
    content: '试图篡改占位符正文',
    enabled: false,
  }, { syncAllGroups: false, characterId: 100001 });
  const markerEntry = editedMarker.data.prompts.find((p) => p.identifier === 'chatHistory');
  assert.equal(markerEntry.marker, true);
  assert.equal(markerEntry.content, undefined);
  assert.equal(markerEntry.name, '聊天记录占位');
  assert.equal(editedMarker.data.prompt_order[0].order[1].enabled, true); // 100000 未受影响
  assert.equal(editedMarker.data.prompt_order[1].order[1].enabled, false); // 仅 100001 变更

  // 3. 编辑自定义条目 my_rule：保留未知字段与采样参数
  const editedCustom = updatePresetPromptEntry(preset, 'my_rule', {
    name: '新自定义规则',
    content: '新规则正文',
    role: 'assistant',
    injection_position: 1,
    injection_depth: 2,
    injection_order: 50,
    enabled: true,
  });
  const customEntry = editedCustom.data.prompts.find((p) => p.identifier === 'my_rule');
  assert.equal(customEntry.content, '新规则正文');
  assert.equal(customEntry.role, 'assistant');
  assert.equal(customEntry.injection_position, 1);
  assert.equal(customEntry.injection_depth, 2);
  assert.equal(customEntry.customMeta, 42);
  assert.equal(editedCustom.data.temperature, 0.7);

  // 4. 空名称校验失败
  const bad = validatePresetPromptEditInput({ name: '   ' }, preset.prompts[2]);
  assert.equal(bad.valid, false);
});
