// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
const CARD_TARGET = '.markdown-body > :is(div,section,article,aside,header,footer,table,iframe),.ui-template-render,.ui-template-preview,.markdown-body iframe,.ui-template-render iframe,.ui-template-preview iframe';
const CARD_FILTER_CSS = ':root[data-app-theme="dark"] .chat-view-root :is(.markdown-body > :is(div,section,article,aside,header,footer,table,iframe),.ui-template-render,.ui-template-preview){filter:none!important}';
const cardChanges = new Map();
let chatRoot = null;
let cardScheduled = false, cardFull = false, paintingRow = null;
const dirtyCards = new Set();
const cardKey = () => String(ctx.app.get('currentCharacter')?.uuid || ctx.app.get('currentCharacter')?.id || '');
const CARD_MODES = [['auto', '自动'], ['on', '开启'], ['off', '关闭']];
function cardModes() { try { return JSON.parse(setting('card-night', '{}')) || {}; } catch (_) { return {}; } }
function cardMode() { return cardModes()[cardKey()] || 'auto'; }
function saveCardMode(mode) {
    const modes = cardModes(), key = cardKey();
    if (!key) return;
    if (mode === 'auto') delete modes[key]; else modes[key] = mode;
    ctx.storage.set('card-night', JSON.stringify(modes));
    syncCards();
}
function restoreCards(rows) {
    const selected = rows && new Set(rows);
    const transitions = [];
    for (const [node, saved] of cardChanges) {
        if (selected && saved.row.isConnected && !selected.has(saved.row)) continue;
        transitions.push([node, node.style.getPropertyValue('transition-property'), node.style.getPropertyPriority('transition-property')]);
        node.style.setProperty('transition-property', 'none', 'important');
        for (const [name, [value, priority]] of Object.entries(saved.properties)) {
            if (value) node.style.setProperty(name, value, priority); else node.style.removeProperty(name);
        }
        cardChanges.delete(node);
    }
    return () => {
        // 先让最终颜色生效，再恢复过渡；否则下一次读取会拿到还在过渡中的旧颜色。
        for (const [node] of transitions) void node.ownerDocument.defaultView?.getComputedStyle(node).backgroundColor;
        for (const [node, value, priority] of transitions) {
            if (value) node.style.setProperty('transition-property', value, priority); else node.style.removeProperty('transition-property');
        }
    };
}
function cardSet(node, property, value) {
    let saved = cardChanges.get(node);
    if (!saved) cardChanges.set(node, saved = { row: paintingRow, properties: {} });
    if (!saved.properties[property]) saved.properties[property] = [node.style.getPropertyValue(property), node.style.getPropertyPriority(property)];
    node.style.setProperty(property, value, 'important');
}
function cardColor(value) {
    const parts = value.match(/[\d.]+/g)?.map(Number);
    return parts && parts.length >= 3 && (parts[3] === undefined || parts[3] > .1) ? parts[0] * .2126 + parts[1] * .7152 + parts[2] * .0722 : null;
}
function darkenCard(container) {
    const nodes = [container, ...container.querySelectorAll('*')];
    const converted = new WeakMap(), dark = new WeakMap();
    let parent = container.parentElement, initial = null;
    while (parent && initial === null) {
        initial = cardColor(parent.ownerDocument.defaultView.getComputedStyle(parent).backgroundColor);
        parent = parent.parentElement;
    }
    const defaultLight = initial === null ? container.ownerDocument !== document : initial > 180;
    for (const node of nodes) {
        if (!node.ownerDocument.defaultView || /^(IMG|VIDEO|CANVAS|SVG|IFRAME|STYLE|SCRIPT)$/.test(node.tagName)) continue;
        const computed = node.ownerDocument.defaultView.getComputedStyle(node);
        const background = cardColor(computed.backgroundColor);
        const isDark = dark.get(node.parentElement) || background !== null && background < 100;
        dark.set(node, isDark);
        if (isDark) continue;
        const inherited = converted.get(node.parentElement) || false;
        const image = computed.backgroundImage;
        const colors = image.match(/rgba?\([^)]+\)/g) || [];
        const gradient = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.test(image) && colors.length && colors.every(color => cardColor(color) > 180);
        const lightBackground = background !== null && background > 180 || node === container && node.ownerDocument !== document && background === null && defaultLight;
        let changed = inherited;
        if (gradient) {
            cardSet(node, 'background-image', image.replace(/rgba?\([^)]+\)/g, 'rgb(37, 40, 49)'));
            cardSet(node, 'background-color', '#252831');
            changed = true;
        } else if (lightBackground && image === 'none') {
            cardSet(node, 'background-color', '#252831');
            changed = true;
        } else if (background !== null || image !== 'none') changed = false;
        converted.set(node, changed);
        const foreground = cardColor(computed.color);
        if (changed && foreground !== null && foreground < 140) cardSet(node, 'color', '#e8e9ed');
    }
}
function syncCards(rows) {
    const resumeTransitions = restoreCards(rows);
    try {
        if (!chatRoot || cardMode() === 'off' || (cardMode() === 'auto' && root.dataset.appTheme !== 'dark')) return;
        const scopes = rows || [chatRoot];
        for (const scope of scopes) for (const card of scope.querySelectorAll(CARD_TARGET)) {
            paintingRow = card.closest('[data-chat-index]') || card;
            if (card.tagName === 'IFRAME') {
                try { if (card.contentDocument?.body) darkenCard(card.contentDocument.body); } catch (_) { /* 跨源卡片无法读取，保持原样 */ }
            } else if (!card.parentElement?.closest(CARD_TARGET)) darkenCard(card);
        }
    } finally {
        paintingRow = null;
        resumeTransitions();
    }
}
function scheduleCards(rows) {
    if (rows) for (const row of rows) dirtyCards.add(row); else cardFull = true;
    if (cardScheduled) return;
    cardScheduled = true;
    requestAnimationFrame(() => {
        cardScheduled = false;
        const pending = cardFull ? undefined : [...dirtyCards].filter(row => row.isConnected);
        cardFull = false;
        dirtyCards.clear();
        if (!pending || pending.length) syncCards(pending);
    });
}
function ensureCardControl() {
    const panel = chatRoot?.querySelector('#chat-quick-panel');
    if (!panel || !cardKey()) return;
    // 一行的样子照面板里官方的「流式输出」那几行，三选一用官方的分段切换条，点一下就切。
    let row = panel.querySelector('.rph-card-night');
    if (!row) {
        row = document.createElement('div');
        row.className = 'rph-card-night flex items-center justify-between gap-1.5 rounded-xl bg-gray-50 px-2.5 py-2 text-xs font-semibold text-gray-600 whitespace-nowrap';
        row.innerHTML = '<span>当前角色夜间卡片</span><div class="segmented-switch segmented-switch--compact segmented-switch--three"><div class="segmented-switch__indicator"></div></div>';
        for (const [value, name] of CARD_MODES) {
            const option = Object.assign(document.createElement('button'), { type: 'button', className: 'segmented-switch__option', textContent: name });
            option.dataset.cardNight = value;
            option.addEventListener('click', () => { saveCardMode(value); ensureCardControl(); });
            row.lastChild.appendChild(option);
        }
        panel.appendChild(row);
    }
    const mode = cardMode();
    row.querySelector('.segmented-switch__indicator').className = 'segmented-switch__indicator' + ['', ' is-position-2', ' is-position-3'][CARD_MODES.findIndex(([value]) => value === mode)];
    for (const option of row.querySelectorAll('[data-card-night]')) option.classList.toggle('is-active', option.dataset.cardNight === mode);
}
function watchCards() {
    chatRoot = document.querySelector('.chat-view-root');
    requestAnimationFrame(ensureCardControl);
    scheduleCards();
}
function readingCss() {
    const size = Number(setting('reading-size'));
    const scale = Number(setting('reading-scale'));
    const fonts = { sans: 'system-ui,"Microsoft YaHei",sans-serif', serif: '"Songti SC",SimSun,serif', rounded: '"YouYuan","Arial Rounded MT Bold",sans-serif' };
    const font = fonts[setting('reading-font')];
    return [size >= 10 && size <= 24 ? `.chat-view-root .markdown-body{font-size:${size}px!important}` : '',
        font ? `.chat-view-root .markdown-body,.chat-view-root .markdown-body :not(code):not(pre){font-family:${font}!important}` : '',
        scale >= 80 && scale <= 120 ? `#app{zoom:${scale / 100};height:calc(var(--app-visual-height) / ${scale / 100})!important}@media(max-width:767px){#app .island-toolbar{flex-wrap:wrap;justify-content:flex-end}#app .island-toolbar>div:first-child{margin-right:auto}#app .message-action-bar{max-width:calc(100vw / ${scale / 100} - 3.5rem)}#app :has(> #chat-quick-panel){width:min(22rem,calc(100vw / ${scale / 100} - 3rem))!important;max-width:calc(100vw / ${scale / 100} - 1.5rem)!important;max-height:calc(100dvh / ${scale / 100} - 8rem)!important}}` : '',
        root.dataset.appTheme === 'dark' ? CARD_FILTER_CSS : ''].filter(Boolean).join('\n');
}
