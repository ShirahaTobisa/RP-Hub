// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
RPHubSDK.register({
    id: 'reply-versions', name: '重抽多版本', version: '1.1.1', requiresApi: 10, hooks: true,
    init(ctx) {
        'use strict';
                function installVariableHistoryRewind(ctx) {
            ctx.hooks.wrap('rebuildUiTemplateStateFromLogs', (_next, template, remaining) => {
                const kept = new Set(remaining); let removedField = false;
                for (const log of template.changeLog || []) if (!kept.has(log)) for (const [path, change] of Object.entries(log?.changes || {})) if (change) {
                    template.variableState = window.RPHubUiTemplateUtils.setUiTemplateValue(template.variableState, path, change.from);
                    removedField ||= change.from === undefined;
                }
                if (removedField) template.variableState = window.RPHubUiTemplateUtils.cloneUiObject(template.variableState);
            });
        }

        installVariableHistoryRewind(ctx);
        const history = () => ctx.app.get('chatHistory') || [];
        const scope = () => {
            const id = ctx.app.get('currentCharacter')?.uuid;
            return id ? JSON.stringify([id, ctx.app.get('currentStoryBranch')?.id || 'main']) : '';
        };
        const last = () => history().at(-1);
        const busy = () => !!ctx.app.get('isConversationBusy') || ctx.app.get('uiTemplateUpdateStatus')?.state === 'running';
        const clone = value => value === undefined ? null : JSON.parse(JSON.stringify(value));
        const keyFor = (key, id) => 'message:' + key + ':' + id;
        const records = new Map(), indices = new Map();
        const knownScopes = ctx.data.get('scopes').then(value => Array.isArray(value) ? value : []);
        let current = null, currentScope = '', loading = true, switching = false, candidate = null, operation = null, deletion = null, revision = 0;
        let controls = null;

        async function rememberScope(key) {
            const keys = await knownScopes;
            if (!keys.includes(key)) { await ctx.data.set('scopes', [...keys, key]); keys.push(key); }
        }
        function indexFor(key) {
            if (!indices.has(key)) indices.set(key, (async () => {
                const saved = await ctx.data.get('scope:' + key);
                if (!saved?.versions) return Array.isArray(saved) ? saved : [];
                // 原来的分支单记录迁到消息键，分支键只留消息 ID。
                await ctx.data.set(keyFor(key, saved.messageId), saved);
                await rememberScope(key);
                await ctx.data.set('scope:' + key, [saved.messageId]);
                return [saved.messageId];
            })());
            return indices.get(key);
        }
        async function read(key, id) {
            await indexFor(key);
            if (!id) return;
            const fullKey = keyFor(key, id);
            if (!records.has(fullKey)) records.set(fullKey, ctx.data.get(fullKey));
            return records.get(fullKey);
        }
        async function removeMessages(key, ids) {
            const index = await indexFor(key);
            for (const id of ids) {
                await ctx.data.remove(keyFor(key, id));
                records.delete(keyFor(key, id));
                const at = index.indexOf(id);
                if (at >= 0) index.splice(at, 1);
            }
            if (ids.length) await ctx.data.set('scope:' + key, index);
        }
        async function store(key, value, previousId) {
            const fullKey = keyFor(key, value.messageId), index = await indexFor(key);
            await rememberScope(key);
            const added = !index.includes(value.messageId);
            if (added) { await ctx.data.set('scope:' + key, [...index, value.messageId]); index.push(value.messageId); }
            await ctx.data.set(fullKey, value);
            records.set(fullKey, Promise.resolve(value));
            if (previousId && previousId !== value.messageId) await removeMessages(key, [previousId]);
        }
        async function removeScope(key) {
            await removeMessages(key, [...await indexFor(key)]);
            await ctx.data.remove('scope:' + key);
            indices.delete(key);
            const keys = await knownScopes;
            const at = keys.indexOf(key);
            if (at >= 0) { keys.splice(at, 1); await ctx.data.set('scopes', keys); }
        }
        function report(error) {
            ctx.log('回复版本保存失败', error);
            ctx.ui.toast('回复版本保存失败');
        }
        function capture(index, turn) {
            const { id, uiTemplateBlocks, avatar, ...source } = history()[index];
            const message = clone(source);
            return {
                message,
                templates: (ctx.app.get('currentUiTemplates') || []).map(template => ({
                    id: template.id,
                    changeLog: clone((template.changeLog || []).filter(log => Number(log.turn || 0) >= turn))
                }))
            };
        }
        function applySnapshot(snapshot, turn, id, index) {
            ctx.hooks.call('pruneUiTemplateChangesFromTurn', turn);
            const message = { ...clone(snapshot.message), id };
            if (message.uiTemplateAnalysisFailure) message.uiTemplateAnalysisFailure.sourceMessageId = id;
            const messages = history();
            messages.splice(index, messages.length - index, message);
            for (const template of ctx.app.get('currentUiTemplates') || []) {
                const saved = snapshot.templates.find(item => item.id === template.id);
                if (!saved) continue;
                for (const log of [...saved.changeLog].reverse()) {
                    for (const [path, change] of Object.entries(log.changes || {})) {
                        if (change && Object.hasOwn(change, 'to')) {
                            template.variableState = window.RPHubUiTemplateUtils.setUiTemplateValue(template.variableState, path, change.to);
                        }
                    }
                }
                template.changeLog = clone(saved.changeLog)
                    .concat((template.changeLog || []).filter(log => Number(log.turn || 0) < turn));
            }
            ctx.hooks.call('attachUiTemplateBlocksToLastAssistant', { targetMessageId: id });
        }
        async function saveNative() {
            await ctx.hooks.call('saveConversationMutationNow', { saveTemplateRuntime: true });
            await ctx.hooks.call('saveMemorySettingsNow');
            if (await ctx.app.saveChatHistory() === false) throw new Error('聊天记录保存失败');
        }
        async function clearMemory(turn, key, id) {
            const snapshot = await ctx.hooks.call('ensureConversationMessageIds');
            if (scope() !== key || last()?.id !== id) return false;
            await ctx.hooks.call('removeClassicMemoriesForConversationTurn', snapshot, turn);
            return scope() === key && last()?.id === id;
        }
        function patrol() {
            Promise.resolve(ctx.hooks.call('startAutomaticMemoryPatrol')).catch(error => ctx.log('记忆更新失败', error));
        }
        function paint() {
            if (!controls) return;
            const message = last();
            const valid = message?.role === 'assistant' && !!scope();
            const record = valid && currentScope === scope() && current?.messageId === message.id ? current : null;
            const selected = record?.selected ?? 0;
            const total = record?.versions.length ?? 1;
            controls.node.hidden = !valid || total < 2;
            controls.count.textContent = loading ? '…' : `${selected + 1} / ${total}`;
            controls.previous.disabled = loading || switching || !!operation || busy() || selected <= 0;
            controls.next.disabled = loading || switching || !!operation || busy() || selected >= total - 1;
            const row = valid && document.querySelector(`[data-chat-index="${history().length - 1}"] .message-action-bar`);
            if (row && controls.node.parentElement !== row) row.append(controls.node);
        }
        async function refresh() {
            const seq = ++revision;
            const key = scope();
            current = null;
            currentScope = '';
            loading = !!key;
            paint();
            if (!key) return;
            try {
                const message = last(), record = await read(key, message?.role === 'assistant' ? message.id : null);
                if (seq !== revision || key !== scope()) return;
                if (record && record.messageId === message?.id) { current = record; currentScope = key; }
            } catch (error) {
                records.delete(keyFor(key, last()?.id));
                indices.delete(key);
                ctx.log('回复版本读取失败', error);
                ctx.ui.toast('回复版本读取失败');
            } finally {
                if (seq === revision) { loading = false; paint(); }
            }
        }
        async function switchVersion(step) {
            const key = scope(), record = current, index = history().length - 1;
            const message = last(), target = (record?.selected ?? 0) + step;
            if (!record || currentScope !== key || loading || switching || operation || busy() || record.messageId !== message?.id
                || target < 0 || target >= record.versions.length) return;
            switching = true;
            paint();
            let previous = null, changed = false;
            const selected = record.selected, targetSnapshot = record.versions[target];
            try {
                ctx.hooks.call('abortConversationBackgroundWork');
                const turn = record.turn;
                previous = capture(index, turn);
                if (!await clearMemory(turn, key, message.id)) return;
                applySnapshot(targetSnapshot, turn, message.id, index);
                changed = true;
                record.versions[record.selected] = previous;
                record.versions[target] = null;
                record.selected = target;
                await saveNative();
                await store(key, record);
                patrol();
            } catch (error) {
                if (changed && scope() === key && last()?.id === message.id) {
                    record.versions[selected] = null;
                    record.versions[target] = targetSnapshot;
                    record.selected = selected;
                    applySnapshot(previous, record.turn, message.id, index);
                    try { await saveNative(); patrol(); } catch (restoreError) { ctx.log('恢复回复失败', restoreError); }
                }
                report(error);
            }
            finally { switching = false; void refresh(); }
        }

        for (const name of ['deleteMessage', 'clearChat', 'deleteSelectedStoryBranch']) {
            ctx.hooks.wrap(name, (next, ...args) => {
                const character = ctx.app.get('currentCharacter')?.uuid;
                const branch = name === 'deleteSelectedStoryBranch' ? ctx.app.get('selectedStoryRouteNode')?.id : ctx.app.get('currentStoryBranch')?.id;
                deletion = character && branch ? { key: JSON.stringify([character, branch]), character, branch, whole: name === 'deleteSelectedStoryBranch' } : null;
                try { return next(...args); }
                finally { deletion = null; }
            });
        }
        ctx.hooks.wrap('deleteCharacterData', async (next, char, ...args) => {
            const saved = await window.RPHubStorage.getScopedStoredValue('branches', char.uuid);
            const keys = new Set([JSON.stringify([char.uuid, 'main']), ...(saved?.branches || []).map(branch => JSON.stringify([char.uuid, branch.id])),
                ...(await knownScopes).filter(key => JSON.parse(key)[0] === char.uuid)]);
            const result = await next(char, ...args);
            for (const key of keys) await removeScope(key);
            return result;
        });
        ctx.hooks.wrap('regenerateMessage', (next, index, ...args) => {
            const message = history()[index];
            if (operation || switching) return;
            if (index !== history().length - 1 || message?.role !== 'assistant' || !scope()) return next(index, ...args);
            candidate = { key: scope(), index, message };
            try { return next(index, ...args); }
            finally { candidate = null; }
        });
        ctx.hooks.wrap('confirmAction', (next, text, callback) => {
            if (deletion) {
                const removed = deletion;
                return next(text, async () => {
                    await callback();
                    try {
                        if (removed.whole) {
                            const saved = await window.RPHubStorage.getScopedStoredValue('branches', removed.character);
                            if (!saved?.branches?.some(branch => branch.id === removed.branch)) await removeScope(removed.key);
                        } else {
                            if (scope() === removed.key && await ctx.app.saveChatHistory() === false) return;
                            const storageScope = window.RPHubStoryBranches.getStoryBranchScopeId(removed.character, removed.branch);
                            const messages = scope() === removed.key ? history() : await window.RPHubStorage.getScopedStoredValue('chat', storageScope) || [];
                            const present = new Set(messages.map(message => message.id));
                            await removeMessages(removed.key, (await indexFor(removed.key)).filter(id => !present.has(id)));
                        }
                    } catch (error) { report(error); }
                });
            }
            if (!candidate) return next(text, callback);
            const selected = candidate;
            return next(text, async () => {
                if (operation || switching || scope() !== selected.key || history()[selected.index] !== selected.message || selected.index !== history().length - 1) return;
                const job = { ...selected, snapshot: null, completed: false, turn: 0, id: null };
                operation = job;
                paint();
                try {
                    await callback();
                } finally {
                    try {
                        if (job.snapshot && scope() === job.key) {
                            const message = last();
                            if (job.completed && message?.role === 'assistant' && message.content?.trim() && !message.responseError) {
                                const messageId = message.id;
                                const saved = await read(job.key, job.id);
                                const record = saved && saved.messageId === job.id && saved.turn === job.turn
                                    ? { ...saved, versions: [...saved.versions] }
                                    : { messageId: job.id, turn: job.turn, selected: 0, versions: [null] };
                                record.versions[record.selected] = job.snapshot;
                                record.versions.push(null);
                                if (record.versions.length > 12) record.versions.shift();
                                record.selected = record.versions.length - 1;
                                record.messageId = messageId;
                                try { await store(job.key, record, job.id); }
                                catch (error) {
                                    ctx.log('旧版本未能保留', error);
                                    ctx.ui.toast('旧版本未能保留');
                                    return;
                                }
                                if (scope() === job.key && last()?.id === messageId) { current = record; currentScope = job.key; }
                            } else {
                                ctx.hooks.call('abortConversationBackgroundWork');
                                applySnapshot(job.snapshot, job.turn, job.id, job.index);
                                await saveNative();
                                patrol();
                                ctx.ui.toast('没有生成新回复，已恢复原来那版', { kind: 'info' });
                            }
                        }
                    } catch (error) { report(error); }
                    finally { operation = null; void refresh(); }
                }
            });
        });
        ctx.hooks.wrap('pruneUiTemplateChangesFromTurn', (next, turn, ...args) => {
            const job = operation;
            if (job && !job.snapshot && scope() === job.key && history()[job.index] === job.message
                && job.index === history().length - 1) {
                job.id = history()[job.index].id;
                job.turn = turn;
                job.snapshot = capture(job.index, turn);
            }
            return next(turn, ...args);
        });
        ctx.hooks.wrap('requestTrackedChatCompletion', async (next, options, type) => {
            const job = operation;
            const result = await next(options, type);
            if (job && (type === 'chat' || type === 'tool_continuation') && !options.signal?.aborted
                && result.content?.trim() && !result.toolCalls?.length) job.completed = true;
            return result;
        });

        ctx.ui.addStyle('.rph-reply-versions{display:inline-flex;align-items:center;gap:.1rem;white-space:nowrap}.rph-reply-versions button{width:1.5rem}.rph-reply-versions[hidden]{display:none}.rph-reply-versions button:disabled{opacity:.4;cursor:default}.rph-reply-versions span{font-size:.75rem}');
        ctx.ui.attach({ anchor: () => {
            if (last()?.role !== 'assistant') return null;
            return document.querySelector(`[data-chat-index="${history().length - 1}"] .message-action-bar`);
        }, position: 'append', render(node) {
            node.className = 'rph-reply-versions';
            node.dataset.rphReplyVersions = '';
            const previous = document.createElement('button'), next = document.createElement('button');
            const count = document.createElement('span');
            for (const [button, label, symbol, step] of [[previous, '上一版', '‹', -1], [next, '下一版', '›', 1]]) {
                button.type = 'button'; button.className = 'message-action-button';
                button.title = label; button.setAttribute('aria-label', label); button.textContent = symbol;
                button.onclick = () => { void switchVersion(step); };
            }
            count.dataset.replyVersionCount = '';
            node.append(previous, count, next);
            controls = { node, previous, next, count };
            paint();
        }});
        ctx.app.watch(() => {
            const message = last();
            return JSON.stringify([scope(), history().length, message?.id, message?.role, busy()]);
        }, () => { if (!operation && !switching) void refresh(); else paint(); }, { immediate: true });
        ctx.events.on('chat-mutation', paint);
    }
});
