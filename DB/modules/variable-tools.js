// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
(() => {
    'use strict';

    // 只修结构字符，不改字符串内容；未闭合字符串和不匹配的括号仍交给官方报错。
    function repairJson(input) {
        const source = String(input || '').trim().replace(/^```(?:json5|json|javascript|js|xml)?\s*/i, '').replace(/\s*```$/i, '').trim();
        const punctuation = { '｛': '{', '｝': '}', '［': '[', '］': ']', '：': ':', '，': ',' };
        let output = '', quote = '', escaped = false;
        for (const char of source) {
            if (quote) {
                if (escaped) { output += char; escaped = false; continue; }
                if (char === '\\') { output += char; escaped = true; continue; }
                if (char === quote) { output += '"'; quote = ''; continue; }
                output += char === '"' && quote !== '"' ? '\\"' : char;
            } else if (char === '"' || char === '“' || char === '＂') {
                quote = char === '“' ? '”' : char;
                output += '"';
            } else output += punctuation[char] || char;
        }
        if (quote || escaped) throw new SyntaxError('字符串未闭合');
        let result = '', inString = false, slash = false;
        const stack = [];
        for (let i = 0; i < output.length; i++) {
            const char = output[i];
            if (inString) {
                result += char;
                if (slash) slash = false;
                else if (char === '\\') slash = true;
                else if (char === '"') inString = false;
                continue;
            }
            if (char === '"') { inString = true; result += char; continue; }
            if (char === ',') {
                const previous = result.trimEnd().slice(-1);
                const next = output.slice(i + 1).trimStart()[0];
                if ('[{,:'.includes(previous) || next === ',' || next === '}' || next === ']' || !next) continue;
            }
            if (char === '{' || char === '[') stack.push(char);
            if (char === '}' || char === ']') {
                if (stack.pop() !== (char === '}' ? '{' : '[')) throw new SyntaxError('括号不匹配');
            }
            result += char;
        }
        while (stack.length) result += stack.pop() === '{' ? '}' : ']';
        return result;
    }

    function findFencedUpdate(text) {
        const source = String(text || '');
        const match = /(?:^|\n)[ \t]*```(?:json5|json|javascript|js|xml)?[ \t]*\r?\n[ \t]*<ui_template_updates\b[^>]*>([\s\S]*?)<\/ui_template_updates>[ \t]*\r?\n[ \t]*```\s*$/i.exec(source);
        if (!match) return null;
        const result = [match[0], match[1]];
        result.index = match.index + (match[0][0] === '\n' ? 1 : 0);
        return result;
    }

    function readPath(source, path) {
        if (path === '.' || path === 'this' || !path) return source;
        if (source != null && Object.hasOwn(Object(source), path)) return source[path];
        return path.replace(/\[(?:'([^']+)'|"([^"]+)"|([^\]]+))\]/g, (_, a, b, c) => '.' + (a ?? b ?? c.trim()))
            .split('.').filter(Boolean).reduce((value, key) => value == null ? undefined : value[key], source);
    }

    function lookup(root, context, path) {
        if (path.startsWith('../')) return lookup(root, context.parent || { value: root }, path.slice(3));
        if (path === 'root') return root;
        if (path.startsWith('root.')) return readPath(root, path.slice(5));
        if (path === '@index') return context.index || 0;
        if (path === '@number') return (context.index || 0) + 1;
        if (path === '@first') return !context.index;
        if (path === '@last') return (context.index || 0) === (context.length || 1) - 1;
        if (path === '@key') return context.key ?? context.index ?? '';
        if (context.alias && (path === context.alias || path.startsWith(context.alias + '.'))) {
            return readPath(context.value, path.slice(context.alias.length).replace(/^\./, ''));
        }
        const local = readPath(context.value, path);
        return local === undefined ? readPath(root, path) : local;
    }

    // 展开条件和循环，用临时变量名交回官方函数转义与渲染。
    function conditionalTemplate(template) {
        const source = String(template.htmlTemplate || '');
        if (!/\{\{\s*#(?:if|unless)\s/.test(source)) return template;
        const root = template.variableState || {}, variables = {};
        const tree = [], frames = [{ nodes: tree }];
        const tokens = /\{\{\s*(#(?:if|unless|each)\s+[^{}]+|\/(?:if|unless|each)|else)\s*\}\}/gi;
        let offset = 0, match;
        while ((match = tokens.exec(source))) {
            const frame = frames[frames.length - 1];
            frame.nodes.push(source.slice(offset, match.index));
            const token = match[1].trim();
            if (token[0] === '#') {
                const parts = token.match(/^#(if|unless|each)\s+(\S+)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/i);
                if (!parts) return template;
                const node = { kind: parts[1].toLowerCase(), path: parts[2], alias: parts[3], yes: [], no: [] };
                frame.nodes.push(node);
                frames.push({ node, nodes: node.yes, hasElse: false });
            } else if (token.toLowerCase() === 'else') {
                if (!frame.node || frame.hasElse) return template;
                frame.nodes = frame.node.no;
                frame.hasElse = true;
            } else {
                if (!frame.node || token.slice(1).toLowerCase() !== frame.node.kind) return template;
                frames.pop();
            }
            offset = tokens.lastIndex;
        }
        if (frames.length !== 1) return template;
        tree.push(source.slice(offset));
        let serial = 0;
        function render(nodes, context) {
            return nodes.map(node => {
                if (typeof node === 'string') {
                    return node.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (whole, raw) => {
                        const key = raw.trim();
                        if (!key || key === 'else' || key[0] === '#' || key[0] === '/') return whole;
                        let name;
                        do { name = '__rph_variable_tools_' + serial++; } while (Object.hasOwn(variables, name));
                        variables[name] = lookup(root, context, key);
                        return '{{' + name + '}}';
                    });
                }
                const value = lookup(root, context, node.path);
                if (node.kind !== 'each') {
                    const truth = value && typeof value === 'object' ? Object.keys(value).length > 0 : Boolean(value);
                    return render((node.kind === 'unless' ? !truth : truth) ? node.yes : node.no, context);
                }
                const entries = Array.isArray(value) ? value.map((item, key) => [key, item])
                    : value && typeof value === 'object' ? Object.entries(value) : [];
                if (!entries.length) return render(node.no, context);
                return entries.map(([key, item], index) => render(node.yes, {
                    value: item, parent: context, alias: node.alias, key, index, length: entries.length
                })).join('');
            }).join('');
        }
        return { ...template, variableState: variables, htmlTemplate: render(tree, { value: root, key: '', index: 0, length: 1 }) };
    }

    RPHubSDK.register({
        id: 'variable-tools', name: '变量工具', version: '1.0.0', requiresApi: 12, hooks: true,
        init(ctx) {
            ctx.hooks.wrap('applyMainModelUiTemplateUpdates', (next, message, ...args) => {
                const result = next(message, ...args);
                if (message?.uiTemplateAnalysisFailure && message.id) {
                    ctx.hooks.call('attachUiTemplateBlocksToLastAssistant', { targetMessageId: message.id });
                }
                return result;
            });
            ctx.hooks.wrap('findUiTemplateUpdateBlock', (next, text, ...args) => next(text, ...args) || findFencedUpdate(text));
            ctx.hooks.wrap('stripUiTemplateUpdateBlock', (next, text, ...args) => {
                const source = String(text || ''), stripped = next(text, ...args);
                if (stripped !== source) return stripped;
                const match = findFencedUpdate(source);
                return match ? source.slice(0, match.index).trimEnd() : source;
            });
            ctx.hooks.wrap('parseUiTemplateUpdates', (next, raw, ...args) => {
                try { return next(raw, ...args); }
                catch (error) {
                    if (!(error instanceof SyntaxError)) throw error;
                    try { return next(repairJson(raw), ...args); }
                    catch (_) { throw error; }
                }
            });
            ctx.hooks.wrap('applyUiTemplateUpdateListToTemplate', (next, template, ...args) => {
                const old = Array.isArray(template?.changeLog) ? template.changeLog.slice() : [];
                const result = next(template, ...args);
                if (result?.changed) {
                    const ids = new Set(template.changeLog.map(entry => entry.id));
                    template.changeLog = template.changeLog.concat(old.filter(entry => !ids.has(entry.id))).slice(0, 300);
                }
                return result;
            });
            ctx.hooks.wrap('renderUiTemplateHtml', (next, template, ...args) => next(conditionalTemplate(template || {}), ...args));
            ctx.hooks.wrap('attachUiTemplateBlocksToLastAssistant', (next, options, ...args) => {
                if (!options?.excludeTemplateIds?.size) return next(options, ...args);
                return next({ ...options, excludeTemplateIds: new Set() }, ...args);
            });

            ctx.app.watch(() => {
                const status = ctx.app.get('uiTemplateUpdateStatus');
                return status?.state === 'error' ? `${status.targetMessageId || ''}:${status.message || ''}` : '';
            }, failure => {
                if (failure) ctx.ui.toast('变量分析未完成，未能更新的模板保留上一轮。可点「重算变量」。', { kind: 'error' });
            });
            let running = false;
            ctx.ui.addComposerButton({ label: '重算变量', text: '重算', async onClick() {
                const settings = ctx.app.get('settings') || {};
                if (running || ctx.app.get('isConversationBusy') || ctx.app.get('uiTemplateUpdateStatus')?.state === 'running') {
                    return ctx.ui.toast('请等待当前生成完成', { kind: 'info' });
                }
                if (!settings.uiTemplateEnabled || !ctx.app.get('activeUiTemplates')?.length) {
                    return ctx.ui.toast('请先启用状态栏模板', { kind: 'info' });
                }
                if (!String(settings.uiTemplateModel || '').trim() && !String(settings.model || '').trim()) {
                    return ctx.ui.toast('请先选择聊天模型', { kind: 'info' });
                }
                running = true;
                try {
                    const lastMessage = (ctx.app.get('chatHistory') || []).findLast(message => message?.role === 'assistant');
                    const raw = Vue.toRaw(settings), previous = raw.uiTemplateModel;
                    let pending;
                    try {
                        if (!String(previous || '').trim()) raw.uiTemplateModel = settings.model;
                        pending = ctx.hooks.call('updateUiTemplatesFromChat');
                    } finally {
                        // 官方在首个 await 前取模型；同步还原，避免触发设置保存。
                        raw.uiTemplateModel = previous;
                    }
                    const ok = await pending;
                    const status = ctx.app.get('uiTemplateUpdateStatus');
                    if (ok && (status?.state === 'success' || status?.state === 'skipped')) {
                        const currentLast = (ctx.app.get('chatHistory') || []).findLast(message => message?.role === 'assistant');
                        if (lastMessage && currentLast === lastMessage && lastMessage.uiTemplateAnalysisFailure) {
                            delete lastMessage.uiTemplateAnalysisFailure;
                            await ctx.app.saveChatHistory();
                        }
                        ctx.ui.toast(status.state === 'skipped' ? '变量无变化' : '变量已更新', { kind: 'success' });
                    }
                    else if (status?.state !== 'error') ctx.ui.toast(status?.message || '变量未更新', { kind: 'info' });
                } catch (error) {
                    ctx.ui.toast('重算失败：' + error.message, { kind: 'error' });
                } finally { running = false; }
            } });
        }
    });
})();
