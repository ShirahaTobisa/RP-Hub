// 功能参考 MyRP v1.24.5（作者 chenyifeiai）
(() => {
    'use strict';
    const PACES = [
        { id: 'fine', label: '细腻', hint: '放慢时间，细写动作、神态和环境互动，留出接戏空间。' },
        { id: 'normal', label: '正常', hint: '沿用角色卡的自然节奏。' },
        { id: 'fast', label: '快速推进', hint: '精简日常过渡，更快进入关键对话、转折和冲突。' }
    ];

    RPHubSDK.register({
        id: 'story-director', name: '草稿与导演', version: '1.0.0', requiresApi: 10, hooks: true,
        init(ctx) {
            const records = new Map();
            let activeScope = '', shownInput = '', scopeVersion = 0, inputVersion = 0;
            let pace = ctx.storage.get('pace') || 'normal';
            let turn = null;
            const scope = () => {
                const uuid = ctx.app.get('currentCharacter')?.uuid;
                return uuid ? JSON.stringify([uuid, ctx.app.get('currentStoryBranch')?.id || 'main']) : '';
            };
            const read = key => {
                if (!records.has(key)) records.set(key, ctx.data.get('scope:' + key).then(value => ({
                    draft: '', scene: '', depth: 2, director: '', ...value
                })));
                return records.get(key);
            };
            const save = (key, record) => ctx.data.set('scope:' + key, record);
            const reportSaveError = error => ctx.ui.toast('草稿或导演设置未能保存：' + error.message);
            const saveDraft = async (key, text) => {
                if (!key) return;
                const record = await read(key);
                if (record.draft === text) return;
                record.draft = text;
                await save(key, record);
            };
            const showInput = text => {
                shownInput = text;
                ctx.app.set('userInput', text);
                if (ctx.hooks.has('autoResizeInput')) Vue.nextTick(() => ctx.hooks.call('autoResizeInput'));
            };
            ctx.app.watch(scope, async key => {
                const previous = activeScope;
                const input = String(ctx.app.get('userInput') || '');
                if (previous && input !== shownInput) void saveDraft(previous, input).catch(reportSaveError);
                activeScope = key;
                const version = ++scopeVersion;
                if (!previous && key && input) {
                    shownInput = input;
                    await saveDraft(key, input);
                    return;
                }
                showInput('');
                if (!key) return;
                const edits = inputVersion;
                const record = await read(key);
                // 读取期间切卡或输入了新文字，就保留用户此刻的输入。
                if (scopeVersion === version && inputVersion === edits) showInput(record.draft);
            }, { immediate: true });
            ctx.app.watch(() => ctx.app.get('userInput'), text => {
                text = String(text || '');
                if (text === shownInput) return;
                shownInput = text;
                inputVersion++;
                void saveDraft(activeScope, text).catch(reportSaveError);
            });
            window.addEventListener('pagehide', () => {
                const input = String(ctx.app.get('userInput') || '');
                if (input !== shownInput) void saveDraft(activeScope, input).catch(reportSaveError);
            });

            ctx.hooks.wrap('generateResponse', async (next, ...args) => {
                if (turn || !scope()) return next(...args);
                const current = { key: scope(), snapshot: null, completed: false };
                turn = current;
                try { return await next(...args); }
                finally {
                    turn = null;
                    if (current.completed && current.snapshot) {
                        const sent = await current.snapshot;
                        const record = await read(current.key);
                        // 失败、重试和工具续写沿用本轮纸条；收到正文才清，期间新写的纸条留到下一轮。
                        if (sent.director && record.director === sent.director) {
                            record.director = '';
                            await save(current.key, record);
                            document.querySelectorAll('[data-story-scope]').forEach(form => {
                                if (!record.director && form.dataset.storyScope === current.key) form.querySelector('[data-director-note]').value = '';
                            });
                        }
                    }
                }
            });
            ctx.hooks.wrap('requestTrackedChatCompletion', async (next, options, type) => {
                const current = turn;
                const result = await next(options, type);
                if (current && (type === 'chat' || type === 'tool_continuation') && !options.signal?.aborted
                    && result.content?.trim() && !result.toolCalls?.length) current.completed = true;
                return result;
            });
            ctx.requests.onChat(async ({ messages }) => {
                if (!turn) return;
                const record = await (turn.snapshot ||= read(turn.key).then(value => ({ ...value, pace })));
                if (record.scene.trim()) {
                    const first = messages[0]?.role === 'system' ? 1 : 0;
                    let index = Math.max(first, messages.length - record.depth);
                    // 不把 system 指令插进 assistant/tool 的配对中间。
                    while (index > first && messages[index]?.role === 'tool') index--;
                    messages.splice(index, 0, { role: 'system', content: '<scene_note>\n当前场景备忘，请自然融入剧情，不要复述此提示：\n' + record.scene.trim() + '\n</scene_note>' });
                }
                const instructions = [];
                if (record.director.trim()) instructions.push('<director_note>\n仅本轮生效，请自然融入剧情，不要复述此提示：\n' + record.director.trim() + '\n</director_note>');
                const selected = PACES.find(item => item.id === record.pace);
                if (selected && record.pace !== 'normal') instructions.push('<narrative_granularity mode="' + record.pace + '">\n' + selected.hint + '不要在正文中提及此节奏指令。\n</narrative_granularity>');
                if (instructions.length) {
                    // 沿用主请求已有的最后一条 user 消息，兼容携带图片的内容数组。
                    const target = messages.findLast(message => message.role === 'user');
                    const text = instructions.join('\n\n');
                    if (target) {
                        if (Array.isArray(target.content)) target.content.push({ type: 'text', text });
                        else target.content = String(target.content || '') + '\n\n' + text;
                    } else messages.push({ role: 'system', content: text });
                }
            });

            ctx.ui.addStyle(`
                .rph-story-paces{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.5rem;margin:.75rem 0}
                .rph-story-paces button{padding:.65rem .35rem;border:1px solid rgb(var(--gray-200));border-radius:.75rem;color:rgb(var(--gray-700));background:rgb(var(--gray-50));cursor:pointer}
                .rph-story-paces button[aria-pressed="true"]{border-color:rgb(var(--primary-500));color:rgb(var(--primary-700));background:rgb(var(--primary-50))}
                .rph-story-paces small{display:block;margin-top:.35rem;font-size:.7rem;font-weight:normal;line-height:1.5}
                .island-send:not(.island-send--stop){position:relative;-webkit-touch-callout:none;touch-action:manipulation}
                html[data-rph-story-pace="fine"] .island-send:not(.island-send--stop)::after,
                html[data-rph-story-pace="fast"] .island-send:not(.island-send--stop)::after{position:absolute;right:-3px;bottom:-3px;border-radius:5px;padding:1px 3px;font-size:10px;line-height:14px;background:rgb(var(--primary-50));color:rgb(var(--primary-700));border:1px solid rgb(var(--primary-300))}
                html[data-rph-story-pace="fine"] .island-send:not(.island-send--stop)::after{content:'细'}
                html[data-rph-story-pace="fast"] .island-send:not(.island-send--stop)::after{content:'快'}
            `);
            const setPace = id => {
                pace = id;
                ctx.storage.set('pace', id);
                document.documentElement.dataset.rphStoryPace = id;
            };
            document.documentElement.dataset.rphStoryPace = pace;
            function paceChoices(body, closeAfterChoice = false) {
                const choices = document.createElement('div');
                choices.className = 'rph-story-paces';
                choices.setAttribute('aria-label', '叙事节奏');
                for (const item of PACES) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.dataset.storyPace = item.id;
                    button.setAttribute('aria-pressed', String(pace === item.id));
                    button.textContent = item.label;
                    const hint = document.createElement('small');
                    hint.textContent = item.hint;
                    button.append(hint);
                    button.onclick = () => {
                        setPace(item.id);
                        choices.querySelectorAll('button').forEach(node => node.setAttribute('aria-pressed', String(node === button)));
                        if (closeAfterChoice) body.closest('[data-rph-workshop-panel]').querySelector('[data-rph-workshop-panel-close]').click();
                    };
                    choices.append(button);
                }
                body.append(choices);
            }
            async function openDirector() {
                const key = scope();
                if (!key) return ctx.ui.toast('请先选择角色卡', { kind: 'info' });
                const record = await read(key);
                if (key !== scope()) return;
                const character = ctx.app.get('currentCharacter');
                const branch = ctx.app.get('currentStoryBranch');
                ctx.ui.openPanel({ title: '场景与导演', render(body) {
                    body.dataset.storyScope = key;
                    body.innerHTML = `
                        <p class="rph-ui-muted" data-story-heading></p>
                        <label class="rph-ui-field">场景备忘<textarea class="rph-ui-input" rows="4" data-scene-note placeholder="例如：深夜的车站，两人刚刚重逢。"></textarea></label>
                        <label class="rph-ui-field">距最新消息的条数（0 为末尾）<input class="rph-ui-input" type="number" min="0" max="8" step="1" data-scene-depth></label>
                        <label class="rph-ui-field">导演小纸条<textarea class="rph-ui-input" rows="3" data-director-note placeholder="只影响下一轮回复，发送后自动清除。"></textarea></label>
                        <p class="rph-ui-muted">备忘与小纸条按分支自动保存，不写入聊天记录。输入框里的草稿也会自动保存。</p>
                        <div class="rph-ui-field">叙事节奏（也可长按发送键）</div>`;
                    body.querySelector('[data-story-heading]').textContent = character.name + ' · ' + (branch?.name || '主线');
                    for (const [selector, field] of [['[data-scene-note]', 'scene'], ['[data-scene-depth]', 'depth'], ['[data-director-note]', 'director']]) {
                        const input = body.querySelector(selector);
                        input.value = record[field];
                        input.addEventListener('input', () => {
                            record[field] = field === 'depth' ? Math.max(0, Math.min(8, Math.round(Number(input.value) || 0))) : input.value;
                            void save(key, record).catch(reportSaveError);
                        });
                    }
                    paceChoices(body);
                } });
            }
            ctx.ui.addComposerButton({ label: '场景与导演', text: '导演', onClick: openDirector });
            ctx.ui.addSidebarEntry({ label: '草稿与导演', onClick: openDirector });

            let press = null, suppressClick = null, pacePanel = null;
            const cancelPress = () => {
                if (press) clearTimeout(press.timer);
                press = null;
            };
            document.addEventListener('pointerdown', event => {
                suppressClick = null;
                const button = event.target.closest('.island-send:not(.island-send--stop)');
                if (!button || event.button !== 0) return;
                cancelPress();
                press = { id: event.pointerId, button, x: event.clientX, y: event.clientY, held: false,
                    timer: setTimeout(() => { if (press) press.held = true; }, 500) };
            }, true);
            document.addEventListener('pointermove', event => {
                if (press && (Math.abs(event.clientX - press.x) > 10 || Math.abs(event.clientY - press.y) > 10)) cancelPress();
            }, true);
            document.addEventListener('pointerup', event => {
                if (!press || press.id !== event.pointerId) return;
                const held = press.held;
                if (held) suppressClick = press.button;
                cancelPress();
                // 松手后打开；兼容 click 可能落到新遮罩上，保留拦截直到下一次按下。
                setTimeout(() => {
                    if (held) ctx.ui.openPanel({ title: '叙事节奏', render: body => {
                        pacePanel = body.closest('[data-rph-workshop-panel]');
                        paceChoices(body, true);
                    } });
                }, 0);
            }, true);
            document.addEventListener('pointercancel', cancelPress, true);
            document.addEventListener('click', event => {
                if (suppressClick && (event.target.closest('.island-send') === suppressClick || pacePanel?.contains(event.target))) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    suppressClick = null;
                }
            }, true);
            document.addEventListener('keydown', () => { suppressClick = null; }, true);
            document.addEventListener('contextmenu', event => {
                if (event.target.closest('.island-send')) event.preventDefault();
            });
        }
    });
})();
