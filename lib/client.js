/**
 * dsh-prompt-bar 浏览器半。手写 __ModuleLoader__ 模块，**不经过任何构建工具**——
 * 少一套工具链，就少一处会随 DSH 升级而坏的地方（沿用 dsh-batrunner-logs 的做法）。
 *
 * 形态：DSH 原生会话头里的一个图标按钮 + 原生下拉卡。
 *  - 入口注册进 `conversation.session.header.utilities`（和「会话面板」同一个槽位），
 *    order 比它小，所以排在它左侧；样式直接复用官方 primitives 的 Button / Tooltip，
 *    颜色、圆角、悬停底、tooltip 气泡全部走当前主题的 --dsw-* 变量，浅色/深色自动跟随。
 *  - 点按钮在按钮下方展开一张下拉卡（挂到 body，fixed 定位，右缘对齐按钮右缘）：
 *    原生菜单材质（--dsw-menu-surface-fill + --dsw-menu-backdrop-filter + --dsw-elevation-prominent）。
 *  - 卡里只列**用户**发起的每一条提问（不含模型回答）：序号、正文、时间与字数，行尾一个复制按钮。
 *  - 点某一行 → 关闭卡片并跳到当前会话里那条提问所在的位置（必要时自动往前加载历史），
 *    落点闪一下描边；正在加载 / 这条已被压缩抹掉时，在按钮下方弹一个原生 tooltip 样式的小气泡。
 *  - 点按钮、点卡片外任意处、按 Esc 收起；切会话自动收起并作废进行中的跳转。
 *
 * 挂法（兼容性优先，三件事分开看）：
 *  1) **生命周期与权限**走官方槽位：注册进 conversation.session.header.utilities。
 *     槽位条目由官方包在 display:contents 的锚点里，不占额外盒子；没提问时直接返回 null。
 *  2) **位置**：按钮是会话头 utilities 里一个 28×28 的原生图标按钮；下拉卡 portal 到 body。
 *  3) **取数据**两份对照着用：
 *     - 权威那份走官方远程接口 ctx.remote.session.page：从这篇会话日志的**尾巴**往前一页页翻（throughSeq 当游标），
 *       翻到 hasMore=false 才算完，所以能翻到真正的第一条。挑法跟官方聊天视图一致：user/message 且
 *       data.source.kind === 'user'（注入的上下文、唤醒模型的 context 是别的 source，不算），再排掉被后来的
 *       surfaceOp.replace 顶掉的那些旧版本。界面点「加载更早」只会放大聊天窗口，动不了这份结果，
 *       所以第一条提问不会变。读史在浏览器这边做，不需要宿主配合——之前那版走宿主 RPC，
 *       结果 ctx.sessionQuery 在我们这个挂载层级拿不到（它是给 agent 层的插件用的），列表就只能退回窗口那份。
 *     - 窗口那份走官方读接口：ctx.sessions.binding(id) 拿 Session 快照（blank / pendingSubmissions），
 *       再从 ctx.get('uiConversation').binding(binding).target('chat') 读快照里的节点，
 *       只取 kind==='user' | 'steering'。这份是**分页窗口**里的，会话一长就只剩近期一段，
 *       只用来在翻页读史还没成功时顶着，以及让刚发出去的那条立刻出现。
 *     两份按 seq 归并；pendingSubmissions（按了发送还没落库的本地回声）负责"回车瞬间列表里就出现"。
 *     订阅 chat target 会顺带 activate 该 target，而 blank 会话一旦被 activate 会让 phase 从 blank 变
 *     active、新会话的 Hero 界面消失——所以**只有非 blank 才订阅**，blank 期间只挂 Session 快照订阅。
 *  4) **只在「对话」标签生效**：判据是聊天流容器 [data-chat-flow] 在不在这一篇正文里（它由聊天视图自己渲染，
 *     切到「轨迹」就被整块换掉）。不在时按钮和卡片都不渲染。
 *
 * 降级路径（升级后仍可用）：槽位不存在 → 整个插件静默跳过；
 * primitives 取不到 → 按钮退回自带样式的原生 <button>（同一组 --dsw-* token），图标退回内联 SVG；
 * uiConversation / writeClipboard 取不到 → 分别退回 Session 快照 / 原生剪贴板。
 */
