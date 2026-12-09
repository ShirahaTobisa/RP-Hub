// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。
(() => {
    'use strict';
        // 把原生下拉框换成 RPH 自己的下拉框（展开的列表、深色模式都和原生设置页一样）。值还在隐藏的 <select> 里，
    // 别的代码照旧读写 .value、监听 change；选项或选中项变了会自己跟上。页面没有这个组件（旧版 RPH）时保持原生下拉框。
    // 按钮带两个样式类：放在官方设置页里时 settings-control 生效，和旁边官方的下拉框一个样子；放在插件面板里时用 rph-ui-input。
    function styledSelect(select) {
        const Component = window.RPHubCustomSelect;
        const Vue = globalThis.Vue;
        if (!select || !Component || !Vue?.createApp) return { unmount() {} };
        const view = Vue.reactive({ value: '', options: [] });
        const sync = () => Object.assign(view, {
            value: select.value,
            options: [...select.options].map((option) => ({ value: option.value, label: option.textContent, disabled: option.disabled }))
        });
        const host = document.createElement('div');
        const app = Vue.createApp({
            render: () => Vue.h(Component, {
                modelValue: view.value, options: view.options, buttonClass: 'settings-control rph-ui-input', menuClass: 'text-sm',
                'onUpdate:modelValue': (value) => {
                    select.value = value;
                    sync();
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                }
            })
        });
        app.mount(host);
        select.hidden = true;
        select.after(host);
        const observer = new MutationObserver(sync);
        observer.observe(select, { childList: true, subtree: true, attributes: true });
        sync();
        return {
            unmount() {
                observer.disconnect();
                app.unmount();
            }
        };
    }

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
