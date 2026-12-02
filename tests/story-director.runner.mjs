import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream, clickComposerButton, root } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
const page = await context.newPage();
const errors = [], requests = [];
let responseMode = 'ok', retryCount = 0;
page.on('pageerror', error => errors.push(error.message));
await page.addInitScript(() => { window.vm = () => {
    const app = document.querySelector('#app').__vue_app__;
    return (app._instance || app._container._vnode.component).proxy;
};
    const rawGet = IDBObjectStore.prototype.get;
    const held = new WeakSet();
    const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
    IDBObjectStore.prototype.get = function (key) {
        if (window.holdDraft && key === 'story-director::scope:["director-c","main"]') held.add(this.transaction);
        return rawGet.call(this, key);
    };
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { ...complete, set(fn) {
        complete.set.call(this, held.has(this) ? event => { window.releaseDraft = () => fn.call(this, event); } : fn);
    } });
});
const ready = () => page.locator('[data-rph-workshop-composer-button="story-director"]').waitFor({ state: 'attached', timeout: 45000 });
const input = () => page.locator('textarea.island-input');
const close = async () => {
    const panel = await page.locator('[data-rph-workshop-panel]').elementHandle();
    await page.locator('[data-rph-workshop-panel-close]').click();
    await page.waitForFunction(node => !node.isConnected, panel);
};
const director = () => clickComposerButton(page, 'story-director');
const flush = () => page.evaluate(async () => { await Vue.nextTick(); await RPHubSDK.flush(); });
const saved = key => page.evaluate(async key => {
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('RPHubWorkshop');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const record = await new Promise((resolve, reject) => {
        const request = db.transaction('data').objectStore('data').get('story-director::scope:' + key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    db.close();
    return record;
}, key);
const mainScope = JSON.stringify(['director-a', 'main']);

try {
    const code = await fs.readFile(path.join(root, 'src/DB/modules/story-director.js'), 'utf8');
    await page.route('**/DB/modules/story-director.js', route => route.fulfill({ contentType: 'text/javascript', body: code }));
    await page.route('**/v1/models', route => route.fulfill({ json: { data: [{ id: 'fixture' }] } }));
    await page.route('**/v1/chat/completions', route => {
        requests.push(route.request().postDataJSON());
        if (responseMode === 'fail') return route.fulfill({ status: 500, json: { error: { message: '模拟接口失败' } } });
        if (responseMode === 'retry' && retryCount++ === 0) return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] } });
        return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: '车站里传来脚步声。' }, finish_reason: 'stop' }] } });
    });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([
            { id: 'story-director', url: base + '/DB/modules/story-director.js', enabled: true, hooks: true }
        ]));
        const characters = ['a', 'b', 'c'].map(id => ({ uuid: 'director-' + id, name: '角色' + id, description: '隔离验收', first_mes: '站台很安静。', worldInfo: [], regexScripts: [], uiTemplates: [] }));
        const user = { uuid: 'fixture-user', name: '隔离用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: characters.map(char => char.uuid) }],
            ...characters.flatMap(char => [
                ['rp_hub_character_' + char.uuid, char],
                ['rp_hub_chat_' + char.uuid, [{ id: 'greeting-' + char.uuid, role: 'assistant', name: char.name, content: char.first_mes }]]
            ]),
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_worldinfo', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await ready();

    await page.evaluate(async () => {
        const db = await new Promise(resolve => { const request = indexedDB.open('RPHubWorkshop'); request.onsuccess = () => resolve(request.result); });
        await new Promise(resolve => {
            const tx = db.transaction('data', 'readwrite');
            tx.objectStore('data').put({ draft: '尚未读完的原草稿' }, 'story-director::scope:["director-c","main"]');
            tx.oncomplete = resolve;
        });
        db.close();
        window.holdDraft = true;
        await vm().selectCharacter(2);
    });
    await page.waitForFunction(() => window.releaseDraft);
    await page.evaluate(async () => { await vm().selectCharacter(0); window.holdDraft = false; window.releaseDraft(); });
    await page.evaluate(() => vm().selectCharacter(2));
    await page.waitForFunction(() => vm().userInput === '尚未读完的原草稿');
    assert.equal((await saved(JSON.stringify(['director-c', 'main']))).draft, '尚未读完的原草稿');
    await page.evaluate(() => vm().selectCharacter(0));
    console.log('PASS leaving a scope before its draft finishes loading never overwrites the saved draft with an empty placeholder');

    await input().fill('主线未发送的文字');
    await page.evaluate(() => { vm().currentView = 'settings'; });
    await page.evaluate(() => { vm().currentView = 'chat'; });
    assert.equal(await input().inputValue(), '主线未发送的文字');
    await page.evaluate(() => vm().selectCharacter(1));
    await page.waitForFunction(() => vm().userInput === '');
    await input().fill('第二张卡的草稿');
    await page.evaluate(() => vm().selectCharacter(0));
    await page.waitForFunction(() => vm().userInput === '主线未发送的文字');
    await page.evaluate(() => vm().createStoryBranch());
    const branch = await page.evaluate(() => vm().currentStoryBranch.id);
    assert.notEqual(branch, 'main');
    await page.waitForFunction(() => vm().userInput === '');
    await input().fill('分支的草稿');
    await page.evaluate(() => vm().switchStoryBranch('main'));
    await page.waitForFunction(() => vm().userInput === '主线未发送的文字');
    await flush();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready();
    await page.waitForFunction(() => vm().userInput === '主线未发送的文字');
    await page.evaluate(id => vm().switchStoryBranch(id), branch);
    await page.waitForFunction(() => vm().userInput === '分支的草稿');
    await page.evaluate(() => vm().switchStoryBranch('main'));
    await page.waitForFunction(() => vm().userInput === '主线未发送的文字');
    console.log('PASS drafts survive navigation, card/branch changes and reload without leaking between scopes');

    const longDraft = '长草稿'.repeat(30000);
    await input().fill(longDraft);
    await flush();
    assert.equal((await saved(mainScope)).draft, longDraft);
    await input().fill('正常消息');
    await page.evaluate(() => vm().sendMessage());
    await flush();
    assert.equal((await saved(mainScope)).draft, '');
    assert.equal(await input().inputValue(), '');
    assert.ok(!JSON.stringify(requests.at(-1)).match(/scene_note|director_note|narrative_granularity/));
    console.log('PASS long drafts use plugin data storage; valid send clears the draft; normal adds no instructions');

    await director();
    await page.locator('[data-scene-note]').fill('场景甲：深夜的车站');
    await page.locator('[data-scene-depth]').fill('2');
    await page.locator('[data-director-note]').fill('只在这一轮让站长出现');
    await flush();
    const screenshotDir = path.join(root, 'evidence/b-group');
    await fs.mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: path.join(screenshotDir, 'director-mobile.png'), animations: 'disabled' });
    await close();

    // 模拟记忆请求：即便正在生成，也不能消费导演小纸条。
    await page.evaluate(async base => {
        vm().isGenerating = true;
        try {
            await fetch(base + '/v1/chat/completions', { method: 'POST', body: JSON.stringify({ messages: [
                { role: 'system', content: '你是角色扮演对话的逐轮记忆整理器。' }, { role: 'user', content: '整理记忆' }
            ] }) });
        } finally { vm().isGenerating = false; }
    }, harness.url);
    assert.equal((await saved(mainScope)).director, '只在这一轮让站长出现');
    assert.ok(!JSON.stringify(requests.at(-1)).includes('场景甲'));

    await input().fill('走向售票口');
    const count = requests.length;
    const send = page.locator('.island-send:not(.island-send--stop)');
    await send.hover();
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    await page.locator('[data-story-pace="fast"]').click();
    assert.equal(requests.length, count, 'long press must not send the draft');
    assert.equal(await input().inputValue(), '走向售票口');
    assert.equal(await page.locator('html').getAttribute('data-rph-story-pace'), 'fast');
    const cdp = await context.newCDPSession(page);
    const box = await send.boundingBox();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-rph-workshop-panel]').count(), 1, 'touch release must leave the pace picker open');
    assert.equal(requests.length, count, 'touch long press must not send');
    await page.locator('[data-story-pace="fast"]').tap();
    await send.click();
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.at(-1)?.role === 'assistant');
    await flush();
    const first = requests.at(-1).messages;
    const sceneIndex = first.findIndex(message => String(message.content).includes('<scene_note>'));
    assert.equal(first.length - 1 - sceneIndex, 2);
    assert.equal(first.filter(message => JSON.stringify(message).includes('<director_note>')).length, 1);
    assert.ok(JSON.stringify(first).includes('narrative_granularity mode=\\"fast\\"'));
    assert.equal((await saved(mainScope)).director, '');
    assert.ok(!(await page.evaluate(() => JSON.stringify(vm().chatHistory))).match(/scene_note|director_note|narrative_granularity|场景甲/));
    console.log('PASS long press selects pace without sending; scene depth and one-shot direction affect only the outgoing main request');

    await input().fill('继续交谈');
    await page.evaluate(() => vm().sendMessage());
    assert.ok(JSON.stringify(requests.at(-1)).includes('场景甲'));
    assert.ok(!JSON.stringify(requests.at(-1)).includes('<director_note>'));
    await page.evaluate(id => vm().switchStoryBranch(id), branch);
    await director();
    assert.equal(await page.locator('[data-scene-note]').inputValue(), '');
    await page.locator('[data-scene-note]').fill('分支乙的白天');
    await page.locator('[data-rph-workshop-panel] [data-story-pace="normal"]').click();
    await close();
    await page.evaluate(() => vm().switchStoryBranch('main'));
    await director();
    assert.equal(await page.locator('[data-scene-note]').inputValue(), '场景甲：深夜的车站');
    await page.locator('[data-scene-note]').fill('');
    await close();
    await input().fill('恢复正常');
    await page.evaluate(() => vm().sendMessage());
    assert.ok(!JSON.stringify(requests.at(-1)).match(/scene_note|director_note|narrative_granularity/));
    await director();
    await page.locator('[data-director-note]').fill('失败和重试都应保留这张纸条');
    await close();
    responseMode = 'fail';
    await input().fill('模拟失败');
    await page.evaluate(() => vm().sendMessage());
    assert.equal((await saved(mainScope)).director, '失败和重试都应保留这张纸条');
    responseMode = 'retry';
    await page.evaluate(() => { vm().settings.model = 'gemini-fixture'; vm().settings.preventTruncation = true; });
    await input().fill('模拟自动重试');
    const beforeRetry = requests.length;
    await page.evaluate(() => vm().sendMessage());
    assert.equal(requests.length - beforeRetry, 2);
    assert.ok(requests.slice(beforeRetry).every(body => JSON.stringify(body).includes('失败和重试都应保留这张纸条')));
    await flush();
    assert.equal((await saved(mainScope)).director, '');
    responseMode = 'ok';
    console.log('PASS failed requests preserve direction; automatic Gemini retries carry the same direction and clear it only after a real reply');
    await flush();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready();
    assert.equal(await page.locator('html').getAttribute('data-rph-story-pace'), 'normal');
    await page.setViewportSize({ width: 1280, height: 900 });
    await director();
    await page.locator('[data-scene-note]').waitFor({ state: 'visible' });
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('[data-rph-workshop-panel]')).opacity) === 1);
    await page.screenshot({ path: path.join(screenshotDir, 'director-desktop.png'), animations: 'disabled' });
    assert.deepEqual(errors, []);
    console.log('PASS scene notes stay branch-specific; directions do not repeat; normal restores unmodified requests; UI has no page errors');
} catch (error) {
    console.error('Visible dialogs:', await page.locator('.app-modal-overlay:visible').allTextContents());
    await fs.mkdir(path.join(root, 'evidence/b-group'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'evidence/b-group/director-failure.png') });
    throw error;
} finally {
    await browser.close();
    await harness.close();
}
