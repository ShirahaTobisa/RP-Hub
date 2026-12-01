// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。jQuery 来自 code.jquery.com，保留原版权头。
'use strict';
RPHubSDK.register({
    id: 'local-jquery', name: '本地 jQuery', version: '1.0.0', requiresApi: 12, hooks: true,
    init() {},
    beforeMount({ ctx }) {
        const source = /* @text/DB/modules/local-jquery/jquery-3.7.1.min.js */;
        const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        const replace = text => text.replaceAll('https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js', url);
        ctx.hooks.wrap('createExecutableHtmlIframe', (next, ...args) => {
            const frame = next(...args);
            frame.srcdoc = replace(frame.srcdoc);
            return frame;
        });
        ctx.hooks.wrap('renderUiTemplateHtml', (next, ...args) => replace(next(...args)));
    }
});
