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
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'image-prompt-edit', url: base + '/DB/modules/image-prompt-edit.js', enabled: true, hooks: true }]));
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
    const open = async () => {
        await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('rp_hub_workshop_modules_v1'))[0].lastStatus === 'ok' && document.querySelector('#app')?.__vue_app__, null, { timeout: 45000 });
        await page.evaluate(() => { globalThis.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; });
        await page.waitForFunction(() => vm().currentCharacter && vm().worldInfo.some(entry => entry.comment === '自动生图'));
    };
    const entry = () => page.evaluate(() => JSON.parse(JSON.stringify(vm().worldInfo.find(item => item.comment === '自动生图'))));
    const saved = () => page.evaluate(() => localStorage.getItem('rph_mod_image-prompt-edit::entry'));
    // 用官方的编辑窗口改，和用户的操作一样。
    const edit = content => page.evaluate(content => {
        vm().editWorldInfo(vm().worldInfo.findIndex(item => item.comment === '自动生图'));
        if (content) vm().editingWorldInfo.data.content = content;
        vm().saveWorldInfo();
    }, content);
    await open();
    const original = (await entry()).content;
    await edit('');
    await page.waitForTimeout(100);
    assert.equal(await saved(), null, 'saving without changes still follows the official prompt');
    await edit('<auto_image_gen>我改过的提示词，每次2张图片</auto_image_gen>');
    await page.waitForFunction(() => localStorage.getItem('rph_mod_image-prompt-edit::entry'));
    await page.evaluate(() => vm().selectCharacter(1));
    await page.waitForFunction(() => vm().currentCharacter.uuid === 'card-b');
    assert.match((await entry()).content, /我改过的提示词，每次2张/);
    await page.evaluate(() => { vm().settings.imageGenCount = 4; });
    await page.waitForFunction(() => vm().worldInfo.find(item => item.comment === '自动生图').content.includes('每次4张'));
    await page.evaluate(() => { vm().toggleAutoImageGen(); });
    assert.equal((await entry()).enabled, true);
    await page.evaluate(() => globalThis.RPH_R2_FLUSH_PERSISTENCE());
    await open();
    await page.waitForFunction(() => vm().worldInfo.find(item => item.comment === '自动生图').content.includes('我改过的提示词，每次4张'));
    assert.equal((await entry()).enabled, true, 'the on/off switch is kept');
    await page.evaluate(() => { vm().settings.imageGenCount = 2; });
    await page.evaluate(() => document.querySelector('[data-rph-workshop-manager-entry]')?.click() || [...document.querySelectorAll('.app-nav-trigger')].find(node => node.offsetParent).click());
    if (!await page.locator('[data-rph-workshop-launcher]').isVisible()) await page.locator('[data-rph-workshop-manager-entry]').click();
    await page.locator('[data-rph-workshop-launcher] button', { hasText: '自动生图世界书恢复默认' }).click();
    await page.getByRole('button', { name: '恢复默认', exact: true }).click();
    await page.waitForFunction(original => vm().worldInfo.find(item => item.comment === '自动生图').content === original, original);
    assert.equal(await saved(), null);
    console.log('PASS edits to the auto image prompt survive character switches, count changes and reloads, and can be reset');
    assert.deepEqual(errors, []);
} finally {
    await browser.close();
    await harness.close();
}
