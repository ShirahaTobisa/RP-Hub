// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。
(() => {
    'use strict';
    /* @shared/styled-select */
    const original = '特别提示：出现user或主角参与时，禁止出现主角的脸部和头部；必须使用第一视角(POV）相关提示词，并作为Character Prompt添加。';
    const prompts = {
        natural: '特别提示：user或主角参与画面时，可根据场景自然描写其外貌和动作，并将相关提示词作为Character Prompt添加。',
        hidden: '特别提示：user或主角参与画面时，以遮脸或背影的方式表现，不展示面部，并将相关提示词作为Character Prompt添加。',
        pov: '特别提示：user或主角参与画面时，以第一视角表现，不展示其脸部和头部，并将第一视角相关提示词作为Character Prompt添加。'
    };
    RPHubSDK.register({
        id: 'image-presence', name: '生图主角出镜', version: '1.0.2', requiresApi: 10,
        init(ctx) {
            const saved = ctx.storage.get('mode');
            let mode = Object.hasOwn(prompts, saved) ? saved : 'natural';
            let warned = false;
            ctx.ui.attach({ anchor: () => {
                const heading = [...document.querySelectorAll('.settings-view .settings-subheading')].find(node => node.textContent.trim() === '生图设置');
                return heading?.parentElement?.nextElementSibling;
            }, position: 'append', render(node) {
                node.className = 'min-w-0';
                node.innerHTML = '<label class="settings-label" for="rph-image-presence">生图主角出镜</label><select id="rph-image-presence" class="rph-ui-input"><option value="natural">自然出镜</option><option value="hidden">遮脸背影</option><option value="pov">第一视角</option></select>';
                const select = node.querySelector('select');
                select.value = mode;
                select.addEventListener('change', () => { mode = select.value; ctx.storage.set('mode', mode); });
                styledSelect(select);
            }});
            ctx.requests.onChat(({ messages }) => {
                if (!ctx.app.get('isAutoImageGenEnabled')) return;
                // 只认带自动生图提示词的请求：别的插件或脚本在生成时自己发的请求本来就没有这段，不算没生效。
                let seen = false, found = false;
                const replace = text => {
                    if (typeof text !== 'string' || !text.includes('<auto_image_gen>')) return text;
                    return text.replace(/<auto_image_gen>[\s\S]*?<\/auto_image_gen>/g, block => {
                        seen = true;
                        if (!block.includes(original)) return block;
                        found = true;
                        return block.replace(original, prompts[mode]);
                    });
                };
                for (const message of messages) {
                    if (typeof message.content === 'string') message.content = replace(message.content);
                    else if (Array.isArray(message.content)) {
                        for (const part of message.content) if (part.type === 'text') part.text = replace(part.text);
                    }
                }
                if (seen && !found && !warned) {
                    warned = true;
                    ctx.ui.toast('生图主角出镜未生效：自动生图提示词被改过');
                }
            });
        }
    });
})();
