/**
 * SillyTavern 原生浏览器 UI 扩展入口：世界书与预设批量管理
 * - 兼容 ST v1.12–v1.18+（幂等初始化 + 导出生命周期钩子）
 * - 挂载三处便捷入口：扩展设置面板、扩展快捷菜单（#extensionsMenu）、/batch-manager 命令
 */

import { getHostContext, runHostDiagnostics } from './src/host-adapter.js';
import { createBatchManagerModal } from './src/ui.js';

const SETTINGS_MOUNT_ID = 'stbm_extension_settings_root';
const MENU_ITEM_ID = 'stbm_extensions_menu_item';

let initialized = false;
let modalController = null;
let appReadyListener = null;

function mountSettingsPanel() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(SETTINGS_MOUNT_ID)) return;

  const hostContainer =
    document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings');
  if (!hostContainer) return;

  const wrapper = document.createElement('div');
  wrapper.id = SETTINGS_MOUNT_ID;
  wrapper.className = 'stbm-settings-drawer inline-drawer';

  const header = document.createElement('div');
  header.className = 'inline-drawer-toggle inline-drawer-header';
  const title = document.createElement('b');
  title.textContent = '批量管理：世界书与预设';
  const icon = document.createElement('div');
  icon.className = 'inline-drawer-icon fa-solid fa-circle-chevron-down down';
  header.appendChild(title);
  header.appendChild(icon);

  const content = document.createElement('div');
  content.className = 'inline-drawer-content stbm-settings-body';

  const desc = document.createElement('p');
  desc.className = 'stbm-settings-desc';
  desc.textContent = '批量管理角色卡（三档删除、聊天记录删改、整体更新替换含世界书/正则/酒馆助手脚本）、世界书与对话补全预设，支持全对象重命名与就地编辑。';

  const btnRow = document.createElement('div');
  btnRow.className = 'stbm-settings-actions';

  const openCharBtn = document.createElement('button');
  openCharBtn.type = 'button';
  openCharBtn.className = 'menu_button stbm-btn stbm-btn-primary';
  openCharBtn.textContent = '角色卡批量管理';
  openCharBtn.addEventListener('click', () => modalController?.open('characters'));

  const openWbBtn = document.createElement('button');
  openWbBtn.type = 'button';
  openWbBtn.className = 'menu_button stbm-btn stbm-btn-secondary';
  openWbBtn.textContent = '世界书管理';
  openWbBtn.addEventListener('click', () => modalController?.open('worldbooks'));

  const openPresetBtn = document.createElement('button');
  openPresetBtn.type = 'button';
  openPresetBtn.className = 'menu_button stbm-btn stbm-btn-secondary';
  openPresetBtn.textContent = '预设管理';
  openPresetBtn.addEventListener('click', () => modalController?.open('presets'));

  const diagBtn = document.createElement('button');
  diagBtn.type = 'button';
  diagBtn.className = 'menu_button stbm-btn stbm-btn-ghost';
  diagBtn.textContent = '环境自检';
  diagBtn.addEventListener('click', () => modalController?.open('diagnostics'));

  btnRow.appendChild(openCharBtn);
  btnRow.appendChild(openWbBtn);
  btnRow.appendChild(openPresetBtn);
  btnRow.appendChild(diagBtn);

  const diag = runHostDiagnostics();
  const statusLine = document.createElement('div');
  statusLine.className = 'stbm-settings-status';
  const warnCount = diag.items.filter((i) => i.status === 'warn').length;
  const errCount = diag.items.filter((i) => i.status === 'error').length;
  statusLine.textContent = errCount > 0
    ? `宿主自检：发现 ${errCount} 项异常，请点「环境自检」查看详情。`
    : warnCount > 0
      ? `宿主自检：核心就绪（${warnCount} 项使用兼容降级路径）。`
      : '宿主自检：全部原生能力已就绪。';

  content.appendChild(desc);
  content.appendChild(btnRow);
  content.appendChild(statusLine);

  wrapper.appendChild(header);
  wrapper.appendChild(content);
  hostContainer.appendChild(wrapper);
}

function mountExtensionsMenuShortcut() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(MENU_ITEM_ID)) return;

  const menu = document.querySelector('#extensionsMenu');
  if (!menu) return;

  const item = document.createElement('div');
  item.id = MENU_ITEM_ID;
  item.className = 'list-group-item flex-container flexGap5 interactable stbm-menu-entry';
  item.setAttribute('tabindex', '0');

  const icon = document.createElement('i');
  icon.className = 'fa-solid fa-layer-group';
  const label = document.createElement('span');
  label.textContent = '批量管理：世界书与预设';

  item.appendChild(icon);
  item.appendChild(label);
  item.addEventListener('click', () => modalController?.open('worldbooks'));
  item.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      modalController?.open('worldbooks');
    }
  });

  menu.appendChild(item);
}

function registerSlashCommandSafe() {
  const ctx = getHostContext();
  if (!ctx?.SlashCommandParser || !ctx?.SlashCommand) return;
  if (ctx.SlashCommandParser.commands?.['batch-manager']) return;

  try {
    ctx.SlashCommandParser.addCommandObject(
      ctx.SlashCommand.fromProps({
        name: 'batch-manager',
        aliases: ['bm'],
        callback: async (_namedArgs, unnamedArgs) => {
          const arg = String(unnamedArgs ?? '').trim().toLowerCase();
          const tab = arg === 'characters' || arg === 'char' || arg === 'chars'
            ? 'characters'
            : arg === 'presets' || arg === 'preset'
              ? 'presets'
              : arg === 'diag' || arg === 'diagnostics'
                ? 'diagnostics'
                : 'worldbooks';
          await modalController?.open(tab);
          return '';
        },
        helpString: '打开批量管理面板。可选参数：characters | worldbooks | presets | diag',
      }),
    );
  } catch (error) {
    console.warn('[st-batch-manager] 注册 /batch-manager 命令失败，已自动忽略：', error);
  }
}

export function initOnce() {
  if (!modalController) {
    modalController = createBatchManagerModal();
  }
  mountSettingsPanel();
  mountExtensionsMenuShortcut();
  registerSlashCommandSafe();
  initialized = true;
}

export function cleanup() {
  const ctx = getHostContext();
  if (appReadyListener && ctx?.eventSource && ctx?.event_types?.APP_READY) {
    try {
      ctx.eventSource.removeListener(ctx.event_types.APP_READY, appReadyListener);
    } catch {
      // 忽略清理异常
    }
    appReadyListener = null;
  }

  modalController?.destroy();
  modalController = null;

  if (typeof document !== 'undefined') {
    document.getElementById(SETTINGS_MOUNT_ID)?.remove();
    document.getElementById(MENU_ITEM_ID)?.remove();
  }

  initialized = false;
}

// 导出 SillyTavern v1.17+ / v1.18+ 兼容生命周期钩子
export function onActivate() {
  initOnce();
}

export function onDisable() {
  cleanup();
}

export function onClean() {
  cleanup();
}

// 兼容 ST v1.12–v1.16 无 manifest hooks 自动加载路径
if (typeof globalThis.jQuery === 'function') {
  globalThis.jQuery(() => initOnce());
} else if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initOnce(), { once: true });
  } else {
    initOnce();
  }
}

const bootCtx = getHostContext();
if (bootCtx?.eventSource && bootCtx?.event_types?.APP_READY) {
  appReadyListener = () => initOnce();
  bootCtx.eventSource.once(bootCtx.event_types.APP_READY, appReadyListener);
}
