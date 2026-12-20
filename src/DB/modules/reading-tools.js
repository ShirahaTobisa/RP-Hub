// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
RPHubSDK.register({
    id: 'reading-tools', name: '阅读工具', version: '1.0.2', requiresApi: 10, hooks: true,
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
                paintStars(items);
            });
            return saves;
        };
        // 收藏过的消息，星形填实。认消息用「角色、分支、消息编号」，老消息没有编号时用楼层。
        const marked = new Set();
        const markKey = (item) => `${item.characterId}|${item.branchId}|${item.messageId || item.index}`;
        const paintStar = (row, star = row.querySelector('.rph-reading-favorite button')) => {
            const index = Number(row.dataset.chatIndex);
            star?.setAttribute('aria-pressed', String(marked.has(markKey({ characterId: character()?.uuid, branchId: branch(), messageId: history()[index]?.id, index }))));
        };
        const paintStars = (items) => {
            marked.clear();
            for (const item of items) marked.add(markKey(item));
            for (const row of rows.keys()) paintStar(row);
        };
        load().then(paintStars).catch(() => { /* 读不到就都按没收藏显示 */ });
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
            .rph-reading-list{display:grid;gap:.5rem}
            .rph-reading-content{display:grid;gap:.6rem;margin:.9rem 0}
            .rph-reading-item{display:block;text-align:left;width:100%;white-space:pre-wrap;overflow-wrap:anywhere}
            .rph-reading-favorite{display:inline-flex}
            .rph-reading-favorite [aria-pressed="true"] svg{fill:currentColor}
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
            paintMatch();
        }
        // 2.0.7 起离屏的旧消息会换成等高空块，滚回来再重建；这一行内容一变就按当前选中的结果重新标黄。
        function paintMatch() {
            const result = results[selected];
            const body = highlights.querySelector('.message-content-wrapper > .markdown-body, .message-content-wrapper .markdown-body');
            if (!result || !body || !globalThis.Highlight || !CSS.highlights) return;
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
        async function favorite(index, picked) {
            const message = history()[index], card = character();
            const text = picked || String(message?.content || '');
            if (!message || !card || !text.trim()) return ctx.ui.toast('没有可收藏的文字', { kind: 'info' });
            const item = { id: crypto.randomUUID(), characterId: card.uuid, characterName: card.name || '', branchId: branch(), branchName: ctx.app.get('currentStoryBranch')?.name || (branch() === 'main' ? '主线' : '未命名分支'), messageId: message.id || '', index, text, createdAt: Date.now() };
            let added = true;
            try {
                // 没选文字：星是空的就收藏整条，是实心的就取消这条消息的全部收藏。选了文字：只收藏或取消选中的那段。
                await update((items) => {
                    const same = (entry) => markKey(entry) === markKey(item) && (!picked || entry.text === picked);
                    added = !items.some(same);
                    if (added) items.unshift(item); else items.splice(0, items.length, ...items.filter((entry) => !same(entry)));
                });
                ctx.ui.toast(added ? '已收藏' : '已取消收藏', { kind: added ? 'success' : 'info' });
            } catch (error) { ctx.log('收藏保存失败', error); ctx.ui.toast('收藏保存失败'); }
        }
        function decorate(row) {
            if (rows.has(row)) return;
            const attachment = ctx.ui.attach({ anchor: () => row.isConnected ? row.querySelector('.message-action-bar') : null, position: 'append', render(node) {
                node.className = 'rph-reading-favorite';
                const el = button('', () => {
                    const selection = window.getSelection();
                    const text = selection && !selection.isCollapsed && row.contains(selection.anchorNode) && row.contains(selection.focusNode) ? selection.toString() : '';
                    favorite(Number(row.dataset.chatIndex), text);
                }, 'message-action-button');
                // 操作栏里每格只有图标那么宽，放文字会被挤成竖排，所以和官方按钮一样用图标。
                el.innerHTML = '<svg class="w-3.5 h-3.5 md:w-4 md:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"></path></svg>';
                el.setAttribute('aria-label', '收藏');
                el.title = '收藏选中文字或整条消息';
                el.addEventListener('mousedown', (event) => event.preventDefault());
                paintStar(row, el);
                node.append(el);
            }});
            rows.set(row, attachment);
        }
        function refresh(dirtyRows = document.querySelectorAll('[data-chat-index]')) {
            for (const [row, attachment] of rows) if (!row.isConnected) { attachment.remove(); rows.delete(row); }
            for (const [image, attachment] of images) if (!image.isConnected) { attachment.remove(); images.delete(image); }
            dirtyRows.forEach((row) => {
                decorate(row);
                paintStar(row);
                row.querySelectorAll('.message-content-wrapper img').forEach((image) => {
                    if (images.has(image)) return;
                    images.set(image, ctx.ui.attach({ anchor: () => image.isConnected ? image : null, position: 'after', render(node) {
                        node.className = 'rph-reading-save';
                        node.append(button('保存图片', () => saveImage(image.currentSrc || image.src), 'message-action-button'));
                    }}));
                });
            });
        }
        ctx.events.on('chat-mutation', ({ dirtyRows }) => { refresh(dirtyRows); if (dirtyRows.includes(highlights)) paintMatch(); });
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
            ctx.ui.openPanel({ title: '搜索与收藏', render(body) {
                // 两个页签用官方的两段切换条，选中哪个一眼能看出来。
                const tabs = document.createElement('div'); tabs.className = 'segmented-switch';
                const indicator = document.createElement('span'); indicator.className = 'segmented-switch__indicator';
                const content = document.createElement('div'); content.className = 'rph-reading-content';
                const searchTab = button('搜索', () => renderSearch(), 'segmented-switch__option');
                const favoriteTab = button('收藏', () => renderFavorites(), 'segmented-switch__option');
                const clock = document.createElement('p'); clock.className = 'rph-ui-muted'; clock.textContent = `累计游玩：${duration()}`;
                const mark = (favorites) => { indicator.classList.toggle('is-right', favorites); searchTab.classList.toggle('is-active', !favorites); favoriteTab.classList.toggle('is-active', favorites); };
                tabs.append(indicator, searchTab, favoriteTab); body.append(tabs, content, clock);
                function renderSearch() {
                    mark(false);
                    content.replaceChildren();
                    const input = document.createElement('input'); input.className = 'rph-ui-input'; input.placeholder = '搜索当前聊天'; input.value = query;
                    const count = document.createElement('p'); count.className = 'rph-ui-muted';
                    const actions = document.createElement('div'); actions.className = 'rph-ui-actions';
                    const list = document.createElement('div'); list.className = 'rph-reading-list';
                    const previous = button('上一处', () => move(-1)), next = button('下一处', () => move(1));
                    const paint = () => {
                        if (!content.isConnected || !input.isConnected) return;
                        count.hidden = !query;
                        previous.disabled = next.disabled = !results.length;
                        count.textContent = `找到 ${results.length} 处${selected >= 0 ? `，当前 ${selected + 1}` : ''}`;
                        list.replaceChildren();
                        results.forEach((result) => list.append(button(`第 ${result.index + 1} 楼：${result.snippet}`, () => jump(result), 'modal-secondary-button rph-ui-button rph-reading-item')));
                    };
                    input.oninput = () => { query = input.value.trim(); clearHighlight(); find(false); paint(); };
                    const move = (step) => { find(); if (!results.length) { paint(); return; } selected = selected < 0 ? (step > 0 ? 0 : results.length - 1) : (selected + step + results.length) % results.length; jump(results[selected]); };
                    actions.append(previous, next);
                    content.append(input, count, actions, list);
                    repaintSearch = () => { if (input.closest('[data-rph-workshop-panel]') && input.getClientRects().length) { find(); paint(); } };
                    find(); paint();
                }
                async function renderFavorites() {
                    mark(true);
                    repaintSearch = null;
                    content.replaceChildren();
                    const list = document.createElement('div'); list.className = 'rph-reading-list'; content.append(list);
                    try {
                        await saves; const items = await load();
                        if (!items.length) { const empty = document.createElement('p'); empty.className = 'rph-ui-empty'; empty.textContent = '暂无收藏'; list.append(empty); return; }
                        for (const item of items) {
                            // 一条收藏一行：左边是出处和文字，右边是删除（项目里现成的列表行样式）。
                            const box = document.createElement('div'); box.className = 'rph-ui-row';
                            const main = document.createElement('div'); main.className = 'rph-ui-row-main';
                            const actions = document.createElement('div'); actions.className = 'rph-ui-row-actions';
                            const branchName = item.branchName || (ctx.app.get('storyBranches') || []).find((entry) => entry.id === item.branchId)?.name || (item.branchId === 'main' ? '主线' : '未知分支');
                            const meta = document.createElement('p'); meta.className = 'rph-ui-muted'; meta.textContent = `${item.characterName} · ${branchName} · 第 ${item.index + 1} 楼`;
                            const text = document.createElement('p'); text.style.whiteSpace = 'pre-wrap'; text.style.overflowWrap = 'anywhere'; text.textContent = item.text;
                            const remove = button('删除', async () => { await update((all) => { const index = all.findIndex((entry) => entry.id === item.id); if (index >= 0) all.splice(index, 1); }); renderFavorites(); });
                            main.append(meta, text); actions.append(remove); box.append(main, actions); list.append(box);
                        }
                    } catch (error) { ctx.log('收藏读取失败', error); list.textContent = '收藏读取失败'; }
                }
                if (tab === 'favorites') renderFavorites(); else renderSearch();
            }});
        }
        ctx.ui.addComposerButton({ label: '搜索与收藏', text: '搜索', onClick: () => openPanel('search') });
        ctx.ui.addSidebarEntry({ label: '搜索与收藏', onClick: () => openPanel('favorites') });
    }
});