window.__ModuleLoader__.load({
  id: 'dsh-prompt-bar',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var React = require('react');
    var ReactDOM = require('react-dom');

    function try_require(id) {
      try { return require(id); } catch (e) { return void 0; }
    }

    // 界面原子从 primitives 的浏览器入口取（和官方会话头、dsh-better-sidebar 同一个入口）。
    // 旧版只试了包名不带 /client 的入口，那个拿不到 Button/Tooltip/图标。
    var primitives = try_require('@deepseek-ai/dsh-client-ui-primitives/client')
      || try_require('@deepseek-ai/dsh-client-ui-primitives');
    var Button = primitives && primitives.Button;
    var Tooltip = primitives && primitives.Tooltip;

    var createElement = React.createElement;
    var SLOT = 'conversation.session.header.utilities';
    var SLOT_ORDER = -20;          // 原生「会话面板」是 -10：排在它左侧
    var NS = 'dsh-prompt-bar';
    var STYLE_ID = 'dsh-prompt-bar';
    var CHAT_VIEW = 'chat';
    var COPIED_FEEDBACK_MS = 1400;
    var JUMP_FAILED_MS = 2600;
    var PANEL_WIDTH = 380;         // 下拉卡宽度上限（小窗口会按视口收窄）
    var PANEL_GAP = 6;             // 卡片与按钮的间距
    var PANEL_MARGIN = 12;         // 卡片离视口边缘的最小距离
    var PREVIEW_WIDTH = 360;       // 悬停预览卡宽度上限
    var PREVIEW_GAP = 8;           // 预览卡与下拉卡的间距
    var PREVIEW_MARGIN = 12;       // 预览卡离视口边缘的最小距离
    var PREVIEW_MAX_HEIGHT = 420;  // 预览卡最大高度，再长就在卡片里滚动
    var PREVIEW_MIN_WIDTH = 220;   // 下拉卡左边剩不到这么宽时，预览改挂在行的下方
    var PREVIEW_SHOW_DELAY_MS = 220;
    var PREVIEW_HIDE_DELAY_MS = 140;
    var PAGE_MESSAGES = 500;      // 每页最多取多少条消息：跟官方加载器取同一个数（它也是 500）
    var PAGE_TIMEOUT_MS = 20000;  // 单页读史超时
    var MAX_PAGES = 50;           // 最多翻这么多页（约 10000 条消息），再长的会话也不至于无限翻下去
    var LOADER_MAX_ROUNDS = 40;   // 兜底走官方「加载更早」时最多点几下（每下约 500 条消息）
    var REFRESH_DEBOUNCE_MS = 350;
    var MAX_PROMPTS = 400;      // 列表最多列多少条提问，超出在卡片脚上给一句提示
    var JUMP_POLL_MS = 90;      // 跳转落点的轮询间隔
    var JUMP_MAX_TRIES = 60;    // 最多轮询多久（约 5.4 秒）；还够不着就当这条的正文已被压缩工程抹掉

    // ---------------------------------------------------------------- 文案

    // 键写成 'panel.title' 这种带点的**整串扁平键**：字典查找是 `dict[key]`，不做点号逐层下钻
    // （见 dsh-client-locale 的 lookup），嵌套对象反而取不到。{n}/{time} 这类花括号占位由
    // translate 用第二个参数代入，是官方支持的写法。
    var DICT = {
      zh: {
        'bar.label': '全部提问',
        'bar.open': '查看全部提问',
        'bar.close': '收起全部提问',
        'panel.title': '全部提问',
        'panel.count': '共 {n} 条',
        'panel.copy': '复制这条提问',
        'panel.copied': '已复制',
        'panel.meta': '{time} · {chars} 字',
        'panel.sending': '发送中',
        'panel.more': '会话太长，只列出前 {n} 条',
        'panel.jump': '跳到这条提问所在的位置',
        'panel.expand': '展开全文',
        'panel.collapse': '收起',
        'panel.esc': '收起',
        'panel.incomplete': '完整列表没读到，现在只显示已加载的部分：{why}',
        'jump.working': '正在加载更早的消息…',
        'jump.failed': '这条太早，原文已被压缩掉了，跳不到它',
        'why.no-api': '这个版本的界面没有 ctx.remote.session.page 可用',
        'why.query-unavailable': '宿主的会话查询服务取不到',
        'why.read-failed': '翻页读这篇会话的历史失败',
        'why.bad-contract': '两边接口不一致',
        'why.timeout': '读历史超时',
        'why.no-response': '宿主没回话'
      },
      en: {
        'bar.label': 'All prompts',
        'bar.open': 'Show all prompts',
        'bar.close': 'Hide all prompts',
        'panel.title': 'All prompts',
        'panel.count': '{n} in total',
        'panel.copy': 'Copy this prompt',
        'panel.copied': 'Copied',
        'panel.meta': '{time} · {chars} characters',
        'panel.sending': 'sending',
        'panel.more': 'Session is long — showing the first {n} only',
        'panel.jump': 'Jump to this prompt in the conversation',
        'panel.expand': 'Show full prompt',
        'panel.collapse': 'Collapse prompt',
        'panel.esc': 'to close',
        'panel.incomplete': 'The full list could not be read, so this is only the part the conversation page has loaded: {why}',
        'jump.working': 'Loading older messages…',
        'jump.failed': 'This prompt is too old — its text was compacted away, there is nothing to jump to',
        'why.no-api': 'this build has no ctx.remote.session.page to call',
        'why.query-unavailable': 'the host session-query service is unavailable',
        'why.read-failed': 'paging through this session history failed',
        'why.bad-contract': 'the two halves disagree on the response shape',
        'why.timeout': 'reading the history timed out',
        'why.no-response': 'the host sent no answer'
      }
    };

    // ---------------------------------------------------------------- 样式
    // 全部颜色/圆角/阴影/字体都取 DSH 主题在运行时挂出来的 --dsw-* 变量（浅色、深色各有一套），
    // 不写死任何色值：插件和「会话面板」「展开底部面板」按钮用的是同一批 token、同一个 primitives Button。
    var STYLE = [
      // 触发按钮：对齐官方 SessionPanelToggle 的写法——Button size="sm"（28px 高、--dsw-radius-sm 圆角、
      // ghost 悬停底），图标外那一圈 6px 内边距把 16px 图标撑成 28×28 的方形热区。
      '.fpb-trigger{position:relative;flex:none;gap:0;padding:0;color:var(--dsw-alias-label-secondary);-webkit-app-region:no-drag}',
      '.fpb-trigger > span:first-child{box-sizing:content-box;padding-inline:6px}',
      '.fpb-trigger[aria-expanded="true"]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '@media (hover:hover){.fpb-trigger[aria-expanded="true"]:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-active)}}',
      // primitives 取不到时的降级按钮：同样的尺寸、同样的 token。
      '.fpb-trigger.fpb-fallback{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.fpb-trigger.fpb-fallback > .fpb-glyph{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center}',
      '@media (hover:hover){.fpb-trigger.fpb-fallback:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}.fpb-trigger.fpb-fallback[aria-expanded="true"]:hover{background:var(--dsw-alias-interactive-bg-active)}}',
      '.fpb-trigger.fpb-fallback:active{background:var(--dsw-alias-interactive-bg-active)}',
      // 下拉卡：原生菜单材质。padding 4px 与 Menu.module.css 的 .list 一致，行圆角用 --dsw-radius-md。
      '.fpb-panel{position:fixed;z-index:1100;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;padding:4px;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1)));-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;outline:none}',
      '.fpb-phead{flex:none;display:flex;align-items:center;gap:8px;min-height:20px;padding:8px 8px 6px}',
      '.fpb-ptitle{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}',
      '.fpb-count{flex:none;padding:1px 6px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}',
      '.fpb-notice{flex:none;margin:0 4px 4px;padding:6px 8px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.fpb-list{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;padding:0}',
      // 一行提问：原生菜单行（13px/20px、--dsw-radius-md、hover 用交互底色），只是允许正文占两行。
      // flex:none：行不参与压缩，条数多时由 .fpb-list 自己滚动。
      '.fpb-item{flex:none;display:flex;align-items:flex-start;gap:8px;box-sizing:border-box;width:100%;min-height:34px;padding:6px 8px;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer;outline:none}',
      '@media (hover:hover){.fpb-item:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.fpb-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
      '.fpb-no{flex:none;min-width:16px;padding-top:1px;text-align:right;font-size:12px;line-height:20px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
      '.fpb-item:hover .fpb-no,.fpb-item:focus-visible .fpb-no{color:var(--dsw-alias-label-secondary)}',
      '.fpb-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.fpb-q{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}',
      // 展开态：取消两行截断，正文完整显示、由列表自己滚动。
      '.fpb-q.fpb-expanded{display:block;-webkit-line-clamp:unset;overflow:visible}',
      '.fpb-meta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
      '.fpb-actions{flex:none;display:flex;align-items:center;gap:2px;margin-top:-2px}',
      // 行尾动作区：展开/收起（只在正文真被截断时出现，常显）与复制（悬停/聚焦时出现）。
      '.fpb-more{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .12s,color .12s;outline:none}',
      '.fpb-more svg{transition:transform .15s}',
      '.fpb-more[aria-expanded="true"] svg{transform:rotate(180deg)}',
      '@media (hover:hover){.fpb-more:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
      '.fpb-more:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.fpb-copy{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;opacity:0;transition:opacity .12s,background .12s,color .12s;outline:none}',
      '.fpb-item:hover .fpb-copy,.fpb-item:focus-within .fpb-copy,.fpb-copy:focus-visible,.fpb-copy.fpb-ok{opacity:1}',
      '@media (hover:hover){.fpb-copy:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}',
      '.fpb-copy:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.fpb-copy.fpb-ok{color:var(--dsw-alias-state-success-primary)}',
      '@media (hover:none){.fpb-copy{opacity:1}}',
      '.fpb-foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:3px;padding:6px 8px 4px;border-top:0.5px solid var(--dsw-alias-border-l2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.fpb-kbd{padding:0 4px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:4px;color:var(--dsw-alias-label-caption);font:inherit}',
      // 跳转反馈气泡：和原生 Tooltip 同一组 token（--dsw-alias-tooltip-bg / -label），挂在按钮正下方。
      '.fpb-toast{position:fixed;z-index:1100;box-sizing:border-box;max-width:min(280px,calc(100vw - 24px));padding:3px 7px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-tooltip-bg);color:var(--dsw-alias-tooltip-label);font-size:13px;line-height:20px;pointer-events:none}',
      // 悬停预览卡：贴着下拉卡左侧浮出，和下拉卡同一套菜单材质；内容过长时卡片内部滚动。
      '.fpb-preview{position:fixed;z-index:1101;box-sizing:border-box;overflow-y:auto;overscroll-behavior:contain;padding:10px 12px;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1)));-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}',
      '@media (prefers-reduced-motion:reduce){.fpb-copy,.fpb-more{transition:none}.fpb-more svg{transition:none}}',
      // 跳转落点的高亮框：盖在目标行外面的独立元素（挂在 body 上），官方 React 重渲染碰不到它；
      // 淡入淡出由 flashRow 逐帧写 opacity（框要贴着行走，位置每帧重算），这里只管样子。
      '.fpb-hl{position:fixed;z-index:2147483000;pointer-events:none;box-sizing:border-box;border:2px solid var(--dsw-alias-state-business-primary,#4d6bfe);border-radius:var(--dsw-radius-md);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 8%,transparent);opacity:0}'
    ].join('\n');

    function ensureStyle() {
      if (typeof document === 'undefined') return;
      var tag = document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]');
      if (!tag) {
        tag = document.createElement('style');
        tag.setAttribute('data-plugin', NS);
        tag.setAttribute('data-plugin-css', STYLE_ID);
        tag.textContent = STYLE;
        document.head.appendChild(tag);
        return;
      }
      // 插件被热重载时 <head> 里那截样式是上一版留下的、不会跟着模块走：内容不同就地换掉，
      // 免得改了样式还得整页刷新才看得见。
      if (tag.textContent !== STYLE) tag.textContent = STYLE;
    }

    // ---------------------------------------------------------------- 图标

    function svg(size, paths) {
      var kids = [];
      for (var i = 0; i < paths.length; i++) kids.push(createElement(paths[i][0], Object.assign({ key: i }, paths[i][1])));
      return createElement.apply(null, ['svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block' }
      }].concat(kids));
    }

    // 降级用（primitives 图标取不到时）的内联 SVG。
    var PATHS = {
      quote: [['path', { d: 'M4 6h16M4 12h16M4 18h10' }]],
      copy: [['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2.5 }], ['path', { d: 'M15.5 5.5H6a2 2 0 0 0-2 2v9' }]],
      check: [['polyline', { points: '20 6 9 17 4 12' }]],
      chevron: [['polyline', { points: '6 9 12 15 18 9' }]]
    };

    /**
     * 优先用 DSH 主题自带的图标（跟着主题换皮、线宽一致），取不到再退回内联 SVG。
     * quote = 带引号的文本行（「全部提问」入口）；copy / check = 行尾复制与已复制反馈。
     */
    function iconOf(kind, size) {
      var Cmp = null;
      if (primitives) {
        if (kind === 'quote') Cmp = primitives.IconQuoteOutlineRegular;
        else if (kind === 'copy') Cmp = primitives.IconCopyOutlineRegular;
        else if (kind === 'check') Cmp = primitives.IconCheckOutlineRegular;
        else if (kind === 'chevron') Cmp = primitives.IconChevronDownOutlineRegular;
      }
      if (typeof Cmp === 'function') return createElement(Cmp, { size: size });
      return svg(size, PATHS[kind] || PATHS.quote);
    }

    // ---------------------------------------------------------------- 触发按钮

    /**
     * 会话头里的图标按钮：官方 Button（ghost / sm）+ 官方 Tooltip（底部、500ms 延迟），
     * 写法和原生 SessionPanelToggle 一致。Tooltip 会自己合并我们传进去的 ref，
     * 所以 buttonRef 既能拿来量位置，也不影响 tooltip 定位。
     */
    function PromptTrigger(props) {
      var buttonProps = {
        className: 'fpb-trigger' + (Button ? '' : ' fpb-fallback'),
        'aria-label': props.ariaLabel,
        'aria-haspopup': 'dialog',
        'aria-expanded': props.open ? 'true' : 'false',
        'data-prompt-bar-toggle': '',
        ref: props.buttonRef,
        onClick: props.onClick
      };
      if (!Tooltip) buttonProps.title = props.label;
      var icon = iconOf('quote', 16);
      var button = Button
        ? createElement(Button, Object.assign({ variant: 'ghost', size: 'sm', icon: icon }, buttonProps))
        : createElement('button', Object.assign({ type: 'button' }, buttonProps), createElement('span', { className: 'fpb-glyph' }, icon));
      if (!Tooltip) return button;
      return createElement(Tooltip, { label: props.label, side: 'bottom', delayMs: 500 }, button);
    }

    // ---------------------------------------------------------------- 下拉卡

    /**
     * 一行提问：整行可点（跳位置）；行尾两个动作按钮各自响应、不触发跳转——
     * 复制（悬停时出现），以及正文超过两行被截断时的展开/收起（常显）。
     * 展开只影响这一行：就地取消两行截断，把整条提问原文显示出来，卡片不关、不跳转。
     */
    function PromptRow(props) {
      var item = props.item;
      var t = props.t;
      var jump = props.onJump;
      var expandedState = React.useState(false);
      var expanded = expandedState[0];
      var setExpanded = expandedState[1];
      // 正文在「两行截断」状态下是否真的溢出：溢出才给展开按钮，短提问本来就看得到全文。
      var overflowState = React.useState(false);
      var overflows = overflowState[0];
      var setOverflows = overflowState[1];
      var textRef = React.useRef(null);

      React.useLayoutEffect(function () {
        var el = textRef.current;
        if (!el || expanded) return;
        var over = el.scrollHeight > el.clientHeight + 1;
        setOverflows(function (prev) { return prev === over ? prev : over; });
      }, [item.text, expanded]);

      var toggleExpanded = function (event) {
        // 展开按钮在整行可点的容器里：别让这次点击冒泡去触发跳转。
        if (event && event.stopPropagation) event.stopPropagation();
        if (props.onHoverEnd) props.onHoverEnd();
        setExpanded(function (prev) { return !prev; });
      };

      var actions = [];
      if (overflows || expanded) {
        actions.push(createElement('button', {
          key: 'more',
          type: 'button',
          className: 'fpb-more',
          title: expanded ? t('panel.collapse') : t('panel.expand'),
          'aria-label': expanded ? t('panel.collapse') : t('panel.expand'),
          'aria-expanded': expanded ? 'true' : 'false',
          'data-prompt-expand': '',
          onClick: toggleExpanded
        }, iconOf('chevron', 14)));
      }
      actions.push(createElement('button', {
        key: 'copy',
        type: 'button',
        className: 'fpb-copy' + (props.copied ? ' fpb-ok' : ''),
        title: props.copied ? t('panel.copied') : t('panel.copy'),
        'aria-label': props.copied ? t('panel.copied') : t('panel.copy'),
        onClick: function (event) {
          // 行整行可点（跳位置），复制按钮的点击不能顺带触发跳转。
          if (event && event.stopPropagation) event.stopPropagation();
          props.onCopy(item);
        }
      }, iconOf(props.copied ? 'check' : 'copy', 14)));

      return createElement('div', {
        className: 'fpb-item' + (expanded ? ' fpb-open' : ''),
        role: 'button',
        tabIndex: 0,
        'data-prompt-seq': typeof item.seq === 'number' ? String(item.seq) : void 0,
        onClick: jump,
        // 悬停被截断的正文时，由面板在旁边浮出完整内容的预览卡；已经展开的行不再重复预览。
        onMouseEnter: function (event) {
          if (overflows && !expanded && props.onHover) props.onHover(item, event.currentTarget);
        },
        onMouseLeave: function () {
          if (props.onHoverEnd) props.onHoverEnd();
        },
        onKeyDown: function (event) {
          // 行内按钮（展开、复制）自己处理键盘事件，别让 Enter/空格冒泡上来触发跳转。
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); jump(); }
        }
      },
        createElement('span', { className: 'fpb-no' }, String(props.index + 1)),
        createElement('span', { className: 'fpb-body' },
          createElement('span', {
            className: 'fpb-q' + (expanded ? ' fpb-expanded' : ''),
            ref: textRef
          }, item.text),
          createElement('span', { className: 'fpb-meta' }, item.time
            ? t('panel.meta', { time: fmtTime(item.time), chars: String(item.text.length) })
            : t('panel.sending'))
        ),
        createElement('span', { className: 'fpb-actions' }, actions)
      );
    }

    function PromptPanel(props) {
      var t = props.t;
      // 悬停预览：鼠标在一条被截断的提问上停留片刻，就在下拉卡旁边浮出一张预览卡显示全文；
      // 移进预览卡（可继续滚动看很长的问题）时保持显示，离开后延迟收起。
      var previewState = React.useState(null);
      var preview = previewState[0];
      var setPreview = previewState[1];
      var showTimer = React.useRef(null);
      var hideTimer = React.useRef(null);

      function clearShowTimer() {
        if (showTimer.current) { window.clearTimeout(showTimer.current); showTimer.current = null; }
      }
      function clearHideTimer() {
        if (hideTimer.current) { window.clearTimeout(hideTimer.current); hideTimer.current = null; }
      }
      function scheduleShow(item, rowEl) {
        clearHideTimer();
        clearShowTimer();
        showTimer.current = window.setTimeout(function () {
          showTimer.current = null;
          setPreview({ item: item, rowEl: rowEl });
        }, PREVIEW_SHOW_DELAY_MS);
      }
      function scheduleHide() {
        clearShowTimer();
        clearHideTimer();
        hideTimer.current = window.setTimeout(function () {
          hideTimer.current = null;
          setPreview(null);
        }, PREVIEW_HIDE_DELAY_MS);
      }
      function keepPreview() { clearHideTimer(); }

      React.useEffect(function () {
        return function () { clearShowTimer(); clearHideTimer(); };
      }, []);
      React.useEffect(function () {
        if (!preview) return void 0;
        function close() { setPreview(null); }
        window.addEventListener('resize', close);
        return function () { window.removeEventListener('resize', close); };
      }, [preview]);

      var rows = [];
      for (var i = 0; i < props.items.length; i++) {
        rows.push(createElement(PromptRow, {
          key: props.items[i].id,
          item: props.items[i],
          index: i,
          t: t,
          copied: props.copiedId === props.items[i].id,
          onCopy: props.onCopy,
          onJump: props.onJump(props.items[i]),
          onHover: scheduleShow,
          onHoverEnd: scheduleHide
        }));
      }
      var panel = createElement('div', {
        className: 'fpb-panel',
        role: 'dialog',
        'aria-label': t('panel.title'),
        'data-prompt-bar-panel': '',
        tabIndex: -1,
        ref: props.panelRef,
        style: { left: props.pos.left + 'px', top: props.pos.top + 'px', width: props.pos.width + 'px', maxHeight: props.pos.maxHeight + 'px' }
      },
        createElement('div', { className: 'fpb-phead' },
          createElement('span', { className: 'fpb-ptitle' }, t('panel.title')),
          createElement('span', { className: 'fpb-count' }, t('panel.count', { n: String(props.items.length) }))
        ),
        // 完整列表一直没读到（没这个接口 / 翻页读史失败）：说明现在只显示页面已加载的那一段。
        props.degraded ? createElement('div', { className: 'fpb-notice' }, t('panel.incomplete', { why: t('why.' + props.degraded) })) : null,
        // 条数多时这里纵向滚动：列表自己 overflow-y:auto，行不参与压缩（.fpb-item flex:none）。
        createElement('div', {
          className: 'fpb-list',
          role: 'group',
          'data-prompt-list': '',
          onScroll: function () { if (preview) setPreview(null); }
        }, rows),
        createElement('div', { className: 'fpb-foot' },
          createElement('span', null, createElement('kbd', { className: 'fpb-kbd' }, 'Esc'), ' ' + t('panel.esc')),
          props.truncated ? createElement('span', null, t('panel.more', { n: String(MAX_PROMPTS) })) : null
        )
      );

      var previewEl = null;
      if (preview && preview.rowEl && typeof preview.rowEl.getBoundingClientRect === 'function') {
        var alive = false;
        for (var k = 0; k < props.items.length; k++) {
          if (props.items[k].id === preview.item.id) { alive = true; break; }
        }
        if (alive) {
          var rowRect = preview.rowEl.getBoundingClientRect();
          var vw = window.innerWidth || document.documentElement.clientWidth;
          var vh = window.innerHeight || document.documentElement.clientHeight;
          var panelEl = props.panelRef && props.panelRef.current;
          var panelRect = panelEl ? panelEl.getBoundingClientRect() : null;
          var maxH = Math.max(120, Math.min(PREVIEW_MAX_HEIGHT, vh - PREVIEW_MARGIN * 2));
          var style = null;
          var spaceLeft = panelRect ? panelRect.left - PREVIEW_MARGIN - PREVIEW_GAP : 0;
          if (panelRect && spaceLeft >= PREVIEW_MIN_WIDTH) {
            // 首选：贴着下拉卡左侧浮出，顶边对齐当前行（不超出视口上下边）。
            var pw = Math.min(PREVIEW_WIDTH, spaceLeft);
            var pl = panelRect.left - PREVIEW_GAP - pw;
            var pt = Math.max(PREVIEW_MARGIN, Math.min(rowRect.top, vh - maxH - PREVIEW_MARGIN));
            style = { left: Math.round(pl) + 'px', top: Math.round(pt) + 'px', width: Math.round(pw) + 'px', maxHeight: maxH + 'px' };
          } else {
            // 窄窗口：下拉卡左边没地方了，改挂在当前行下方（下方不够就翻到上方）。
            var fw = Math.min(PREVIEW_WIDTH, vw - PREVIEW_MARGIN * 2);
            var fl = Math.max(PREVIEW_MARGIN, Math.min(rowRect.left, vw - fw - PREVIEW_MARGIN));
            var fh = Math.min(maxH, 240);
            var ft = rowRect.bottom + 6;
            if (ft + fh > vh - PREVIEW_MARGIN) ft = Math.max(PREVIEW_MARGIN, rowRect.top - 6 - fh);
            style = { left: Math.round(fl) + 'px', top: Math.round(ft) + 'px', width: Math.round(fw) + 'px', maxHeight: fh + 'px' };
          }
          previewEl = ReactDOM.createPortal(createElement('div', {
            className: 'fpb-preview',
            role: 'tooltip',
            'data-prompt-preview': '',
            style: style,
            onMouseEnter: keepPreview,
            onMouseLeave: scheduleHide
          }, preview.item.text), document.body);
        }
      }
      return createElement(React.Fragment, null, panel, previewEl);
    }

    // ---------------------------------------------------------------- 界面本体

    /**
     * 会话头按钮 + 下拉卡 + 跳转反馈气泡。
     * 名字沿用旧版的 FirstPromptBar（导出给自检用），现在渲染的不再是常驻条。
     */
    function FirstPromptBar(props) {
      var state = React.useState(false);
      var open = state[0];
      var setOpen = state[1];
      var copied = React.useState(null);
      var copiedId = copied[0];
      var setCopiedId = copied[1];
      var panelPosState = React.useState(null);
      var panelPos = panelPosState[0];
      var setPanelPos = panelPosState[1];
      var toastPosState = React.useState(null);
      var toastPos = toastPosState[0];
      var setToastPos = toastPosState[1];
      var jumpFlagState = React.useState(null);
      var jumpFlag = jumpFlagState[0];
      var setJumpFlag = jumpFlagState[1];
      var buttonRef = React.useRef(null);
      var panelRef = React.useRef(null);
      var jumpFlagTimer = React.useRef(null);
      var jumpCancel = React.useRef(null);
      var t = props.t;
      var items = props.items;

      /** 量按钮的位置，算出下拉卡的位置：在按钮正下方，右缘对齐按钮右缘，不超出视口。 */
      function measurePanel() {
        var el = buttonRef.current;
        if (!el || typeof el.getBoundingClientRect !== 'function') return null;
        var rect = el.getBoundingClientRect();
        var vw = window.innerWidth || document.documentElement.clientWidth;
        var vh = window.innerHeight || document.documentElement.clientHeight;
        var width = Math.min(PANEL_WIDTH, vw - PANEL_MARGIN * 2);
        var left = Math.max(PANEL_MARGIN, Math.min(rect.right - width, vw - width - PANEL_MARGIN));
        var top = Math.round(rect.bottom + PANEL_GAP);
        var maxHeight = Math.max(160, Math.round(vh - top - PANEL_MARGIN));
        return { left: Math.round(left), top: top, width: Math.round(width), maxHeight: maxHeight };
      }

      /** 跳转反馈气泡贴在按钮正下方（右缘对齐按钮右缘）。 */
      function measureToast() {
        var el = buttonRef.current;
        if (!el || typeof el.getBoundingClientRect !== 'function') return null;
        var rect = el.getBoundingClientRect();
        var vw = window.innerWidth || document.documentElement.clientWidth;
        return { top: Math.round(rect.bottom + PANEL_GAP), right: Math.max(8, Math.round(vw - rect.right)) };
      }

      // 切会话：收起卡片，旧跳转和反馈一律作废（跳转轮询是盯着旧会话的 DOM 的）。
      React.useEffect(function () { setOpen(false); setCopiedId(null); }, [props.sessionId]);
      React.useEffect(function () {
        return function () {
          if (jumpCancel.current) { jumpCancel.current(); jumpCancel.current = null; }
          if (jumpFlagTimer.current) window.clearTimeout(jumpFlagTimer.current);
          jumpFlagTimer.current = null;
          setJumpFlag(null);
        };
      }, [props.sessionId]);

      // 卡片开着时：跟着窗口尺寸/滚动重新对齐；打开时把焦点移到卡片上（键盘可直接 Tab 进各行）。
      React.useLayoutEffect(function () {
        if (!open) return void 0;
        function update() {
          var pos = measurePanel();
          if (!pos) return;
          setPanelPos(function (prev) {
            if (prev && prev.left === pos.left && prev.top === pos.top && prev.width === pos.width && prev.maxHeight === pos.maxHeight) return prev;
            return pos;
          });
        }
        update();
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        if (panelRef.current) {
          try { panelRef.current.focus({ preventScroll: true }); } catch (error) {}
        }
        return function () {
          window.removeEventListener('resize', update);
          window.removeEventListener('scroll', update, true);
        };
      }, [open]);

      // 点卡片外任意处 / 按 Esc 收起。捕获阶段：官方组件自己 stopPropagation 也照样收得到。
      React.useEffect(function () {
        if (!open) return void 0;
        function onPointerDown(event) {
          var target = event.target;
          var panel = panelRef.current;
          var button = buttonRef.current;
          if (panel && target && panel.contains(target)) return;
          if (button && target && button.contains(target)) return;
          setOpen(false);
        }
        function onKeyDown(event) {
          if (event.key !== 'Escape') return;
          setOpen(false);
          if (buttonRef.current && typeof buttonRef.current.focus === 'function') {
            try { buttonRef.current.focus({ preventScroll: true }); } catch (error) {}
          }
        }
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return function () {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown, true);
        };
      }, [open]);

      var makeCopier = React.useCallback(function (item) {
        return function () {
          copyText(item.text).then(function () {
            setCopiedId(item.id);
          }, function () { setCopiedId('failed'); });
        };
      }, []);

      React.useEffect(function () {
        if (copiedId === null) return void 0;
        var timer = window.setTimeout(function () { setCopiedId(null); }, COPIED_FEEDBACK_MS);
        return function () { window.clearTimeout(timer); };
      }, [copiedId]);

      function clearJumpFlag() {
        if (jumpFlagTimer.current) { window.clearTimeout(jumpFlagTimer.current); jumpFlagTimer.current = null; }
        setJumpFlag(null);
      }

      /** 跳不到（没 seq / 已被压缩抹掉）：按钮下方弹失败气泡，2.6 秒后自己消失。 */
      function flagFailed() {
        if (jumpFlagTimer.current) { window.clearTimeout(jumpFlagTimer.current); jumpFlagTimer.current = null; }
        setToastPos(measureToast());
        setJumpFlag('failed');
        jumpFlagTimer.current = window.setTimeout(function () { jumpFlagTimer.current = null; setJumpFlag(null); }, JUMP_FAILED_MS);
      }

      var makeJumper = React.useCallback(function (item) {
        return function () {
          setOpen(false);   // 要"直接跳转"：先收起卡片，腾出整个聊天区看落点
          if (jumpCancel.current) jumpCancel.current();
          var id = item && item.id ? String(item.id) : '';
          if (id.charAt(0) === 'p') { scrollToLatest(props.sessionId); return; }   // 发送中的回声：它就在聊天流最底下
          if (!item || typeof item.seq !== 'number' || item.seq < 1 || typeof props.jump !== 'function') {
            // 插件装上前就在的老记录只记了文本、没记 seq：没有可信的位置可跳，明说，不瞎滚。
            flagFailed();
            return;
          }
          jumpCancel.current = props.jump(props.sessionId, item.seq, {
            busy: function (on) {
              if (!on) return;
              if (jumpFlagTimer.current) { window.clearTimeout(jumpFlagTimer.current); jumpFlagTimer.current = null; }
              setToastPos(measureToast());
              setJumpFlag('working');
            },
            landed: function (row) {
              jumpCancel.current = null;
              clearJumpFlag();
              scrollToRow(row);
              flashRow(row);
              // 官方阅读状态机在我们滚完之后的渲染里还会自行调一两次位置：350ms 后看它挪歪了就再对齐一次（高亮框每帧跟行，不用管）。
              window.setTimeout(function () {
                try { if (row.isConnected) scrollToRow(row); } catch (error) {}
              }, 350);
            },
            done: function () {
              jumpCancel.current = null;
              flagFailed();
            }
          });
        };
      }, [props.sessionId]);

      if (!items.length) return null;

      var toastText = jumpFlag ? t(jumpFlag === 'working' ? 'jump.working' : 'jump.failed') : '';

      return createElement(React.Fragment, null,
        createElement(PromptTrigger, {
          label: open ? t('bar.close') : t('bar.open'),
          ariaLabel: t('bar.label'),
          open: open,
          buttonRef: buttonRef,
          onClick: function () {
            if (open) { setOpen(false); return; }
            var pos = measurePanel();
            if (pos) { setPanelPos(pos); setOpen(true); }
          }
        }),
        open && panelPos ? ReactDOM.createPortal(createElement(PromptPanel, {
          t: t,
          items: items,
          truncated: props.truncated,
          degraded: props.degraded,
          copiedId: copiedId,
          onCopy: makeCopier,
          onJump: makeJumper,
          panelRef: panelRef,
          pos: panelPos
        }), document.body) : null,
        toastText && toastPos ? ReactDOM.createPortal(createElement('div', {
          className: 'fpb-toast',
          role: 'status',
          style: { top: toastPos.top + 'px', right: toastPos.right + 'px' }
        }, toastText), document.body) : null
      );
    }

    // ---------------------------------------------------------------- 小工具

    function textOfContent(content) {
      if (!content || typeof content.length !== 'number') return '';
      var out = '';
      for (var i = 0; i < content.length; i++) {
        var block = content[i];
        if (block && block.type === 'text' && typeof block.text === 'string') out += block.text;
      }
      return out;
    }

    function pad2(n) { return n < 10 ? '0' + n : '' + n; }

    function fmtTime(value) {
      if (typeof value !== 'number' || !isFinite(value)) return '';
      var date = new Date(value < 1e11 ? value * 1000 : value);
      if (isNaN(date.getTime())) return '';
      var hm = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
      var now = new Date();
      if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return hm;
      if (date.getFullYear() === now.getFullYear()) return (date.getMonth() + 1) + '-' + date.getDate() + ' ' + hm;
      return date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + date.getDate() + ' ' + hm;
    }

    /** 把原文写进剪贴板：优先官方 primitives.writeClipboard，退回浏览器 API，再退回 execCommand。 */
    function copyText(text) {
      if (primitives && typeof primitives.writeClipboard === 'function') {
        try { return Promise.resolve(primitives.writeClipboard(text)); } catch (e) { /* 继续退回 */ }
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        try { return navigator.clipboard.writeText(text); } catch (e) { /* 继续退回 */ }
      }
      return new Promise(function (resolve, reject) {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-1000px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          var ok = document.execCommand ? document.execCommand('copy') : false;
          document.body.removeChild(ta);
          ok ? resolve() : reject(new Error('execCommand copy failed'));
        } catch (error) { reject(error); }
      });
    }

    /**
     * 把某行滚到滚动区顶部（上方留 24px，跟官方跳轮次的落点对齐一个感觉）。
     * 自己找最近的纵向滚动祖先算 scrollTop：scrollIntoView 各家行为不一致，
     * 而且聊天区开了 overflow-anchor:none，直接算数值最可控。
     */
    function scrollToRow(row) {
      if (!row || !row.isConnected) return false;
      var scroller = null;
      var probe = row.parentElement;
      while (probe) {
        if (probe.scrollHeight > probe.clientHeight + 1) {
          var overflow;
          try { overflow = window.getComputedStyle(probe).overflowY; } catch (error) { overflow = ''; }
          if (overflow === 'auto' || overflow === 'scroll') { scroller = probe; break; }
        }
        probe = probe.parentElement;
      }
      if (!scroller) {   // 找不到可滚祖先就直接用浏览器自己的滚法兜底
        try { row.scrollIntoView({ block: 'start' }); return true; } catch (error) { return false; }
      }
      var top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += top - 24;
      return true;
    }

    /**
     * 在目标行外面盖一个独立的描边框闪一下：元素挂在 body 上，官方 React 重渲染碰不到它。
     * 框每一帧重新贴着行放——跳转后官方阅读状态机还会再挪一两次滚动，
     * 固定位置的框会跟落点脱开，看着像凭空多出来一个框（实测踩过）。
     * 高度封顶 1/3 屏：落点行要是连着一整段被折叠的过程，框出认得出的一段就够，别糊满屏幕。
     */
    function flashRow(row) {
      if (typeof document === 'undefined' || !row || !row.isConnected) return;
      try {
        var layer = document.createElement('div');
        layer.className = 'fpb-hl';
        layer.setAttribute('aria-hidden', 'true');
        document.body.appendChild(layer);
        var start = Date.now();
        var DUR = 1400;
        var gone = false;
        function remove() {
          if (gone) return;
          gone = true;
          if (layer.parentNode) layer.parentNode.removeChild(layer);
        }
        function place() {
          if (gone) return;
          if (!row.isConnected) { remove(); return; }
          var age = Date.now() - start;
          if (age >= DUR) { remove(); return; }
          var r = row.getBoundingClientRect();
          var left = Math.max(2, r.left - 6);
          var top = Math.max(2, r.top - 6);
          layer.style.left = left + 'px';
          layer.style.top = top + 'px';
          layer.style.width = Math.max(40, Math.min(r.width + 12, window.innerWidth - left - 4)) + 'px';
          layer.style.height = Math.max(24, Math.min(r.height + 12, Math.floor(window.innerHeight * 0.34), window.innerHeight - top - 4)) + 'px';
          var op = age < DUR * 0.1 ? age / (DUR * 0.1) : (age > DUR * 0.6 ? Math.max(0, 1 - (age - DUR * 0.6) / (DUR * 0.4)) : 1);
          layer.style.opacity = String(op);
          window.requestAnimationFrame(place);
        }
        window.requestAnimationFrame(place);
      } catch (error) {}
    }

    /** 刚按发送、还没落库的那条就在聊天流最底下：滚到最后一行 = 滚到它。 */
    function scrollToLatest(sessionId) {
      var body = findConversationBody(sessionId);
      if (!body) return;
      var rows;
      try { rows = body.querySelectorAll('[data-chat-node-key]'); } catch (error) { return; }
      if (rows.length) scrollToRow(rows[rows.length - 1]);
    }

    /** 会话正文容器：它是 flex column，往里插的第一行会把消息区整体往下挤。 */
    function findConversationBody(sessionId) {
      if (typeof document === 'undefined') return null;
      var nodes = document.querySelectorAll('[data-conversation-content]');
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute('data-conversation-session') === sessionId) return nodes[i];
      }
      return null;
    }

    /**
     * 「对话」标签正在显示吗？判据是聊天流容器 `[data-chat-flow]` 在不在这一篇正文里：
     * 这个属性由聊天视图自己渲染（dsh-client-ui-conversation 的 chat 视图根节点），
     * 切到「轨迹」等别的视图时那一整块会被换掉，属性就没了。
     * 正文本身找不到时返回 true —— 宁可照常显示，也不要因为判不准把按钮莫名藏掉。
     */
    function isChatViewMounted(body) {
      if (!body) return true;
      try { return !!body.querySelector('[data-chat-flow]'); } catch (error) { return true; }
    }

    // ---------------------------------------------------------------- 数据读取

    /**
     * 提问列表有三个来源，可靠程度从高到低：
     *  1) 走 ctx.remote.session.page 从**完整事件日志**翻页读出来的那份——权威，不受界面分页影响（还没点「加载更早」也认得真正的第一条）；
     *  2) 浏览器这边 chat 视图快照里的那份——窗口化的（会话太长时只有近期一段），读史接口不可用或还没回话时用它顶着；
     *  3) pendingSubmissions——已经按下发送、还没落库的本地回声，负责"回车那一瞬间列表里就出现"。
     * 1 和 2 按 seq 归并：刚发出去的那条立刻出现（来自 2），更早的历史随后由 1 补齐。
     */
    var promptCache = new Map();     // sessionId -> { items, seqSet, truncated }
    var promptTimers = new Map();    // sessionId -> 防抖计时器
    var promptBusy = new Set();      // 正在路上的请求，避免重复敲宿主
    var promptCooldown = new Map();  // sessionId -> 失败后的冷却截止时刻（读史接口不可用时别反复撞）
    var jumpTimers = new Map();      // sessionId -> 正在进行中的跳转（新跳转顶掉旧的轮询）
    var promptFail = new Map();      // sessionId -> 上次失败的原因键（面板据此显示「列表不完整」提示）

    function needsFetch(cached, durable) {
      if (!cached || !cached.seqSet) return true;
      if (durable.length > cached.items.length) return true;
      var first = durable[0];
      var last = durable[durable.length - 1];
      if (first && !cached.seqSet.has(first.seq)) return true;
      if (last && !cached.seqSet.has(last.seq)) return true;
      return false;
    }

    /** 两份都是 seq 升序；归并成一份并按 seq 去重，同一 seq 用窗口那份（更贴近当前界面）。 */
    function mergePrompts(authoritative, windowed) {
      if (!authoritative || !authoritative.length) return windowed || [];
      if (!windowed || !windowed.length) return authoritative;
      var out = [];
      var seen = new Set();
      var i = 0;
      var j = 0;
      while (i < authoritative.length || j < windowed.length) {
        var a = i < authoritative.length ? authoritative[i] : null;
        var b = j < windowed.length ? windowed[j] : null;
        var take;
        if (a && b && a.seq === b.seq) { take = b; i++; j++; }
        else if (a && (!b || a.seq < b.seq)) { take = a; i++; }
        else { take = b; j++; }
        if (take && !seen.has(take.seq)) { seen.add(take.seq); out.push(take); }
      }
      return out;
    }

    /**
     * 生成一组读数据的闭包。ctx 只在 apply 里可用，所以闭包在 apply 里建好再传给组件，
     * 组件里不碰 ctx（升级时只有这一处需要核对 API）。
     */
    function createReader(ctx) {
      function sessionBinding(sessionId) {
        try { return ctx.sessions.binding(sessionId); } catch (error) { return void 0; }
      }
      function chatSource(binding) {
        try {
          var uiConversation = ctx.get('uiConversation');
          if (!uiConversation || typeof uiConversation.binding !== 'function') return void 0;
          var bound = uiConversation.binding(binding);
          if (!bound || typeof bound.target !== 'function') return void 0;
          return bound.target(CHAT_VIEW);
        } catch (error) { return void 0; }
      }
      /**
       * 界面窗口里我发起的提问，按会话里的先后顺序。
       * 只认 kind==='user' | 'steering'：注入上下文、唤醒模型的 context、compact 检查点都不是人写的
       * （官方聊天视图自己也是这么判的：user/message 事件并且 data.source.kind === 'user' 才算人发的）。
       * durable = 已落库的，pending = 按了发送还没落库的本地回声。
       */
      function read(sessionId) {
        var binding = sessionBinding(sessionId);
        if (!binding || !binding.session || typeof binding.session.getSnapshot !== 'function') {
          return { binding: void 0, blank: true, durable: [], pending: [] };
        }
        var snapshot;
        try { snapshot = binding.session.getSnapshot(); } catch (error) { return { binding: binding, blank: true, durable: [], pending: [] }; }
        if (!snapshot) return { binding: binding, blank: true, durable: [], pending: [] };
        var durable = [];
        var chatComplete = false;   // 聊天窗口见底了（官方 store 的 hasMore === false）：这时窗口里的第一条就是真第一条
        if (!snapshot.blank) {
          var chat;
          try { chat = chatSource(binding).getSnapshot(); } catch (error) { chat = void 0; }
          if (chat && chat.order && chat.nodes) {
            chatComplete = chat.hasMore === false;
            for (var i = 0; i < chat.order.length; i++) {
              var node = chat.nodes.get(chat.order[i]);
              if (!node || (node.kind !== 'user' && node.kind !== 'steering')) continue;
              var data = node.data || {};
              var text = textOfContent(data.content);
              if (!text) continue;
              durable.push({ id: 'e:' + String(data.seq), seq: typeof data.seq === 'number' ? data.seq : -1, text: text, time: data.time });
            }
          }
        }
        var pending = [];
        var submissions = snapshot.pendingSubmissions;
        if (submissions && typeof submissions.length === 'number') {
          for (var p = 0; p < submissions.length; p++) {
            var submission = submissions[p];
            if (!submission || submission.placement !== 'transcript') continue;
            if (typeof submission.text !== 'string' || submission.text === '') continue;
            pending.push({ id: 'p:' + String(submission.requestId), seq: Number.MAX_SAFE_INTEGER, text: submission.text, time: void 0 });
          }
        }
        return { binding: binding, blank: !!snapshot.blank, durable: durable, pending: pending, complete: chatComplete && snapshot.openState === 'open' && snapshot.loadingOlder !== true };
      }
      /** 订阅会话生命周期（无副作用）；返回取消订阅。 */
      function watchSession(binding, onChange) {
        try {
          if (!binding || !binding.session || typeof binding.session.subscribe !== 'function') return function () {};
          var dispose = binding.session.subscribe(onChange);
          return typeof dispose === 'function' ? dispose : function () {};
        } catch (error) { return function () {}; }
      }
      /** 订阅 chat target；注意订阅会把该 target 激活（所以 blank 时不要订阅）。 */
      function watchChat(binding, onChange) {
        try {
          var source = chatSource(binding);
          if (!source || typeof source.subscribe !== 'function') return function () {};
          var dispose = source.subscribe(onChange);
          return typeof dispose === 'function' ? dispose : function () {};
        } catch (error) { return function () {}; }
      }
      /** 记下来的第一条：读一次就缓存，不每次都翻 localStorage。 */
      function record(sessionId) {
        if (recordMemo.has(sessionId)) return recordMemo.get(sessionId);
        var found = readRecord(sessionId);
        recordMemo.set(sessionId, found);
        return found;
      }
      /**
       * 窗口见底（hasMore=false）又看见了一条提问，就当场把第一条记下来。
       * 之后这条会话不管怎么折叠都不影响它 —— 判据已经保证"这就是第一条"。
       */
      function noteFirstPrompt(sessionId, latest) {
        if (record(sessionId)) return;
        if (!latest || !latest.complete) return;
        var first = null;
        if (latest.durable && latest.durable.length) first = latest.durable[0];
        else if (latest.pending && latest.pending.length) first = latest.pending[0];
        if (!first || typeof first.text !== 'string' || !first.text) return;
        if (writeRecord(sessionId, first.text, first.seq, true)) {
          recordMemo.set(sessionId, { text: first.text, seq: typeof first.seq === 'number' ? first.seq : null, at: Date.now() });
        }
      }
      /** 翻页读到了完整列表（没被截断）：用它的第一条覆盖记账，以后连翻页都能省掉，rewind 改过也能跟着更新。 */
      function rememberFromAuthoritative(sessionId, items, truncated) {
        if (truncated === true) return;   // 没翻到底，这一份的第一条不一定是真第一条
        if (!items || !items.length) return;
        var first = items[0];
        if (!first || typeof first.text !== 'string' || !first.text) return;
        var current = record(sessionId);
        if (current && current.seq === first.seq && current.text === first.text) return;
        if (writeRecord(sessionId, first.text, first.seq, true)) {
          recordMemo.set(sessionId, { text: first.text, seq: first.seq, at: Date.now() });
        }
      }
      var recordMemo = new Map();
      /** 已经拿到的权威列表（可能还没有）。 */
      function prompts(sessionId) { return promptCache.get(sessionId); }
      /** 最近一次向宿主取值失败了、而且至今一次都没成功：返回原因键，面板据此显示「列表不完整」提示；成功过一次就不再显示。 */
      function degraded(sessionId) {
        if (promptCache.get(sessionId)) return null;
        return promptFail.get(sessionId) || null;
      }
      /** ctx.remote.session 在不在：翻页读史全靠它（老版本没有就算了，退回窗口那份）。 */
      function pageApi() {
        try {
          var ns = ctx.remote && ctx.remote.session;
          if (ns && typeof ns.page === 'function') return ns;
        } catch (error) {}
        try {
          // 有些挂载层级上按名字取更稳，再试一次。
          var byName = ctx.get && ctx.get('remote.session');
          if (byName && typeof byName.page === 'function') return byName;
        } catch (error) {}
        return null;
      }
      /** 读史失败 -> 文案键：超时单独算，其它一律算"翻页读史失败"。 */
      function reasonOfError(error) {
        var name = error && error.name ? String(error.name) : '';
        if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
        var code = error && typeof error.code === 'string' ? error.code : '';
        if (/time|abort/i.test(code)) return 'timeout';
        return 'read-failed';
      }
      /** 一条事件算不算"我打的提问"：user/message 且 data.source.kind === 'user'（跟官方聊天视图同一判据）。 */
      function isHumanPromptEvent(event) {
        if (!event || event.type !== 'user/message') return false;
        var data = event.data;
        return !!(data && data.source && data.source.kind === 'user');
      }
      /** 翻页调用：能用 AbortSignal.timeout 就加个超时，别把界面吊在一次读上。 */
      function callPage(api, request) {
        var signal;
        try {
          signal = typeof AbortSignal === 'function' && AbortSignal.timeout ? AbortSignal.timeout(PAGE_TIMEOUT_MS) : void 0;
        } catch (error) { signal = void 0; }
        return signal === void 0 ? api.page(request) : api.page(request, signal);
      }
      /** 窗口那份里最旧的 seq：接着它往前翻，免得把窗口里已有的近的那一段又翻一遍。窗口空着回 0（= 不设上界）。 */
      function oldestSeq(items) {
        var low = 0;
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (item && typeof item.seq === 'number' && (low === 0 || item.seq < low)) low = item.seq;
        }
        return low;
      }
      /** 窗口那份里最新的 seq，拿它当翻页起点，保证落在日志范围里。 */
      function latestSeq(items) {
        var top = 0;
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (item && typeof item.seq === 'number' && item.seq > top) top = item.seq;
        }
        return top;
      }
      /** 把出错原因压成一句话，标题诊断用。 */
      function errorText(error) {
        var text = error ? (error.message ? String(error.message) : String(error)) : '';
        return text.length > 140 ? text.slice(0, 140) : text;
      }
      var baseTitle = '';
      var titleSet = false;
      /**
       * 读史失败时把原因塞进窗口标题：窗口标题是浏览器外面唯一看得见的位置，
       * 排查时不用悬停、不用开发者工具。传空字符串表示"好了"，还原原标题。
       */
      function diagTitle(text) {   // 只是留个占位：往 document.title 写东西用户看不见、截图里也看不见，别再动它
        return;
        try {
          if (text) {
            if (!titleSet) { baseTitle = document.title || ''; titleSet = true; }
            document.title = 'fpb:' + text;
          } else if (titleSet) {
            document.title = baseTitle;
            titleSet = false;
          }
        } catch (error) {}
      }
      /**
       * 权威列表：用官方远程接口 ctx.remote.session.page 从落盘日志里一页页往前翻。
       * 游标字段照抄官方加载器：throughSeq = 开窗那个切点（全程固定），
       * beforeSeq = 手里最旧那条的位置（每轮往前挪）。读的是持久日志，不受界面分页影响，
       * 所以点「加载更早」也动不了它，第一条提问不会变。
       * 停手条件不信 hasMore：实测它会在还有旧内容时就回 false（那次只翻到 seq 1079 就见底了）。
       * 改成硬判据：这一页一条记录都没有 / 最旧 seq 没再往前走 / 已经摸到 seq 0 或 1 / 页数上限。
       * 成功返回 {items,seqSet,truncated}，失败返回 {fail:原因键}。
       */
      async function fetch(sessionId, hintSeq, oldestSeq) {
        var api = pageApi();
        if (!api) { diagTitle('no-api'); return { fail: 'no-api' }; }
        var address = { kind: 'session', sessionId: sessionId };
        var found = [];     // 收集所有页里的人发提问，最后统一按 seq 排序，不依赖服务端给的顺序
        var replaces = [];  // 把某一段 seq 顶掉的替换操作，用来判断某条提问还算不算数
        var cut = typeof hintSeq === 'number' && hintSeq > 0 ? hintSeq : Number.MAX_SAFE_INTEGER;
        // 窗口里已经有近的那一段，所以从窗口最旧那条接着往前翻；窗口还空着才不设上界，先拿切点往前的那一页。
        var through = typeof oldestSeq === 'number' && oldestSeq > 0 ? oldestSeq - 1 : cut;   // 游标就是切点本身，每轮往下挪；官方 loadOlder 用的那个 beforeSeq 在这儿会把第二页直接闷成空页（实测）
        var pages = 0;
        var stats = { pages: 0, lowest: null, reachedEnd: false, tail: [] };   // 面板上显示，好让人看出每页翻到了哪儿
        var prevFull = false;   // 上一页是满页（说明肯定还有更早的）
        var holeTries = 0;      // 撞上"上一页是满的、下一页却突然空了"这种坑时，往后跳一段再试
        var capped = true;
        while (pages < MAX_PAGES) {
          var request = { address: address, throughSeq: through, maxMessages: PAGE_MESSAGES, turnWindow: { minMessages: 50, minTurns: 2 } };   // 连 turnWindow 也照抄官方那份，行为尽量跟官方一致
          // 只靠 throughSeq 往回退（每轮 = 这一页最旧 seq 的前一个）：加了 beforeSeq 反而第二页直接回空，更早的提问就够不着了。
          var page;
          try {
            page = await callPage(api, request);
          } catch (error) {
            var why = reasonOfError(error);
            if (pages === 0) { diagTitle(why + ' ' + errorText(error)); return { fail: why, note: errorText(error) }; }
            return finish(found, replaces, true, stats);   // 翻到一半断了：先用手上的，照样算不完整
          }
          // 远程调用回的是信封：{ok:true, value:{records,hasMore}} 或 {ok:false, error:{code,message}}。
          var body = page && page.ok === true ? page.value : null;
          if (page && page.ok === false) {
            var bad = reasonOfError(page.error);
            if (pages === 0) { diagTitle(bad + ' ' + errorText(page.error)); return { fail: bad, note: errorText(page.error) }; }
            return finish(found, replaces, true, stats);
          }
          var records = body && Array.isArray(body.records) ? body.records : null;
          if (!records) {
            if (pages === 0) { diagTitle('read-failed value.records 不是数组'); return { fail: 'read-failed' }; }
            return finish(found, replaces, true, stats);
          }
          pages += 1;
          stats.pages = pages;
          var lowest = through + 1;   // 任何一条记录都会把它拉低；拉不动就说明没往前走
          var seen = 0;
          for (var i = 0; i < records.length; i++) {
            var record = records[i];
            var event = record && record.type === 'event' ? record.event : null;
            if (!event || typeof event.seq !== 'number') continue;
            seen += 1;
            if (event.seq < lowest) lowest = event.seq;
            var op = event.surfaceOp;
            if (op && typeof op === 'object' && op.op === 'replace' && typeof op.startSeq === 'number' && typeof op.endSeq === 'number') {
              replaces.push({ opSeq: event.seq, start: op.startSeq, end: op.endSeq });
              continue;  // 替换事件本身不是提问
            }
            if (!isHumanPromptEvent(event)) continue;
            var text = textOfContent(event.data && event.data.content);
            if (text) found.push({ seq: event.seq, time: event.time, text: text });
          }
          if (stats.tail.length < 3) stats.tail.push(String(through) + '→' + String(lowest) + ' n' + String(seen) + ' hM' + (body && body.hasMore === true ? 1 : 0));
          var wasFull = prevFull;   // 上一页满不满，用来判断"空页"到底是不是掉进缝里
          prevFull = seen >= PAGE_MESSAGES;
          if (seen === 0 && wasFull && holeTries < 4) {
            // 上一页是满的、这一页却空了：不像到底，更像切点正好落在缝里。往后跳一段再试几次。
            holeTries += 1;
            through = Math.max(0, through - 600);
            continue;
          }
          if (seen === 0) { capped = false; stats.reachedEnd = true; break; }              // 这一页一条都没有 = 到底了
          if (lowest <= 1) { capped = false; stats.reachedEnd = true; break; }             // 日志开头就在 seq 0 / 1，别再翻了
          if (stats.lowest === null || lowest < stats.lowest) stats.lowest = lowest;
          if (lowest > through) break;         // 游标没往前走，别原地打转
          through = lowest - 1;
        }
        return finish(found, replaces, capped, stats);
      }
      /** 收尾：排掉被后来的替换顶掉的旧提问、按 seq 升序、最多 MAX_PROMPTS 条，多出来算不完整。 */
      function finish(found, replaces, capped, stats) {
// 页内、页间的先后顺序我都不猜：直接按 seq 排一遍，往后走就是升序。
        found.sort(function (a, b) { return a.seq - b.seq; });
        var items = [];
        var seqs = new Set();
        for (var i = 0; i < found.length; i++) {
          var item = found[i];
          if (seqs.has(item.seq)) continue;
          var dead = false;
          for (var r = 0; r < replaces.length; r++) {
            var range = replaces[r];
            if (range.opSeq > item.seq && range.start <= item.seq && range.end >= item.seq) { dead = true; break; }
          }
          seqs.add(item.seq);
          if (dead) continue;
          if (items.length >= MAX_PROMPTS) { capped = true; continue; }
          items.push({ id: 'e:' + String(item.seq), seq: item.seq, text: item.text, time: item.time });
        }
        return { items: items, seqSet: seqs, truncated: capped, stats: stats };
      }
      /** 列表里最深（最旧）那条的 seq；空列表给最大值，比较时永远输。 */
      function firstSeq(list) {
        return list && list.items && list.items.length ? list.items[0].seq : Number.MAX_SAFE_INTEGER;
      }
      /**
       * 两条路的结果取**并集**。翻页那条不打扰界面、够得着 seq，但很老的事件正文可能已经被压缩工程抹空；
       * 窗口那条读的是聊天界面的投影，正文齐全。同一 seq 两边都有就取正文更长的那份。
       * 只要有一条确证到底，就算完整。
       */
      function mergeLists(a, b) {
        if (!a || !a.items) return b;
        if (!b || !b.items) return a;
        var bySeq = new Map();
        var order = [];
        function absorb(list, from) {
          if (!list || !list.items) return;
          for (var i = 0; i < list.items.length; i++) {
            var it = list.items[i];
            if (!it || typeof it.seq !== 'number') continue;
            var prev = bySeq.get(it.seq);
            if (!prev) {
              bySeq.set(it.seq, { seq: it.seq, text: it.text || '', time: it.time, from: from });
              order.push(it.seq);
            } else if ((it.text || '').length > prev.text.length) {
              prev.text = it.text; prev.from = from;
              if (!prev.time) prev.time = it.time;
            }
          }
        }
        absorb(a, 'page'); absorb(b, 'window');
        order.sort(function (x, y) { return x - y; });
        var items = []; var seqs = new Set(); var fromPage = 0; var fromWindow = 0;
        for (var k = 0; k < order.length && items.length < MAX_PROMPTS; k++) {
          var got = bySeq.get(order[k]);
          seqs.add(got.seq);
          if (got.from === 'page') fromPage += 1; else fromWindow += 1;
          items.push({ id: 'e:' + String(got.seq), seq: got.seq, text: got.text, time: got.time });
        }
        var reachedEnd = !!((a.stats && a.stats.reachedEnd) || (b.stats && b.stats.reachedEnd));
        // 窗口那条挖到了翻页那条挖不到的更早提问 = 历史那条没读全，值得在小字里露出来
        var debug = !reachedEnd || (b.items.length > 0 && (!a.items.length || firstSeq(b) < firstSeq(a)));
        var stats = {
          pages: (a.stats && a.stats.pages) || 0,
          lowest: (a.stats && a.stats.lowest !== null && a.stats.lowest !== void 0) ? a.stats.lowest : (b.stats ? b.stats.lowest : null),
          reachedEnd: reachedEnd, tail: (a.stats && a.stats.tail) || [],
          fromPage: fromPage, fromWindow: fromWindow, debug: debug
        };
        return { items: items, seqSet: seqs, truncated: !reachedEnd, stats: stats };
      }
      /**
       * 兜底：直接走官方那条「加载更早」。聊天界面自己用的就是 session.loadOlder()，
       * 它内部一页页往前扩窗口，直到 hasMore=false 才停，所以够得着日志开头；
       * 代价是这条会话的历史会被提前读进窗口（等于替你把「加载更早」一路点到底）。
       * 两条路都会跑（不再"只当兜底"）：历史那条够得着 seq，窗口那条正文齐全，结果取并集。
       */
      function loadWindowToBottom(sessionId) {
        return new Promise(function (resolve) {
          var binding = sessionBinding(sessionId);
          if (!binding || !binding.session || typeof binding.session.loadOlder !== 'function') { resolve(null); return; }
          var rounds = 0;
          var reachedEnd = false;
          var finished = false;
          var lastLowest = null;
          var boot = read(sessionId);
          if (boot.durable.length) lastLowest = boot.durable[0].seq;
          function atBottom() {
            var state = null;
            try { state = binding.session.getSnapshot(); } catch (error) { state = null; }
            return !!(state && state.openState === 'open' && state.hasMore === false);
          }
          function done() {
            if (finished) return;
            finished = true;
            var fresh = read(sessionId);
            var items = []; var seqs = new Set();
            for (var i = 0; i < fresh.durable.length && items.length < MAX_PROMPTS; i++) {
              var it = fresh.durable[i];
              if (seqs.has(it.seq)) continue;
              seqs.add(it.seq); items.push(it);
            }
            resolve({
              items: items, seqSet: seqs, truncated: !reachedEnd, fromWindow: true,
              stats: { pages: rounds, lowest: items.length ? items[0].seq : lastLowest, reachedEnd: reachedEnd, tail: [] }
            });
          }
          function step() {
            if (atBottom()) { reachedEnd = true; done(); return; }
            if (rounds >= LOADER_MAX_ROUNDS) { done(); return; }
            rounds += 1;
            var go = null;
            try { go = binding.session.loadOlder(); } catch (error) { done(); return; }
            if (!go || typeof go.then !== 'function') { done(); return; }
            go.then(function () {
              var next = read(sessionId);
              var lowest = next.durable.length ? next.durable[0].seq : null;
              if (lowest !== null && lastLowest !== null && lowest >= lastLowest) {
                if (atBottom()) reachedEnd = true;
                done(); return;
              }
              if (lowest !== null) lastLowest = lowest;
              window.setTimeout(step, 0);
            }, function () { done(); });
          }
          step();
        });
      }
      /**
       * 按 seq 在界面投影里找那条提问的节点，再按节点 key 在 DOM 里找它的行。
       * 聊天流的每一行由官方 ChatNodeSeat 渲染，带 data-chat-node-key（官方 chat store 的节点 key）；
       * 判 key 不判正文，正文被压缩工程抹空的行也照样在 DOM 里，能跳。
       * 投影里还没有这个节点 = 窗口还没翻到位（也可能正文已被 prune、永远等不来），由调用方轮询后定夺。
       */
      function locatePromptRow(sessionId, seq) {
        var binding = sessionBinding(sessionId);
        if (!binding) return null;
        var chat;
        try { chat = chatSource(binding).getSnapshot(); } catch (error) { chat = void 0; }
        if (!chat || !chat.order || !chat.nodes) return null;
        var key = null;
        for (var i = 0; i < chat.order.length; i++) {
          var k = chat.order[i];
          var node = chat.nodes.get(k);
          if (!node || (node.kind !== 'user' && node.kind !== 'steering')) continue;
          var data = node.data || {};
          if (data.seq === seq) { key = typeof node.key === 'string' ? node.key : String(k); break; }
        }
        if (key === null) return null;
        var body = findConversationBody(sessionId);
        if (!body) return null;
        var rows;
        try { rows = body.querySelectorAll('[data-chat-node-key]'); } catch (error) { return null; }
        for (var j = 0; j < rows.length; j++) {
          if (rows[j].dataset && rows[j].dataset.chatNodeKey === key) return rows[j];
        }
        return null;
      }
      /**
       * 跳到某条提问所在的位置（面板里点某条提问用）。
       * 会话被折叠/翻走过也没关系：官方跳轮次用的 session.loadThrough(seq) 会把窗口一页页往前扩到覆盖它，
       * 我们照抄同一条路（老接口没有 loadThrough 就退回一页页 loadOlder）。窗口到位后 DOM 是 React 画的，
       * 还要等它渲染出来，所以按拍轮询；约 5.4 秒还够不着就当它已被压缩工程抹掉，报失败，绝不静默。
       * hooks: busy(on) 加载中标记；landed(row) 成功；done() 没够着。返回取消函数。
       */
      function jumpToPrompt(sessionId, seq, hooks) {
        var entry = { timer: null };
        var prev = jumpTimers.get(sessionId);
        if (prev) window.clearTimeout(prev.timer);
        jumpTimers.set(sessionId, entry);
        var tries = 0;
        var cancelled = false;
        var busyOn = false;
        function sayBusy(on) {
          if (busyOn === on) return;
          busyOn = on;
          hooks.busy(on);
        }
        function alive() { return !cancelled && jumpTimers.get(sessionId) === entry; }
        function clear() {
          if (jumpTimers.get(sessionId) === entry) jumpTimers.delete(sessionId);
          if (entry.timer !== null) { window.clearTimeout(entry.timer); entry.timer = null; }
        }
        function finish(row) {
          clear();
          sayBusy(false);
          if (row) hooks.landed(row); else hooks.done();
        }
        function pump() {
          var binding = sessionBinding(sessionId);
          var session = binding && binding.session;
          if (!session) return;
          try {
            // loadThrough 自己就是"一页页往前翻到覆盖 seq"的循环，重复敲会把目标拉到更低值，安全。
            if (typeof session.loadThrough === 'function') { session.loadThrough(seq); return; }
            if (typeof session.loadOlder === 'function') session.loadOlder();
          } catch (error) {}
        }
        function probe() {
          if (!alive()) return;
          var row = locatePromptRow(sessionId, seq);
          if (row) { finish(row); return; }
          tries += 1;
          if (tries === 1) sayBusy(true);
          if (tries === 1 || (tries % 11 === 0 && tries < JUMP_MAX_TRIES)) pump();   // 第一拍就敲加载；之后约每秒补敲一次，中途断掉的页也能接上
          if (tries >= JUMP_MAX_TRIES) { finish(null); return; }
          entry.timer = window.setTimeout(probe, JUMP_POLL_MS);
        }
        probe();
        return function () {
          cancelled = true;
          clear();
        };
      }
      /**
       * 窗口里出现了权威那份还没有的提问（或压根还没拿过）就去敲宿主。防抖 350ms：
       * 一次发送往往连着触发好几次快照变更，敲一次就够。读史接口不可用时冷却 30 秒再试，别一直撞。
       */
      function scheduleFetch(sessionId, durable, onDone) {
        noteFirstPrompt(sessionId, read(sessionId));
        if (!needsFetch(promptCache.get(sessionId), durable)) return;
        if (promptTimers.has(sessionId)) return;
        promptTimers.set(sessionId, window.setTimeout(function () {
          promptTimers.delete(sessionId);
          if (promptBusy.has(sessionId)) return;
          var cooldown = promptCooldown.get(sessionId);
          if (cooldown && Date.now() < cooldown) return;
          var latest = read(sessionId);
          if (!needsFetch(promptCache.get(sessionId), latest.durable)) return;
          promptBusy.add(sessionId);
          var paged = null;
          fetch(sessionId, latestSeq(latest.durable), oldestSeq(latest.durable)).then(function (value) {
            paged = value;
            return loadWindowToBottom(sessionId);   // 两条都跑，结果取并集
          }, function (error) {
            paged = { fail: reasonOfError(error) };
            return loadWindowToBottom(sessionId);
          }).then(function (viaWindow) {
            var best = mergeLists(paged, viaWindow);
            if (best && best.items && best.items.length) {
              promptCache.set(sessionId, best); rememberFromAuthoritative(sessionId, best.items, best.truncated);
              promptCooldown.delete(sessionId);
              promptFail.delete(sessionId); diagTitle('');
            } else {
              promptFail.set(sessionId, (paged && paged.fail) || 'read-failed');
              promptCooldown.set(sessionId, Date.now() + 30000);
            }
          }).then(function () {
            promptBusy.delete(sessionId);
            onDone();
          });
        }, REFRESH_DEBOUNCE_MS));
      }
      var api = {
        read: read,
        binding: sessionBinding,
        watchSession: watchSession,
        watchChat: watchChat,
        prompts: prompts,
        degraded: degraded,
        scheduleFetch: scheduleFetch,
        record: record,
        jump: jumpToPrompt
      };
      createReader.__last = api;   // 自检钩子：离线脚本 apply 完就能从 exports.readerForTest() 拿到它
      return api;
    }

    // ------------------------------------------------------------- 首条提问的本地记账
    //
    // 判据不是"插件装没装"，而是更硬的两句：窗口见底（官方聊天 store 的 hasMore === false，
    // 意思是往前已经没东西可加载了）+ 看见了一条提问。这时候窗口里的第一条就是真第一条，
    // 当场把原文记进 localStorage，以后这条会话怎么折叠、翻页、被截断都动不了它 —— 因为已经在手上了。
    // 装插件之前就已经很长、窗口见底不了的会话只能靠翻页读史；翻不动就退回窗口那份，
    // 并打上「不完整」小牌说明目前只是局部。
    var RECORD_PREFIX = 'dsh-prompt-bar/first/';   // localStorage 键前缀
    var RECORD_MAX = 300;                                 // 最多记 300 个会话，超了丢最老的

    function recordKey(sessionId) { return RECORD_PREFIX + sessionId; }

    /** 读出某个会话记下来的第一条；没记过返回 null。 */
    function readRecord(sessionId) {
      try {
        var raw = window.localStorage.getItem(recordKey(sessionId));
        if (!raw) return null;
        var data = JSON.parse(raw);
        if (!data || typeof data.text !== 'string' || data.text === '') return null;
        if (data.v !== 1) return null;   // 老版本记过但没验过的，一律不认（当初它把「重启了」记成了第一条）
        return { text: data.text, seq: typeof data.seq === 'number' ? data.seq : null, at: typeof data.at === 'number' ? data.at : 0 };
      } catch (error) { return null; }
    }

    /** 记一条。写不进去（无痕模式、配额满）就算了，功能照旧。 */
    function writeRecord(sessionId, text, seq, verified) {
      try {
        window.localStorage.setItem(recordKey(sessionId), JSON.stringify({
          text: text, seq: typeof seq === 'number' ? seq : null, at: Date.now(), v: verified === true ? 1 : 0
        }));
        pruneRecords();
        return true;
      } catch (error) { return false; }
    }

    /** 只留最近 RECORD_MAX 个会话的记录，别让 localStorage 一直长。 */
    function pruneRecords() {
      try {
        var keys = [];
        for (var i = 0; i < window.localStorage.length; i++) {
          var key = window.localStorage.key(i);
          if (key && key.indexOf(RECORD_PREFIX) === 0) keys.push(key);
        }
        if (keys.length <= RECORD_MAX) return;
        var stamped = [];
        for (var k = 0; k < keys.length; k++) {
          var at = 0;
          try {
            var data = JSON.parse(window.localStorage.getItem(keys[k]));
            if (data && typeof data.at === 'number') at = data.at;
          } catch (error) {}
          stamped.push({ key: keys[k], at: at });
        }
        stamped.sort(function (a, b) { return a.at - b.at; });
        for (var j = 0; j < stamped.length - RECORD_MAX; j++) window.localStorage.removeItem(stamped[j].key);
      } catch (error) {}
    }

    // ---------------------------------------------------------------- 槽位条目

    /**
     * 「对话」标签正在显示吗？轮询判据：会话正文里有没有 [data-chat-flow]。
     * 切到「轨迹」等视图时聊天流整块被换掉，属性就没了 → 按钮跟着收起，和旧版只在对话页出现保持一致。
     * 正文还没出现时返回 true，宁可先照常显示，也不要因为判不准把按钮藏掉。
     */
    function useChatVisible(sessionId) {
      var state = React.useState(true);
      var visible = state[0];
      var setVisible = state[1];
      React.useEffect(function () {
        if (typeof document === 'undefined') return void 0;
        var disposed = false;
        function publish() {
          if (disposed) return;
          var body = findConversationBody(sessionId);
          var next = body ? isChatViewMounted(body) : true;
          setVisible(function (prev) { return prev === next ? prev : next; });
        }
        publish();
        var timer = window.setInterval(publish, 400);
        return function () { disposed = true; window.clearInterval(timer); };
      }, [sessionId]);
      return visible;
    }

    /**
     * 会话头 utilities 里的条目：直接渲染图标按钮 + 下拉卡（不再 portal 到会话正文）。
     * 不在「对话」标签、或压根没有提问可显示时返回 null —— 槽位外层是 display:contents，不占任何位置。
     */
    function createEntry(reader) {
      return function PromptBarEntry(props) {
        var sessionId = props.sessionId;
        var t = props.t;
        var revision = React.useState(0);
        var setRevision = revision[1];
        var bumpRef = React.useRef(null);
        if (!bumpRef.current) bumpRef.current = function () { setRevision(function (value) { return value + 1; }); };

        var snapshotState = reader.read(sessionId);
        var blank = snapshotState.blank;
        var durable = snapshotState.durable;
        var chatVisible = useChatVisible(sessionId);

        // 会话生命周期（发送中、blank 翻转等）：订阅 Session 快照本身没有任何副作用，一直挂着。
        React.useEffect(function () {
          return reader.watchSession(reader.binding(sessionId), bumpRef.current);
        }, [sessionId]);

        // chat target 的订阅会把该 target 激活，blank 会话一旦被激活 phase 就从 blank 变 active、
        // 新会话的 Hero 界面会被顶掉，所以等第一条提问出现（blank=false）之后再挂。
        React.useEffect(function () {
          if (blank) return void 0;
          return reader.watchChat(reader.binding(sessionId), bumpRef.current);
        }, [sessionId, blank]);

        // 窗口里的提问一变（发了新的、切进会话后窗口刷新、rewind 改写）就去敲宿主拿完整列表。
        // key 只由「条数 + 首尾 seq」构成：模型流式输出不会改变它，所以不会被刷屏带着一路重敲。
        var durableKey = durable.length + '|' + (durable.length ? durable[0].seq + ':' + durable[durable.length - 1].seq : '');
        React.useEffect(function () {
          if (blank) return void 0;
          reader.scheduleFetch(sessionId, reader.read(sessionId).durable, bumpRef.current);
        }, [sessionId, blank, durableKey]);

        var authoritative = reader.prompts(sessionId);
        var remembered = reader.record(sessionId);
        // 记下来的那条优先。翻页那份虽然"多"，但可能没翻到底；记下来的那条是当场看见的，一定是对的。
        if (remembered) {
          var firstKnown = authoritative && authoritative.items && authoritative.items.length ? authoritative.items[0] : null;
          var better = !firstKnown
            || (remembered.seq !== null && firstKnown.seq > remembered.seq)
            || (remembered.seq === null && firstKnown.text !== remembered.text);
          if (better) {
            var kept = [];
            if (authoritative && authoritative.items) {
              for (var rI = 0; rI < authoritative.items.length; rI++) {
                var older = authoritative.items[rI];
                if (remembered.seq === null ? older.text === remembered.text : older.seq === remembered.seq) continue;
                kept.push(older);
              }
            }
            authoritative = {
              items: [{ id: 'rec', seq: remembered.seq === null ? Number.MIN_SAFE_INTEGER : remembered.seq, text: remembered.text, time: remembered.at }].concat(kept),
              seqSet: authoritative && authoritative.seqSet ? authoritative.seqSet : new Set(),
              truncated: !!(authoritative && authoritative.truncated)
            };
          }
        }
        var degradedKey = authoritative ? null : (remembered ? null : reader.degraded(sessionId));
        var merged = mergePrompts(authoritative && authoritative.items, durable);
        var lastText = merged.length ? merged[merged.length - 1].text : '';
        var echoes = [];
        for (var e = 0; e < snapshotState.pending.length; e++) {
          var echo = snapshotState.pending[e];
          if (echo.text === lastText) continue;   // 同一条其实已经落库了，别列两遍
          echoes.push(echo);
        }
        var shown = echoes.length ? merged.concat(echoes) : merged;

        if (!chatVisible || !shown.length) return null;

        return createElement(FirstPromptBar, {
          sessionId: sessionId,
          t: t,
          items: shown,
          truncated: !!(authoritative && authoritative.truncated),
          degraded: degradedKey,
          stats: authoritative && authoritative.stats,
          jump: reader.jump
        });
      };
    }

    // ---------------------------------------------------------------- 入口

    var name = 'dsh-prompt-bar';
    var inject = ['slots', 'sessions', 'locale', 'remote.session'];   // 'remote.session' 才会把 ctx.remote.session 挂上来：官方会话客户端的 inject 里写的就是 "remote.session"，只写 'remote' 拿不到 page

    function apply(ctx) {
      ensureStyle();

      ctx.effect(function () {
        return ctx.locale.register(NS, DICT);
      }, 'dsh-prompt-bar: dictionaries');

      var reader = createReader(ctx);

      try {
        ctx.slots.inject(SLOT, function () {
          return ctx.slots.register({
            name: SLOT,
            id: 'dsh-prompt-bar',
            order: SLOT_ORDER,
            locale: NS,
            inject: function () {
              return { t: ctx.locale.bind(NS) };
            }
          }, createEntry(reader));
        });
      } catch (error) {
        console.warn('[dsh-prompt-bar] ' + SLOT + ' 槽位不可用，已跳过挂载：', (error && error.message) || error);
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = name;
    // 暴露出去便于自检（控制台里能直接拿到组件与样式串）
    exports.FirstPromptBar = FirstPromptBar;
    exports.styleText = STYLE;
    // 自检通道：apply 跑完后离线脚本/控制台可以直接调 reader.jump 验证跳转，不用碰界面。
    exports.readerForTest = function () { return createReader.__last || null; };
    return module.exports;
  }
});
