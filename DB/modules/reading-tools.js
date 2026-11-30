// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
RPHubSDK.register({
    id: 'reading-tools', name: '阅读工具', version: '1.0.0', requiresApi: 10, hooks: true,
    init(ctx) {
        'use strict';
        const history = () => ctx.app.get('chatHistory') || [];
        const character = () => ctx.app.get('currentCharacter');
        const branch = () => ctx.app.get('currentStoryBranch')?.id || 'main';
        const rows = new Map(), images = new Map();
        let query = '', results = [], selected = -1, repaintSearch = null;
        let highlights = null;
        let elapsed = Number(ctx.storage.get('elapsed')) || 0;
        let started = document.hidden ? 0 : Date.now();
        let saves = Promise.resolve();
        const load = async () => (await ctx.data.get('favorites')) || [];
        const update = (change) => {
            saves = saves.catch(() => {}).then(async () => {
                const items = await load();
                change(items);
                await ctx.data.set('favorites', items);
            });
            return saves;
        };
        const time = () => elapsed + (started ? Date.now() - started : 0);
        function saveTime() {
            elapsed = time();
            started = document.hidden ? 0 : Date.now();
            ctx.storage.set('elapsed', String(elapsed));
        }
        document.addEventListener('visibilitychange', saveTime);
        addEventListener('pagehide', () => { saveTime(); started = 0; });
        addEventListener('pageshow', () => { if (!document.hidden && !started) started = Date.now(); });
        setInterval(saveTime, 60000);
        const duration = () => {
            const minutes = Math.floor(time() / 60000);
            return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
        };
        ctx.ui.addStyle(`
            ::highlight(rph-reading-result){background:#ffe36a;color:#222}
            .rph-reading-target{outline:3px solid #eab308;outline-offset:4px}
            .rph-reading-list{display:grid;gap:.5rem;margin:.75rem 0}
            .rph-reading-item{display:block;text-align:left;width:100%;white-space:pre-wrap;overflow-wrap:anywhere}
            .rph-reading-favorite{display:inline-flex}
            .rph-reading-save{display:inline-flex;vertical-align:bottom}
            .rph-reading-image{max-width:100%;max-height:70vh;object-fit:contain;margin:auto}
        `);
        function clearHighlight() {
            CSS.highlights?.delete('rph-reading-result');
            highlights?.classList.remove('rph-reading-target');
            highlights = null;
        }
        function find(preserve = true) {
            const previous = preserve ? results[selected] : null;
            results = [];
            selected = -1;
            const needle = query.toLocaleLowerCase();
            if (!needle) return;
            history().forEach((message, index) => {
                const content = String(message?.content || '');
                const text = content.toLocaleLowerCase();
                for (let at = 0; (at = text.indexOf(needle, at)) !== -1; at += needle.length) {
                    results.push({ index, id: message.id, at, snippet: content.slice(Math.max(0, at - 35), at + query.length + 35) });
                }
            });
            if (previous) {
                selected = results.findIndex((item) => (previous.id ? item.id === previous.id : item.index === previous.index) && item.at === previous.at);
                if (selected < 0) clearHighlight();
            }
        }
        async function locate(result) {
            const messages = history();
            const index = result.id ? messages.findIndex((item) => item?.id === result.id) : result.index;
            if (index < 0) return ctx.ui.toast('这条消息已不存在', { kind: 'info' });
            if (!document.querySelector(`[data-chat-index="${index}"]`)) {
                if (!ctx.hooks.has('loadEarlierChatMessages')) return ctx.ui.toast('当前版本无法展开旧消息', { kind: 'warning' });
                const first = document.querySelector('[data-chat-index]');
                const start = first ? Number(first.dataset.chatIndex) : messages.length;
                await ctx.hooks.call('loadEarlierChatMessages', Math.max(1, start - index));
                await Vue.nextTick();
            }
            const row = document.querySelector(`[data-chat-index="${index}"]`);
            if (!row) return ctx.ui.toast('未找到这条消息', { kind: 'info' });
            clearHighlight();
            row.scrollIntoView({ block: 'center', behavior: 'smooth' });
            row.classList.add('rph-reading-target');
            highlights = row;
            const body = row.querySelector('.message-content-wrapper > .markdown-body, .message-content-wrapper .markdown-body');
            if (!body || !globalThis.Highlight || !CSS.highlights) return;
            const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
            const nodes = [];
            let text = '', node;
            while ((node = walker.nextNode())) { nodes.push({ node, start: text.length }); text += node.data; }
            const matches = results.filter((item) => item.index === result.index);
            const ordinal = matches.indexOf(result);
            let at = -1;
            for (let i = 0; i <= ordinal; i++) {
                at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase(), i ? at + query.length : 0);
                if (at < 0) return;
            }
            if (at < 0) return;
            const start = nodes.findLast((item) => item.start <= at);
            const end = nodes.findLast((item) => item.start < at + query.length);
            if (!start || !end) return;
            const range = new Range();
            range.setStart(start.node, at - start.start);
            range.setEnd(end.node, at + query.length - end.start);
            CSS.highlights.set('rph-reading-result', new Highlight(range));
        }
        function closePanel() { document.querySelector('[data-rph-workshop-panel-close]')?.click(); }
        async function jump(result) {
            find();
            const match = results.find((item) => (result.id ? item.id === result.id : item.index === result.index) && item.at === result.at);
            if (!match) { repaintSearch?.(); return ctx.ui.toast('搜索结果已变化，请重新选择', { kind: 'info' }); }
            selected = results.indexOf(match);
            closePanel();
            if (ctx.app.get('currentView') !== 'chat') ctx.app.set('currentView', 'chat');
            await Vue.nextTick();
            await locate(match);
        }
        function button(label, action, className = 'modal-secondary-button rph-ui-button') {
            const el = document.createElement('button');
            el.type = 'button'; el.className = className; el.textContent = label; el.onclick = action;
            return el;
        }
        async function favorite(index, text) {
            const message = history()[index], card = character();
            if (!message || !card || !text.trim()) return ctx.ui.toast('没有可收藏的文字', { kind: 'info' });
            const item = { id: crypto.randomUUID(), characterId: card.uuid, characterName: card.name || '', branchId: branch(), branchName: ctx.app.get('currentStoryBranch')?.name || (branch() === 'main' ? '主线' : '未命名分支'), messageId: message.id || '', index, text, createdAt: Date.now() };
            try { await update((items) => items.unshift(item)); ctx.ui.toast('已收藏', { kind: 'success' }); }
            catch (error) { ctx.log('收藏保存失败', error); ctx.ui.toast('收藏保存失败'); }
        }
        function decorate(row) {
            if (rows.has(row)) return;
            const attachment = ctx.ui.attach({ anchor: () => row.isConnected ? row.querySelector('.message-action-bar') : null, position: 'append', render(node) {
                node.className = 'rph-reading-favorite';
                const el = button('收藏', () => {
                    const selection = window.getSelection();
                    const text = selection && !selection.isCollapsed && row.contains(selection.anchorNode) && row.contains(selection.focusNode) ? selection.toString() : '';
                    const index = Number(row.dataset.chatIndex);
                    favorite(index, text || String(history()[index]?.content || ''));
                }, 'message-action-button');
                el.title = '收藏选中文字或整楼';
                el.addEventListener('mousedown', (event) => event.preventDefault());
                node.append(el);
            }});
            rows.set(row, attachment);
        }
        function refresh(dirtyRows = document.querySelectorAll('[data-chat-index]')) {
            for (const [row, attachment] of rows) if (!row.isConnected) { attachment.remove(); rows.delete(row); }
            for (const [image, attachment] of images) if (!image.isConnected) { attachment.remove(); images.delete(image); }
            dirtyRows.forEach((row) => {
                decorate(row);
                row.querySelectorAll('.message-content-wrapper img').forEach((image) => {
                    if (images.has(image)) return;
                    images.set(image, ctx.ui.attach({ anchor: () => image.isConnected ? image : null, position: 'after', render(node) {
                        node.className = 'rph-reading-save';
                        node.append(button('保存图片', () => saveImage(image.currentSrc || image.src), 'message-action-button'));
                    }}));
                });
            });
        }
        ctx.events.on('chat-mutation', ({ dirtyRows }) => refresh(dirtyRows));
        ctx.events.on('generation-end', () => repaintSearch?.());
        refresh();
        ctx.app.watch(() => ctx.app.get('currentView'), async (view, previous) => {
            if (view !== 'chat' || !previous || previous === 'chat') return;
            await Vue.nextTick();
            const container = ctx.app.get('chatContainer');
            if (container) container.scrollTop = container.scrollHeight;
        });
        ctx.app.watch(() => `${character()?.uuid || ''}\n${branch()}`, () => { query = ''; results = []; selected = -1; clearHighlight(); });
        async function saveImage(src) {
            try {
                const response = await fetch(src);
                if (!response.ok) throw new Error('图片读取失败');
                const url = URL.createObjectURL(await response.blob());
                const link = document.createElement('a'); link.href = url; link.download = '聊天图片'; link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            } catch (error) { ctx.log('图片保存失败', error); ctx.ui.toast('图片保存失败，请尝试长按图片保存'); }
        }
        document.addEventListener('click', (event) => {
            const image = event.target.closest?.('[data-chat-index] .message-content-wrapper img');
            if (!image) return;
            event.preventDefault(); event.stopPropagation();
            const src = image.currentSrc || image.src;
            ctx.ui.openPanel({ title: '查看图片', render(body) {
                const large = document.createElement('img'); large.className = 'rph-reading-image'; large.src = src; large.alt = image.alt || '聊天图片';
                const note = document.createElement('p'); note.className = 'rph-ui-muted'; note.textContent = '如果保存失败，可尝试长按图片保存。';
                body.append(large, button('保存图片', () => saveImage(src), 'modal-primary-button rph-ui-button'), note);
            }});
        }, true);
        function openPanel(tab = 'search') {
            ctx.ui.openPanel({ title: '阅读工具', render(body) {
                const tabs = document.createElement('div'); tabs.className = 'rph-ui-actions';
                const content = document.createElement('div');
                const searchTab = button('搜索', () => renderSearch());
                const favoriteTab = button('收藏', () => renderFavorites());
                const clock = document.createElement('p'); clock.className = 'rph-ui-muted'; clock.textContent = `累计游玩：${duration()}`;
                tabs.append(searchTab, favoriteTab); body.append(tabs, clock, content);
                function renderSearch() {
                    content.replaceChildren();
                    const input = document.createElement('input'); input.className = 'rph-ui-input'; input.placeholder = '搜索当前聊天'; input.value = query;
                    const count = document.createElement('p'); count.className = 'rph-ui-muted';
                    const actions = document.createElement('div'); actions.className = 'rph-ui-actions';
                    const list = document.createElement('div'); list.className = 'rph-reading-list';
                    const paint = () => {
                        if (!content.isConnected || !input.isConnected) return;
                        count.textContent = `找到 ${results.length} 处${selected >= 0 ? `，当前 ${selected + 1}` : ''}`;
                        list.replaceChildren();
                        results.forEach((result) => list.append(button(`第 ${result.index + 1} 楼：${result.snippet}`, () => jump(result), 'modal-secondary-button rph-ui-button rph-reading-item')));
                    };
                    input.oninput = () => { query = input.value.trim(); clearHighlight(); find(false); paint(); };
                    const move = (step) => { find(); if (!results.length) { paint(); return; } selected = selected < 0 ? (step > 0 ? 0 : results.length - 1) : (selected + step + results.length) % results.length; jump(results[selected]); };
                    actions.append(button('上一处', () => move(-1)), button('下一处', () => move(1)));
                    content.append(input, count, actions, list);
                    repaintSearch = () => { if (input.closest('[data-rph-workshop-panel]') && input.getClientRects().length) { find(); paint(); } };
                    find(); paint();
                }
                async function renderFavorites() {
                    repaintSearch = null;
                    content.replaceChildren();
                    const list = document.createElement('div'); list.className = 'rph-reading-list'; content.append(list);
                    try {
                        await saves; const items = await load();
                        if (!items.length) { list.textContent = '暂无收藏'; return; }
                        for (const item of items) {
                            const box = document.createElement('div'); box.className = 'rph-ui-field';
                            const branchName = item.branchName || (ctx.app.get('storyBranches') || []).find((entry) => entry.id === item.branchId)?.name || (item.branchId === 'main' ? '主线' : '未知分支');
                            const meta = document.createElement('p'); meta.className = 'rph-ui-muted'; meta.textContent = `${item.characterName} · ${branchName} · 第 ${item.index + 1} 楼`;
                            const text = document.createElement('p'); text.style.whiteSpace = 'pre-wrap'; text.style.overflowWrap = 'anywhere'; text.textContent = item.text;
                            const remove = button('删除', async () => { await update((all) => { const index = all.findIndex((entry) => entry.id === item.id); if (index >= 0) all.splice(index, 1); }); renderFavorites(); });
                            box.append(meta, text, remove); list.append(box);
                        }
                    } catch (error) { ctx.log('收藏读取失败', error); list.textContent = '收藏读取失败'; }
                }
                if (tab === 'favorites') renderFavorites(); else renderSearch();
            }});
        }
        ctx.ui.addComposerButton({ label: '搜索聊天', text: '搜索', onClick: () => openPanel('search') });
        ctx.ui.addSidebarEntry({ label: '阅读工具', onClick: () => openPanel('favorites') });
    }
});
