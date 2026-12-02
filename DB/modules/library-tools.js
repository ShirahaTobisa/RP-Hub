// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
(() => {
    'use strict';
    RPHubSDK.register({
        id: 'library-tools', name: '列表搜索和设置页签', version: '1.0.1', requiresApi: 11,
        init(ctx) {
            ctx.ui.addStyle(`
.rph-library-search{display:flex;align-items:center;gap:.5rem;margin-bottom:.75rem;padding:.4rem .75rem;border:1px solid var(--c-border);border-radius:var(--r-lg);background:var(--c-surface)}
.rph-library-search input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--c-text)}
.rph-library-search input::-webkit-search-cancel-button{display:none}
.rph-library-search span{color:var(--c-text-3);font-size:.75rem;white-space:nowrap}
.rph-library-search button{color:var(--c-text-2);font-size:.8rem}
.rph-library-hidden{display:none!important}
.rph-settings-tabs{display:flex;gap:.25rem;padding:.25rem;border:1px solid var(--c-border);border-radius:var(--r-lg);background:var(--c-raised)}
.rph-settings-tabs button{flex:1;min-width:0;padding:.5rem;border-radius:var(--r-md);color:var(--c-text-2);font-size:.875rem}
.rph-settings-tabs button[aria-selected="true"]{background:var(--c-surface);color:rgb(var(--primary-600));box-shadow:var(--shadow-1)}
`);
            const lists = { worldinfo: ['worldinfo-list', 'worldInfo'], presets: ['presets-list', 'presets'], regex: ['regex-list', 'regexScripts'] };
            const fields = {
                worldinfo: item => [item.comment, item.name, item.keys, item.secondary_keys, item.keysecondary, item.content],
                presets: item => [item.name, item.content],
                regex: item => [item.name, item.regex, item.findRegex, item.replacement, item.replaceString]
            };
            const inputs = {};
            function filter(view) {
                const config = lists[view], input = inputs[view];
                if (!config || !input?.isConnected) return;
                const list = document.getElementById(config[0]);
                if (!list) return;
                const items = ctx.app.get(config[1]) || [];
                const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
                let shown = 0, total = 0;
                Array.from(list.children).filter(row => row.classList.contains('sortable-list-item')).forEach((row, index) => {
                    const item = items[index];
                    const builtIn = view === 'presets' && ['第二人称', '第三人称'].includes(item?.name);
                    const haystack = fields[view](item || {}).flat().join('\n').toLowerCase();
                    const match = words.every(word => haystack.includes(word));
                    row.classList.toggle('rph-library-hidden', !match);
                    if (!builtIn) { total++; if (match) shown++; }
                });
                input.parentElement.querySelector('span').textContent = `${shown} / ${total}`;
                input.parentElement.querySelector('button').hidden = !input.value;
            }
            for (const [view, [id]] of Object.entries(lists)) {
                ctx.ui.attach({ anchor: `#${id}`, position: 'before', render(node) {
                    node.className = 'rph-library-search';
                    node.innerHTML = '<input type="search" aria-label="搜索列表" placeholder="搜索标题、关键词或正文"><span aria-live="polite"></span><button type="button" aria-label="清空搜索">清空</button>';
                    const input = inputs[view] = node.querySelector('input');
                    input.addEventListener('input', () => filter(view));
                    node.querySelector('button').addEventListener('click', () => { input.value = ''; filter(view); input.focus(); });
                    requestAnimationFrame(() => filter(view));
                }});
            }
            let frame;
            const refresh = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => filter(ctx.app.get('currentView'))); };
            ctx.app.watch(() => {
                const view = ctx.app.get('currentView');
                const config = lists[view];
                return config ? JSON.stringify([view, (ctx.app.get(config[1]) || []).map(fields[view])]) : view;
            }, refresh, { immediate: true });

            const tabs = [['user', '个人'], ['api', '接口'], ['data', '数据'], ['all', '全部']];
            let selected = ctx.storage.get('settings-tab');
            if (!tabs.some(([id]) => id === selected)) selected = 'all';
            let stack, observer;
            const paint = () => {
                if (!stack?.isConnected) return;
                const cards = Array.from(stack.children).filter(el => el !== tabNode);
                const official = cards.filter(el => el.classList.contains('settings-card') && !el.dataset.rphWorkshopAttach).slice(0, 3);
                cards.forEach(el => {
                    const index = official.indexOf(el);
                    const group = index < 0 ? 'data' : tabs[index][0];
                    el.classList.toggle('rph-library-hidden', selected !== 'all' && selected !== group);
                });
                tabNode.querySelectorAll('button').forEach(button => {
                    const active = button.dataset.tab === selected;
                    button.setAttribute('aria-selected', String(active));
                    button.tabIndex = active ? 0 : -1;
                });
            };
            const tabNode = ctx.ui.attach({ anchor: '.settings-view:not([data-rph-workshop-page]) .settings-stack', position: 'prepend', render(node) {
                node.className = 'rph-settings-tabs';
                node.setAttribute('role', 'tablist');
                node.setAttribute('aria-label', '设置分类');
                tabs.forEach(([id, label]) => {
                    const button = document.createElement('button');
                    button.type = 'button'; button.dataset.tab = id; button.textContent = label; button.setAttribute('role', 'tab');
                    button.addEventListener('click', () => { selected = id; ctx.storage.set('settings-tab', id); paint(); });
                    button.addEventListener('keydown', event => {
                        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                        event.preventDefault();
                        const index = tabs.findIndex(([key]) => key === selected);
                        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
                        node.children[next].click(); node.children[next].focus();
                    });
                    node.appendChild(button);
                });
            }}).node;
            function connectSettings() {
                const next = tabNode.parentElement;
                if (!tabNode.isConnected || !next?.classList.contains('settings-stack')) return;
                if (stack !== next) {
                    observer?.disconnect(); stack = next;
                    observer = new MutationObserver(paint);
                    observer.observe(stack, { childList: true });
                }
                paint();
            }
            ctx.app.watch(() => ctx.app.get('currentView'), view => {
                if (view === 'settings') { requestAnimationFrame(connectSettings); setTimeout(connectSettings, 300); }
                else { observer?.disconnect(); stack = null; }
                refresh();
            }, { immediate: true });
        }
    });
})();
