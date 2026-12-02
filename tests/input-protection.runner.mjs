import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream, clickComposerButton } from './sync-195.helpers.mjs';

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
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'input-protection', url: base + '/DB/modules/input-protection.js', enabled: true }]));
        const uuid = 'protection-card', user = { uuid: 'user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [uuid] }],
            ['rp_hub_character_' + uuid, { uuid, name: '角色', first_mes: '你好。', worldInfo: [{ comment: '环境', enabled: true, constant: true, position: 4, depth: 0, content: '世界书原文：庭院中有一棵槐树。' }], regexScripts: [], uiTemplates: [] }],
            ['rp_hub_chat_' + uuid, [{ id: 'greeting', role: 'assistant', content: '你好。' }]],
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture-model', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    const toggle = page.locator('[data-rph-workshop-composer-button="input-protection"]');
    await toggle.waitFor({ state: 'attached', timeout: 45000 });
    await page.evaluate(() => { globalThis.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; });
    const send = async (text, model) => {
        await page.evaluate(async ({ text, model }) => { if (model) vm().settings.model = model; vm().userInput = text; await vm().sendMessage(); }, { text, model });
        await page.waitForFunction(() => !vm().isGenerating);
        assert.equal(await page.evaluate(() => vm().chatHistory.at(-2).content), text);
        return requests.at(-1).messages;
    };
    // 开着的时候「插件」按钮上亮一个小点，菜单收起也看得出；关着时没有。
    const dot = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-rph-workshop-composer-menu]'), '::after').content);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await dot(), 'none');
    let messages = await send('我先推开大门');
    assert.ok(messages.some(message => String(message.content).includes('我先推开大门')));
    await clickComposerButton(page, 'input-protection');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.notEqual(await dot(), 'none');
    messages = await send('我走进了庭院');
    assert.ok(messages.findLast(message => message.role === 'user').content.includes('我走\u200b进了\u200b庭院\u200b'));
    assert.ok(messages.some(message => String(message.content).includes('世界书原文：庭院中有一棵槐树。')));
    messages = await send('继续', 'gemini-fixture');
    const call = messages.findLast(message => message.tool_calls?.some(tool => tool.function.name === 'read_user_input'));
    const result = messages.find(message => message.tool_call_id === call.tool_calls[0].id);
    assert.ok(JSON.parse(result.content).text.includes('继续\u200b'), JSON.parse(result.content).text);
    assert.ok(messages.findLast(message => message.role === 'user').content.includes('继续回复'));
    assert.ok(messages.some(message => String(message.content).includes('世界书原文：庭院中有一棵槐树。')));
    assert.deepEqual(errors, []);
    console.log('PASS sending protection toggle: plain and Gemini tool input only; worldbook and saved messages stay intact');
} finally {
    await browser.close();
    await harness.close();
}
