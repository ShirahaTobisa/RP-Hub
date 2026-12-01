// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。扩展字段沿用 MyRP 的聊天文件格式。
RPHubSDK.register({
    id: 'chat-state', name: '聊天完整导入导出', version: '1.0.0', requiresApi: 10, hooks: true,
    init(ctx) {
        'use strict';
        const clone = value => JSON.parse(JSON.stringify(value));
        const call = (name, ...args) => ctx.hooks.call(name, ...args);
        const storage = window.RPHubStorage, branchesApi = window.RPHubStoryBranches;
        const scope = branchesApi.getStoryBranchScopeId;
        const kind = template => template.scope === 'global' ? 'global' : 'character';
        const metadata = (branch, messages) => ({ ...branch,
            floorCount: window.RPHubContextUtils.getPostprocessedChatMessages(messages, { includeSystem: false }).length,
            messageCount: messages.filter(message => ['user', 'assistant'].includes(message?.role)).length,
            wordCount: branchesApi.getConversationBodyLength(messages)
        });

        ctx.hooks.wrap('exportCharacterChat', async (_next, index) => {
            const char = ctx.app.get('characters')?.[index];
            if (!char) return;
            try {
                const current = ctx.app.get('currentCharacterIndex') === index;
                if (current) await call('saveConversationMutationNow');
                const saved = await storage.getScopedStoredValue('branches', char.uuid);
                const branches = current ? clone(ctx.app.get('storyBranches')) : branchesApi.normalizeStoryBranches(char, saved);
                const active = current ? ctx.app.get('currentStoryBranch')?.id : saved?.activeBranchId || 'main';
                const templates = call('getUiTemplatesForRuntime', char), records = [];
                for (const branch of branches) {
                    const key = scope(char.uuid, branch.id), live = current && branch.id === active;
                    let messages = live ? ctx.app.get('chatHistory') : await storage.getScopedStoredValue('chat', key);
                    if (messages === undefined && branch.id === 'main') messages = await storage.getScopedStoredValue('chat', index);
                    const memories = await storage.getScopedStoredValue('classic_memories', key);
                    const uiRuntime = templates.flatMap(template => {
                        const stored = template.runtimeByCharacter?.[key];
                        const runtime = live ? { ...stored, variableState: template.variableState, changeLog: template.changeLog }
                            : stored || (branch.id === 'main' && kind(template) === 'character' ? template : null);
                        return runtime?.variableState ? [{ templateId: String(template.id || ''), templateName: String(template.name || ''), scope: kind(template),
                            variableState: runtime.variableState, changeLog: runtime.changeLog || [],
                            checkpointState: runtime.checkpointState || null, checkpointTurn: Number(runtime.checkpointTurn) || 0 }] : [];
                    });
                    records.push(clone({ branchId: branch.id, messages: messages || [], memories: memories || [], uiRuntime }));
                }
                if (!records.some(record => record.messages.length || record.memories.length || record.uiRuntime.length)) {
                    ctx.ui.toast('当前角色没有可导出的聊天记录'); return;
                }
                const manifest = { type: 'rp-hub-branch-chat', version: 1, characterName: char.name || '', exportedAt: new Date().toISOString(),
                    includesUiState: true, includesMemories: true,
                    uiTemplateMeta: templates.map(template => ({ id: String(template.id || ''), name: String(template.name || ''), scope: kind(template) })),
                    activeBranchId: branches.some(branch => branch.id === active) ? active : 'main',
                    branches: branches.map((branch, index) => metadata(branch, records[index].messages)) };
                const blob = new Blob([[manifest, ...records].map(record => JSON.stringify(record)).join('\n')], { type: 'application/x-ndjson;charset=utf-8' });
                window.RPHubCardUtils.downloadBlob(blob, (char.name || 'character') + '_全部分支_chat.jsonl');
                ctx.ui.toast(`已导出 ${branches.length} 个分支，含记忆和状态栏数值`);
            } catch (error) { ctx.log('聊天导出失败', error); ctx.ui.toast('聊天导出失败：' + error.message); }
        });

        ctx.hooks.wrap('importCharacter', async (next, event) => {
            const file = event.target.files?.[0];
            if (!file?.name.toLowerCase().endsWith('.jsonl')) return next(event);
            let records;
            try { records = (await file.text()).split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)); }
            catch (_) { return next(event); }
            const [manifest, ...data] = records;
            if (manifest?.type !== 'rp-hub-branch-chat' || !data.some(record => Object.hasOwn(record || {}, 'memories') || Object.hasOwn(record || {}, 'uiRuntime'))) return next(event);
            event.target.value = '';
            ctx.app.set('showAddCharacterMenu', false);
            const char = ctx.app.get('currentCharacter');
            if (!char?.uuid) { ctx.ui.toast('请先选择一个角色才能导入聊天记录'); return; }
            try {
                if (Number(manifest.version) !== 1 || !Array.isArray(manifest.branches) || !manifest.branches.length) throw new Error('分支聊天格式不完整或版本不支持');
                const byId = new Map();
                for (const record of data) {
                    const id = String(record?.branchId || '').trim();
                    if (!id || byId.has(id) || !Array.isArray(record.messages) || record.messages.some(message => !message || typeof message !== 'object' || Array.isArray(message))) throw new Error('分支聊天数据不完整或重复');
                    byId.set(id, record);
                }
                const branches = branchesApi.normalizeStoryBranches(char, manifest).map(branch => {
                    if (!byId.has(branch.id)) throw new Error(`缺少分支“${branch.name}”的聊天记录`);
                    return metadata(branch, byId.get(branch.id).messages);
                });
                if (branches.length !== byId.size) throw new Error('聊天记录中包含未知分支');
                const active = byId.has(String(manifest.activeBranchId)) ? String(manifest.activeBranchId) : 'main';
                const templates = call('getUiTemplatesForRuntime', char);
                const match = entry => {
                    const meta = manifest.uiTemplateMeta?.find(item => item.id === entry.templateId);
                    const id = entry.templateId || meta?.id, name = entry.templateName || meta?.name;
                    return templates.find(template => template.id === id)
                        || templates.find(template => template.name === name && kind(template) === kind(entry));
                };
                if (!await call('stopCurrentCharacterWork')) return;
                const writes = [], restored = [], missing = new Set();
                for (const branch of branches) {
                    const record = byId.get(branch.id), key = scope(char.uuid, branch.id);
                    writes.push(storage.setScopedStoredValue('chat', key, record.messages));
                    if (Array.isArray(record.memories)) {
                        const utils = window.RPHubMemoryUtils;
                        writes.push(storage.setScopedStoredValue('classic_memories', key, utils.numberClassicMemories(utils.prepareClassicMemoriesForRuntime(record.memories))));
                    }
                    for (const entry of Array.isArray(record.uiRuntime) ? record.uiRuntime : []) {
                        if (!entry || typeof entry !== 'object') continue;
                        const template = match(entry);
                        if (!template) { missing.add(entry.templateName || entry.templateId); continue; }
                        restored.push([template, key, { variableState: entry.variableState || {}, changeLog: entry.changeLog || [],
                            checkpointState: entry.checkpointState || null, checkpointTurn: Number(entry.checkpointTurn) || 0 }]);
                    }
                }
                await Promise.all(writes);
                for (const [template, key, runtime] of restored) (template.runtimeByCharacter ||= {})[key] = runtime;
                await call('saveStoryBranchesForCharacter', char, { activeBranchId: active, branches });
                await call('saveCharactersNow');
                await storage.setStoredValue('global_ui_templates', templates.filter(template => kind(template) === 'global'));
                await call('loadStoryBranchesForCharacter', char);
                call('selectStoryBranchNode', active);
                call('resetChatRenderWindow');
                const messages = byId.get(active).messages;
                ctx.app.set('chatHistory', messages.length ? call('prepareLoadedChatHistoryForDisplay', messages) : call('createInitialChatHistory', char));
                await call('loadCharacterMemories', scope(char.uuid, active));
                call('loadGlobalUiTemplateRuntimeForCharacter', char);
                call('clearStoryBranchTransientContext');
                ctx.app.set('currentView', 'chat');
                await call('scrollChatToBottom');
                ctx.ui.toast(`已导入 ${branches.length} 个分支，恢复记忆和状态栏数值`);
                if (missing.size) ctx.ui.toast('没有对应的状态栏模板：' + [...missing].join('、'));
            } catch (error) { ctx.log('聊天导入失败', error); ctx.ui.toast('聊天导入失败：' + error.message); }
        });
    }
});
