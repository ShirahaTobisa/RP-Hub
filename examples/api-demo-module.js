// 接口示范 mod：把 RP-Hub 测试版插件接口（API 11）的每一项各用一次，写插件时照着抄。
// 默认不改动任何聊天内容；“请求改写示范”要在面板里手动打开。
(() => {
    'use strict';

    let mountInfo = '';

    // ① register：文件加载后立刻同步调用，3 秒内没注册会被判为加载失败。
    RPHubSDK.register({
        id: 'api-demo',
        name: '接口示范',
        version: '1.4.0',
        requiresApi: 10,
        // ⑲ hooks（API 10）：要用 ctx.hooks 包住官方函数就写上；新装后同样要再刷新一次。
        hooks: true,
        // ⑫ beforeMount（API 6）：官方页面挂载前调用一次，可以改官方根组件（options）和页面模板（root.innerHTML）。
        // 这里只看不改；真改的例子见 DB/modules/liuguanyi-20.5.9.js（聊天模型五槽）。
        // API 10 起这里也收到 ctx（和 init 的是同一个），页面还没挂载，ctx.app 读不到东西，其余可以用。
        // 新装后（或第一次加上 beforeMount 的更新后）要按提示再刷新一次，之后每次打开页面都会先调用它。
        beforeMount({ options, root }) {
            mountInfo = `挂载前看到 ${Object.keys(options.components || {}).length} 个官方组件，页面模板 ${root.innerHTML.length} 字`;
        },
        init(ctx) {
            // ② 日志、版本、上游信息
            ctx.log('已加载', ctx.version, ctx.upstream.updateInfo);

            // ③ ctx.storage：小型设置（同步读写，单个值最多 64KB，随云同步）
            const events = [];
            const record = (text) => {
                events.unshift(`${new Date().toLocaleTimeString()}  ${text}`);
                events.length = Math.min(events.length, 20);
            };
            record(mountInfo || '这次没调用 beforeMount（新装或刚升级后要再刷新一次）');

            // ④ ctx.events：每个回调都要自己 try/catch，出错不能影响页面
            const on = (name, callback) => ctx.events.on(name, (payload) => {
                try { callback(payload); } catch (error) { ctx.log(`${name} 处理失败`, error); }
            });
            on('ready', () => record('页面就绪'));
            on('visibility', ({ hidden }) => record(hidden ? '页面切到后台' : '页面回到前台'));
            on('chat-mutation', ({ dirtyRows }) => record(`聊天区 ${dirtyRows.length} 行有变化`));
            on('generation-start', () => record('AI 开始回复'));
            on('generation-end', () => record('AI 回复结束'));
            // ⑤ ctx.data + ctx.persistence：较大的 JSON 数据（异步，随云同步）；异步保存要登记，推送前会等它完成
            on('persistence-flush', () => {
                ctx.persistence.track('summary', () => ctx.data.set('summary', { savedAt: Date.now(), events: events.slice(0, 5) }));
            });

            // ⑥ ctx.app.watch：数据变了才通知，代替定时轮询
            ctx.app.watch(() => ctx.app.get('chatHistory')?.length ?? 0, (count, previous) => record(`消息数 ${previous} → ${count}`));

            // ⑦ ctx.requests.onChat：发往 AI 的主聊天请求发出前修改请求体（记忆总结等后台请求不会经过这里）
            ctx.requests.onChat((body) => {
                if (ctx.storage.get('rewrite') !== '1') return;
                body.messages.push({ role: 'system', content: '[接口示范] 这是一条由插件追加的系统提示。' });
            });

            // ⑧ ctx.ui.addComposerButton + ctx.app.set：输入框上方加按钮，往输入框里填文字（不发送）
            ctx.ui.addComposerButton({
                label: '接口示范：填入示例文字',
                text: '示',
                onClick() {
                    const character = ctx.app.get('currentCharacter')?.name || '未选择角色';
                    ctx.app.set('userInput', `（接口示范）当前角色：${character}`);
                }
            });

            // ⑪ ctx.image：生图前看一眼（或修改）参数；注册生图接口见 DB/modules/nai2api-web.js
            ctx.image.onParams((params) => record(`新图参数：${params.steps} 步 · ${params.sampler}`));

            // ⑯ ctx.ui.addStyle（API 10）：给页面加样式；加 { early: true } 的那份下次打开页面第一帧就生效，换配色用（见 DB/modules/skins.js）。
            ctx.ui.addStyle('[data-rph-workshop-attach="api-demo"]{margin:0 0 1rem;color:var(--c-text-3);font-size:.8125rem}');
            // ⑰ ctx.ui.attach（API 10）：把一块内容挂到页面里，这里挂在设置页标题下面；页面重画冲掉了加载器会补回。
            ctx.ui.attach({
                anchor: '.settings-view:not([data-rph-workshop-page]) .settings-page-header',
                render(node) { node.textContent = '接口示范：这行字是插件用 ctx.ui.attach 挂上来的。'; }
            });
            // ⑱ ctx.provide / ctx.use（API 10）：插件之间互相提供接口，use 会等到对方提供了才有结果。
            ctx.provide('api-demo', { record });
            ctx.use('api-demo').then((demo) => demo.record('ctx.use 拿到了自己提供的接口'));
            // ⑲ ctx.hooks（API 10）：包住官方函数，这里只记下官方弹过的提示再原样放行；官方没有这个函数时就不包。
            if (ctx.hooks.has('showToast')) {
                ctx.hooks.wrap('showToast', (next, message, ...rest) => {
                    record('官方提示：' + message);
                    return next(message, ...rest);
                });
            }

            // ⑭ ctx.ui.addPage（API 8）：给完整的新功能用的整页（导航菜单里单独一项），这里不用，免得示范插件占导航；
            //    写法见 DB/modules/character-voice.js。普通插件像下面这样放进「模块管理」就行。
            // ⑳ ctx.ui.addNavEntry（API 11）：导航菜单里加一个点了就执行的入口，给不占整页的完整功能用（比如侧边滑出的工作台），这里同样不用；
            //    ctx.requests.own（API 11）：插件自己直接发给 AI 接口的请求放在它里面发，别的插件的 onChat 改写不到。两样的写法都见 DB/modules/h3-video.js。
            // ⑮ ctx.app.saveChatHistory（API 9）：改过 chatHistory 里的消息正文以后调一下，RPH 才会把聊天记录存盘；这里不改消息，不用。
            // ⑨ ctx.ui.addSidebarEntry + openPanel + toast，⑩ ctx.appDb 只读查询
            ctx.ui.addSidebarEntry({
                label: '接口示范',
                onClick() {
                    ctx.storage.set('open-count', String(Number(ctx.storage.get('open-count') || 0) + 1));
                    ctx.ui.openPanel({ title: '接口示范', render: renderPanel });
                }
            });

            // 面板控件用页面样式类名（见指南「面板样式」），自动跟随主题和深色模式，不用自己写颜色。
            function renderPanel(body) {
                const line = (text) => Object.assign(document.createElement('p'), { className: 'rph-ui-muted', textContent: text });
                const button = (text, onClick) => {
                    const element = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: 'modal-secondary-button rph-ui-button' });
                    element.addEventListener('click', onClick);
                    return element;
                };
                const rewrite = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'settings-toggle-input sr-only', checked: ctx.storage.get('rewrite') === '1' });
                rewrite.addEventListener('change', () => ctx.storage.set('rewrite', rewrite.checked ? '1' : '0'));
                const rewriteLabel = Object.assign(document.createElement('label'), { className: 'rph-ui-check rph-ui-field' });
                rewriteLabel.append(rewrite, Object.assign(document.createElement('span'), { className: 'settings-toggle' }), '请求改写示范：给每次主聊天请求追加一条系统提示');
                const log = Object.assign(document.createElement('pre'), { className: 'rph-ui-input', textContent: events.join('\n') || '暂无事件' });
                log.style.cssText = 'max-height:180px;overflow:auto;white-space:pre-wrap;';
                const actions = Object.assign(document.createElement('div'), { className: 'rph-ui-actions' });
                body.replaceChildren(
                    line(`面板打开次数：${ctx.storage.get('open-count') || 0}`),
                    line(`当前用户：${ctx.app.get('user')?.name || '未知'}；当前角色：${ctx.app.get('currentCharacter')?.name || '未选择'}；消息数：${ctx.app.get('chatHistory')?.length ?? 0}`),
                    rewriteLabel,
                    log,
                    actions
                );
                actions.append(
                    button('弹出提示', () => ctx.ui.toast('这是 ctx.ui.toast 的提示', { kind: 'info' })),
                    button('统计聊天记录键', async () => {
                        const keys = await ctx.appDb.keys('rp_hub_chat_');
                        ctx.ui.toast(`本地存有 ${keys.length} 个角色的聊天记录`, { kind: 'info' });
                    }),
                    // ⑬ ctx.ai（API 7）：用站点设置里的 AI 发一次请求，不用自己存密钥
                    button('让 AI 总结最新回复', async () => {
                        const reply = (ctx.app.get('chatHistory') || []).findLast((message) => message?.role === 'assistant');
                        if (!reply) return ctx.ui.toast('还没有 AI 回复', { kind: 'info' });
                        try {
                            const text = await ctx.ai.complete({ messages: [
                                { role: 'system', content: '用一句话总结下面这段回复。' },
                                { role: 'user', content: String(reply.content || '').slice(0, 4000) }
                            ] });
                            ctx.ui.toast(text || 'AI 没有回答', { kind: 'info' });
                        } catch (error) {
                            ctx.ui.toast('AI 请求失败：' + (error?.message || error));
                        }
                    }),
                    button('读取上次保存的数据', async () => {
                        const summary = await ctx.data.get('summary');
                        ctx.ui.toast(summary ? `上次保存于 ${new Date(summary.savedAt).toLocaleString()}` : '还没有保存过', { kind: 'info' });
                    })
                );
            }
        }
    });
})();
