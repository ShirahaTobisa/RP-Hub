// 多供应商模型：同时启用几个 AI 供应商。在 RPH 设置里选模型时，列出所有已启用供应商的模型（旁边标出供应商）；
// 选了哪个模型，请求就自动发到它所在的供应商，地址和密钥跟着换。RPH 设置里当前选的供应商（主供应商）自动包含、最优先。
// 只改发往主供应商地址的请求（聊天、记忆总结与向量、UI 分析、识图，以及角色卡生成页、小说页里的请求）；
// 被别的插件（如柳贯一分流）改到其他地址的请求不动。同名模型按面板里的顺序，取排在前面的供应商。
// 聊天主模型从三个槽位加到五个；多出的两个存在官方设置里，名字和柳贯一的五槽一样，两边换着用不用重选。
RPHubSDK.register({
    id: 'multi-provider', name: '多供应商模型', version: '1.1.0', requiresApi: 6,
    beforeMount({ options, root }) {
        const swap = (text, pairs) => pairs.reduce((result, [from, to]) => {
            if (result.split(from).length !== 2) throw new Error('官方代码对不上：' + from);
            return result.replace(from, () => to);
        }, text);
        try {
            // 柳贯一自带五槽，开着时由它来改。
            if (JSON.parse(localStorage.getItem('rp_hub_workshop_modules_v1') || '[]').some((entry) => entry.id === 'liuguanyi' && entry.enabled)) return;
            const setup = swap(String(options.setup), [
                ['fastModel: DEFAULT_API_CONFIG.fastModel', "fastModel: DEFAULT_API_CONFIG.fastModel, fourthModel: '', fifthModel: ''"],
                ['if (newModel !== settings.fastModel && newModel !== settings.balancedModel) {', 'if (!chatModelSlots.value.some(slot => slot.model === newModel)) {'],
                ['if (newModel === settings.fastModel) {', "if (newModel && newModel === settings.fourthModel) {\n                currentModelMode.value = 'fourth';\n            } else if (newModel && newModel === settings.fifthModel) {\n                currentModelMode.value = 'fifth';\n            } else if (newModel === settings.fastModel) {"],
                ["{ mode: 'fast', model: settings.fastModel }", "{ mode: 'fast', model: settings.fastModel }, { mode: 'fourth', model: settings.fourthModel }, { mode: 'fifth', model: settings.fifthModel }"],
                ['const [qualityModel, balancedModel, fastModel] = models;', "const [qualityModel, balancedModel, fastModel, fourthModel, fifthModel] = models;\n            settings.fourthModel = fourthModel || '';\n            settings.fifthModel = fifthModel || '';"]
            ]);
            const html = swap(root.innerHTML, [
                ['settings.balancedModel, settings.fastModel]"', 'settings.balancedModel, settings.fastModel, settings.fourthModel, settings.fifthModel]"'],
                ['settings.fastModel].filter(Boolean).length', 'settings.fastModel, settings.fourthModel, settings.fifthModel].filter(Boolean).length'],
                ['/ 3 个槽位', '/ 5 个槽位']
            ]);
            const compiled = (0, eval)(`(${setup.replace(/^setup\s*\(/, 'function setup(')})`);
            const modal = window.RPHubComponents.ModelSelectorModal;
            modal.watch = { ...modal.watch, show(visible) {
                if (!visible || this.target !== 'quickModels') return;
                this.activeSlot = 0;
                this.draftSlotModels = this.slotModels.map((model) => model || '');
            } };
            options.setup = compiled;
            root.innerHTML = html;
        } catch (error) { console.warn('[多供应商模型] 五个槽位未启用，保留官方三个', error); }
    },
    init(ctx) {
        'use strict';
        const read = (key, fallback) => { try { return JSON.parse(ctx.storage.get(key)) ?? fallback; } catch (_) { return fallback; } };
        const write = (key, value) => {
            try { ctx.storage.set(key, JSON.stringify(value)); } catch (error) { ctx.log?.('save failed', key, error); }
        };
        // enabled：启用的供应商 id（按优先顺序）；custom：在插件里添加的供应商；routes：模型 → 供应商 id（拉模型列表时生成）。
        let enabled = read('enabled', []);
        let custom = read('custom', []);
        let routes = read('routes', {});
        // 名称照 RPH 设置页：聊天主模型的三个槽位、变量分析模型；识图模型是旧版 RPH 的。
        const SLOTS = [['qualityModel', '聊天主模型（槽位 1）'], ['balancedModel', '聊天主模型（槽位 2）'], ['fastModel', '聊天主模型（槽位 3）'], ['fourthModel', '聊天主模型（槽位 4）'], ['fifthModel', '聊天主模型（槽位 5）'], ['visionModel', '识图模型'], ['uiTemplateModel', '变量分析模型']];

        const settings = () => ctx.app.get('settings') || {};
        const endpoint = (base, path) => {
            const root = String(base || '').replace(/\/+$/, '');
            return `${/\/v1$/i.test(root) ? root : `${root}/v1`}/${path}`;
        };
        const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

        // 可选的供应商：RPH 内置的、RPH 的“自定义”、在插件里添加的。内置和“自定义”的密钥用 RPH 设置里存的那份。
        function allProviders() {
            const s = settings();
            const keys = s.apiProviderKeys || {};
            return [
                ...(ctx.app.get('apiProviderOptions') || []).map((p) => ({ id: p.id, name: p.name, url: p.apiUrl, key: keys[p.id] || '', kind: 'builtin' })),
                { id: 'custom', name: 'RPH 自定义', url: s.customApiUrl || '', key: keys.custom || '', kind: 'rph-custom' },
                ...custom.map((p) => ({ ...p, kind: 'plugin' }))
            ];
        }

        function mainProvider() {
            const s = settings();
            const known = allProviders().find((p) => p.id === s.apiProviderId);
            return { id: s.apiProviderId || 'main', name: known?.name || '主供应商', url: s.apiUrl || '', key: s.apiKey || '', kind: 'main' };
        }

        // 参与列模型和转发的供应商：主供应商在最前，其后是启用了、地址和密钥都填了的。
        function activeProviders() {
            const main = mainProvider();
            const list = [main];
            const providers = allProviders();
            for (const id of enabled) {
                const provider = providers.find((item) => item.id === id);
                if (provider && provider.id !== main.id && provider.url && provider.key) list.push(provider);
            }
            return list;
        }

        // 换成目标供应商的密钥；转成普通对象，嵌入页面（另一个窗口）里的请求也能直接用。
        function withKey(headers, key) {
            const out = {};
            new Headers(headers || {}).forEach((value, name) => { out[name] = value; });
            out.authorization = `Bearer ${key}`;
            return out;
        }

        async function readModels(response) {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const body = await response.json();
            return Array.isArray(body?.data) ? body.data : [];
        }

        // RPH 拉主供应商的模型列表时，同时拉其他已启用供应商的，合并后交回；同名模型取排在前面的供应商。
        async function mergeModels(win, nativeFetch, input, init, providers) {
            const mainResponse = await Reflect.apply(nativeFetch, win, [input, init]);
            const lists = await Promise.all(providers.map((provider, index) => (index === 0
                ? readModels(mainResponse.clone())
                : Reflect.apply(nativeFetch, win, [endpoint(provider.url, 'models'), { headers: { authorization: `Bearer ${provider.key}` }, signal: init?.signal }]).then(readModels))
                .then((models) => ({ models }), (error) => ({ models: [], error }))));
            const failed = providers.map((provider, index) => (lists[index].error ? `${provider.name}（${lists[index].error.message}）` : '')).filter(Boolean);
            if (failed.length) ctx.ui.toast(`获取模型列表失败：${failed.join('、')}`, { kind: 'warning' });
            if (lists.every((list) => !list.models.length)) return mainResponse;
            const seen = new Set();
            const data = [];
            const next = {};
            providers.forEach((provider, index) => {
                for (const model of lists[index].models) {
                    const id = String(model?.id || '');
                    if (!id || seen.has(id)) continue;
                    seen.add(id);
                    data.push(model);
                    next[id] = provider.id;
                }
            });
            routes = next;
            write('routes', routes);
            return new win.Response(JSON.stringify({ object: 'list', data }), { status: 200, headers: { 'content-type': 'application/json' } });
        }

        function installRouter(win) {
            if (!win?.fetch || win.fetch.__multiProvider) return;
            const nativeFetch = win.fetch;
            const routed = async function (input, init) {
                if (typeof input !== 'string') return Reflect.apply(nativeFetch, this, [input, init]);
                const providers = activeProviders();
                const base = providers[0].url ? endpoint(providers[0].url, '') : '';
                if (providers.length < 2 || !base || !input.startsWith(base)) return Reflect.apply(nativeFetch, this, [input, init]);
                const path = input.slice(base.length).split('?')[0];
                if (path === 'models' && String(init?.method || 'GET').toUpperCase() === 'GET') return mergeModels(win, nativeFetch, input, init, providers);
                if ((path === 'chat/completions' || path === 'embeddings') && typeof init?.body === 'string') {
                    let model = '';
                    try { model = String(JSON.parse(init.body)?.model || ''); } catch (_) { /* 不是 JSON 就原样发 */ }
                    const target = providers.find((provider, index) => index > 0 && provider.id === routes[model]);
                    if (target) return Reflect.apply(nativeFetch, this, [endpoint(target.url, path), { ...init, headers: withKey(init.headers, target.key) }]);
                }
                return Reflect.apply(nativeFetch, this, [input, init]);
            };
            routed.__multiProvider = true;
            win.fetch = routed;
        }

        // 快捷面板里的选中底色按三个槽位算高度，五个时改算法。
        ctx.ui.addStyle?.('.chat-model-slots:has(> button:nth-of-type(5)) > .segmented-switch__indicator { height: calc((100% - 2rem) / 5); }');

        installRouter(window);
        // 角色卡生成页、小说页是同源的嵌入页面，加载后会先给主页面发消息；收到时把它们的请求也接管。
        window.addEventListener('message', (event) => {
            if (!event.source || event.source === window) return;
            try { installRouter(event.source); } catch (_) { /* 别的网站的嵌入页面，不管 */ }
        });

        // 模型选择框里，在每个模型旁标出供应商。
        let badgeObserver = null;
        function decorate() {
            const providers = activeProviders();
            const names = new Map(providers.length > 1 ? providers.map((provider) => [provider.id, provider.name]) : []);
            for (const button of document.querySelectorAll('button[aria-label][aria-pressed]')) {
                const name = names.get(routes[button.getAttribute('aria-label')]);
                const existing = button.querySelector('[data-multi-provider]');
                if (!name) { existing?.remove(); continue; }
                if (existing?.textContent === name) continue;
                const badge = existing || document.createElement('span');
                badge.dataset.multiProvider = '';
                badge.className = 'rph-ui-muted';
                badge.style.cssText = 'flex-shrink:0;margin-left:6px;padding:1px 7px;border:1px solid currentColor;border-radius:999px;font-size:11px;line-height:1.5;opacity:.8;';
                badge.textContent = name;
                if (!existing) (button.querySelector('span') || button.firstChild)?.after(badge);
            }
        }
        ctx.app.watch(() => ctx.app.get('showModelSelector'), (open) => {
            badgeObserver?.disconnect();
            badgeObserver = null;
            if (!open) return;
            requestAnimationFrame(decorate);
            badgeObserver = new MutationObserver(decorate);
            badgeObserver.observe(document.body, { childList: true, subtree: true });
        });

        // 关掉供应商时：还在用它的模型的模型位要重新选，否则请求会改发到主供应商。
        function slotsUsing(providerId) {
            const s = settings();
            const memory = ctx.app.get('memorySettings') || {};
            return [...SLOTS.map(([key, label]) => [s[key], label]), [memory.classicModel, '记忆总结模型'], [memory.embeddingModel, '记忆向量模型']]
                .filter(([model]) => model && routes[model] === providerId).map(([, label]) => label);
        }

        function openPanel() {
            ctx.ui.openPanel({
                title: '多供应商模型',
                render(body) {
                    const draw = () => {
                        const main = mainProvider();
                        const providers = allProviders().filter((provider) => provider.id !== main.id);
                        const order = (provider) => { const index = enabled.indexOf(provider.id); return index < 0 ? Infinity : index; };
                        providers.sort((left, right) => order(left) - order(right));
                        const counts = {};
                        for (const id of Object.values(routes)) counts[id] = (counts[id] || 0) + 1;
                        body.innerHTML = `
                            <p class="rph-ui-note">已启用供应商的模型会合并到模型列表中，修改后请在「设置」中点击「刷新可用模型列表」。</p>
                            <p class="rph-ui-muted">主供应商：<b>${escapeHtml(main.name)}</b>（在「设置」中选择）${counts[main.id] ? ` · ${counts[main.id]} 个模型` : ''}</p>
                            ${providers.map((provider) => {
                                const on = enabled.includes(provider.id);
                                return `<div class="rph-ui-row" data-provider="${escapeHtml(provider.id)}">
                                    <div class="rph-ui-row-main">
                                        <b>${escapeHtml(provider.name)}</b>${on && counts[provider.id] ? ` <span class="rph-ui-muted">· ${counts[provider.id]} 个模型</span>` : ''}
                                        <div class="rph-ui-muted">${escapeHtml(provider.url || '未填写地址，请在「设置」中选择「自定义」后填写')}</div>
                                        <input class="rph-ui-input" type="password" data-key placeholder="API 密钥" value="${escapeHtml(provider.key)}" style="margin-top:6px">
                                    </div>
                                    <div class="rph-ui-actions">
                                        ${enabled.indexOf(provider.id) > 0 ? '<button type="button" class="modal-secondary-button rph-ui-button" data-act="up" title="同名模型优先使用排在前面的供应商">上移</button>' : ''}
                                        ${provider.kind === 'plugin' ? '<button type="button" class="modal-secondary-button rph-ui-button rph-ui-danger" data-act="delete">删除</button>' : ''}
                                        <label class="rph-ui-check"><input type="checkbox" class="settings-toggle-input sr-only" data-act="toggle" ${on ? 'checked' : ''}><span class="settings-toggle"></span><span>启用</span></label>
                                    </div>
                                </div>`;
                            }).join('')}
                            <section class="rph-ui-section" style="margin-top:16px">
                                <h3>添加供应商</h3>
                                <label class="rph-ui-field">名称<input class="rph-ui-input" data-new="name" placeholder="例如：我的中转站"></label>
                                <label class="rph-ui-field">API 地址<input class="rph-ui-input" data-new="url" placeholder="https://example.com/v1"></label>
                                <label class="rph-ui-field">API 密钥<input class="rph-ui-input" type="password" data-new="key"></label>
                                <div class="rph-ui-actions"><button type="button" class="modal-primary-button rph-ui-button" data-act="add">添加并启用</button></div>
                            </section>`;
                        for (const row of body.querySelectorAll('[data-provider]')) {
                            const provider = providers.find((item) => item.id === row.dataset.provider);
                            row.querySelector('[data-key]').onchange = (event) => {
                                const key = event.target.value.trim();
                                if (provider.kind === 'plugin') {
                                    custom = custom.map((item) => (item.id === provider.id ? { ...item, key } : item));
                                    write('custom', custom);
                                } else {
                                    const s = settings();
                                    s.apiProviderKeys = { ...(s.apiProviderKeys || {}), [provider.id]: key };
                                }
                                ctx.ui.toast(`已保存「${provider.name}」的密钥`, { kind: 'success' });
                            };
                            row.querySelector('[data-act="toggle"]').onchange = (event) => {
                                if (event.target.checked) {
                                    if (!provider.url || !(row.querySelector('[data-key]').value.trim())) {
                                        event.target.checked = false;
                                        return ctx.ui.toast(`请先填写「${provider.name}」的${provider.url ? '密钥' : '地址'}`, { kind: 'warning' });
                                    }
                                    enabled = [...enabled.filter((id) => id !== provider.id), provider.id];
                                } else {
                                    const using = slotsUsing(provider.id);
                                    enabled = enabled.filter((id) => id !== provider.id);
                                    if (using.length) ctx.ui.toast(`已停用「${provider.name}」，${using.join('、')}将改用主供应商，请在「设置」中重新选择模型`, { kind: 'warning' });
                                }
                                write('enabled', enabled);
                                draw();
                            };
                            const up = row.querySelector('[data-act="up"]');
                            if (up) up.onclick = () => {
                                const index = enabled.indexOf(provider.id);
                                if (index > 0) [enabled[index - 1], enabled[index]] = [enabled[index], enabled[index - 1]];
                                write('enabled', enabled);
                                draw();
                            };
                            const remove = row.querySelector('[data-act="delete"]');
                            if (remove) remove.onclick = async () => {
                                if (!await window.RPHubUI.confirm({ title: '删除供应商', message: `「${provider.name}」及其密钥将被删除。`, confirmText: '删除', danger: true })) return;
                                custom = custom.filter((item) => item.id !== provider.id);
                                enabled = enabled.filter((id) => id !== provider.id);
                                write('custom', custom);
                                write('enabled', enabled);
                                draw();
                            };
                        }
                        body.querySelector('[data-act="add"]').onclick = () => {
                            const value = (name) => body.querySelector(`[data-new="${name}"]`).value.trim();
                            const name = value('name');
                            const url = value('url').replace(/\/+$/, '');
                            const key = value('key');
                            if (!name || !/^https?:\/\//.test(url) || !key) return ctx.ui.toast('请填写名称、地址和密钥，地址需以 http:// 或 https:// 开头', { kind: 'warning' });
                            const id = `p-${Date.now().toString(36)}`;
                            custom = [...custom, { id, name, url, key }];
                            enabled = [...enabled, id];
                            write('custom', custom);
                            write('enabled', enabled);
                            ctx.ui.toast(`已添加并启用「${name}」，刷新模型列表后即可选择`, { kind: 'success' });
                            draw();
                        };
                    };
                    draw();
                }
            });
        }

        ctx.ui.addSidebarEntry({ label: '多供应商模型', onClick: openPanel });
    }
});
