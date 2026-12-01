// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
RPHubSDK.register({
    id: 'reply-versions', name: '回复版本', version: '1.0.0', requiresApi: 10, hooks: true,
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
        const keyFor = key => 'scope:' + key;
        const records = new Map();
        let current = null, currentScope = '', loading = true, switching = false, candidate = null, operation = null, revision = 0;
        let controls = null;

        function read(key) {
            if (!records.has(key)) records.set(key, ctx.data.get(keyFor(key)));
            return records.get(key);
        }
        async function store(key, value) {
            if (value) await ctx.data.set(keyFor(key), value);
            else await ctx.data.remove(keyFor(key));
            records.set(key, Promise.resolve(value));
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
            controls.node.hidden = !valid;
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
                const record = await read(key);
                if (seq !== revision || key !== scope()) return;
                const message = last();
                const latestAssistant = history().findLast(item => item?.role === 'assistant');
                if (record && !operation && !busy() && record.messageId !== latestAssistant?.id) {
                    await store(key, null);
                    if (seq !== revision || key !== scope()) return;
                } else if (record && record.messageId === message?.id) { current = record; currentScope = key; }
            } catch (error) {
                records.delete(key);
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

        ctx.hooks.wrap('regenerateMessage', (next, index, ...args) => {
            const message = history()[index];
            if (operation || switching) return;
            if (index !== history().length - 1 || message?.role !== 'assistant' || !scope()) return next(index, ...args);
            candidate = { key: scope(), index, message };
            try { return next(index, ...args); }
            finally { candidate = null; }
        });
        ctx.hooks.wrap('confirmAction', (next, text, callback) => {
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
                                const saved = await read(job.key);
                                const record = saved && saved.messageId === job.id && saved.turn === job.turn
                                    ? { ...saved, versions: [...saved.versions] }
                                    : { messageId: job.id, turn: job.turn, selected: 0, versions: [null] };
                                record.versions[record.selected] = job.snapshot;
                                record.versions.push(null);
                                if (record.versions.length > 12) record.versions.shift();
                                record.selected = record.versions.length - 1;
                                record.messageId = messageId;
                                try { await store(job.key, record); }
                                catch (error) {
                                    if (scope() === job.key && last()?.id === messageId && history().length - 1 === job.index) {
                                        ctx.hooks.call('abortConversationBackgroundWork');
                                        applySnapshot(job.snapshot, job.turn, job.id, job.index);
                                        await saveNative();
                                        patrol();
                                    }
                                    throw error;
                                }
                                if (scope() === job.key && last()?.id === messageId) { current = record; currentScope = job.key; }
                            } else {
                                ctx.hooks.call('abortConversationBackgroundWork');
                                applySnapshot(job.snapshot, job.turn, job.id, job.index);
                                await saveNative();
                                patrol();
                                ctx.ui.toast('重新生成失败，已恢复原回复');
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

        ctx.ui.addStyle('.rph-reply-versions{display:inline-flex;align-items:center;gap:.2rem;white-space:nowrap}.rph-reply-versions[hidden]{display:none}.rph-reply-versions button:disabled{opacity:.4;cursor:default}.rph-reply-versions span{font-size:.75rem}');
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
