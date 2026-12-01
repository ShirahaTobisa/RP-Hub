import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const errors = [], requests = [];
    let reply = '走进房间。\n```xml\n<ui_template_updates>\n｛“hp”：9，“note”：“逗号,和｛括号｝”，，\n</ui_template_updates>\n```';
    page.on('pageerror', error => errors.push(error.message));
    const code = (await fs.readFile(new URL('../DB/modules/variable-tools.js', import.meta.url), 'utf8')).replace('init(ctx) {', 'init(ctx) { window.variableToolsTestCtx = ctx;');
    await page.route('**/DB/modules/variable-tools.js', route => route.fulfill({ contentType: 'text/javascript', body: code }));
    await page.addInitScript(() => { window.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; });
    await page.route('**/v1/chat/completions', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] } });
    });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'variable-tools', url: base + '/DB/modules/variable-tools.js', enabled: true, hooks: true }]));
        const initial = { hp: 10, coins: 0, note: '原值', stats: { hp: 4, mp: 5 }, empty: [], items: [{ name: '<甲>', alive: true }, { name: '乙', alive: false }] };
        const template = { id: 'status', name: '状态栏', enabled: true, scope: 'character', initialVariableState: initial, variableState: { ...initial, coins: 70 }, changeLog: [],
            htmlTemplate: '<p>{{#if hp}}有体力{{#unless empty}}／空背包{{/unless}}{{else}}无体力{{/if}}</p><p>{{#each items as item}}{{#if item.alive}}{{item.name}}:{{hp}}{{else}}已离开{{/if}}{{/each}}</p><pre>{{root}}</pre>' };
        const char = { uuid: 'variable-card', name: '变量验收', first_mes: '门开着。', uiTemplates: [template], worldInfo: [], regexScripts: [] };
        const user = { uuid: 'u', name: '用户', person: 'second' }, db = await fixture.db();
        await fixture.write(db, [['rp_hub_character_index', { order: [char.uuid] }], ['rp_hub_character_' + char.uuid, char],
            ['rp_hub_chat_' + char.uuid, [{ id: 'greeting', role: 'assistant', content: char.first_mes }]],
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture', stream: false, uiTemplateEnabled: true, uiTemplateMainModelAnalysis: true, uiTemplateModel: '' }],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', 'u'], ['rp_hub_last_active_char', 0]]);
        db.close();
    }, harness.url);
    const ready = () => page.locator('[data-rph-workshop-composer-button="variable-tools"]').waitFor({ timeout: 45000 });
    const send = text => page.evaluate(async text => { vm().userInput = text; await vm().sendMessage(); }, text);
    const state = () => page.evaluate(() => vm().activeUiTemplates[0].variableState);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' }); await ready();
    await send('进去看看');
    assert.equal((await state()).hp, 9);
    assert.equal((await state()).note, '逗号,和｛括号｝');
    const rendered = await page.evaluate(() => {
        const holder = document.createElement('div'); holder.innerHTML = RPHubUiTemplateUtils.renderUiTemplateHtml(vm().activeUiTemplates[0]);
        const doc = new DOMParser().parseFromString(holder.querySelector('iframe').srcdoc, 'text/html');
        return { text: doc.body.textContent.trim(), root: JSON.parse(doc.querySelector('pre').textContent), html: vm().activeUiTemplates[0].htmlTemplate };
    });
    assert.match(rendered.text, /有体力／空背包/); assert.match(rendered.text, /<甲>:9已离开/);
    assert.deepEqual(rendered.root, await state()); assert.match(rendered.html, /#if/);
    assert.doesNotMatch(await page.evaluate(() => RPHubUiTemplateUtils.stripUiTemplateUpdateBlock(vm().chatHistory.at(-1).content)), /ui_template_updates/);
    console.log('PASS main reply repairs fenced tags, full-width punctuation, extra commas and unclosed brackets; nested conditions preserve values and escaping');

    reply = '没有解析完。\n<ui_template_updates>{"hp":2,"note":"未闭合</ui_template_updates>';
    await send('继续');
    assert.equal((await state()).hp, 9);
    await page.locator('.toast-item').filter({ hasText: '可点「重算变量」' }).waitFor();
    reply = '```json\n{"hp":8,}\n```';
    await page.locator('[data-rph-workshop-composer-button="variable-tools"]').click();
    await page.waitForFunction(() => vm().activeUiTemplates[0].variableState.hp === 8);
    await page.locator('.toast-item').filter({ hasText: '变量已更新' }).waitFor();
    assert.equal(await page.evaluate(() => vm().settings.uiTemplateModel), '');
    assert.equal(await page.evaluate(() => !!vm().chatHistory.at(-1).uiTemplateAnalysisFailure), false);
    assert.equal(requests.length, 3); assert.equal(requests[2].model, 'fixture');
    await page.locator('[data-rph-workshop-composer-button="variable-tools"]').click();
    await page.waitForFunction(() => vm().uiTemplateUpdateStatus.state !== 'running');
    assert.equal((await state()).hp, 8);
    assert.equal((await state()).coins, 70);
    assert.match(JSON.stringify(requests[3].messages), /\\"hp\\": 9/, 'recalculation removes the current turn before asking again');
    console.log('PASS invalid output keeps previous state; one-click recalculation uses the main model without changing settings or retaining stale failure');

    reply = '字段部分写错。\n<ui_template_updates>{"hp":"错类型","note":"有效的新值","stats":{"hp":"坏"},"extra":1}</ui_template_updates>';
    await send('再看一眼');
    assert.equal((await state()).hp, 8); assert.equal((await state()).note, '有效的新值');
    assert.deepEqual((await state()).stats, { hp: 4, mp: 5 });
    assert.equal((await state()).extra, undefined);
    await page.locator('.toast-item').filter({ hasText: /跳过/ }).waitFor();
    const beforeFailedRecalculation = await state();
    reply = '{"hp":"错类型"}';
    await page.locator('[data-rph-workshop-composer-button="variable-tools"]').click();
    await page.waitForFunction(() => vm().uiTemplateUpdateStatus.state === 'error');
    assert.deepEqual(await state(), beforeFailedRecalculation);
    const repaired = await page.evaluate(() => {
        const utils = RPHubUiTemplateUtils;
        const template = { id: 'array', initialVariableState: [{ hp: 1 }, { hp: 2 }], variableState: [{ hp: 1 }, { hp: 2 }], changeLog: [] };
        const parsed = utils.parseUiTemplateUpdates('[{"hp":5},{"hp":"坏"},{"hp":"坏"}]', [template]);
        utils.applyUiTemplateUpdateListToTemplate(template, utils.normalizeUiTemplateUpdateList(parsed, [template]));
        const rewind = { variableState: { energy: 42, bag: { bonus: 2 } }, changeLog: [{ id: 'new', changes: { 'bag.bonus': { to: 2 } } }] };
        variableToolsTestCtx.hooks.call('rebuildUiTemplateStateFromLogs', rewind, []);
        let editorRejected = false;
        try { utils.normalizeUiTemplateUpdateList({ updates: [{ id: 'array', variables: [{ hp: '坏' }] }] }, [template]); }
        catch (_) { editorRejected = true; }
        return { array: template.variableState, energy: rewind.variableState.energy, bagKeys: Object.keys(rewind.variableState.bag), editorRejected };
    });
    assert.deepEqual(repaired, { array: [{ hp: 5 }, { hp: 2 }], energy: 42, bagKeys: [], editorRejected: true });
    console.log('PASS invalid fields alone are skipped; valid fields update and older values outside retained history survive recalculation');

    reply = '继续探索。\n<ui_template_updates>{"updates":[{"id":"status","variables":{"hp":"7","note":123,"stats.hp":"9"}},{"templateId":"status","data":{"items":[{"name":"甲","alive":"false"}]}}]}</ui_template_updates>';
    await send('继续探索');
    assert.equal((await state()).hp, 7); assert.equal((await state()).note, '123');
    assert.deepEqual((await state()).stats, { hp: 9, mp: 5 });
    assert.deepEqual((await state()).items, [{ name: '甲', alive: false }]);
    const shapes = await page.evaluate(() => {
        const utils = RPHubUiTemplateUtils, template = vm().activeUiTemplates[0];
        return [
            { state: { hp: '6' } },
            [{ templateId: 'STATUS', data: { hp: '6' } }],
            { 状态栏: { hp: '6' } },
            { updates: [{ id: 'status', variables: { hp: '6' } }] }
        ].map(shape => utils.normalizeUiTemplateUpdateList(utils.parseUiTemplateUpdates(JSON.stringify(shape), [template]), [template]));
    });
    for (const shape of shapes) assert.deepEqual(shape, [{ id: 'status', variables: { hp: 6 } }]);
    console.log('PASS wrapped updates merge duplicate templates, convert types and restore flat paths');

    const history = await page.evaluate(() => {
        const template = vm().activeUiTemplates[0];
        for (let i = 1; i <= 305; i++) RPHubUiTemplateUtils.applyUiTemplateUpdateListToTemplate(template, [{ id: template.id, variables: { hp: i + 20 } }], { turn: i });
        return template.changeLog.map(log => log.turn);
    });
    assert.equal(history.length, 300); assert.equal(history[0], 305); assert.equal(history.at(-1), 6);
    await page.evaluate(async () => { await variableToolsTestCtx.hooks.call('saveConversationMutationNow', { saveTemplateRuntime: true }); await RPH_R2_FLUSH_PERSISTENCE(); });
    await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
    assert.equal(await page.evaluate(() => vm().activeUiTemplates[0].changeLog.length), 300);
    assert.equal((await state()).hp, 325);
    assert.deepEqual(errors, []);
    console.log('PASS 300 most recent changes survive reload through normal template storage');
} finally { await browser.close(); await harness.close(); }
