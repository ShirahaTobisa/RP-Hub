import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const original = '特别提示：出现user或主角参与时，禁止出现主角的脸部和头部；必须使用第一视角(POV）相关提示词，并作为Character Prompt添加。';
const nameRule = '禁止出现用户/主角名字（包括中文、英文、拼音和{{user}}）；同人角色本人的官方角色名仍按上方规则放在最前面。';
const worldbook = original + nameRule;
const expected = {
    natural: '特别提示：user或主角参与画面时，可根据场景自然描写其外貌和动作，并将相关提示词作为Character Prompt添加。',
    hidden: '特别提示：user或主角参与画面时，以遮脸或背影的方式表现，不展示面部，并将相关提示词作为Character Prompt添加。',
    pov: '特别提示：user或主角参与画面时，以第一视角表现，不展示其脸部和头部，并将第一视角相关提示词作为Character Prompt添加。'
};
const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
const requests = [], errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    await page.route('**/v1/chat/completions', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: '收到。' }, finish_reason: 'stop' }] } });
    });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async ({ base, worldbook }) => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'image-presence', url: base + '/DB/modules/image-presence.js', enabled: true }]));
        const uuid = 'presence-card', user = { uuid: 'user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [uuid] }],
            ['rp_hub_character_' + uuid, { uuid, name: '角色', first_mes: '你好。', worldInfo: [], regexScripts: [], uiTemplates: [] }],
            ['rp_hub_chat_' + uuid, [{ id: 'greeting', role: 'assistant', content: '你好。' }]],
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture-model', stream: false }],
            ['rp_hub_global_worldinfo', [{ comment: '自动生图', constant: true, enabled: true, position: 4, depth: 0, content: worldbook, scope: 'global' }]],
            ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, { base: harness.url, worldbook });
    const openSettings = async () => {
        await page.evaluate(() => { const app = document.querySelector('#app').__vue_app__; globalThis.vm = () => (app._instance || app._container._vnode.component).proxy; vm().currentView = 'settings'; });
        await page.locator('#rph-image-presence').waitFor({ state: 'attached', timeout: 45000 });
    };
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__, { timeout: 45000 });
    await openSettings();
    const savedWorldbook = await page.evaluate(() => vm().worldInfo.find(item => item.comment === '自动生图').content);
    assert.ok(savedWorldbook.includes(original));
    const presenceToast = () => page.evaluate(() => vm().toasts.find(item => String(item.message).startsWith('生图主角出镜'))?.message || '');
    // 生成时别的插件或脚本自己发的请求不带自动生图提示词，不能提醒没生效。
    await page.evaluate(async base => {
        vm().isGenerating = true;
        try { await fetch(base + '/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'side', messages: [{ role: 'user', content: '附带请求' }] }) }); }
        finally { vm().isGenerating = false; }
    }, harness.url);
    assert.equal(await presenceToast(), '');
    const labels = { natural: '自然出镜', hidden: '遮脸背影', pov: '第一视角' };
    for (const mode of Object.keys(expected)) {
        await page.locator('[data-rph-workshop-attach="image-presence"] button[aria-haspopup="listbox"]').click();
        await page.getByRole('option', { name: labels[mode], exact: true }).click();
        await page.evaluate(async () => { vm().currentView = 'chat'; vm().userInput = '继续'; await vm().sendMessage(); });
        await page.waitForFunction(() => !vm().isGenerating);
        const content = JSON.stringify(requests.at(-1).messages);
        assert.ok(content.includes(expected[mode]), mode);
        assert.ok(content.includes('禁止出现用户/主角名字（包括中文、英文、拼音和测试用户）'), mode);
        assert.ok(!content.includes(original), mode);
        assert.equal(await page.evaluate(() => vm().worldInfo.find(item => item.comment === '自动生图').content), savedWorldbook);
        await openSettings();
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__, { timeout: 45000 });
    await openSettings();
    assert.equal(await page.locator('#rph-image-presence').inputValue(), 'pov');
    // 自动生图提示词里那句被改掉时才提醒。
    await page.evaluate(async original => {
        const entry = vm().worldInfo.find(item => item.comment === '自动生图');
        entry.content = entry.content.replace(original, '特别提示：改过的要求。');
        vm().currentView = 'chat'; vm().userInput = '继续'; await vm().sendMessage();
    }, original);
    await page.waitForFunction(() => !vm().isGenerating);
    assert.equal(await presenceToast(), '生图主角出镜未生效：自动生图提示词被改过');
    assert.deepEqual(errors, []);
    console.log('PASS image presence: three modes, name rule, unchanged worldbook and persisted setting');
} finally {
    await browser.close();
    await harness.close();
}

