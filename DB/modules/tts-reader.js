// 朗读：用浏览器自带的语音把 AI 回复念出来。读的是页面上显示出来的正文，不是原文：
// 思维链和变量面板本来就不在正文格子里；插图、折叠块、表格、代码、按钮这些跳过，看起来像状态栏的短行（数字、冒号）也跳过；
// 其他带样式的框（多是角色卡正则换出来的）可以在设置里按卡关掉。念到哪一段，那一段标上底色。
(() => {
    'use strict';
        // 延迟朗读只属于触发它的角色和回复；切卡、换回复或再次生成就取消。
    function onReplyReady(ctx, { enabled, latest, run, label }) {
        let timer, last;
        const cardId = () => ctx.app.get('currentCharacter')?.uuid || '';
        const cancel = () => { clearTimeout(timer); };
        ctx.events.on('generation-start', cancel);
        ctx.app.watch(cardId, cancel);
        ctx.events.on('generation-end', () => {
            cancel();
            if (!enabled()) return;
            const card = cardId(), index = latest();
            const message = ctx.app.get('chatHistory')?.[index];
            if (!card || !message) return;
            const id = message.id ?? index, content = String(message.content || '');
            timer = setTimeout(() => {
                const history = ctx.app.get('chatHistory') || [];
                const current = history[index];
                if (!enabled() || cardId() !== card || !current || (current.id ?? index) !== id
                    || index !== history.length - 1 || String(current.content || '') !== content
                    || current.responseError || ctx.app.get('isGenerating')) return;
                if (last?.card === card && last.id === id && last.content === content) return;
                last = { card, id, content };
                try { Promise.resolve(run(index)).catch(error => ctx.log(label, error)); }
                catch (error) { ctx.log(label, error); }
            }, 800);
        });
    }

    const DEFAULTS = { rate: '1', pitch: '1', autoRead: '0', onlyQuotes: '0', skipParens: '0', skipActions: '0' };
    const VOICE_KEY = 'rph_tts_voice'; // 每台设备能用的声音不一样，单独存在本机，不跟云同步
    const LIMIT = 60; // 每次最多念 60 字：Chrome 一次念太久（十几秒以上）会被掐断
    const READING = 'rph-tts-reading';
    const SKIP = 'img,svg,iframe,video,audio,canvas,picture,object,embed,pre,code,table,details,button,input,select,textarea,'
        + 'style,script,noscript,template,sup,[hidden],[aria-hidden="true"],[data-rph-image-frame],.html-card-container';
    const ICON_PLAY = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"></path>';
    const ICON_STOP = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 10a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z"></path>';
    const RANGE_CLASS = 'compact-range w-full h-1.5 bg-primary-100 rounded-lg appearance-none cursor-pointer accent-primary-500';

    RPHubSDK.register({
        id: 'tts-reader', name: '朗读', version: '1.1.1', requiresApi: 4,
        init(ctx) {
            const synth = window.speechSynthesis;
            if (!synth || typeof window.SpeechSynthesisUtterance !== 'function') {
                ctx.ui.addSidebarEntry({ label: '朗读设置', onClick: () => ctx.ui.toast('当前浏览器不支持朗读', { kind: 'warning' }) });
                return;
            }
            const highlight = document.createElement('style');
            highlight.textContent = `.${READING}{background:rgba(250,204,21,.22);border-radius:6px;box-shadow:0 0 0 3px rgba(250,204,21,.22)}`;
            document.head.appendChild(highlight);

            const get = (key) => ctx.storage.get(key) ?? DEFAULTS[key];
            const options = () => ({ onlyQuotes: get('onlyQuotes') === '1', skipParens: get('skipParens') === '1', skipActions: get('skipActions') === '1' });
            const isChinese = (voice) => /^(zh|cmn|yue)/i.test(voice.lang);

            // 选过就用选过的；没选过挑中文声音里最自然的：在线自然人声（Edge 的晓晓等）> 其他在线声音 > 本机声音。
            function pickVoice() {
                let saved = '';
                try { saved = localStorage.getItem(VOICE_KEY) || ''; } catch (_) { /* storage blocked */ }
                const all = synth.getVoices();
                const chinese = all.filter(isChinese);
                return all.find((voice) => voice.name === saved)
                    || chinese.find((voice) => /natural/i.test(voice.name))
                    || chinese.find((voice) => !voice.localService)
                    || chinese[0] || null;
            }

            // 框的「样子」：标签、类名、样式都一样的，多半是同一条正则换出来的。不读的框按角色卡记。
            const signature = (el) => `${el.tagName.toLowerCase()}|${[...el.classList].filter((name) => name !== READING).sort().join('.')}|${(el.getAttribute('style') || '').replace(/\s+/g, '')}`;
            const boxesKey = () => `skip:${ctx.app.get('currentCharacter')?.uuid || ''}`;
            function skippedBoxes() {
                try { return JSON.parse(ctx.storage.get(boxesKey()) || '[]'); } catch (_) { return []; }
            }

            const plain = (el) => el.textContent.replace(/\s+/g, ' ').trim();
            // 只把带明确属性/状态标签的短块当成状态栏，含数字或冒号的普通叙述保留。
            const looksLikeStatus = (text) => text.length <= 80 && !/[。！？!?，,；;]|\.(?:\s|$)/.test(text)
                && /^(?:好感(?:度)?|信任(?:度)?|体力|精力|生命(?:值)?|魔力|HP|MP|TIME|时间|日期|位置|地点|等级|金钱|余额|状态|SAN|理智|心情)\s*(?:[:：=]\s*\S|[-+]?\d)/i.test(text);

            // 判断文本在当前位置是否处在尚未闭合的引号对白内（用于保护引号里的斜体强调不被当成动作删掉）。
            function insideQuote(text) {
                const openPairs = [['“', '”'], ['「', '」'], ['『', '』']];
                for (const [open, close] of openPairs) {
                    const lastOpen = text.lastIndexOf(open);
                    if (lastOpen >= 0 && lastOpen > text.lastIndexOf(close)) return true;
                }
                const quotes = (text.match(/"/g) || []).length;
                return quotes % 2 === 1;
            }

            function clean(text, opts) {
                text = text.replace(/(?:rph-image-marker|image)###[\s\S]*?###/g, '')
                    .replace(/[ \t\u00a0]+/g, ' ')
                    .replace(/\s*\n\s*/g, '\n');
                if (opts.skipParens) text = text.replace(/（[^）]*）|\([^)\n]*\)/g, '');
                if (opts.skipActions) text = text.replace(/\*[^*\n]+\*/g, '');
                if (opts.onlyQuotes) text = (text.match(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g) || []).join('\n');
                return text.trim();
            }

            // 把正文按块切成段：{ el（所在的块，念的时候标底色）, text }。
            function segments(body) {
                const opts = options();
                const skipped = new Set(skippedBoxes().map((box) => box.key));
                const list = [];
                let last = null;
                const visit = (node, block) => {
                    if (node.nodeType === Node.TEXT_NODE) {
                        if (last?.el !== block) list.push(last = { el: block, text: '' });
                        last.text += node.nodeValue;
                        return;
                    }
                    if (node.nodeType !== Node.ELEMENT_NODE || node.matches(SKIP) || skipped.has(signature(node))) return;
                    if (opts.skipActions && node.matches('em, i') && !(last?.el === block && insideQuote(last.text))) return;
                    if (node.tagName === 'BR') {
                        if (last) last.text += '\n';
                        return;
                    }
                    const style = getComputedStyle(node);
                    if (style.display === 'none' || style.visibility === 'hidden') return;
                    const isBlock = !style.display.startsWith('inline');
                    if (isBlock && looksLikeStatus(plain(node))) return;
                    node.childNodes.forEach((child) => visit(child, isBlock ? node : block));
                };
                body.childNodes.forEach((child) => visit(child, body));
                return list.map((item) => ({ el: item.el, text: clean(item.text, opts) })).filter((item) => item.text);
            }

            // 最新回复里带样式的框，给设置里按卡开关；像状态栏的本来就跳过，不列。
            function boxKinds(body) {
                const kinds = new Map();
                for (const el of body.querySelectorAll('[class], [style], blockquote')) {
                    const key = signature(el);
                    const text = plain(el);
                    if (el.closest(SKIP) || (key.endsWith('||') && el.tagName !== 'BLOCKQUOTE') || !text || looksLikeStatus(text)) continue;
                    if (!kinds.has(key)) kinds.set(key, { key, sample: text.length > 24 ? `${text.slice(0, 24)}…` : text });
                }
                return [...kinds.values()];
            }

            // 按段落、句子切成不超过 LIMIT 字的小段（保留句首省略号、支持英文句号）；太长的句子再按逗号切。
            function splitText(text) {
                const out = [];
                for (const paragraph of text.split('\n')) {
                    let current = '';
                    const sentences = paragraph.match(/(?:[^。！？!?….]+|\.(?!\s|$)|…+)+[。！？!?…”」』"]*(?:\.(?=\s|$)[”"]?)?/g) || (paragraph ? [paragraph] : []);
                    for (const sentence of sentences) {
                        for (const piece of sentence.length > LIMIT ? sentence.match(/[^，,；;、]+[，,；;、]*/g) || [sentence] : [sentence]) {
                            for (let i = 0; i < piece.length; i += LIMIT) {
                                const part = piece.slice(i, i + LIMIT);
                                if (current && (current + part).length > LIMIT) {
                                    out.push(current);
                                    current = '';
                                }
                                current += part;
                            }
                        }
                    }
                    if (current.trim()) out.push(current);
                }
                return out.map((item) => item.trim()).filter(Boolean);
            }

            let session = null; // 正在念的：{ index（第几条消息，试听时为 null）, stopped }
            function stop() {
                if (session) session.stopped = true;
                session = null;
                synth.cancel();
                refreshButtons();
            }

            function speakPart(text, voice, current) {
                return new Promise((resolve) => {
                    let settled = false;
                    const finish = () => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        utterance.onend = utterance.onerror = null;
                        resolve();
                    };
                    const utterance = new SpeechSynthesisUtterance(text);
                    utterance.lang = voice?.lang || 'zh-CN';
                    if (voice) utterance.voice = voice;
                    utterance.rate = Number(get('rate')) || 1;
                    utterance.pitch = Number(get('pitch')) || 1;
                    // 有的浏览器偶尔不发结束事件，超时后先 cancel 清掉卡住的队列项，免得后面的句子一直排队不动。
                    const timer = setTimeout(() => {
                        if (!settled && !current.stopped) {
                            try { synth.cancel(); } catch (_) { /* ignore */ }
                        }
                        finish();
                    }, 3000 + text.length * 600 / utterance.rate);
                    utterance.onend = utterance.onerror = finish;
                    current.utterance = utterance; // 留着引用：Chrome 会回收没人引用的句子，结束事件就不来了
                    synth.speak(utterance);
                });
            }

            async function speak(list, index) {
                stop();
                // 通知其他语音插件（如「角色语音」）停下，避免同时出声。
                try { window.dispatchEvent(new CustomEvent('rph:voice-start', { detail: { source: 'tts-reader' } })); } catch (_) { /* ignore */ }
                const current = session = { index, stopped: false };
                refreshButtons();
                const voice = pickVoice();
                for (const { el, text } of list) {
                    el?.classList.add(READING);
                    try {
                        for (const part of splitText(text)) {
                            if (current.stopped) break;
                            await speakPart(part, voice, current);
                        }
                    } finally {
                        el?.classList.remove(READING);
                    }
                    if (current.stopped) return;
                }
                if (session === current) {
                    session = null;
                    refreshButtons();
                }
            }

            const messageBody = (index) => document.querySelector(`[data-chat-index="${index}"] .message-content-wrapper > .markdown-body`);
            function startReading(index) {
                const body = messageBody(index);
                const list = body ? segments(body) : [];
                if (!list.length) return ctx.ui.toast('这条消息没有可朗读的文字', { kind: 'info' });
                speak(list, index).catch((error) => ctx.log('朗读失败', error));
            }
            const toggleReading = (index) => (session?.index === index ? stop() : startReading(index));
            const lastReplyIndex = () => (ctx.app.get('chatHistory') || []).findLastIndex((message) => message?.role === 'assistant');

            // 每条 AI 回复下方那排按钮里加一个「朗读」，念的时候变成「停止朗读」。
            function decorate(row) {
                if (row.dataset.role !== 'assistant') return;
                const bar = row.querySelector('.message-action-bar');
                if (!bar) return;
                let button = bar.querySelector('[data-rph-tts]');
                if (!button) {
                    button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'message-action-button';
                    button.dataset.rphTts = '';
                    button.innerHTML = '<svg class="w-3.5 h-3.5 md:w-4 md:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"></svg>';
                    button.addEventListener('click', () => toggleReading(Number(button.closest('[data-chat-index]').dataset.chatIndex)));
                    bar.prepend(button);
                }
                const active = session?.index === Number(row.dataset.chatIndex);
                button.title = active ? '停止朗读' : '朗读';
                button.setAttribute('aria-label', button.title);
                const icon = active ? ICON_STOP : ICON_PLAY;
                if (button.firstChild.innerHTML !== icon) button.firstChild.innerHTML = icon;
            }
            function refreshButtons() {
                document.querySelectorAll('[data-chat-index][data-role="assistant"]').forEach(decorate);
                // 「插件」菜单里那一项，念的时候也变成「停止朗读」。旧版页面没有这个菜单，按钮只放得下两个字，不动它。
                const item = document.querySelector('.rph-composer-menu [data-rph-workshop-composer-button="tts-reader"]');
                if (item) item.textContent = session ? '停止朗读' : '朗读最新回复';
            }

            ctx.events.on('chat-mutation', ({ dirtyRows }) => {
                try { dirtyRows.forEach(decorate); } catch (error) { ctx.log('朗读按钮没加上', error); }
            });
            ctx.events.on('generation-start', () => {
                try { if (session) stop(); } catch (error) { ctx.log('停止朗读失败', error); }
            });
            onReplyReady(ctx, {
                enabled: () => get('autoRead') === '1', latest: lastReplyIndex,
                run: startReading, label: '自动朗读失败'
            });

            ctx.app.watch(() => ctx.app.get('currentCharacter')?.uuid, () => { if (session) stop(); });
            addEventListener('pagehide', () => { if (session) stop(); });
            addEventListener('rph:voice-start', (event) => {
                if (event?.detail?.source && event.detail.source !== 'tts-reader' && session) stop();
            });
            refreshButtons();

            ctx.ui.addComposerButton({
                label: '朗读最新回复',
                text: '朗读',
                onClick() {
                    if (session) return stop();
                    const index = lastReplyIndex();
                    if (index < 0) return ctx.ui.toast('暂无 AI 回复', { kind: 'info' });
                    startReading(index);
                }
            });

                // 把原生下拉框换成 RPH 自己的下拉框（展开的列表、深色模式都和原生设置页一样）。值还在隐藏的 <select> 里，
    // 别的代码照旧读写 .value、监听 change；选项或选中项变了会自己跟上。页面没有这个组件（旧版 RPH）时保持原生下拉框。
    // 按钮带两个样式类：放在官方设置页里时 settings-control 生效，和旁边官方的下拉框一个样子；放在插件面板里时用 rph-ui-input。
    function styledSelect(select) {
        const Component = window.RPHubCustomSelect;
        const Vue = globalThis.Vue;
        if (!select || !Component || !Vue?.createApp) return { unmount() {} };
        const view = Vue.reactive({ value: '', options: [] });
        const sync = () => Object.assign(view, {
            value: select.value,
            options: [...select.options].map((option) => ({ value: option.value, label: option.textContent, disabled: option.disabled }))
        });
        const host = document.createElement('div');
        const app = Vue.createApp({
            render: () => Vue.h(Component, {
                modelValue: view.value, options: view.options, buttonClass: 'settings-control rph-ui-input', menuClass: 'text-sm',
                'onUpdate:modelValue': (value) => {
                    select.value = value;
                    sync();
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                }
            })
        });
        app.mount(host);
        select.hidden = true;
        select.after(host);
        const observer = new MutationObserver(sync);
        observer.observe(select, { childList: true, subtree: true, attributes: true });
        sync();
        return {
            unmount() {
                observer.disconnect();
                app.unmount();
            }
        };
    }


            let cleanupPanel = null;
            ctx.ui.addSidebarEntry({
                label: '朗读设置',
                onClick() {
                    ctx.ui.openPanel({
                        title: '朗读',
                        render(body) {
                            cleanupPanel?.();
                            cleanupPanel = null;
                            // 样式类名见 WORKSHOP-MOD-GUIDE.md「面板样式」，跟随页面主题和深色模式。
                            const toggle = (attrs, label) => `<div class="rph-ui-field"><label class="rph-ui-check" style="white-space:normal"><input type="checkbox" class="settings-toggle-input sr-only" ${attrs}><span class="settings-toggle"></span><span>${label}</span></label></div>`;
                            const range = (key, label) => `<label class="rph-ui-field"><span>${label} <span data-show="${key}"></span></span><input type="range" min="0.5" max="2" step="0.1" class="${RANGE_CLASS}" data-k="${key}"></label>`;
                            body.innerHTML = `
                                <div class="rph-ui-field"><span>声音</span><select class="rph-ui-input" data-voice></select></div>
                                <p class="rph-ui-muted">声音选择仅保存在本设备，中文声音优先排在前面，也可选其他语言声音；电脑上使用 Edge 浏览器可选用微软自然语音。</p>
                                ${range('rate', '语速')}
                                ${range('pitch', '音调')}
                                ${toggle('data-k="autoRead"', '自动朗读')}
                                ${toggle('data-k="onlyQuotes"', '仅朗读引号内的对白')}
                                ${toggle('data-k="skipParens"', '跳过括号内容')}
                                ${toggle('data-k="skipActions"', '跳过星号动作（斜体）')}
                                <section class="rph-ui-section">
                                    <h3>带样式的框（仅当前角色卡）</h3>
                                    <p class="rph-ui-muted">以下为最新回复中的框，关闭后不再朗读同类框。</p>
                                    <div data-boxes></div>
                                </section>
                                <div class="rph-ui-actions">
                                    <button type="button" class="modal-secondary-button rph-ui-button" data-preview>预览朗读内容</button>
                                    <button type="button" class="modal-primary-button rph-ui-button" data-try>试听</button>
                                </div>
                                <div class="rph-ui-note" data-preview-text hidden style="white-space:pre-wrap;max-height:40vh;overflow:auto"></div>`;

                            const select = body.querySelector('[data-voice]');
                            const fillVoices = () => {
                                if (!select.isConnected && select.options.length) return synth.removeEventListener?.('voiceschanged', fillVoices);
                                const all = synth.getVoices();
                                // 中文声音排在前面，其余语言声音保留，方便外语角色卡选用。
                                const list = [...all].sort((a, b) => Number(isChinese(b)) - Number(isChinese(a)));
                                const current = pickVoice();
                                select.innerHTML = '';
                                if (!list.length) select.appendChild(new Option('暂无可用声音', ''));
                                list.forEach((voice) => select.appendChild(new Option(`${voice.name}（${voice.lang}）`, voice.name, false, voice === current)));
                            };
                            fillVoices();
                            synth.addEventListener?.('voiceschanged', fillVoices);
                            const voiceSelect = styledSelect(select);
                            select.onchange = () => {
                                try { localStorage.setItem(VOICE_KEY, select.value); } catch (_) { /* storage blocked */ }
                            };

                            body.querySelectorAll('[data-k]').forEach((field) => {
                                const key = field.dataset.k;
                                const show = body.querySelector(`[data-show="${key}"]`);
                                const paint = () => { if (show) show.textContent = `${Number(field.value).toFixed(1)}×`; };
                                if (field.type === 'checkbox') field.checked = get(key) === '1'; else field.value = get(key);
                                paint();
                                field.oninput = paint;
                                field.onchange = () => ctx.storage.set(key, field.type === 'checkbox' ? (field.checked ? '1' : '0') : field.value);
                            });

                            const latest = () => {
                                const index = lastReplyIndex();
                                return index < 0 ? null : messageBody(index);
                            };
                            // 最新回复里的框，加上以前关掉、这次没出现的，都能在这里改回来。
                            const saved = skippedBoxes();
                            const kinds = latest() ? boxKinds(latest()) : [];
                            saved.forEach((box) => { if (!kinds.some((kind) => kind.key === box.key)) kinds.push(box); });
                            const boxes = body.querySelector('[data-boxes]');
                            boxes.innerHTML = kinds.length ? kinds.map((_, i) => toggle(`data-box="${i}"`, '')).join('') : '<p class="rph-ui-muted">暂无带样式的框。</p>';
                            kinds.forEach((kind, i) => {
                                const input = boxes.querySelector(`[data-box="${i}"]`);
                                input.nextElementSibling.nextElementSibling.textContent = kind.sample;
                                input.checked = !saved.some((box) => box.key === kind.key);
                                input.onchange = () => {
                                    const rest = skippedBoxes().filter((box) => box.key !== kind.key);
                                    ctx.storage.set(boxesKey(), JSON.stringify(input.checked ? rest : [...rest, kind]));
                                };
                            });

                            const preview = body.querySelector('[data-preview-text]');
                            body.querySelector('[data-preview]').onclick = () => {
                                const message = latest();
                                preview.textContent = message ? (segments(message).map((item) => item.text).join('\n') || '最新回复里没有可朗读的文字。') : '暂无 AI 回复，或最新回复不在当前页面。';
                                preview.hidden = false;
                            };
                            body.querySelector('[data-try]').onclick = () => speak([{ el: null, text: '你好，这是朗读的试听。语速和音调可以在上面调整。' }], null).catch((error) => ctx.log('试听失败', error));
                            let cleaned = false;
                            const cleanup = () => {
                                if (cleaned) return;
                                cleaned = true;
                                closeObserver.disconnect();
                                synth.removeEventListener?.('voiceschanged', fillVoices);
                                voiceSelect.unmount();
                                if (cleanupPanel === cleanup) cleanupPanel = null;
                            };
                            const closeObserver = new MutationObserver(() => {
                                if (!body.isConnected) cleanup();
                            });
                            closeObserver.observe(document.body, { childList: true });
                            cleanupPanel = cleanup;
                        }
                    });
                }
            });
        }
    });
})();
