// 取消主聊天超时的功能参考柳贯一增强 v20.5.9（作者苏萝萝）。
(() => {
    'use strict';
    let mounted = false, mountError;
    RPHubSDK.register({
        id: 'chat-no-timeout', name: '聊天防超时', version: '1.0.0', requiresApi: 10, hooks: true,
        beforeMount({ options }) {
            try {
                let source = String(options.setup);
                // 官方已在 app.js 顶层解构客户端；柳贯一可能已把它改成从 window 取。
                const call = /return ((?:window\.RPHubApiClient\.)?requestChatCompletion)\(\{/g;
                if (source.match(call)?.length !== 1) throw new Error('未找到主聊天请求入口');
                source = source.replace(call, 'return (options.rphChatNoTimeout || $1)({');
                if (/^setup\s*\(/.test(source)) source = 'function ' + source;
                options.setup = (0, eval)('(' + source + ')');
                mounted = true;
            } catch (error) { mountError = error; }
        },
        async init(ctx) {
            try {
                if (mountError) throw mountError;
                // 首次导入尚未跑 beforeMount，加载器会提示刷新。
                if (!mounted) return;
                if (!ctx.hooks.has('requestTrackedChatCompletion')) throw new Error('主聊天函数暂时无法接管');
                const response = await fetch('assets/js/api-utils.js?v=' + Date.now());
                if (!response.ok) throw new Error('读取官方请求代码失败：HTTP ' + response.status);
                let source = await response.text();
                const timer = /timer = setTimeout\(\(\) => \{ timedOut = true; controller\.abort\(\); \}, (?:options\.timeoutMs \?\? )?120000\);/g;
                const matches = source.match(timer), errorBranch = 'if (!response.ok) {';
                if (matches?.length !== 1 || source.split(errorBranch).length !== 2) {
                    throw new Error('官方超时计时器的写法已变化');
                }
                // 主聊天等待响应头和成功正文时不计时；HTTP 错误正文仍按官方时限读取。
                source = source.replace(timer, '').replace(errorBranch, errorBranch + '\n            ' + matches[0]);
                // 只为主聊天创建客户端，避免覆盖官方或其他插件持有的客户端。
                const scope = { RPHubUtils: window.RPHubUtils, RPHubCardUtils: window.RPHubCardUtils };
                new Function('window', source)(scope);
                const request = scope.RPHubApiClient.requestChatCompletion;
                ctx.hooks.wrap('requestTrackedChatCompletion', (next, options, type) => next(
                    type === 'chat' || type === 'tool_continuation' ? { ...options, rphChatNoTimeout: request } : options, type
                ));
            } catch (error) {
                ctx.ui.toast('聊天防超时未启用：' + error.message);
                throw error;
            }
        }
    });
})();
