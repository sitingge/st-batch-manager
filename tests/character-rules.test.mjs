import test from 'node:test';
import assert from 'node:assert/strict';

import { retargetWorldbookInCharLore } from '../src/rules.js';
import {
  buildCharacterReplacementPayload,
  convertCharacterBookToWorldInfo,
  normalizeChatFileName,
  parsePngCharacterCard,
  planCharacterBatchDelete,
  summarizeCharacterCard,
  validateRenameInput,
} from '../src/character-rules.js';

function makePngWithTextChunks(chunks) {
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const enc = new TextEncoder();
  const parts = [signature];

  for (const { keyword, value } of chunks) {
    const kwBytes = enc.encode(keyword);
    const valBytes = enc.encode(value);
    const data = new Uint8Array(kwBytes.length + 1 + valBytes.length);
    data.set(kwBytes, 0);
    data[kwBytes.length] = 0;
    data.set(valBytes, kwBytes.length + 1);

    const chunk = new Uint8Array(12 + data.length);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, data.length, false);
    chunk.set(enc.encode('tEXt'), 4);
    chunk.set(data, 8);
    parts.push(chunk);
  }

  const iend = new Uint8Array(12);
  iend.set(enc.encode('IEND'), 4);
  parts.push(iend);

  const totalLen = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

test('validateRenameInput 与 normalizeChatFileName 校验重名、非法字符与 .jsonl 后缀', () => {
  assert.equal(validateRenameInput('旧书', '   ', []).valid, false);
  assert.equal(validateRenameInput('旧书', 'a/b', []).valid, false);
  assert.equal(validateRenameInput('Alpha', 'alpha', []).valid, false);
  assert.equal(validateRenameInput('旧书', '已有书', ['旧书', '已有书']).valid, false);

  const ok = validateRenameInput('旧书', '新书名', ['旧书', '其他书']);
  assert.equal(ok.valid, true);
  assert.equal(ok.normalizedName, '新书名');

  assert.equal(normalizeChatFileName('2026-12-18 存档'), '2026-12-18 存档.jsonl');
  assert.equal(normalizeChatFileName('chat1.jsonl'), 'chat1.jsonl');
});

test('retargetWorldbookInCharLore 重命名世界书时同步重链接附加书并自动去重', () => {
  const charLore = [
    { name: 'alice', extraBooks: ['旧书', '共用书'] },
    { name: 'bob', extraBooks: ['旧书', '新书'] },
  ];
  const res = retargetWorldbookInCharLore(charLore, '旧书', '新书');
  assert.equal(res.changed, true);
  assert.deepEqual(res.affectedOwners, ['alice', 'bob']);
  assert.deepEqual(res.nextCharLore[0].extraBooks, ['新书', '共用书']);
  assert.deepEqual(res.nextCharLore[1].extraBooks, ['新书']); // 去重
  assert.deepEqual(charLore[0].extraBooks, ['旧书', '共用书']); // 不可变
});

test('planCharacterBatchDelete 支持三档删除并自动保护被其他存活角色共用的世界书', () => {
  const allChars = [
    { name: 'Alice', avatar: 'alice.png', data: { extensions: { world: 'Alice专属书' } } },
    { name: 'Bob', avatar: 'bob.png', data: { extensions: { world: '共享设定书' } } },
    { name: 'Carol', avatar: 'carol.png', data: { extensions: { world: '共享设定书' } } },
  ];
  const charLore = [
    { name: 'alice', extraBooks: ['Alice附加书', '共享设定书'] },
  ];

  // 1. 仅删角色卡
  const p1 = planCharacterBatchDelete(allChars, ['alice.png', 'bob.png'], charLore, { mode: 'card_only' });
  assert.equal(p1.deleteChats, false);
  assert.equal(p1.worldbooksToDelete.length, 0);

  // 2. 删除角色卡 + 世界书（含附加书）：Alice专属书与Alice附加书应删，共享设定书被 Carol 共用应自动跳过保护
  const p2 = planCharacterBatchDelete(allChars, ['alice.png', 'bob.png'], charLore, {
    mode: 'card_and_worldbook',
    includeExtraWorldbooks: true,
  });
  assert.equal(p2.deleteChats, false);
  assert.deepEqual(
    p2.worldbooksToDelete.map((b) => b.name).sort(),
    ['Alice专属书', 'Alice附加书'].sort(),
  );
  assert.deepEqual(p2.sharedWorldbooksSkipped, [{ name: '共享设定书', usedBy: ['Carol'] }]);

  // 3. 删除角色卡 + 世界书 + 聊天记录
  const p3 = planCharacterBatchDelete(allChars, ['alice.png'], charLore, { mode: 'card_worldbook_chats' });
  assert.equal(p3.deleteChats, true);
  assert.deepEqual(p3.worldbooksToDelete.map((b) => b.name), ['Alice专属书']);
});

