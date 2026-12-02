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

    // 模型输出的包装和类型写法参考 MyRP；仍由官方校验模板及字段。
    function compatibleUpdates(parsed, templates) {
        const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
        const own = (value, key) => value != null && Object.hasOwn(Object(value), key);
        const initial = template => window.RPHubUiTemplateUtils.inferInitialUiTemplateState(template);
        const resolve = id => {
            const text = String(id || '').trim();
            const exact = templates.find(template => String(template.id) === text);
            if (exact) return exact;
            const ids = templates.filter(template => String(template.id).toLowerCase() === text.toLowerCase());
            if (ids.length) return ids.length === 1 ? ids[0] : null;
            const names = templates.filter(template => template.name != null && String(template.name).toLowerCase() === text.toLowerCase());
            return names.length === 1 ? names[0] : null;
        };
        const protectedField = key => templates.some(template => own(initial(template), key));
        const wrapper = value => record(value) && ['id', 'templateId', 'template_id', 'name'].some(key => own(value, key))
            && ['variables', 'data', 'state'].some(key => own(value, key));
        const raw = parsed.updates?.length === 1 && parsed.updates[0]?.id === ''
            ? parsed.updates[0].variables : null;
        const rawId = record(raw) ? (raw.id ?? raw.templateId ?? raw.template_id ?? raw.name) : '';
        const rawTemplate = rawId ? resolve(rawId) : null;
        const rawProtected = key => rawTemplate ? own(initial(rawTemplate), key) : protectedField(key);
        const rawContainer = key => raw?.[key] !== null && typeof raw?.[key] === 'object'
            && !rawProtected(key)
            && !Object.keys(raw).some(other => other !== key && rawProtected(other));
        let entries;
        if (record(raw) && Array.isArray(raw.updates) && rawContainer('updates')) entries = raw.updates;
        else if (Array.isArray(raw) && raw.length && raw.every(wrapper)) entries = raw;
        else if (wrapper(raw) && ['variables', 'data', 'state'].some(key => own(raw, key) && rawContainer(key))) entries = [raw];
        else if (record(raw) && templates.length === 1
            && ['variables', 'data', 'state'].some(key => own(raw, key) && rawContainer(key))) {
            const key = ['variables', 'data', 'state'].find(field => own(raw, field) && rawContainer(field));
            const item = { ...raw, id: '', variables: raw[key] };
            if (key !== 'variables') delete item[key];
            entries = [item];
        }
        else if (record(raw) && templates.length && Object.keys(raw).length
            && Object.values(raw).every(value => value && typeof value === 'object')
            && (templates.length > 1 || Object.keys(raw).some(key => resolve(key)))
            && !Object.keys(raw).some(protectedField)) {
            entries = Object.entries(raw).map(([id, variables]) => ({ id, variables }));
        } else entries = parsed.updates;
        if (!Array.isArray(entries)) return structuredClone(parsed);

        const merge = (left, right) => {
            if (!record(left) || !record(right)) return structuredClone(right);
            const result = { ...left };
            for (const [key, value] of Object.entries(right)) {
                Object.defineProperty(result, key, { value: own(result, key) ? merge(result[key], value) : structuredClone(value),
                    writable: true, enumerable: true, configurable: true });
            }
            return result;
        };
        const convert = (value, samples, current) => {
            const defined = samples.filter(sample => sample !== null && sample !== undefined);
            const types = new Set(defined.map(sample => Array.isArray(sample) ? 'array' : typeof sample));
            if (types.size === 1) {
                const type = [...types][0];
                if (type === 'number' && typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())
                    && Number.isFinite(Number(value.trim()))) return Number(value.trim());
                if (type === 'string' && (typeof value === 'number' || typeof value === 'boolean')) return String(value);
                if (type === 'boolean') {
                    if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) return value.trim().toLowerCase() === 'true';
                    if (value === 1 || value === 0) return value === 1;
                }
            }
            if (Array.isArray(value)) return value.map((item, index) => convert(item, defined.filter(Array.isArray).flat(), current?.[index]));
            if (!record(value)) return value;
            const objects = defined.filter(record), result = {};
            const model = Object.fromEntries(objects.flatMap(object => Object.entries(object)));
            for (const [key, child] of Object.entries(expand(value, model, current))) {
                const childSamples = objects.filter(sample => own(sample, key)).map(sample => sample[key]);
                Object.defineProperty(result, key, { value: convert(child, childSamples, current?.[key]), writable: true, enumerable: true, configurable: true });
            }
            return result;
        };
        const expand = (variables, sample, current) => {
            if (!record(variables) || !record(sample)) return variables;
            const result = {};
            for (const [key, value] of Object.entries(variables)) {
                const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
                const root = sample[parts[0]];
                let pathModel = sample, pathCurrent = current, validPath = true;
                for (const part of parts) {
                    if (Array.isArray(pathModel)) {
                        const length = Array.isArray(pathCurrent) ? pathCurrent.length : 0;
                        if (!/^(0|[1-9]\d*)$/.test(part) || !Number.isSafeInteger(Number(part)) || Number(part) > length) {
                            validPath = false; break;
                        }
                        pathModel = pathModel[part] ?? pathModel[0];
                    } else pathModel = pathModel?.[part];
                    pathCurrent = pathCurrent?.[part];
                }
                if (parts.length < 2 || own(sample, key) || !own(sample, parts[0]) || !root || typeof root !== 'object'
                    || !validPath || parts.some(part => !part || ['__proto__', 'prototype', 'constructor'].includes(part))) {
                    Object.defineProperty(result, key, { value: own(result, key) ? merge(result[key], value) : value,
                        writable: true, enumerable: true, configurable: true });
                    continue;
                }
                let target = result, model = sample, existing = current;
                for (let i = 0; i < parts.length - 1; i++) {
                    const part = parts[i];
                    model = Array.isArray(model) ? (model[part] ?? model[0]) : model?.[part];
                    existing = existing?.[part];
                    if (!target[part] || typeof target[part] !== 'object') {
                        target[part] = Array.isArray(model) ? (Array.isArray(existing) ? JSON.parse(JSON.stringify(existing)) : []) : {};
                    }
                    target = target[part];
                }
                target[parts.at(-1)] = value;
            }
            return result;
        };
        const updates = [], byId = new Map();
        for (const entry of entries) {
            if (!record(entry)) { updates.push(entry); continue; }
            const isWrapper = wrapper(entry);
            const idKey = ['id', 'templateId', 'template_id', 'name'].find(key => own(entry, key));
            const valueKey = ['variables', 'data', 'state'].find(key => own(entry, key));
            const id = isWrapper ? entry[idKey] : entry.id;
            const template = resolve(id) || (!id && templates.length === 1 ? templates[0] : null);
            const variables = isWrapper ? entry[valueKey] : entry.variables;
            const normalized = { ...entry, id: template ? String(template.id) : id, variables };
            if (isWrapper) {
                if (idKey !== 'id') delete normalized[idKey];
                if (valueKey !== 'variables') delete normalized[valueKey];
            }
            const key = template ? String(template.id) : null;
            if (key && byId.has(key)) {
                const previous = byId.get(key);
                previous.variables = merge(previous.variables, normalized.variables);
                for (const [field, value] of Object.entries(normalized)) {
                    if (field !== 'variables') Object.defineProperty(previous, field, { value, writable: true, enumerable: true, configurable: true });
                }
            } else {
                updates.push(normalized);
                if (key) byId.set(key, normalized);
            }
        }
        for (const update of updates) {
            if (!record(update)) continue;
            const template = resolve(update.id) || (!update.id && templates.length === 1 ? templates[0] : null);
            if (!template) continue;
            const sample = initial(template);
            update.variables = convert(update.variables, [sample], template.variableState);
        }
        return { ...parsed, updates };
    }

    RPHubSDK.register({
        id: 'variable-tools', name: '状态栏变量加固', version: '1.1.1', requiresApi: 12, hooks: true,
        init(ctx) {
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
            const parsedUpdates = new WeakSet();
            ctx.hooks.wrap('parseUiTemplateUpdates', (next, raw, ...args) => {
                let parsed;
                try { parsed = next(raw, ...args); }
                catch (error) {
                    if (!(error instanceof SyntaxError)) throw error;
                    try { parsed = next(repairJson(raw), ...args); }
                    catch (_) { throw error; }
                }
                if (parsed && typeof parsed === 'object') parsedUpdates.add(parsed);
                return parsed;
            });
            ctx.hooks.wrap('normalizeUiTemplateUpdateList', (next, parsed, templates = [], ...args) => {
                if (!parsed || typeof parsed !== 'object' || !parsedUpdates.has(parsed)) return next(parsed, templates, ...args);
                try { return next(parsed, templates, ...args); }
                catch (original) {
                    const copy = compatibleUpdates(parsed, templates), removed = [];
                    let error;
                    try { return next(copy, templates, ...args); }
                    catch (compatibleError) { error = compatibleError; }
                    for (;;) {
                        const edits = [], touched = new Set();
                        const issues = String(error.message || '').split('；');
                        for (const issue of issues) {
                            const extra = /^第 (\d+) 项包含未定义字段：(.+)$/.exec(issue);
                            if (extra) {
                                const item = copy.updates?.[Number(extra[1]) - 1];
                                for (const key of extra[2].split('、')) {
                                    if (!item || !Object.hasOwn(item, key) || key === 'id' || key === 'variables') throw original;
                                    edits.push({ object: item, key, name: key });
                                }
                                continue;
                            }
                            const invalid = /^模板“(.*?)”(输出了未定义变量|变量类型或结构错误)：(.+)$/.exec(issue);
                            if (!invalid) throw original;
                            const matching = templates.filter(template => String(template.name || template.id) === invalid[1]);
                            if (matching.length !== 1) throw original;
                            const id = String(matching[0].id);
                            const updates = copy.updates.filter(update => String(update?.id || (templates.length === 1 ? id : '')).trim() === id);
                            if (updates.length !== 1) throw original;
                            for (const path of invalid[3].split('、')) {
                                const found = [];
                                function locate(value, current, prefix, parent, key, inArray, hasCurrent, trail) {
                                    if (prefix === path && parent) {
                                        const replace = invalid[2] === '变量类型或结构错误' && inArray && hasCurrent;
                                        found.push({ object: parent, key, value: current, replace, trail, name: path });
                                        return;
                                    }
                                    if (!value || typeof value !== 'object') return;
                                    for (const [child, nested] of Object.entries(value)) {
                                        const nextPath = Array.isArray(value) ? (prefix || '$root') + '[' + child + ']' : (prefix ? prefix + '.' + child : child);
                                        const exists = current != null && Object.hasOwn(Object(current), child);
                                        locate(nested, exists ? current[child] : undefined, nextPath, value, child,
                                            inArray || Array.isArray(value), exists, [...trail, [value, child, nested]]);
                                    }
                                }
                                locate(updates[0].variables, matching[0].variableState, '', null, null, false, true, []);
                                if (found.length !== 1) throw original;
                                edits.push(found[0]);
                                if (!found[0].replace) touched.add(updates[0]);
                            }
                        }
                        if (!edits.length) throw original;
                        const arrayRemovals = new Map();
                        const remove = (object, key) => {
                            if (Array.isArray(object)) {
                                if (!arrayRemovals.has(object)) arrayRemovals.set(object, new Set());
                                arrayRemovals.get(object).add(Number(key));
                            } else delete object[key];
                        };
                        for (const { object, key, value, replace, name } of edits) {
                            if (replace) object[key] = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
                            else remove(object, key);
                            removed.push(name);
                        }
                        for (const { trail = [], replace } of edits) {
                            if (replace) continue;
                            for (const [parent, key, child] of [...trail].reverse()) {
                                if (!child || typeof child !== 'object') continue;
                                const empty = Array.isArray(child)
                                    ? child.length === (arrayRemovals.get(child)?.size || 0)
                                    : Object.keys(child).length === 0;
                                if (empty) remove(parent, key);
                            }
                        }
                        for (const [array, indices] of arrayRemovals) {
                            for (const index of [...indices].sort((a, b) => b - a)) array.splice(index, 1);
                        }
                        if ([...touched].some(update => !Object.keys(update.variables).length)) throw original;
                        try {
                            const result = next(copy, templates, ...args);
                            ctx.ui.toast('已跳过无效字段：' + [...new Set(removed)].join('、'), { kind: 'info' });
                            return result;
                        } catch (nextError) {
                            if (nextError.message === error.message) throw original;
                            error = nextError;
                        }
                    }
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
            let recalculation = null;
            ctx.hooks.wrap('attachUiTemplateBlocksToLastAssistant', (next, options, ...args) => {
                if (recalculation && options?.targetMessageId === recalculation.message.id) {
                    recalculation.restore(options.excludeTemplateIds || new Set());
                    recalculation.attached = true;
                }
                if (!options?.excludeTemplateIds?.size) return next(options, ...args);
                return next({ ...options, excludeTemplateIds: new Set() }, ...args);
            });
            ctx.hooks.wrap('abortConversationBackgroundWork', (next, ...args) => {
                if (recalculation && !recalculation.cancelled) {
                    if (!recalculation.attached) recalculation.restoreAll();
                    recalculation.cancelled = true;
                }
                return next(...args);
            });

            ctx.app.watch(() => {
                const status = ctx.app.get('uiTemplateUpdateStatus');
                return status?.state === 'error' ? `${status.targetMessageId || ''}:${status.message || ''}` : '';
            }, failure => {
                if (failure) ctx.ui.toast('变量分析未完成，未能更新的模板保留上一轮。可在「插件」菜单里点「重算变量」。', { kind: 'error' });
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
                let job = null;
                try {
                    const history = ctx.app.get('chatHistory') || [];
                    const index = history.findLastIndex(message => message?.role === 'assistant');
                    const lastMessage = history[index];
                    const turn = index < 0 ? null : ctx.hooks.call('getAssistantTurnAtIndex', index);
                    if (!Number.isFinite(turn) || turn < 1) return ctx.ui.toast('暂无可重算的回复', { kind: 'info' });
                    const templates = ctx.app.get('currentUiTemplates') || [];
                    const active = new Set(ctx.app.get('activeUiTemplates') || []);
                    const records = templates.map(template => ({ template, logs: (template.changeLog || []).filter(log => (log.turn || 0) >= turn), restored: false }));
                    const blocks = history.map(message => [message, message?.uiTemplateBlocks]).filter(([, value]) => value);
                    const restore = ids => records.forEach(record => {
                        if (record.restored || !ids.has(record.template.id)) return;
                        for (const log of [...record.logs].reverse()) {
                            for (const [key, change] of Object.entries(log.changes || {})) {
                                if (change && Object.hasOwn(change, 'to')) {
                                    record.template.variableState = ctx.hooks.call('setUiTemplateValue', record.template.variableState, key, change.to);
                                }
                            }
                        }
                        record.template.changeLog = record.logs.concat(record.template.changeLog || []);
                        record.restored = true;
                    });
                    job = recalculation = { message: lastMessage, restore, attached: false, cancelled: false,
                        restoreAll() {
                            restore(new Set(records.map(record => record.template.id)));
                            for (const [message, value] of blocks) message.uiTemplateBlocks = value;
                        } };
                    ctx.hooks.call('pruneUiTemplateChangesFromTurn', turn);
                    restore(new Set(records.filter(record => !active.has(record.template)).map(record => record.template.id)));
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
                    if (job.cancelled) return;
                    const status = ctx.app.get('uiTemplateUpdateStatus');
                    if (!job.attached) job.restoreAll();
                    job.finalized = true;
                    if (recalculation === job) recalculation = null;
                    const currentLast = (ctx.app.get('chatHistory') || []).findLast(message => message?.role === 'assistant');
                    if (ok && (status?.state === 'success' || status?.state === 'skipped')
                        && lastMessage && currentLast === lastMessage && lastMessage.uiTemplateAnalysisFailure) {
                        delete lastMessage.uiTemplateAnalysisFailure;
                    }
                    await ctx.hooks.call('saveConversationMutationNow', { saveTemplateRuntime: true });
                    if (ok && (status?.state === 'success' || status?.state === 'skipped')) {
                        ctx.ui.toast(status.state === 'skipped' ? '变量无变化' : '变量已更新', { kind: 'success' });
                    }
                    else if (status?.state !== 'error') ctx.ui.toast(status?.message || '变量未更新', { kind: 'info' });
                } catch (error) {
                    if (job && !job.cancelled && !job.finalized) {
                        if (!job.attached) job.restoreAll();
                        await ctx.hooks.call('saveConversationMutationNow', { saveTemplateRuntime: true });
                    }
                    ctx.ui.toast('重算失败：' + error.message, { kind: 'error' });
                } finally { if (recalculation === job) recalculation = null; running = false; }
            } });
        }
    });
})();
