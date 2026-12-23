// 聊天页顶栏的「隐藏输入栏」，只在这次打开期间有效。隐藏时有文字进了输入框（如点了卡片里的选项）就自动显示。
RPHubSDK.register({
    id: 'composer-toggle', name: '隐藏输入栏', version: '1.0.0', requiresApi: 10,
    init(ctx) {
        const root = document.documentElement;
        const button = document.createElement('button');
        const setHidden = (hidden) => {
            root.classList.toggle('rph-composer-hidden', hidden);
            button.title = hidden ? '显示输入栏' : '隐藏输入栏';
            button.setAttribute('aria-label', button.title);
        };
        button.type = 'button';
        button.className = 'chat-header-button';
        button.innerHTML = '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM4 15h16"></path></svg>';
        button.addEventListener('click', () => setHidden(!root.classList.contains('rph-composer-hidden')));
        setHidden(false);
        // 输入栏收起时，消息列表底下给它留的空白也一起收掉。
        ctx.ui.addStyle(`.rph-composer-hidden .input-area-mobile { display: none; }
.rph-composer-hidden .chat-view-root .pb-52 { padding-bottom: 4rem; }`);
        ctx.ui.attach({
            anchor: () => document.querySelector('.chat-header-button--danger')?.parentElement, position: 'prepend',
            render(node) { node.style.display = 'flex'; node.append(button); }
        });
        ctx.app.watch(() => [ctx.app.get('userInput'), ctx.app.get('pendingCardInteraction')], (values) => {
            if (values.some(Boolean)) setHidden(false);
        });
    }
});
