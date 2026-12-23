// 官方每次打开角色、改生图数量时，都会把世界书里的「自动生图」换回自带内容。
// 这里记住用户改过的那份，官方换完再放回去；没改过时照常跟着官方更新。
(() => {
    'use strict';
    const fields = ['content', 'keys', 'constant', 'position', 'depth', 'order', 'useProbability', 'probability'];
    let official = '';
    RPHubSDK.register({
        id: 'image-prompt-edit', name: '自动生图世界书编辑', version: '1.0.0', requiresApi: 10, hooks: true,
        init(ctx) {
            if (!ctx.hooks.has('enforceSpecialRules')) return;
            const find = () => ctx.app.get('worldInfo')?.find((entry) => entry.comment === '自动生图');
            const read = () => { const entry = find(); return entry ? JSON.stringify(entry, fields) : ''; };
            const count = () => ctx.app.get('settings').imageGenCount;
            const restore = () => ctx.hooks.call('enforceSpecialRules');
            ctx.hooks.wrap('enforceSpecialRules', (next) => {
                next();
                official = read();
                const saved = JSON.parse(ctx.storage.get('entry') || 'null');
                if (!saved) return;
                // 提示词里写着「N张」，生图数量改了要跟着换。
                saved.entry.content = saved.entry.content.replaceAll(`${saved.count}张`, `${count()}张`);
                Object.assign(find(), saved.entry);
            });
            ctx.app.watch(read, (now, before) => {
                if (!now || !before) return;
                if (now === official) ctx.storage.remove('entry');
                else ctx.storage.set('entry', JSON.stringify({ count: count(), entry: JSON.parse(now) }));
            });
            restore();
            ctx.ui.addSidebarEntry({ label: '自动生图世界书恢复默认', async onClick() {
                if (!await window.RPHubUI.confirm({ title: '恢复默认', message: '「自动生图」世界书中修改过的内容将被清除。', confirmText: '恢复默认', danger: true })) return;
                ctx.storage.remove('entry');
                restore();
                ctx.ui.toast('已恢复默认', { kind: 'success' });
            } });
        }
    });
})();
