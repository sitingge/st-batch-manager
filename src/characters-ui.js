/**
 * 角色卡批量管理标签页 UI：
 * - 三档批量删除（仅角色卡 / 角色卡+世界书 / 角色卡+世界书+聊天记录），自动保护共享世界书
 * - 角色卡重命名、聊天记录单独/批量删除与重命名
 * - 整体更新/替换角色卡（支持 PNG/JSON 解析预览，同步更新本体、头像、独立世界书、局部正则与酒馆助手脚本，保留聊天记录）
 */

import {
  normalizeCharacterCardJson,
  parsePngCharacterCard,
  planCharacterBatchDelete,
  summarizeCharacterCard,
} from './character-rules.js';
import {
  batchDeleteCharacterChats,
  batchDeleteCharacters,
  exportCharacterBackupBundle,
  fetchFullCharacterData,
  getHostContext,
  listCharacterChats,
  renameCharacterCard,
  renameCharacterChat,
  replaceCharacterFull,
} from './host-adapter.js';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === undefined || val === null) continue;
    if (key === 'className') {
      node.className = val;
    } else if (key === 'text') {
      node.textContent = String(val);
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

export function createCharactersTabController({ state, renderBody, pushLog, setSimpleBanner, refreshAllData }) {
  async function inspectCharacter(avatar, { forceReload = false } = {}) {
    if (!avatar) return;
    let rec = state.openCharacters.get(avatar);
    state.activeCharacterAvatar = avatar;
    state.mobilePane = 'detail';

    if (rec && !forceReload && (rec.fullData || rec.loading)) {
      renderBody();
      return;
    }

    if (!rec) {
      rec = {
        fullData: null,
        chats: [],
        loading: true,
        error: null,
        chatQuery: '',
        selectedChats: new Set(),
        renamingChatFile: null,
        deletingChatFile: null,
        subMode: 'none', // 'none' | 'rename' | 'replace'
        uploadFile: null,
        parsedNewCard: null,
        uploadError: null,
      };
      state.openCharacters.set(avatar, rec);
    } else {
      rec.loading = true;
      rec.error = null;
    }

    renderBody();
    try {
      const [fullData, chats] = await Promise.all([
        fetchFullCharacterData(avatar),
        listCharacterChats(avatar),
      ]);
      const latest = state.openCharacters.get(avatar);
      if (latest) {
        latest.fullData = fullData;
        latest.chats = chats;
        const validFiles = new Set(chats.map((c) => c.fileName));
        latest.selectedChats = new Set([...latest.selectedChats].filter((f) => validFiles.has(f)));
        latest.error = null;
      }
    } catch (error) {
      const latest = state.openCharacters.get(avatar);
      if (latest) {
        latest.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      const latest = state.openCharacters.get(avatar);
      if (latest) latest.loading = false;
      renderBody();
    }
  }

  function closeCharacterTab(avatar) {
    state.openCharacters.delete(avatar);
    if (state.activeCharacterAvatar === avatar) {
      const rest = Array.from(state.openCharacters.keys());
      state.activeCharacterAvatar = rest.length > 0 ? rest[rest.length - 1] : null;
      if (!state.activeCharacterAvatar && state.characterPanel === 'none') {
        state.mobilePane = 'list';
      }
    }
    renderBody();
  }

  function getFilteredCharacters() {
    const q = state.characterSearch.trim().toLowerCase();
    return state.characters.filter((c) => {
      if (state.characterFilter === 'with_wb' && !c.primaryWorld && c.extraWorlds.length === 0) return false;
      if (state.characterFilter === 'with_regex' && c.regexCount === 0) return false;
      if (state.characterFilter === 'with_th' && !c.hasTavernHelper) return false;

      if (!q) return true;
      const hay = [c.name, c.avatar, c.primaryWorld, ...c.extraWorlds].join('\n').toLowerCase();
      return hay.includes(q);
    });
  }

  function renderCharacterDeletePanel() {
    const selectedAvatars = Array.from(state.selectedCharacters);
    const ctx = getHostContext();
    const rawChars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const charLore = Array.isArray(ctx?.worldInfoSettings?.charLore)
      ? ctx.worldInfoSettings.charLore
      : Array.isArray(globalThis.world_info?.charLore)
        ? globalThis.world_info.charLore
        : [];

    const modeOptions = [
      { value: 'card_only', title: '仅删除角色卡', desc: '保留绑定的世界书文件与该角色的全部聊天记录。' },
      { value: 'card_and_worldbook', title: '删除角色卡 + 绑定的世界书', desc: '删除角色卡并连带删除其专属主世界书（自动跳过其他角色共用的世界书），保留聊天记录。' },
      { value: 'card_worldbook_chats', title: '删除角色卡 + 绑定的世界书 + 全部聊天记录', desc: '彻底清理角色卡、专属绑定世界书以及该角色的所有聊天记录文件（不可撤销）。' },
    ];

    const plan = planCharacterBatchDelete(rawChars, selectedAvatars, charLore, {
      mode: state.characterDeleteMode,
      includeExtraWorldbooks: state.characterDeleteIncludeExtra,
    });

    const includeExtraCb = el('input', {
      type: 'checkbox',
      checked: state.characterDeleteIncludeExtra,
      onchange: () => {
        state.characterDeleteIncludeExtra = includeExtraCb.checked;
        renderBody();
      },
    });

    const card = el('div', { className: 'stbm-subpanel stbm-subpanel-danger' }, [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `确认批量删除 ${selectedAvatars.length} 张角色卡（不可撤销）` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '取消',
          onclick: () => {
            state.characterPanel = 'none';
            renderBody();
          },
        }),
      ]),
      el(
        'div',
        { className: 'stbm-radio-group' },
        modeOptions.map((opt) => {
          const radio = el('input', {
            type: 'radio',
            name: 'stbm_char_del_mode',
            value: opt.value,
            checked: state.characterDeleteMode === opt.value,
            onchange: () => {
              state.characterDeleteMode = opt.value;
              renderBody();
            },
          });
          return el('label', { className: `stbm-radio-card ${state.characterDeleteMode === opt.value ? 'is-checked' : ''}` }, [
            radio,
            el('div', { className: 'stbm-radio-text' }, [
              el('div', { className: 'stbm-radio-title', text: opt.title }),
              el('div', { className: 'stbm-hint', text: opt.desc }),
            ]),
          ]);
        }),
      ),
      plan.shouldDeleteWorldbooks
        ? el('label', { className: 'stbm-inline-check' }, [
            includeExtraCb,
            el('span', { text: '同时连带删除角色附加世界书（charLore，默认关闭以防误删通用设定书）' }),
          ])
        : null,
      el('div', { className: 'stbm-entry-kv' }, [
        el('div', { text: `待删角色卡（${plan.targetCharacters.length} 张）：${plan.targetCharacters.map((c) => c.name).join('、')}` }),
        plan.shouldDeleteWorldbooks
          ? el('div', {
              text: plan.worldbooksToDelete.length > 0
                ? `将连带删除的专属世界书（${plan.worldbooksToDelete.length} 本）：${plan.worldbooksToDelete.map((b) => b.name).join('、')}`
                : '将连带删除的世界书：0 本',
            })
          : null,
        plan.sharedWorldbooksSkipped.length > 0
          ? el('div', {
              className: 'stbm-val-warn',
              text: `🛡️ 已自动保护（被其他存活角色共用，不会删除）：${plan.sharedWorldbooksSkipped.map((b) => `${b.name}（共用：${b.usedBy.join('、')}）`).join('；')}`,
            })
          : null,
        plan.deleteChats
          ? el('div', { className: 'stbm-val-err', text: '⚠️ 警告：上述角色卡对应的全部聊天记录文件夹将被永久清空！' })
          : null,
      ]),
      el('div', { className: 'stbm-subpanel-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary',
          disabled: state.busy,
          text: '先导出角色+世界书备份 JSON',
          onclick: async () => {
            try {
              const res = await exportCharacterBackupBundle(selectedAvatars);
              setSimpleBanner('success', `已导出 ${res.characterCount} 张角色卡及 ${res.worldbookCount} 本关联世界书备份 JSON`);
            } catch (error) {
              setSimpleBanner('error', `导出备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-danger',
          disabled: state.busy || selectedAvatars.length === 0,
          text: `确认永久删除 ${selectedAvatars.length} 张角色卡`,
          onclick: async () => {
            state.busy = true;
            state.progressText = `准备删除 ${selectedAvatars.length} 张角色卡...`;
            renderBody();
            try {
              const results = await batchDeleteCharacters(
                selectedAvatars,
                {
                  mode: state.characterDeleteMode,
                  includeExtraWorldbooks: state.characterDeleteIncludeExtra,
                },
                (curr, total, label) => {
                  state.progressText = `正在删除 (${curr}/${total})：${label}`;
                  renderBody();
                },
              );
              pushLog('批量删除角色卡', results);
              state.selectedCharacters.clear();
              state.characterPanel = 'none';
            } finally {
              state.busy = false;
              state.progressText = '';
              await refreshAllData();
            }
          },
        }),
      ]),
    ]);

    return card;
  }

  function renderCharacterRenameBox(charMeta, rec) {
    const input = el('input', {
      type: 'text',
      className: 'stbm-input',
      value: charMeta.name,
      placeholder: '输入新的角色名称...',
    });
    const errNode = el('div', { className: 'stbm-val-err' });
    const submitBtn = el('button', {
      type: 'button',
      className: 'stbm-btn stbm-btn-primary stbm-btn-sm',
      text: '确认重命名',
      onclick: async () => {
        errNode.textContent = '';
        submitBtn.disabled = true;
        submitBtn.textContent = '重命名中...';
        try {
          const res = await renameCharacterCard(charMeta.avatar, input.value);
          state.openCharacters.delete(charMeta.avatar);
          state.selectedCharacters.delete(charMeta.avatar);
          state.activeCharacterAvatar = res.newAvatar;
          pushLog('重命名角色卡', [{ name: charMeta.name, status: 'success', message: res.message }]);
          await refreshAllData();
          await inspectCharacter(res.newAvatar, { forceReload: true });
        } catch (error) {
          errNode.textContent = error instanceof Error ? error.message : String(error);
          submitBtn.disabled = false;
          submitBtn.textContent = '确认重命名';
        }
      },
    });

    return el('div', { className: 'stbm-subpanel' }, [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `重命名角色卡：${charMeta.name}` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '取消',
          onclick: () => {
            rec.subMode = 'none';
            renderBody();
          },
        }),
      ]),
      el('div', { className: 'stbm-hint', text: '调用酒馆原生 /api/characters/rename，服务端会自动同步重命名角色 PNG 文件并迁移聊天记录目录。' }),
      el('div', { className: 'stbm-inline-bar' }, [input, submitBtn]),
      errNode,
    ]);
  }

  function renderCharacterReplaceBox(charMeta, rec) {
    const oldSummary = summarizeCharacterCard(rec.fullData || charMeta, charMeta.extraWorlds);
    const newSummary = rec.parsedNewCard ? summarizeCharacterCard(rec.parsedNewCard) : null;

    async function handleSelectedFile(file) {
      rec.uploadFile = file || null;
      rec.uploadIsPng = false;
      rec.parsedNewCard = null;
      rec.uploadError = null;
      if (!file) {
        renderBody();
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        const head = new Uint8Array(buf.slice(0, 8));
        const hasPngHeader =
          head.length >= 8 &&
          head[0] === 137 &&
          head[1] === 80 &&
          head[2] === 78 &&
          head[3] === 71 &&
          head[4] === 13 &&
          head[5] === 10 &&
          head[6] === 26 &&
          head[7] === 10;

        if (hasPngHeader || /\.png$/i.test(file.name || '')) {
          rec.uploadIsPng = true;
          rec.parsedNewCard = parsePngCharacterCard(buf);
        } else {
          const text = new TextDecoder('utf-8').decode(buf);
          rec.parsedNewCard = normalizeCharacterCardJson(JSON.parse(text));
        }
      } catch (error) {
        rec.uploadError = error instanceof Error ? error.message : String(error);
      }
      renderBody();
    }

    // 注意：SillyTavern 全局 style.css 对 input[type="file"] 设置了 display: none，
    // 因此必须通过显式按钮 / 拖拽区域调用 fileInput.click() 触发文件选择器。
    const fileInput = el('input', {
      type: 'file',
      accept: '.png,.json,image/png,application/json',
      className: 'stbm-file-hidden',
      onchange: async (e) => {
        const file = e.target.files?.[0];
        await handleSelectedFile(file);
      },
    });

    const pickFileBtn = el('button', {
      type: 'button',
      className: 'stbm-btn stbm-btn-primary stbm-btn-sm',
      disabled: state.busy,
      text: rec.uploadFile ? '重新选择角色卡文件' : '📁 选择新版角色卡文件（.png / .json）',
      onclick: (e) => {
        e.stopPropagation();
        fileInput.value = '';
        fileInput.click();
      },
    });

    const clearFileBtn = rec.uploadFile
      ? el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '清除已选',
          onclick: (e) => {
            e.stopPropagation();
            rec.uploadFile = null;
            rec.uploadIsPng = false;
            rec.parsedNewCard = null;
            rec.uploadError = null;
            renderBody();
          },
        })
      : null;

    const dropzone = el(
      'div',
      {
        className: `stbm-dropzone ${rec.parsedNewCard ? 'is-loaded' : ''}`,
        onclick: () => {
          if (!state.busy) {
            fileInput.value = '';
            fileInput.click();
          }
        },
        ondragover: (e) => {
          e.preventDefault();
          dropzone.classList.add('is-dragover');
        },
        ondragleave: () => {
          dropzone.classList.remove('is-dragover');
        },
        ondrop: async (e) => {
          e.preventDefault();
          dropzone.classList.remove('is-dragover');
          const dropped = e.dataTransfer?.files?.[0];
          if (dropped) {
            await handleSelectedFile(dropped);
          }
        },
      },
      [
        fileInput,
        el('div', { className: 'stbm-dropzone-actions' }, [pickFileBtn, clearFileBtn]),
        el('div', {
          className: 'stbm-dropzone-status',
          text: rec.uploadFile
            ? `已载入文件：${rec.uploadFile.name}（${(rec.uploadFile.size / 1024).toFixed(1)} KB）`
            : '点击上方按钮选择本地 .png / .json 角色卡，或直接将文件拖入此区域',
        }),
      ],
    );

    // 备用入口：手机部分 WebView 若文件选择器受限，可直接粘贴角色卡 JSON 文本解析
    const pasteTextarea = el('textarea', {
      className: 'stbm-textarea',
      rows: '4',
      placeholder: '若手机浏览器文件选择器受限，也可直接粘贴新版角色卡 JSON 文本，再点下方「解析 JSON」...',
    });
    const pasteDetails = el('details', { className: 'stbm-details' }, [
      el('summary', { text: '备用方式：直接粘贴新版角色卡 JSON 文本导入' }),
      el('div', { className: 'stbm-details-body' }, [
        pasteTextarea,
        el('div', { className: 'stbm-subpanel-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            text: '解析粘贴的 JSON',
            onclick: () => {
              const raw = pasteTextarea.value.trim();
              rec.uploadFile = null;
              rec.uploadIsPng = false;
              rec.parsedNewCard = null;
              rec.uploadError = null;
              if (!raw) {
                rec.uploadError = '请先粘贴角色卡 JSON 内容。';
                renderBody();
                return;
              }
              try {
                rec.parsedNewCard = normalizeCharacterCardJson(JSON.parse(raw));
              } catch (error) {
                rec.uploadError = `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`;
              }
              renderBody();
            },
          }),
        ]),
      ]),
    ]);

    const isPng = Boolean(rec.uploadIsPng || (rec.uploadFile && /\.png$/i.test(rec.uploadFile.name)));
    const replaceCoreCb = el('input', { type: 'checkbox', checked: true });
    const replaceAvatarCb = el('input', { type: 'checkbox', checked: isPng, disabled: !isPng });
    const replaceWbCb = el('input', { type: 'checkbox', checked: Boolean(newSummary && newSummary.embeddedBookEntries > 0), disabled: !newSummary || newSummary.embeddedBookEntries === 0 });
    const replaceRegexCb = el('input', { type: 'checkbox', checked: true });
    const replaceThCb = el('input', { type: 'checkbox', checked: true });

    const wbModeSelect = el('select', { className: 'stbm-select' }, [
      el('option', {
        value: 'overwrite_existing',
        text: oldSummary.primaryWorld
          ? `直接整体覆盖原绑定世界书「${oldSummary.primaryWorld}」（推荐，无缝衔接）`
          : '原角色未绑定主世界书：以新卡世界书名创建并自动绑定',
        selected: true,
      }),
      el('option', {
        value: 'use_new_name',
        text: `按新卡世界书名保存并重新绑定（默认：${newSummary?.embeddedBookName || newSummary?.name || '新世界书'}）`,
      }),
    ]);
    const customWbNameInput = el('input', {
      type: 'text',
      className: 'stbm-input',
      value: newSummary?.embeddedBookName || newSummary?.name || '',
      placeholder: '自定义新世界书名（仅“按新名保存”时使用）',
    });
    const deleteOldWbCb = el('input', { type: 'checkbox', checked: false });
    const newWbExtraRow = el('div', { className: 'stbm-form-row stbm-hidden' }, [
      el('label', { className: 'stbm-field' }, [el('span', { text: '新世界书名称' }), customWbNameInput]),
      oldSummary.primaryWorld
        ? el('label', { className: 'stbm-inline-check stbm-align-end' }, [deleteOldWbCb, el('span', { text: `同时删除旧世界书「${oldSummary.primaryWorld}」（若未被共用）` })])
        : null,
    ]);

    wbModeSelect.addEventListener('change', () => {
      newWbExtraRow.classList.toggle('stbm-hidden', wbModeSelect.value !== 'use_new_name');
    });

    const errNode = el('div', { className: 'stbm-val-err' });
    const submitBtn = el('button', {
      type: 'button',
      className: 'stbm-btn stbm-btn-primary',
      disabled: state.busy || !rec.parsedNewCard,
      text: '确认执行整体更新 / 替换（保留全部聊天记录）',
      onclick: async () => {
        if (!rec.parsedNewCard) return;
        errNode.textContent = '';
        state.busy = true;
        state.progressText = `正在整体更新角色卡「${charMeta.name}」...`;
        renderBody();
        try {
          const res = await replaceCharacterFull(charMeta.avatar, rec.uploadFile, rec.parsedNewCard, {
            isPngUpload: isPng,
            replaceCore: replaceCoreCb.checked,
            replaceAvatar: isPng && replaceAvatarCb.checked,
            replaceWorldbook: replaceWbCb.checked,
            worldbookMode: wbModeSelect.value,
            customWorldbookName: wbModeSelect.value === 'use_new_name' ? customWbNameInput.value.trim() : '',
            deleteOldWorldbook: deleteOldWbCb.checked,
            replaceRegex: replaceRegexCb.checked,
            replaceTavernHelper: replaceThCb.checked,
          });
          rec.subMode = 'none';
          rec.uploadFile = null;
          rec.parsedNewCard = null;
          pushLog('整体更新/替换角色卡', [{ name: charMeta.name, status: 'success', message: res.message }]);
        } catch (error) {
          errNode.textContent = `整体更新失败：${error instanceof Error ? error.message : String(error)}`;
          pushLog('整体更新/替换角色卡', [{ name: charMeta.name, status: 'error', message: error instanceof Error ? error.message : String(error) }]);
        } finally {
          state.busy = false;
          state.progressText = '';
          await refreshAllData();
          await inspectCharacter(charMeta.avatar, { forceReload: true });
        }
      },
    });

    const children = [
      el('div', { className: 'stbm-subpanel-head' }, [
        el('h4', { text: `整体更新 / 替换角色卡：${charMeta.name}` }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
          text: '收起',
          onclick: () => {
            rec.subMode = 'none';
            renderBody();
          },
        }),
      ]),
      el('div', {
        className: 'stbm-hint',
        text: '解决酒馆原生“替换角色卡不更新世界书”的问题：选择新版 .png 或 .json 角色卡，可一次性整体替换角色本体、头像、绑定世界书、局部正则（regex_scripts）与酒馆助手脚本（tavern_helper），同时完整保留现有聊天记录。',
      }),
      dropzone,
      pasteDetails,
    ];

    if (rec.uploadError) {
      children.push(el('div', { className: 'stbm-val-err', text: `❌ 解析新角色卡失败：${rec.uploadError}` }));
    }

    if (newSummary) {
      children.push(
        el('div', { className: 'stbm-diff-grid' }, [
          el('div', { className: 'stbm-diff-col' }, [
            el('div', { className: 'stbm-diff-title', text: '当前旧卡状态' }),
            el('div', { text: `名称：${oldSummary.name}` }),
            el('div', { text: `绑定主世界书：${oldSummary.primaryWorld || '(未绑定)'}` }),
            el('div', { text: `局部正则：${oldSummary.regexCount} 条` }),
            el('div', { text: `酒馆助手脚本：${oldSummary.hasTavernHelper ? `${oldSummary.tavernHelperScriptCount} 个` : '无'}` }),
            el('div', { text: `备用开场白：${oldSummary.alternateGreetingCount} 条` }),
          ]),
          el('div', { className: 'stbm-diff-col stbm-diff-col-new' }, [
            el('div', { className: 'stbm-diff-title', text: `新版角色卡（${rec.uploadFile?.name || ''}）` }),
            el('div', { text: `名称：${newSummary.name}（${newSummary.spec}）` }),
            el('div', { text: `内嵌世界书：${newSummary.embeddedBookEntries > 0 ? `${newSummary.embeddedBookName || '未命名'}（${newSummary.embeddedBookEntries} 条）` : '不含内嵌世界书'}` }),
            el('div', { text: `局部正则：${newSummary.regexCount} 条` }),
            el('div', { text: `酒馆助手脚本：${newSummary.hasTavernHelper ? `${newSummary.tavernHelperScriptCount} 个${newSummary.hasTavernHelperVariables ? ' + 变量' : ''}` : '无'}` }),
            el('div', { text: `备用开场白：${newSummary.alternateGreetingCount} 条` }),
          ]),
        ]),
        el('div', { className: 'stbm-check-grid' }, [
          el('label', { className: 'stbm-inline-check' }, [replaceCoreCb, el('span', { text: '更新角色本体与开场白' })]),
          el('label', { className: 'stbm-inline-check' }, [replaceAvatarCb, el('span', { text: isPng ? '同时更新 PNG 头像' : '更新头像（仅 PNG 可用）' })]),
          el('label', { className: 'stbm-inline-check' }, [replaceWbCb, el('span', { text: newSummary.embeddedBookEntries > 0 ? `整体替换角色世界书（${newSummary.embeddedBookEntries} 条）` : '新卡无内嵌世界书（保留旧绑定）' })]),
          el('label', { className: 'stbm-inline-check' }, [replaceRegexCb, el('span', { text: `整体替换局部正则（${newSummary.regexCount} 条）` })]),
          el('label', { className: 'stbm-inline-check' }, [replaceThCb, el('span', { text: '整体替换酒馆助手脚本与变量' })]),
        ]),
        newSummary.embeddedBookEntries > 0
          ? el('div', { className: 'stbm-form-row' }, [
              el('label', { className: 'stbm-field stbm-field-full' }, [el('span', { text: '世界书更新策略' }), wbModeSelect]),
            ])
          : null,
        newSummary.embeddedBookEntries > 0 ? newWbExtraRow : null,
      );
    }

    children.push(
      errNode,
      el('div', { className: 'stbm-subpanel-actions' }, [
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-secondary',
          disabled: state.busy,
          text: '更新前先备份旧卡+旧世界书',
          onclick: async () => {
            try {
              const res = await exportCharacterBackupBundle([charMeta.avatar]);
              setSimpleBanner('success', `已备份旧卡及 ${res.worldbookCount} 本主世界书 JSON`);
            } catch (error) {
              setSimpleBanner('error', `备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        submitBtn,
      ]),
    );

    return el('div', { className: 'stbm-subpanel' }, children);
  }

  function renderCharacterInspector() {
    const openAvatars = Array.from(state.openCharacters.keys());
    if (openAvatars.length === 0 || !state.activeCharacterAvatar) {
      return el('div', { className: 'stbm-inspector-empty' }, [
        el('div', { className: 'stbm-inspector-empty-title', text: '点击左侧任意角色卡，管理聊天记录、重命名或整体替换升级' }),
        el('div', {
          className: 'stbm-hint',
          text: '支持同时点开多张角色卡切换；点左侧复选框可执行三档批量删除（仅角色卡 / +世界书 / +聊天记录）或批量导出备份。',
        }),
      ]);
    }

    const avatar = state.activeCharacterAvatar;
    const rec = state.openCharacters.get(avatar);
    const charMeta = state.characters.find((c) => c.avatar === avatar);
    if (!rec || !charMeta) return null;

    const fullSummary = rec.fullData ? summarizeCharacterCard(rec.fullData, charMeta.extraWorlds) : charMeta;
    const card = el('div', { className: 'stbm-inspector' });

    // 多标签栏
    card.appendChild(
      el('div', { className: 'stbm-open-tabs' }, [
        ...openAvatars.map((tabAvatar) => {
          const meta = state.characters.find((c) => c.avatar === tabAvatar);
          const tabTitle = meta?.name || tabAvatar;
          return el(
            'div',
            {
              className: `stbm-open-tab ${tabAvatar === avatar ? 'is-active' : ''}`,
              onclick: () => {
                state.activeCharacterAvatar = tabAvatar;
                renderBody();
              },
            },
            [
              el('span', { className: 'stbm-open-tab-label', text: tabTitle, title: `${tabTitle} (${tabAvatar})` }),
              el('button', {
                type: 'button',
                className: 'stbm-open-tab-close',
                text: '×',
                title: '关闭此标签',
                onclick: (e) => {
                  e.stopPropagation();
                  closeCharacterTab(tabAvatar);
                },
              }),
            ],
          );
        }),
        openAvatars.length > 1
          ? el('button', {
              type: 'button',
              className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
              text: '关闭全部标签',
              onclick: () => {
                state.openCharacters.clear();
                state.activeCharacterAvatar = null;
                renderBody();
              },
            })
          : null,
      ]),
    );

    // 头部概要
    const avatarImg = el('img', {
      className: 'stbm-char-avatar-lg',
      src: charMeta.thumbnailUrl,
      alt: charMeta.name,
    });
    avatarImg.addEventListener('error', () => {
      avatarImg.classList.add('stbm-hidden');
    });

    card.appendChild(
      el('div', { className: 'stbm-inspector-head' }, [
        el('div', { className: 'stbm-char-head-left' }, [
          avatarImg,
          el('div', { className: 'stbm-inspector-title-wrap' }, [
            el('h4', { text: fullSummary.name }),
            el('div', { className: 'stbm-badges' }, [
              el('span', { className: 'stbm-badge stbm-badge-muted', text: charMeta.avatar }),
              fullSummary.primaryWorld
                ? el('span', { className: 'stbm-badge stbm-badge-primary', text: `主世界书：${fullSummary.primaryWorld}` })
                : el('span', { className: 'stbm-badge stbm-badge-muted', text: '无主世界书' }),
              el('span', { className: 'stbm-badge stbm-badge-muted', text: `正则：${fullSummary.regexCount} 条` }),
              el('span', { className: 'stbm-badge stbm-badge-extra', text: `酒馆助手：${fullSummary.hasTavernHelper ? `${fullSummary.tavernHelperScriptCount} 脚本` : '无'}` }),
            ]),
          ]),
        ]),
        el('div', { className: 'stbm-toolbar-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: '重命名角色卡',
            onclick: () => {
              rec.subMode = rec.subMode === 'rename' ? 'none' : 'rename';
              renderBody({ scrollRightToTop: rec.subMode === 'rename' });
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-primary stbm-btn-xs',
            disabled: state.busy || rec.loading,
            text: '整体更新 / 替换角色卡',
            onclick: () => {
              rec.subMode = rec.subMode === 'replace' ? 'none' : 'replace';
              renderBody({ scrollRightToTop: rec.subMode === 'replace' });
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            disabled: rec.loading,
            text: '刷新',
            onclick: () => inspectCharacter(avatar, { forceReload: true }),
          }),
        ]),
      ]),
    );

    if (rec.loading) {
      card.appendChild(el('div', { className: 'stbm-empty', text: '正在加载角色卡完整数据与聊天记录...' }));
      return card;
    }

    if (rec.error) {
      card.appendChild(el('div', { className: 'stbm-val-err', text: `加载角色详情失败：${rec.error}` }));
      return card;
    }

    if (rec.subMode === 'rename') {
      card.appendChild(renderCharacterRenameBox(charMeta, rec));
    } else if (rec.subMode === 'replace') {
      card.appendChild(renderCharacterReplaceBox(charMeta, rec));
    }

    // 聊天记录管理区
    const chatsHost = el('div', { className: 'stbm-entry-list' });
    const allChatNames = rec.chats.map((c) => c.fileName);

    function renderChatRows() {
      const q = rec.chatQuery.trim().toLowerCase();
      const visible = rec.chats.filter((c) => {
        if (!q) return true;
        return c.displayName.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q);
      });

      chatsHost.textContent = '';
      if (visible.length === 0) {
        chatsHost.appendChild(
          el('div', {
            className: 'stbm-empty',
            text: rec.chats.length === 0 ? '该角色卡目前还没有聊天记录。' : '没有匹配的聊天记录。',
          }),
        );
        return;
      }

      const frag = document.createDocumentFragment();
      for (const chat of visible) {
        const checked = rec.selectedChats.has(chat.fileName);
        const isRenaming = rec.renamingChatFile === chat.fileName;
        const isDeleting = rec.deletingChatFile === chat.fileName;

        const cb = el('input', { type: 'checkbox', checked });
        cb.addEventListener('click', (e) => {
          e.stopPropagation();
          if (rec.selectedChats.has(chat.fileName)) rec.selectedChats.delete(chat.fileName);
          else rec.selectedChats.add(chat.fileName);
          renderBody();
        });

        const rowCard = el('div', { className: `stbm-entry-card ${checked ? 'is-expanded' : ''}` }, [
          el('div', { className: 'stbm-entry-head' }, [
            el('div', { className: 'stbm-chat-row-left' }, [
              cb,
              el('div', { className: 'stbm-entry-meta-main' }, [
                el('div', { className: 'stbm-entry-title-row' }, [
                  el('span', { className: 'stbm-entry-title', text: chat.displayName }),
                  el('span', { className: 'stbm-badge stbm-badge-muted', text: `${chat.chatItems} 条消息` }),
                  chat.fileSize ? el('span', { className: 'stbm-badge stbm-badge-muted', text: chat.fileSize }) : null,
                ]),
                el('div', { className: 'stbm-entry-sub' }, [
                  chat.lastMes ? el('span', { text: `最后活跃：${chat.lastMes}` }) : null,
                  chat.preview ? el('span', { text: `摘要：${chat.preview}` }) : null,
                ]),
              ]),
            ]),
            el('div', { className: 'stbm-entry-actions' }, [
              el('button', {
                type: 'button',
                className: 'stbm-btn stbm-btn-secondary stbm-btn-xs',
                text: isRenaming ? '取消' : '重命名',
                onclick: (e) => {
                  e.stopPropagation();
                  rec.deletingChatFile = null;
                  rec.renamingChatFile = isRenaming ? null : chat.fileName;
                  renderChatRows();
                },
              }),
              el('button', {
                type: 'button',
                className: 'stbm-btn stbm-btn-danger stbm-btn-xs',
                text: isDeleting ? '取消' : '删除',
                onclick: (e) => {
                  e.stopPropagation();
                  rec.renamingChatFile = null;
                  rec.deletingChatFile = isDeleting ? null : chat.fileName;
                  renderChatRows();
                },
              }),
            ]),
          ]),
        ]);

        if (isRenaming) {
          const renameInput = el('input', { type: 'text', className: 'stbm-input', value: chat.displayName });
          const errBox = el('div', { className: 'stbm-val-err' });
          const okBtn = el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-primary stbm-btn-xs',
            text: '保存新名称',
            onclick: async () => {
              errBox.textContent = '';
              okBtn.disabled = true;
              try {
                const res = await renameCharacterChat(avatar, chat.fileName, renameInput.value, allChatNames);
                rec.renamingChatFile = null;
                pushLog('重命名聊天记录', [{ name: `${charMeta.name} / ${chat.displayName}`, status: 'success', message: res.message }]);
                await inspectCharacter(avatar, { forceReload: true });
              } catch (error) {
                errBox.textContent = error instanceof Error ? error.message : String(error);
                okBtn.disabled = false;
              }
            },
          });
          rowCard.appendChild(
            el('div', { className: 'stbm-entry-editor' }, [
              el('div', { className: 'stbm-inline-bar' }, [renameInput, okBtn]),
              errBox,
            ]),
          );
        } else if (isDeleting) {
          rowCard.appendChild(
            el('div', { className: 'stbm-entry-editor' }, [
              el('div', { className: 'stbm-inline-bar' }, [
                el('span', { className: 'stbm-val-err', text: `确认永久删除聊天记录「${chat.displayName}」？` }),
                el('button', {
                  type: 'button',
                  className: 'stbm-btn stbm-btn-danger stbm-btn-xs',
                  text: '确认删除',
                  onclick: async () => {
                    const results = await batchDeleteCharacterChats(avatar, [chat.fileName]);
                    rec.deletingChatFile = null;
                    pushLog('删除单条聊天记录', results);
                    await inspectCharacter(avatar, { forceReload: true });
                  },
                }),
              ]),
            ]),
          );
        }

        frag.appendChild(rowCard);
      }
      chatsHost.appendChild(frag);
    }

    const selectedChatCount = rec.selectedChats.size;
    card.appendChild(
      el('div', { className: 'stbm-section-divider', text: `聊天记录管理（共 ${rec.chats.length} 条，支持单独/批量删除与重命名）` }),
    );
    card.appendChild(
      el('div', { className: 'stbm-toolbar' }, [
        el('input', {
          type: 'search',
          className: 'stbm-input stbm-search',
          placeholder: '搜索聊天记录名称或最后消息摘要...',
          value: rec.chatQuery,
          oninput: (e) => {
            rec.chatQuery = e.target.value;
            renderChatRows();
          },
        }),
        el('div', { className: 'stbm-toolbar-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '全选聊天',
            onclick: () => {
              rec.chats.forEach((c) => rec.selectedChats.add(c.fileName));
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '清空勾选',
            onclick: () => {
              rec.selectedChats.clear();
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-danger stbm-btn-xs',
            disabled: selectedChatCount === 0 || state.busy,
            text: `批量删除聊天 (${selectedChatCount})`,
            onclick: async () => {
              const files = Array.from(rec.selectedChats);
              state.busy = true;
              state.progressText = `正在删除 ${files.length} 条聊天记录...`;
              renderBody();
              try {
                const results = await batchDeleteCharacterChats(avatar, files, (curr, total, f) => {
                  state.progressText = `正在删除聊天记录 (${curr}/${total})：${f}`;
                  renderBody();
                });
                rec.selectedChats.clear();
                pushLog(`批量删除聊天记录（${charMeta.name}）`, results);
              } finally {
                state.busy = false;
                state.progressText = '';
                await inspectCharacter(avatar, { forceReload: true });
              }
            },
          }),
        ]),
      ]),
    );

    renderChatRows();
    card.appendChild(chatsHost);
    return card;
  }

  function renderCharactersTab() {
    const container = el('div', {
      className: `stbm-tab-content ${state.mobilePane === 'detail' ? 'stbm-mobile-in-detail' : ''}`,
    });
    const filters = [
      { id: 'all', label: `全部 (${state.characters.length})` },
      { id: 'with_wb', label: `已绑世界书 (${state.characters.filter((c) => c.primaryWorld || c.extraWorlds.length > 0).length})` },
      { id: 'with_regex', label: `含局部正则 (${state.characters.filter((c) => c.regexCount > 0).length})` },
      { id: 'with_th', label: `含酒馆助手 (${state.characters.filter((c) => c.hasTavernHelper).length})` },
    ];

    const selectedCount = state.selectedCharacters.size;
    const topRow = el('div', { className: 'stbm-top-strip' }, [
      el(
        'div',
        { className: 'stbm-filter-bar' },
        filters.map((f) =>
          el('button', {
            type: 'button',
            className: `stbm-chip ${state.characterFilter === f.id ? 'is-active' : ''}`,
            text: f.label,
            onclick: () => {
              state.characterFilter = f.id;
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
          text: `导出角色+世界书备份 (${selectedCount})`,
          onclick: async () => {
            try {
              const res = await exportCharacterBackupBundle(Array.from(state.selectedCharacters));
              setSimpleBanner('success', `已导出 ${res.characterCount} 张角色卡及 ${res.worldbookCount} 本关联世界书备份 JSON`);
            } catch (error) {
              setSimpleBanner('error', `导出备份失败：${error instanceof Error ? error.message : String(error)}`);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'stbm-btn stbm-btn-danger stbm-btn-sm',
          disabled: selectedCount === 0 || state.busy,
          text: `批量删除角色卡 (${selectedCount})`,
          onclick: () => {
            state.characterPanel = state.characterPanel === 'delete' ? 'none' : 'delete';
            if (state.characterPanel === 'delete') state.mobilePane = 'detail';
            renderBody({ scrollRightToTop: state.characterPanel === 'delete' });
          },
        }),
      ]),
    ]);

    const listEl = el('div', { className: 'stbm-list' });

    function renderCharacterListItems() {
      const filtered = getFilteredCharacters();
      listEl.textContent = '';
      if (filtered.length === 0) {
        listEl.appendChild(el('div', { className: 'stbm-empty', text: '没有匹配的角色卡。请检查筛选条件或点击右上角“刷新列表”。' }));
        return;
      }

      const frag = document.createDocumentFragment();
      for (const c of filtered) {
        const checked = state.selectedCharacters.has(c.avatar);
        const isOpen = state.openCharacters.has(c.avatar);
        const isActive = state.activeCharacterAvatar === c.avatar;

        const cb = el('input', { type: 'checkbox', checked, title: '勾选用于批量删除或备份' });
        cb.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.selectedCharacters.has(c.avatar)) state.selectedCharacters.delete(c.avatar);
          else state.selectedCharacters.add(c.avatar);
          renderBody();
        });

        const img = el('img', { className: 'stbm-char-avatar-sm', src: c.thumbnailUrl, alt: c.name, loading: 'lazy' });
        img.addEventListener('error', () => img.classList.add('stbm-hidden'));

        const badges = el('div', { className: 'stbm-badges' });
        if (isActive) badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-active', text: '当前查看' }));
        else if (isOpen) badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-extra', text: '已打开标签' }));
        if (c.primaryWorld) badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-primary', text: `主书 · ${c.primaryWorld}` }));
        if (c.regexCount > 0) badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-muted', text: `正则 ${c.regexCount}` }));
        if (c.hasTavernHelper) badges.appendChild(el('span', { className: 'stbm-badge stbm-badge-extra', text: '酒馆助手' }));

        const row = el(
          'div',
          {
            className: `stbm-list-item ${checked ? 'is-selected' : ''} ${isActive ? 'is-inspecting' : ''}`,
            onclick: () => inspectCharacter(c.avatar),
          },
          [
            cb,
            img,
            el('div', { className: 'stbm-item-main' }, [
              el('div', { className: 'stbm-item-title', text: c.name }),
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
          placeholder: '搜索角色名或绑定世界书（点名称管理，点框多选）...',
          value: state.characterSearch,
          oninput: (e) => {
            state.characterSearch = e.target.value;
            renderCharacterListItems();
          },
        }),
        el('div', { className: 'stbm-mini-actions' }, [
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '全选当前',
            onclick: () => {
              getFilteredCharacters().forEach((c) => state.selectedCharacters.add(c.avatar));
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '反选',
            onclick: () => {
              getFilteredCharacters().forEach((c) => {
                if (state.selectedCharacters.has(c.avatar)) state.selectedCharacters.delete(c.avatar);
                else state.selectedCharacters.add(c.avatar);
              });
              renderBody();
            },
          }),
          el('button', {
            type: 'button',
            className: 'stbm-btn stbm-btn-ghost stbm-btn-xs',
            text: '清空勾选',
            onclick: () => {
              state.selectedCharacters.clear();
              state.characterPanel = 'none';
              renderBody();
            },
          }),
        ]),
      ]),
      listEl,
    ]);

    const rightChildren = [];
    if (state.characterPanel === 'delete' && selectedCount > 0) {
      rightChildren.push(renderCharacterDeletePanel());
    }
    rightChildren.push(renderCharacterInspector());
    const rightPane = el('div', { className: 'stbm-pane-right' }, rightChildren);
    const mobileBar = el('div', { className: 'stbm-mobile-viewbar' }, [
      el('button', {
        type: 'button',
        className: `stbm-mobile-viewbtn ${state.mobilePane === 'list' ? 'is-active' : ''}`,
        text: `← 角色列表 (${state.characters.length})`,
        onclick: () => {
          state.mobilePane = 'list';
          renderBody();
        },
      }),
      el('button', {
        type: 'button',
        className: `stbm-mobile-viewbtn ${state.mobilePane === 'detail' ? 'is-active' : ''}`,
        text: `详情 / 操作${state.openCharacters.size ? ` (${state.openCharacters.size})` : ''}`,
        onclick: () => {
          state.mobilePane = 'detail';
          renderBody();
        },
      }),
    ]);

    renderCharacterListItems();
    container.appendChild(topRow);
    container.appendChild(mobileBar);
    container.appendChild(
      el('div', { className: `stbm-split stbm-mobile-pane-${state.mobilePane}` }, [leftPane, rightPane]),
    );
    return container;
  }

  return {
    inspectCharacter,
    renderCharactersTab,
  };
}
