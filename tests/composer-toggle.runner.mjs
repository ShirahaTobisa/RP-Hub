import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 780 }, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async (base) => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'composer-toggle', url: base + '/DB/modules/composer-toggle.js', enabled: true }]));
        const cards = ['card-a', 'card-b'], user = { uuid: 'user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: cards }],
            ...cards.flatMap(uuid => [['rp_hub_character_' + uuid, { uuid, name: uuid, first_mes: '你好。', worldInfo: [], regexScripts: [], uiTemplates: [] }],
                ['rp_hub_chat_' + uuid, Array.from({ length: 12 }, (_, index) => ({ id: uuid + index, role: index % 2 ? 'user' : 'assistant', content: '第 ' + index + ' 条消息。' }))]]),
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture-model', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    const toggle = page.locator('[data-rph-workshop-attach="composer-toggle"] button');
    await toggle.waitFor({ state: 'attached', timeout: 45000 });
    await page.waitForFunction(() => { const splash = document.querySelector('.entry-transition'); return !splash || Number(getComputedStyle(splash).opacity) < .01; });
    await page.evaluate(() => { globalThis.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; vm().currentView = 'chat'; });
    const composer = page.locator('.input-island');
    const shot = name => process.env.SHOT_DIR && page.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
    assert.ok(await composer.isVisible());
    await shot('composer-shown');
    await toggle.click();
    assert.ok(await composer.isHidden());
    assert.equal(await toggle.getAttribute('title'), '显示输入栏');
    // 滚到底时最后一条消息贴近屏幕底部，不留原来给输入栏的空白。
    await page.waitForFunction(() => { const list = document.querySelector('.chat-view-root .pb-52'); list.scrollTop = list.scrollHeight; return getComputedStyle(list).paddingBottom === '64px'; });
    await shot('composer-hidden');
    await toggle.click();
    assert.ok(await composer.isVisible());
    await toggle.click();
    await page.evaluate(() => { vm().userInput = '卡片选项填进来的话'; });
    await composer.waitFor({ state: 'visible' });
    const right = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.chat-header-button')].map(node => node.getBoundingClientRect().right)));
    assert.ok(right <= 390, 'header buttons stay on screen');
    console.log('PASS the composer hides and shows from the chat header, and comes back when text is filled in');
    assert.deepEqual(errors, []);
} finally {
    await browser.close();
    await harness.close();
}
