// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。只处理发往模型的本轮原话。
(() => {
    'use strict';
    RPHubSDK.register({
        id: 'input-protection', name: '发送内容保护', version: '1.0.1', requiresApi: 4,
        init(ctx) {
            let enabled = ctx.storage.get('enabled') === '1', warned = false;
            const refresh = () => {
                const button = document.querySelector('[data-rph-workshop-composer-button="input-protection"]');
                button?.setAttribute('aria-pressed', String(enabled));
                button?.setAttribute('title', `发送内容保护：${enabled ? '已开启' : '已关闭'}`);
            };
            ctx.ui.addComposerButton({ label: '发送内容保护', text: '护', onClick() {
                enabled = !enabled;
                ctx.storage.set('enabled', enabled ? '1' : '0');
                refresh();
                ctx.ui.toast(`发送内容保护已${enabled ? '开启' : '关闭'}`, { kind: 'success' });
            } });
            refresh();
            ctx.requests.onChat(({ messages }) => {
                if (!enabled) return;
                const latest = ctx.app.get('chatHistory')?.findLast(message => message.role === 'user');
                const input = !latest?.isTriggered && latest?.content?.trim();
                if (!input) return;
                const protectedInput = input.replace(/([\p{Script=Han}]{2})/gu, '$1\u200b');
                if (protectedInput === input) return;
                // 官方会删掉输入中的记忆引用；这时即使世界书里有同样的原话也不能替换。
                // 末尾的 next_response 是官方追加的要求，不参与原话定位。
                const replace = text => {
                    if (typeof text !== 'string' || /\[M\d{1,6}\]/.test(input)) return null;
                    const end = text.indexOf('<next_response>');
                    const body = end < 0 ? text : text.slice(0, end);
                    return body.includes(input) && body.indexOf(input) === body.lastIndexOf(input)
                        ? body.replace(input, () => protectedInput) + text.slice(body.length) : null;
                };
                // Gemini 的官方请求把本轮输入装进 read_user_input 工具结果，先解开 JSON 再找原话。
                const call = messages.findLast(message => message.tool_calls?.some(tool => tool.function?.name === 'read_user_input'));
                const id = call?.tool_calls.find(tool => tool.function?.name === 'read_user_input')?.id;
                const result = id && messages.findLast(message => message.role === 'tool' && message.tool_call_id === id);
                if (result) {
                    try {
                        const payload = JSON.parse(result.content);
                        const changed = payload.source === 'user_input' ? replace(payload.text) : null;
                        if (changed !== null) { payload.text = changed; result.content = JSON.stringify(payload); return; }
                    } catch (_) { /* 不能识别的工具结果保留原样。 */ }
                } else {
                    const user = messages.findLast(message => message.role === 'user');
                    const parts = Array.isArray(user?.content) ? user.content.filter(part => part.type === 'text') : user ? [user] : [];
                    for (const part of parts) {
                        const key = part === user ? 'content' : 'text';
                        const changed = replace(part[key]);
                        if (changed !== null) { part[key] = changed; return; }
                    }
                }
                if (!warned) {
                    warned = true;
                    ctx.ui.toast('发送内容保护未生效：请求中未能确定用户原话');
                }
            });
        }
    });
})();
