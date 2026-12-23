// 手机宽度下把会往聊天页加东西的插件一起装上，量输入区那排和消息操作栏有没有被挤坏。
// 各插件自己的测试都是单独装一个跑的；凑在一起才出现的毛病（发送键被挤出屏幕、操作栏里的字被挤成竖排）靠这条查。
import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const plugins = ['skins', 'navigation', 'preset-schemes', 'story-director', 'reading-tools', 'input-protection', 'variable-tools',
    'reply-versions', 'library-tools', 'chat-state', 'image-presence', 'local-jquery', 'tts-reader', 'advice-inject', 'composer-toggle'];
const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 780 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    await page.route('**/v1/chat/completions', route => route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: '重新生成的回复。' }, finish_reason: 'stop' }] } }));
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async ({ base, plugins }) => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify(plugins.map(id => ({ id, url: base + '/DB/modules/' + id + '.js', enabled: true, hooks: true }))));
        const uuid = 'phone-card', user = { uuid: 'user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [uuid] }],
            ['rp_hub_character_' + uuid, { uuid, name: '角色', first_mes: '你好。' }],
            ['rp_hub_chat_' + uuid, [{ id: 'm1', role: 'assistant', content: '你好。' }, { id: 'm2', role: 'user', content: '走吧。' }, { id: 'm3', role: 'assistant', content: '好。' }]],
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture-model', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, { base: harness.url, plugins });
    // 带钩子的插件要第二次打开才完整生效。
    for (let visit = 0; visit < 2; visit++) {
        await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
        await page.locator('[data-rph-workshop-composer-menu]').waitFor({ timeout: 45000 });
    }
    await page.waitForFunction(() => { const splash = document.querySelector('.entry-transition'); return !splash || Number(getComputedStyle(splash).opacity) < .01; });
    await page.evaluate(() => { globalThis.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; });
    // 重抽一次，让最后一条回复带上版本翻页：这是操作栏最宽的时候。
    await page.evaluate(() => { vm().regenerateMessage(vm().chatHistory.length - 1); });
    await page.getByRole('button', { name: /^(确定|确认)$/ }).last().click();
    await page.waitForFunction(() => document.querySelector('[data-reply-version-count]')?.textContent.trim() === '2 / 2', null, { timeout: 45000 });
    // 等朗读、收藏、版本翻页都加到最后一条回复下面再量。
    await page.waitForFunction(() => ['[data-rph-tts]', '.rph-reading-favorite', '[data-reply-version-count]'].every(selector => [...document.querySelectorAll('.message-action-bar')].at(-1)?.querySelector(selector)));

    for (const width of [390, 360, 320]) {
        await page.setViewportSize({ width, height: 780 });
        await page.locator('[data-rph-workshop-composer-menu]').click();
        // 出界的东西一条条列出来。字被挤成竖排时，那一项会比操作栏本身还高。
        const problems = await page.evaluate(() => {
            const problems = [];
            const outside = (name, node) => {
                const rect = node.getBoundingClientRect();
                if (rect.left < 0 || rect.right > innerWidth + 0.5) problems.push(`${name}出了屏幕（左 ${Math.round(rect.left)}，右 ${Math.round(rect.right)}）`);
            };
            const toolbar = document.querySelector('.island-toolbar');
            outside('发送键', document.querySelector('.island-send'));
            outside('插件菜单', document.querySelector('.rph-composer-menu'));
            if (toolbar.scrollWidth > toolbar.clientWidth) problems.push('输入区那排按钮被撑宽了');
            const bars = [...document.querySelectorAll('.message-action-bar')];
            bars.forEach((bar, index) => {
                outside(`第 ${index + 1} 条消息的操作栏`, bar);
                if (bar.getBoundingClientRect().height > 40 && !(innerWidth < 360 && index === bars.length - 1)) problems.push(`第 ${index + 1} 条消息的操作栏被挤成了多行`);
                if ([...bar.querySelectorAll('button')].some(item => item.getBoundingClientRect().height > bar.getBoundingClientRect().height + 1)) problems.push(`第 ${index + 1} 条消息的操作栏里有字被挤成竖排`);
            });
            if (document.documentElement.scrollWidth > innerWidth) problems.push('页面出现横向滚动');
            return problems;
        });
        await page.locator('[data-rph-workshop-composer-menu]').click();
        // 快捷面板里皮肤插件加的那一行（当前角色夜间卡片）：切换条不能伸出这一行。
        await page.locator('button[aria-controls="chat-quick-panel"]').click();
        await page.locator('.rph-card-night').waitFor();
        problems.push(...await page.evaluate(() => {
            const row = document.querySelector('.rph-card-night').getBoundingClientRect();
            const control = document.querySelector('.rph-card-night .segmented-switch').getBoundingClientRect();
            return control.left < row.left - 0.5 || control.right > row.right + 0.5 || row.right > innerWidth ? ['快捷面板里夜间卡片那一行放不下'] : [];
        }));
        await page.locator('button[aria-controls="chat-quick-panel"]').click();
        assert.deepEqual(problems, [], width + ' 宽');
    }
    assert.deepEqual(errors, []);
    console.log('PASS phone layout: composer row, plugin menu and message action bars stay inside 390/360/320 wide screens with every chat plugin installed');
} finally {
    await browser.close();
    await harness.close();
}
