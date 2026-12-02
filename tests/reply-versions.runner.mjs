import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const errors = [];
    let fail = false, serial = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => { window.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; });
    const code = (await fs.readFile(new URL('../DB/modules/reply-versions.js', import.meta.url), 'utf8')).replace('init(ctx) {', 'init(ctx) { window.replyVersionsTestCtx = ctx;');
    await page.route('**/DB/modules/reply-versions.js', route => route.fulfill({ contentType: 'text/javascript', body: code }));
    await page.route('**/v1/chat/completions', route => {
        if (fail) return route.fulfill({ status: 500, json: { error: { message: '模拟重抽失败' } } });
        serial++;
        return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: `新回复 ${serial}。\n<ui_template_updates>{"hp":${20 + serial}}</ui_template_updates>` }, finish_reason: 'stop' }] } });
    });
    await page.goto(harness.url + '/seed.html'); await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify(['variable-tools', 'reply-versions'].map(id => ({ id, url: base + '/DB/modules/' + id + '.js', enabled: true, hooks: true }))));
        const template = { id: 'status', name: '状态栏', enabled: true, scope: 'character', initialVariableState: { hp: 100, energy: 0 }, variableState: { hp: 10, energy: 42 },
            changeLog: [{ id: 'old-log', time: 1, turn: 1, changes: { hp: { from: 100, to: 10 } } }], htmlTemplate: '<div>体力 {{hp}}</div>' };
        const cards = ['a', 'b'].map(id => ({ uuid: 'versions-' + id, name: '版本角色' + id, first_mes: '开场白', uiTemplates: [template], worldInfo: [], regexScripts: [] }));
        const user = { uuid: 'u', name: '用户', person: 'second' }, db = await fixture.db();
        await fixture.write(db, [['rp_hub_character_index', { order: cards.map(char => char.uuid) }],
            ...cards.flatMap(char => [['rp_hub_character_' + char.uuid, char], ['rp_hub_chat_' + char.uuid, [
                { id: char.uuid + '-g', role: 'assistant', content: '开场白' }, { id: char.uuid + '-u', role: 'user', content: '继续' }, { id: char.uuid + '-a', role: 'assistant', content: '原来的回复' }
            ]]]),
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture', stream: false, uiTemplateEnabled: true, uiTemplateMainModelAnalysis: true }],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', 'u'], ['rp_hub_last_active_char', 0]]);
        db.close();
    }, harness.url);
    const count = () => page.locator('[data-reply-version-count]');
    const waitCount = text => page.waitForFunction(text => document.querySelector('[data-reply-version-count]')?.textContent.trim() === text, text, { timeout: 45000 });
    const read = () => page.evaluate(() => ({ content: vm().chatHistory.at(-1)?.content, hp: vm().currentUiTemplates[0]?.variableState.hp, count: vm().chatHistory.length }));
    const stored = () => page.evaluate(() => replyVersionsTestCtx.data.get('message:' + JSON.stringify([vm().currentCharacter.uuid, vm().currentStoryBranch.id]) + ':' + vm().chatHistory.findLast(message => message.role === 'assistant')?.id));
    const regenerate = async expected => {
        const previousId = await page.evaluate(() => vm().chatHistory.at(-1).id);
        await page.evaluate(() => vm().regenerateMessage(vm().chatHistory.length - 1));
        await page.getByRole('button', { name: '确认', exact: true }).click();
        await page.waitForFunction(id => vm().chatHistory.at(-1)?.role === 'assistant' && vm().chatHistory.at(-1)?.id !== id, previousId);
        await waitCount(expected);
        await page.waitForFunction(() => !vm().isConversationBusy);
        await page.waitForFunction(() => !document.querySelector('[aria-label="上一版"]')?.disabled);
    };
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' }); await waitCount('1 / 1');
    await page.evaluate(() => vm().regenerateMessage(vm().chatHistory.length - 1));
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await stored(), undefined);
    assert.deepEqual(await read(), { content: '原来的回复', hp: 10, count: 3 });
    await regenerate('2 / 2');
    assert.equal((await read()).hp, 21);
    assert.equal(await page.evaluate(() => vm().currentUiTemplates[0].variableState.energy), 42, 'pruning retained logs preserves older changes that rolled out of history');
    await page.getByRole('button', { name: '上一版', exact: true }).click(); await waitCount('1 / 2');
    assert.deepEqual(await read(), { content: '原来的回复', hp: 10, count: 3 });
    await page.getByRole('button', { name: '下一版', exact: true }).click(); await waitCount('2 / 2');
    assert.equal((await read()).hp, 21); assert.match((await read()).content, /^新回复 1/);
    const record = await stored();
    assert.equal(record.versions.filter(value => value === null).length, 1);
    assert.doesNotMatch(JSON.stringify(record), /"(?:avatar|htmlTemplate|uiTemplateBlocks|variableState)"/);
    await page.evaluate(() => vm().chatHistory.push({ id: 'pending-user', role: 'user', content: '等待回复' }));
    await page.waitForFunction(() => document.querySelector('[data-rph-reply-versions]')?.hidden);
    assert.equal((await stored()).versions.length, 2, 'no new AI reply means the last AI alternatives still belong to this branch');
    await page.evaluate(() => vm().chatHistory.pop()); await waitCount('2 / 2');
    await fs.mkdir(new URL('../evidence/reply-versions/', import.meta.url), { recursive: true });
    await page.locator('[data-rph-reply-versions]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: new URL('../evidence/reply-versions/mobile.png', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, ''), animations: 'disabled' });
    console.log('PASS cancelling writes nothing; confirmed regeneration keeps the old reply and both versions restore their own variables');

    const earlierId = await page.evaluate(() => vm().chatHistory.at(-1).id);
    await page.evaluate(async () => { vm().userInput = '接着往前走'; await vm().sendMessage(); });
    await waitCount('1 / 1');
    await regenerate('2 / 2');
    const laterId = await page.evaluate(() => vm().chatHistory.at(-1).id);
    const messageData = id => page.evaluate(id => replyVersionsTestCtx.data.get('message:' + JSON.stringify([vm().currentCharacter.uuid, vm().currentStoryBranch.id]) + ':' + id), id);
    assert.deepEqual(await messageData(earlierId), record, 'regenerating another reply does not rewrite earlier alternatives');
    await page.evaluate(() => vm().deleteMessage(vm().chatHistory.length - 2));
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.waitForFunction(id => vm().chatHistory.at(-1)?.id === id, earlierId);
    await page.evaluate(async id => {
        const key = 'message:' + JSON.stringify([vm().currentCharacter.uuid, vm().currentStoryBranch.id]) + ':' + id;
        const deadline = Date.now() + 10000;
        while (await replyVersionsTestCtx.data.get(key)) {
            if (Date.now() > deadline) throw new Error('Deleted reply alternatives were not removed');
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }, laterId);
    await waitCount('2 / 2');
    assert.equal(await messageData(laterId), undefined, 'deleting the later turn removes its alternatives');
    await page.getByRole('button', { name: '上一版', exact: true }).click(); await waitCount('1 / 2');
    assert.equal((await read()).content, '原来的回复');
    await page.getByRole('button', { name: '下一版', exact: true }).click(); await waitCount('2 / 2');
    console.log('PASS each reply keeps its own versions; deleting the later turn exposes the earlier alternatives');

    fail = true;
    await page.evaluate(() => vm().regenerateMessage(vm().chatHistory.length - 1));
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.locator('.toast-item').filter({ hasText: /已恢复|已回到/ }).waitFor({ timeout: 30000 });
    await waitCount('2 / 2');
    assert.equal((await read()).hp, 21); assert.match((await read()).content, /^新回复 1/);
    assert.equal((await stored()).versions.length, 2);
    fail = false;
    for (let i = 3; i <= 13; i++) await regenerate(`${Math.min(i, 12)} / ${Math.min(i, 12)}`);
    assert.equal((await stored()).versions.length, 12);
    await page.getByRole('button', { name: '上一版', exact: true }).click(); await waitCount('11 / 12');
    const selected = await read();
    console.log('PASS failed regeneration restores the selected reply and variables; alternatives stop at 12 including the active version');

    await page.evaluate(() => vm().createStoryBranch());
    const branch = await page.evaluate(() => vm().currentStoryBranch.id);
    assert.notEqual(branch, 'main'); await waitCount('1 / 1');
    await regenerate('2 / 2');
    await page.evaluate(() => vm().switchStoryBranch('main')); await waitCount('11 / 12');
    assert.deepEqual(await read(), selected);
    await page.evaluate(() => vm().selectCharacter(1)); await waitCount('1 / 1');
    assert.equal(await stored(), undefined);
    await page.evaluate(() => vm().selectCharacter(0)); await waitCount('11 / 12');
    await page.evaluate(async () => { await RPHubSDK.flush(); await RPH_R2_FLUSH_PERSISTENCE(); });
    await page.evaluate(async () => {
        const scope = JSON.stringify([vm().currentCharacter.uuid, vm().currentStoryBranch.id]);
        const key = 'message:' + scope + ':' + vm().chatHistory.at(-1).id;
        await replyVersionsTestCtx.data.set('scope:' + scope, await replyVersionsTestCtx.data.get(key));
        await replyVersionsTestCtx.data.remove(key);
    });
    await page.reload({ waitUntil: 'domcontentloaded' }); await waitCount('11 / 12');
    assert.deepEqual(await read(), selected);
    assert.equal(await page.evaluate(async () => Array.isArray(await replyVersionsTestCtx.data.get('scope:' + JSON.stringify([vm().currentCharacter.uuid, vm().currentStoryBranch.id])))), true);
    await page.locator('.app-nav-trigger:visible').first().click();
    await page.locator('[data-rph-workshop-manager-entry]').click();
    await page.locator('[data-rph-workshop-module-row]').filter({ hasText: '重抽多版本' }).locator('[data-rph-workshop-uninstall]').click();
    await page.getByText('插件已卸载，刷新后生效', { exact: true }).waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-rph-workshop-composer-button="variable-tools"]').waitFor({ state: 'attached', timeout: 45000 });
    assert.equal(await count().count(), 0); assert.deepEqual(await read(), selected);
    assert.deepEqual(errors, []);
    console.log('PASS alternatives stay separate across cards and branches, survive reload, and uninstall preserves the selected native reply');
} finally { await browser.close(); await harness.close(); }
