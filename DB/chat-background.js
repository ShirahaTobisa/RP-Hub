// 后台生成：切到其他应用后，回复由站点的后台服务继续接收，回到原对话补收。设置页开关开着时由模块管理当内置模块加载，同时取消主聊天的前端超时。
// 取消主聊天超时的功能参考柳贯一增强 v20.5.9（作者苏萝萝）。
(() => {
    'use strict';
    let mounted = false, mountError, backgroundError;
    RPHubSDK.register({
        id: 'chat-background', name: '后台生成', version: '1.0.0', requiresApi: 10, hooks: true,
        beforeMount({ options }) {
            try {
                let source = String(options.setup);
                // 官方已在 app.js 顶层解构客户端；柳贯一可能已把它改成从 window 取。
                const call = /return ((?:window\.RPHubApiClient\.)?requestChatCompletion)\(\{/g;
                if (source.match(call)?.length !== 1) throw new Error('与当前官方版本不兼容');
                source = source.replace(call, 'return (options.rphChatNoTimeout || $1)({');
                // 后台补收仍走官方生成流程，只补上任务归属和存盘标记。
                try {
                    const patches = [
                        ['const responseResult = await requestTrackedChatCompletion({',
                            'const responseResult = await requestTrackedChatCompletion({ rphBackgroundGeneration: options.rphBackgroundGeneration,'],
                        [/const createAssistantMessage = [\s\S]*?id: generateUUID\(\),/,
                            match => match.replace('id: generateUUID(),', 'id: options.rphBackgroundGeneration?.messageId || generateUUID(),')],
                        [/collapseActiveNativeReasoning\(\);\s*await saveChatHistoryNow\(\);/,
                            'collapseActiveNativeReasoning();\n                options.rphBackgroundGeneration?.beforeSave(assistantMessage);\n                const rphBackgroundSaved = await saveChatHistoryNow();\n                await options.rphBackgroundGeneration?.afterSave(rphBackgroundSaved);'],
                        [/if \(memorySettings.enabled && memorySettings.mode === MEMORY_MODE_ENHANCED\) \{\s*const recalled/,
                            'if (!options.rphBackgroundGeneration?.recovering && memorySettings.enabled && memorySettings.mode === MEMORY_MODE_ENHANCED) {\n                    const recalled']
                    ];
                    let patched = source;
                    for (const [pattern, replacement] of patches) {
                        const next = patched.replace(pattern, replacement);
                        if (next === patched) throw new Error('与当前官方版本不兼容');
                        patched = next;
                    }
                    source = patched;
                    // 在分流等插件安装 fetch 包装之前接管最后一层；它们选好的地址和密钥仍然生效。
                    const nativeFetch = window.fetch;
                    window.fetch = function (input, init) {
                        if (!init?.rphBackgroundFetch) return Reflect.apply(nativeFetch, this, [input, init]);
                        const { rphBackgroundFetch, ...options } = init;
                        return rphBackgroundFetch(input, options);
                    };
                } catch (error) { backgroundError = error; }
                if (/^setup\s*\(/.test(source)) source = 'function ' + source;
                options.setup = (0, eval)('(' + source + ')');
                mounted = true;
            } catch (error) { mountError = error; }
        },
        async init(ctx) {
            try {
                if (mountError) throw mountError;
                if (!mounted) return;
                if (!ctx.hooks.has('requestTrackedChatCompletion')) throw new Error('与当前官方版本不兼容');
                const apiUrl = new URL('assets/js/api-utils.js', document.baseURI);
                const loaded = Array.from(document.scripts).find(script => script.src.startsWith(apiUrl.href + '?v='));
                const response = await fetch(loaded?.src || apiUrl.href + '?v=' + Date.now());
                if (!response.ok) throw new Error('HTTP ' + response.status);
                let source = await response.text();
                const timer = /timer = setTimeout\(\(\) => \{ timedOut = true; controller\.abort\(\); \}, (?:options\.timeoutMs \?\? )?120000\);/g;
                const matches = source.match(timer), errorBranch = 'if (!response.ok) {';
                if (matches?.length !== 1 || source.split(errorBranch).length !== 2) {
                    throw new Error('与当前官方版本不兼容');
                }
                // 主聊天等待响应头和成功正文时不计时；HTTP 错误正文仍按官方时限读取。
                source = source.replace(timer, '').replace(errorBranch, errorBranch + '\n            ' + matches[0]);
                // 只为主聊天创建客户端，避免覆盖官方或其他插件持有的客户端。
                const compile = new Function('window', 'fetch', source + '\nreturn window.RPHubApiClient.requestChatCompletion;');
                const client = fetcher => compile({ RPHubUtils: window.RPHubUtils, RPHubCardUtils: window.RPHubCardUtils }, fetcher);
                const request = client((...args) => window.fetch(...args));
                let background;
                try { background = await installBackground(ctx, client); }
                catch (error) { ctx.ui.toast('后台生成启动失败：' + error.message); }
                ctx.hooks.wrap('requestTrackedChatCompletion', (next, options, type) => {
                    if (type !== 'chat' && type !== 'tool_continuation') return next(options, type);
                    return next({ ...options, ...background?.options(options), rphChatNoTimeout: background?.request(options) || request }, type);
                });
            } catch (error) {
                ctx.ui.toast('后台生成启动失败：' + error.message);
                throw error;
            }
        }
    });

    async function installBackground(ctx, client) {
        const endpoint = '/api/rp-chat-jobs';
        const history = () => ctx.app.get('chatHistory') || [];
        const scope = () => JSON.stringify([ctx.app.get('currentCharacter')?.uuid || '', ctx.app.get('currentStoryBranch')?.id || 'main']);
        // 开关在设置页「高级设置」，只记在本机；关掉后不必刷新，下一条消息起不再走后台。
        const enabled = () => localStorage.getItem('rp_hub_sync_chat_background_v1') === '1';
        const clone = value => JSON.parse(JSON.stringify(value));
        // 临时任务不进插件云快照；每项单独保存，多个页面不会覆盖彼此的任务清单。
        const db = await new Promise((resolve, reject) => {
            const request = indexedDB.open('RPHubBackgroundChat', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('jobs', { keyPath: 'id' });
            request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        });
        db.onversionchange = () => db.close();
        const stored = (method, value) => new Promise((resolve, reject) => {
            const transaction = db.transaction('jobs', ['get', 'getAll'].includes(method) ? 'readonly' : 'readwrite');
            const request = transaction.objectStore('jobs')[method](value);
            transaction.oncomplete = () => resolve(request.result); transaction.onabort = transaction.onerror = () => reject(transaction.error || request.error);
        });
        const records = new Map((await stored('getAll')).map(record => [record.id, record]));
        let recovering = false, active = null, preparing = null;
        const persist = record => stored('put', clone(record));
        const remove = async record => { await stored('delete', record.id); records.delete(record.id); };
        const abortError = () => new DOMException('Aborted', 'AbortError');
        const pendingHere = () => [...records.values()].find(record => record.scope === scope() && !record.saved && !record.stopRequested);
        const wait = (ms, signal, generation) => new Promise((resolve, reject) => {
            const finish = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', finish);
                if (generation) generation.retryNow = null;
                if (signal?.aborted) reject(abortError()); else resolve();
            };
            const timer = ms == null ? null : setTimeout(finish, ms);
            if (generation) generation.retryNow = finish;
            if (signal?.aborted) finish(); else signal?.addEventListener('abort', finish, { once: true });
        });
        async function rpc(path, init = {}, job, signal) {
            const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
            const abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            try {
                const response = await fetch(endpoint + path, {
                    ...init, credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
                    headers: { 'content-type': 'application/json',
                        ...init.headers,
                        'x-rp-sync-password': localStorage.getItem('rp_hub_sync_password_v1') || '',
                        ...(job ? { 'x-rph-chat-token': job.token } : {}) }
                }).catch(() => { throw new Error('网络连接失败'); });
                const data = await response.json().catch(() => null);
                if (!response.ok || data?.ok === false) throw Object.assign(new Error(data?.error || '后台生成请求失败（HTTP ' + response.status + '）'), { status: response.status });
                if (!data) throw new Error('后台生成响应不完整');
                return data;
            } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
        }
        async function retry(path, init, generation, signal) {
            const job = generation.record.job, creating = init.method === 'POST';
            let probing = false, delay = 3000;
            for (;;) {
                if (signal?.aborted) throw abortError();
                if (navigator.onLine === false) { await wait(null, signal, generation); continue; }
                if (creating && !probing && Date.now() - job.startedAt > 30 * 60 * 1000) {
                    generation.terminal = true;
                    throw new Error('发送超时，请重新发送');
                }
                try {
                    // 创建请求丢失回包时先查原任务，查询成功就直接复用第一页。
                    if (probing) return await rpc(path + '?offset=0', {}, job, signal);
                    const result = await rpc(path, init, job, signal);
                    return creating ? null : result;
                } catch (error) {
                    if (signal?.aborted) throw abortError();
                    if (probing && error.status === 404) probing = false;
                    else if (error.status && error.status < 500 && ![408, 429].includes(error.status)) {
                        if (creating && !probing) generation.terminal = true;
                        throw error;
                    } else if (creating && !probing) {
                        probing = true;
                        continue;
                    }
                    await wait(delay, signal, generation);
                    delay = Math.min(delay * 2, 300000);
                }
            }
        }
        async function checkService() {
            if (!localStorage.getItem('rp_hub_sync_password_v1')) throw new Error('请先在云同步中填写同步密码');
            const result = await rpc('');
            if (result.available !== true) throw new Error('站点未安装后台生成服务，请新建令牌后到分发站「一键部署」重新部署');
        }
        async function stop(record) {
            // 先结束本机补收；通知后台失败时只保留重试记录，不再占用这段对话。
            record.stopRequested = true;
            record.stopError = '';
            await persist(record);
            if (!record.job) return;
            try {
                try { await rpc('/' + record.job.id + '/stop', { method: 'POST' }, record.job); }
                catch (error) { if (error.status !== 404) throw error; }
                record.stopAcknowledged = true;
                if (record.saved || active?.record !== record) await remove(record); else await persist(record);
            } catch (error) {
                record.stopError = error.message;
                await persist(record);
                ctx.ui.toast('已在本机停止，后台停止失败：' + error.message);
            }
        }
        function markSaved(generation, message) {
            const record = generation.record;
            if (generation.failed && !generation.terminal && !message) {
                const errorMessage = history().at(-1);
                if (errorMessage?.role === 'system') errorMessage.rphBackgroundError = record.id;
            }
            if (generation.failed && record.partial) {
                if (!message) { message = clone(record.partial); history().push(message); }
                else for (const field of ['content', 'reasoning']) {
                    if (String(record.partial[field] || '').startsWith(String(message[field] || ''))) message[field] = record.partial[field];
                }
            }
            if (!record?.job || !generation.terminal) return;
            const target = history().find(item => item.id === record.anchorId) || message;
            if (target) target.rphBackgroundGenerations = [...new Set([...(target.rphBackgroundGenerations || []), record.id])].slice(-16);
        }
        async function transport(generation, input, init) {
            const record = generation.record, signal = init.signal;
            generation.terminal = generation.readFailed = false;
            if (!generation.recovering) {
                record.job = { id: crypto.randomUUID(), startedAt: Date.now(), token: [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('') };
                records.set(record.id, record);
                if (await ctx.app.saveChatHistory() === false) throw new Error('聊天记录保存失败');
                await persist(record);
            }
            const job = record.job;
            const onAbort = () => {
                generation.terminal = true;
                generation.stopPromise = stop(record);
                void generation.stopPromise.catch(error => ctx.ui.toast(error.message));
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            let offset = 0, closed = false, latest, nextReadAt = 0;
            const clean = () => { signal?.removeEventListener('abort', onAbort); };
            const accept = result => {
                if (result.offset !== offset || !Number.isSafeInteger(result.nextOffset) || result.nextOffset < offset ||
                    (result.hasMore && result.nextOffset === offset)) throw new Error('回复数据校验失败');
                // 持续出字也按间隔补收，避免把免费请求额度花在紧密轮询上；大段积压结果立即取完。
                nextReadAt = result.state === 'running' && !result.hasMore && result.nextOffset - offset < 128 * 1024
                    ? Date.now() + (document.hidden ? 5000 : 1000) : 0;
                latest = result;
                generation.lastState = result.state;
                return result;
            };
            const read = async () => {
                if (nextReadAt > Date.now()) await wait(nextReadAt - Date.now(), signal);
                return accept(await retry('/' + job.id + '?offset=' + offset, {}, generation, signal));
            };
            try {
                if (signal?.aborted) { onAbort(); throw abortError(); }
                if (!generation.recovering) {
                    const headers = [...new Headers(init.headers)];
                    const first = await retry('/' + job.id, { method: 'POST', body: init.body,
                        headers: { 'x-rph-chat-request': encodeURIComponent(JSON.stringify({ url: typeof input === 'string' ? input : input.url, headers })) }
                    }, generation, signal);
                    if (first) accept(first);
                }
                while (!latest?.status) {
                    await read();
                    if (latest.state !== 'running' && !latest.status) {
                        generation.terminal = true;
                        throw new Error(latest.error || 'API 无响应');
                    }
                    if (!latest.status) await wait(1000, signal);
                }
                return new Response(new ReadableStream({
                    async pull(controller) {
                        if (closed) return;
                        try {
                            for (;;) {
                                if (signal?.aborted) throw abortError();
                                const packet = latest || await read(); latest = null;
                                const raw = atob(packet.data || ''), bytes = new Uint8Array(raw.length);
                                for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
                                if (packet.nextOffset !== offset + bytes.byteLength) throw new Error('回复数据校验失败');
                                offset = packet.nextOffset;
                                if (bytes.length) controller.enqueue(bytes);
                                // 任务生成完毕时仍可能有下一页。旧服务没有 hasMore，继续读到空包。
                                if (packet.state !== 'running' && (packet.hasMore === false || !bytes.length)) {
                                    generation.terminal = true; closed = true; clean();
                                    if (packet.state === 'failed' || packet.state === 'interrupted') controller.error(new Error(packet.error || '后台生成失败'));
                                    else controller.close();
                                    return;
                                }
                                if (bytes.length) return;
                                await wait(document.hidden ? 5000 : 1000, signal);
                            }
                        } catch (error) { generation.readFailed = true; closed = true; clean(); controller.error(error); }
                    },
                    cancel() { closed = true; clean(); }
                }, { highWaterMark: 0 }), { status: latest.status, headers: latest.headers });
            } catch (error) {
                clean();
                if (error.status === 404 || signal?.aborted) generation.terminal = true;
                throw error;
            }
        }
        const fingerprint = async message => {
            const data = new TextEncoder().encode(JSON.stringify([message?.id, message?.role, message?.content]));
            return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(byte => byte.toString(16).padStart(2, '0')).join('');
        };
        function compatible(record) {
            if (record.scope !== scope()) return false;
            const messages = history(), index = messages.findIndex(item => item.id === record.anchorId);
            return index >= 0 && messages.slice(index + 1).every(item => item.id === record.messageId || item.rphBackgroundError === record.id);
        }
        async function recover(record = pendingHere()) {
            if (!record || recovering || active || ctx.app.get('isConversationBusy')) return;
            recovering = true;
            try {
                if (record.stopRequested && !record.stopAcknowledged) { await stop(record); return; }
                if (history().some(item => item.rphBackgroundGenerations?.includes(record.id))) { await remove(record); return; }
                if (!compatible(record)) return;
                const anchor = history().find(item => item.id === record.anchorId);
                if (await fingerprint(anchor) !== record.anchorHash || !compatible(record)) return;
                // 沿用官方解析、工具和状态栏流程，fetch 只读原任务，绝不再发一次模型请求。
                await ctx.hooks.call('generateResponse', record.startedAt, { ...record.generationOptions, rphBackgroundRecover: record });
            } finally { recovering = false; }
        }
        // 设置页开关旁的「后台任务」按钮打开这个面板。
        globalThis.RPH_CHAT_BACKGROUND_PANEL = () => ctx.ui.openPanel({
            title: '后台任务', render(body) {
                const detail = document.createElement('p'); detail.className = 'rph-ui-muted';
                detail.textContent = backgroundError ? '后台生成启动失败：' + backgroundError.message : '回复保留 24 小时，单次生成最长 30 分钟。';
                const status = document.createElement('p'); status.textContent = records.size ? '' : '暂无后台任务';
                const button = window.RPHubUI.button('重新接收', 'primary');
                const taskRows = [];
                const refreshRows = () => taskRows.forEach(({ record, text, cancel }) => {
                    let message;
                    if (record.stopRequested) {
                        message = record.stopAcknowledged ? '已停止' : record.stopError ? '已在本机停止，后台停止失败：' + record.stopError : '正在停止…';
                        cancel.textContent = record.stopError ? '重试' : '停止';
                        cancel.disabled = !record.stopError;
                    } else if (!records.has(record.id)) { message = '已结束'; cancel.disabled = true; }
                    else if (record.scope !== scope()) message = '切回该角色和分支后接收';
                    else message = active?.record === record ? '正在接收回复…'
                        : record.lastError ? '接收失败：' + record.lastError : '等待接收';
                    text.textContent = '「' + record.characterName + '」' + message;
                });
                const check = async () => {
                    try {
                        await checkService();
                        status.textContent = '';
                        if (active?.retryNow && active.record === pendingHere()) active.retryNow();
                        else await recover();
                    }
                    catch (error) { status.textContent = error.message; const record = pendingHere(); if (record) record.lastError = error.message; }
                    refreshRows();
                };
                button.onclick = check;
                body.append(detail, status); if (records.size) body.append(button);
                for (const record of records.values()) {
                    const row = document.createElement('div'), text = document.createElement('p');
                    row.className = 'rph-ui-row'; text.className = 'rph-ui-row-main rph-ui-muted';
                    const cancel = window.RPHubUI.button('停止', 'danger');
                    cancel.onclick = async () => {
                        const generation = active?.record === record ? active : null;
                        if (generation) await ctx.hooks.call('stopGeneration');
                        const stopping = generation?.stopPromise || stop(record);
                        refreshRows();
                        try { await stopping; } catch (error) { status.textContent = error.message; }
                        refreshRows();
                    };
                    taskRows.push({ record, text, cancel });
                    row.append(text, cancel); body.append(row);
                }
                refreshRows();
            }
        });
        if (backgroundError) return null;
        for (const name of ['sendMessage', 'regenerateMessage', 'deleteMessage', 'clearChat', 'editMessage', 'saveEditMessage']) {
            if (ctx.hooks.has(name)) ctx.hooks.wrap(name, async (next, ...args) => {
                if (preparing || pendingHere()) { if (!preparing) ctx.ui.toast('上一条回复尚未接收，请在设置页「后台任务」中处理'); return; }
                if (enabled() && ['sendMessage', 'regenerateMessage'].includes(name)) {
                    const originalScope = scope(), slot = { cancelled: false };
                    preparing = slot;
                    try {
                        if (!navigator.locks) throw new Error('当前浏览器不支持后台生成，请更新浏览器');
                        await checkService();
                        if (slot.cancelled || scope() !== originalScope) return;
                    } catch (error) { ctx.ui.toast(error.message); return; }
                    finally { if (preparing === slot) preparing = null; }
                }
                return next(...args);
            });
        }
        ctx.hooks.wrap('stopGeneration', (next, ...args) => { if (preparing) preparing.cancelled = true; return next(...args); });
        ctx.hooks.wrap('generateResponse', async (next, startTime, options = {}) => {
            const restored = options.rphBackgroundRecover;
            if ((!enabled() && !restored) || (ctx.app.get('isGenerating') && !options.reuseGeneratingState)) return next(startTime, options);
            let entered = false;
            try {
                if (!restored && pendingHere() && pendingHere() !== active?.record) {
                    ctx.ui.toast('上一条回复尚未接收，请在设置页「后台任务」中处理'); return;
                }
                if (preparing) return;
                const originalScope = scope(), originalTail = history().at(-1), slot = { cancelled: false };
                preparing = slot;
                if (!navigator.locks) { preparing = null; ctx.ui.toast('当前浏览器不支持后台生成，请更新浏览器'); return; }
                const run = async () => {
                    try {
                        if (!restored) { await checkService(); await ctx.hooks.call('ensureConversationMessageIds'); }
                        else if (!await stored('get', restored.id)) { records.delete(restored.id); return; }
                        if (slot.cancelled || scope() !== originalScope || history().at(-1) !== originalTail) return;
                        const baseAssistant = options.continueAssistantMessageId ? history().find(item => item.id === options.continueAssistantMessageId) : null;
                        const anchor = baseAssistant ? history()[history().indexOf(baseAssistant) - 1] : history().at(-1);
                        const record = restored || {
                            id: crypto.randomUUID(), scope: scope(), characterName: ctx.app.get('currentCharacter')?.name || '角色',
                            startedAt: Date.now(), messageId: baseAssistant?.id || crypto.randomUUID(),
                            anchorId: anchor?.id, anchorHash: await fingerprint(anchor), baseAssistant: baseAssistant ? clone(baseAssistant) : null,
                            generationOptions: Object.fromEntries(['activeToolDepth', 'continueAssistantMessageId', 'continuationToolCallId'].filter(key => options[key] !== undefined).map(key => [key, options[key]]))
                        };
                        const generation = {
                            record, recovering: !!restored, messageId: record.messageId,
                            beforeSave(message) { markSaved(this, message); },
                            async afterSave(saved) {
                                if (saved === false || !this.terminal) return;
                                record.saved = true;
                                try {
                                    if (!record.stopRequested || record.stopAcknowledged) await remove(record);
                                    else await persist(record);
                                } catch (error) { ctx.ui.toast('回复已保存，后台任务清除失败：' + error.message); }
                            }
                        };
                        if (restored) {
                            if (!compatible(restored)) return;
                            const messages = history(), index = messages.findIndex(item => item.id === record.messageId);
                            if (index >= 0) { record.partial = clone(messages[index]); await persist(record); }
                            if (!compatible(restored) || slot.cancelled) return;
                            if (record.baseAssistant) {
                                if (index < 0) return;
                                messages.splice(index, 1, clone(record.baseAssistant));
                            } else if (index >= 0) messages.splice(index, 1);
                            for (let i = messages.length - 1; i >= 0; i--) if (messages[i].rphBackgroundError === record.id) messages.splice(i, 1);
                            ctx.ui.toast('正在接收回复…');
                        }
                        if (slot.cancelled || scope() !== originalScope) return;
                        preparing = null;
                        const previous = active; active = generation;
                        try { entered = true; return await next(startTime, { ...options, rphBackgroundGeneration: generation }); }
                        finally {
                            active = previous;
                            // 存盘标记与消息一起保存；网页恰在此处关闭，下次也能认出已经收过的回复。
                            if (record.saved && (!record.stopRequested || record.stopAcknowledged)) await remove(record);
                            else if (records.has(record.id)) await persist(record);
                        }
                    } catch (error) { ctx.ui.toast(error.message); }
                    finally { if (preparing === slot) preparing = null; }
                };
                // 工具接力在同一生成链内继续使用已经持有的锁。
                if (active?.record.scope === originalScope) return await run();
                return await navigator.locks.request('rph-background-chat:' + originalScope, { ifAvailable: true }, lock => {
                    if (lock) return run();
                    preparing = null; ctx.ui.toast('其他页面正在接收此对话的回复');
                });
            } finally {
                // 官方重抽先占用生成状态，预检提前返回时也要释放它。
                if (!entered && options.reuseGeneratingState) for (const key of ['isGenerating', 'isThinking', 'isReceiving']) ctx.app.set(key, false);
            }
        });
        const resume = () => { void recover().catch(error => ctx.ui.toast('接收失败：' + error.message)); };
        ctx.app.watch(scope, resume);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });
        window.addEventListener('online', () => {
            active?.retryNow?.();
            for (const record of records.values()) if (record.stopRequested && !record.stopAcknowledged) void stop(record);
            resume();
        });
        for (const record of records.values()) if (record.stopRequested && !record.stopAcknowledged) void stop(record);
        setTimeout(resume, 0);
        return {
            options(options) {
                const generation = options.rphBackgroundGeneration;
                if (!generation) return {};
                if (generation.recovering) return generation.record.request || {};
                generation.record.request = Object.fromEntries(['model', 'stream', 'replyInTool', 'requireTool', 'tools', 'temperature', 'reasoningEffort'].filter(key => options[key] !== undefined).map(key => [key, clone(options[key])]));
                return {};
            },
            request(options) {
                const generation = options.rphBackgroundGeneration;
                if (!generation) return null;
                const request = client(generation.recovering ? (input, init) => transport(generation, input, init)
                    : (input, init) => window.fetch(input, { ...init, rphBackgroundFetch: (url, request) => transport(generation, url, request) }));
                return async requestOptions => {
                    const onUsage = requestOptions.onUsage;
                    let result;
                    try {
                        result = await request({ ...requestOptions, onUsage(usage, metrics) {
                            // 官方在异常退出时也回调用量。分页中断且还没收到用量时，等补收后再记。
                            if (!usage && generation.readFailed && !generation.terminal) return;
                            const job = generation.record.job;
                            const ledger = ctx.app.get('tokenUsageHistory');
                            const usageId = job.usageId || 'rph-background-' + job.id;
                            if (ledger?.some(item => item.id === usageId)) return;
                            const prior = ledger?.[0];
                            onUsage?.(usage, metrics);
                            // 官方在回调中就快照存盘，保留原生记录 ID 供重载后去重。
                            if (ledger?.[0] && ledger[0] !== prior) job.usageId = ledger[0].id;
                        } });
                    } catch (error) {
                        generation.failed = true;
                        if (error.name !== 'AbortError') generation.record.lastError = error.message;
                        throw error;
                    }
                    generation.terminal = true;
                    // 官方读到 [DONE] 即结束，不必等供应商关闭连接。
                    if (generation.lastState === 'running') void stop(generation.record).catch(error => ctx.ui.toast(error.message));
                    return result;
                };
            }
        };
    }
})();