test('parsePngCharacterCard 优先解析 ccv3 并正确解码中文 UTF-8 角色卡与统计摘要', () => {
  const v2Payload = Buffer.from(JSON.stringify({ spec: 'chara_card_v2', data: { name: '旧版V2' } }), 'utf8').toString('base64');
  const v3Payload = Buffer.from(
    JSON.stringify({
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: '幻想乡少女',
        alternate_greetings: ['开场2', '开场3'],
        character_book: { name: '幻想乡世界书', entries: [{ id: 0, keys: ['博丽'], content: '神社设定', enabled: true }] },
        extensions: {
          regex_scripts: [{ id: 'r1', scriptName: '去冗余' }],
          tavern_helper: { scripts: [{ name: '状态栏脚本' }], variables: { hp: 100 } },
        },
      },
    }),
    'utf8',
  ).toString('base64');

  const pngBytes = makePngWithTextChunks([
    { keyword: 'chara', value: v2Payload },
    { keyword: 'ccv3', value: v3Payload },
  ]);

  const parsed = parsePngCharacterCard(pngBytes);
  assert.equal(parsed.spec, 'chara_card_v3');
  assert.equal(parsed.data.name, '幻想乡少女');

  const summary = summarizeCharacterCard(parsed);
  assert.equal(summary.embeddedBookName, '幻想乡世界书');
  assert.equal(summary.embeddedBookEntries, 1);
  assert.equal(summary.regexCount, 1);
  assert.equal(summary.tavernHelperScriptCount, 1);
  assert.equal(summary.hasTavernHelperVariables, true);
  assert.equal(summary.alternateGreetingCount, 2);
});

test('convertCharacterBookToWorldInfo 按 ST 规则转换内嵌 character_book', () => {
  const book = {
    name: '测试卡书',
    entries: [
      {
        id: 5,
        keys: ['主角'],
        secondary_keys: ['战斗'],
        comment: '主角战斗设定',
        content: '详细规则',
        enabled: true,
        constant: false,
        insertion_order: 120,
        extensions: { position: 4, depth: 2, role: 1, selectiveLogic: 2, display_index: 0 },
      },
    ],
  };

  const wi = convertCharacterBookToWorldInfo(book);
  assert.equal(wi.entries['5'].uid, 5);
  assert.deepEqual(wi.entries['5'].key, ['主角']);
  assert.deepEqual(wi.entries['5'].keysecondary, ['战斗']);
  assert.equal(wi.entries['5'].position, 4);
  assert.equal(wi.entries['5'].depth, 2);
  assert.equal(wi.entries['5'].role, 1);
  assert.equal(wi.entries['5'].disable, false);
  assert.equal(wi.entries['5'].selectiveLogic, 2);
  assert.equal(wi.originalData.name, '测试卡书');
});

test('buildCharacterReplacementPayload 支持整体替换世界书/正则/酒馆助手及选择性保留旧配置', () => {
  const oldChar = {
    name: '旧少女',
    avatar: 'girl.png',
    data: {
      name: '旧少女',
      description: '旧人设',
      extensions: {
        world: '旧绑定世界书',
        fav: true,
        regex_scripts: [{ id: 'old_r' }],
        tavern_helper: { scripts: [{ name: '旧脚本' }] },
      },
    },
  };

  const newCard = {
    spec: 'chara_card_v3',
    data: {
      name: '新版少女',
      description: '新人设',
      character_book: { name: '新版世界书', entries: [{ id: 0, keys: ['新词'], content: '新世界观', enabled: true }] },
      extensions: {
        regex_scripts: [{ id: 'new_r1' }, { id: 'new_r2' }],
        tavern_helper: { scripts: [{ name: '新脚本A' }, { name: '新脚本B' }] },
      },
    },
  };

  // 1. 默认整体更新 + 覆盖原绑定世界书
  const full = buildCharacterReplacementPayload(oldChar, newCard, {
    replaceCore: true,
    replaceWorldbook: true,
    worldbookMode: 'overwrite_existing',
    replaceRegex: true,
    replaceTavernHelper: true,
  });
  assert.equal(full.worldbookPlan.shouldWriteWorldbook, true);
  assert.equal(full.worldbookPlan.targetWorldbookName, '旧绑定世界书');
  assert.equal(full.mergePayload.data.extensions.world, '旧绑定世界书');
  assert.equal(full.mergePayload.data.extensions.regex_scripts.length, 2);
  assert.equal(full.mergePayload.data.extensions.tavern_helper.scripts.length, 2);
  assert.equal(full.mergePayload.data.extensions.fav, true); // 保留本地收藏标记

  // 2. 使用新世界书名并计划清理旧书
  const newBookPlan = buildCharacterReplacementPayload(oldChar, newCard, {
    replaceWorldbook: true,
    worldbookMode: 'use_new_name',
    deleteOldWorldbook: true,
  });
  assert.equal(newBookPlan.worldbookPlan.targetWorldbookName, '新版世界书');
  assert.equal(newBookPlan.worldbookPlan.oldWorldbookToCleanup, '旧绑定世界书');
  assert.equal(newBookPlan.mergePayload.data.extensions.world, '新版世界书');

  // 3. 仅更新本体，不替换世界书/正则/酒馆助手 -> 旧配置完整保留
  const partial = buildCharacterReplacementPayload(oldChar, newCard, {
    replaceCore: true,
    replaceWorldbook: false,
    replaceRegex: false,
    replaceTavernHelper: false,
  });
  assert.equal(partial.worldbookPlan.shouldWriteWorldbook, false);
  assert.equal(partial.mergePayload.data.description, '新人设');
  assert.equal(partial.mergePayload.data.extensions.world, '旧绑定世界书');
  assert.deepEqual(partial.mergePayload.data.extensions.regex_scripts, [{ id: 'old_r' }]);
  assert.deepEqual(partial.mergePayload.data.extensions.tavern_helper, { scripts: [{ name: '旧脚本' }] });
});
