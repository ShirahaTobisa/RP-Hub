import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream, clickComposerButton } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    const source = await fs.readFile(new URL('../src/DB/modules/reading-tools.js', import.meta.url), 'utf8');
    await page.route('**/reading-tools.js', route => route.fulfill({ contentType: 'text/javascript', body: source }));
    await page.route('**/v1/**', route => route.fulfill({ json: { data: [] } }));
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async ({ base }) => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ url: base + '/reading-tools.js', enabled: true, hooks: true }]));
        const character = { uuid: 'reader-card', name: '阅读角色', first_mes: '开场', worldInfo: [], regexScripts: [], uiTemplates: [] };
        const user = { uuid: 'fixture-user', name: '用户', person: 'second' };
        const messages = Array.from({ length: 100 }, (_, index) => ({ id: `m${index}`, role: 'assistant', name: '阅读角色', content: index === 1 ? '旧楼关键词 关键词' : index === 99 ? '最新关键词' : `正文 ${index}` }));
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [character.uuid] }], ['rp_hub_character_' + character.uuid, character],
            ['rp_hub_chat_' + character.uuid, messages], ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'test', model: 'test', stream: false }],
            ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]); db.close();
    }, { base: harness.url });
    await page.goto(harness.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const composer = page.locator('[data-rph-workshop-composer-button="reading-tools"]');
    await composer.waitFor({ state: 'attached', timeout: 45000 });
    await page.waitForSelector('[data-chat-index="99"]');
    assert.equal(await page.locator('[data-chat-index="1"]').count(), 0);
    const boundary = await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        const index = Number(document.querySelector('[data-chat-index]').dataset.chatIndex) - 2;
        state.chatHistory[index].content = '边界目标'; return index;
    });
    assert.ok(boundary > 1);
    await clickComposerButton(page, 'reading-tools');
    const panel = page.locator('[data-rph-workshop-panel]');
    await panel.locator('input').fill('边界目标');
    await panel.getByText('找到 1 处', { exact: true }).waitFor();
    await panel.locator('.rph-reading-item').click();
    await page.waitForSelector(`[data-chat-index="${boundary}"].rph-reading-target`);
    assert.equal(await page.evaluate(() => Number(document.querySelector('[data-chat-index]').dataset.chatIndex)), boundary);
    assert.equal(await page.locator('[data-chat-index="1"]').count(), 0);
    await clickComposerButton(page, 'reading-tools');
    await panel.locator('input').fill('关键词');
    await panel.getByText('找到 3 处', { exact: true }).waitFor();
    await panel.getByRole('button', { name: /第 2 楼/ }).first().click();
    await page.waitForSelector('[data-chat-index="1"].rph-reading-target');
    assert.equal(await page.evaluate(() => CSS.highlights.get('rph-reading-result')?.size), 1);
    await clickComposerButton(page, 'reading-tools');
    await panel.getByRole('button', { name: '下一处' }).click();
    await page.waitForSelector('[data-chat-index="1"].rph-reading-target');
    await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        state.chatHistory[99].content = '编辑后的消息';
        state.chatHistory.push({ id: 'extra', role: 'assistant', content: '新增关键词 关键词' });
    });
    await clickComposerButton(page, 'reading-tools');
    await panel.getByText('找到 4 处，当前 2', { exact: true }).waitFor();
    await panel.getByRole('button', { name: /第 101 楼：新增关键词/ }).first().waitFor();
    await page.evaluate(async () => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        state.isGenerating = true; await Vue.nextTick();
        state.chatHistory.pop(); state.chatHistory[99].content = '生成后的关键词';
        state.isGenerating = false;
    });
    await panel.getByText('找到 3 处，当前 2', { exact: true }).waitFor();
    await panel.getByRole('button', { name: /第 100 楼：生成后的关键词/ }).waitFor();
    await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        state.chatHistory[99].content = '已移除';
        [...document.querySelectorAll('.rph-reading-item')].find((el) => el.textContent.includes('第 100 楼')).click();
    });
    await panel.getByText('找到 2 处，当前 2', { exact: true }).waitFor();
    await page.getByText('搜索结果已变化，请重新选择').waitFor();
    await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        (app._instance || app._container._vnode.component).proxy.chatHistory[99].content = 'aaaa';
    });
    await panel.locator('input').fill('aa');
    await panel.getByText('找到 2 处', { exact: true }).waitFor();
    await panel.locator('.rph-reading-item').nth(1).click();
    await page.waitForSelector('[data-chat-index="99"].rph-reading-target');
    assert.deepEqual(await page.evaluate(() => { const range = [...CSS.highlights.get('rph-reading-result')][0]; return [range.startOffset, range.endOffset, range.toString()]; }), [2, 4, 'aa']);
    await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        (app._instance || app._container._vnode.component).proxy.chatHistory[99].content = '最新关键词';
    });
    await clickComposerButton(page, 'reading-tools');
    await panel.getByText('找到 0 处', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '下一处' }).isDisabled(), true, 'nothing to jump to: the buttons are disabled');
    assert.equal(await page.locator('.rph-reading-target').count(), 0);
    assert.equal(await page.evaluate(() => CSS.highlights.has('rph-reading-result')), false);
    await panel.locator('[data-rph-workshop-panel-close]').click();
    await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        const message = Vue.toRaw(state.chatHistory[0]); let value = message.content;
        window.searchReads = 0;
        Object.defineProperty(message, 'content', { configurable: true, enumerable: true, get() {
            const stack = new Error().stack;
            if (/\bat find \(/.test(stack)) { window.searchReads++; window.lastSearchStack = stack; }
            return value;
        }, set(next) { value = next; } });
        window.searchMessage = message;
    });
    const generationEnd = () => page.evaluate(async () => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        state.isGenerating = true; await Vue.nextTick(); state.isGenerating = false; await Vue.nextTick();
    });
    await generationEnd();
    assert.equal(await page.evaluate(() => window.searchReads), 0, await page.evaluate(() => window.lastSearchStack));
    await clickComposerButton(page, 'reading-tools');
    assert.ok(await page.evaluate(() => window.searchReads) > 0);
    await panel.getByRole('button', { name: '收藏', exact: true }).click();
    await page.evaluate(() => { window.searchReads = 0; });
    await generationEnd();
    assert.equal(await page.evaluate(() => window.searchReads), 0);
    await panel.locator('[data-rph-workshop-panel-close]').click();
    await page.evaluate(() => {
        const value = window.searchMessage.content;
        Object.defineProperty(window.searchMessage, 'content', { configurable: true, enumerable: true, writable: true, value });
    });
    const star = page.locator('[data-chat-index="1"] [data-rph-workshop-attach="reading-tools"] button');
    // 官方 2.0.7 起屏幕外的楼层只留占位，滚到眼前才画出内容，收藏按钮也是那时才挂上。
    await page.locator('[data-chat-index="1"]').scrollIntoViewIfNeeded();
    await star.click();
    await page.getByText('已收藏', { exact: true }).waitFor();
    // 收过的消息星形填实；再点一次取消收藏、星形变回空心；第三次点又收上（下面按唯一一条来找）。
    assert.equal(await star.getAttribute('aria-pressed'), 'true');
    await star.click();
    await page.getByText('已取消收藏', { exact: true }).waitFor();
    assert.equal(await star.getAttribute('aria-pressed'), 'false');
    await star.click();
    await page.waitForFunction(() => document.querySelector('[data-chat-index="1"] [data-rph-workshop-attach="reading-tools"] button').getAttribute('aria-pressed') === 'true');
    await clickComposerButton(page, 'reading-tools');
    await panel.getByRole('button', { name: '收藏', exact: true }).click();
    await panel.getByText('旧楼关键词 关键词', { exact: true }).waitFor();
    await panel.getByText(/阅读角色 · .* · 第 2 楼/).waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await composer.waitFor({ state: 'attached', timeout: 45000 });
    await clickComposerButton(page, 'reading-tools');
    await panel.getByRole('button', { name: '收藏', exact: true }).click();
    await panel.getByText('旧楼关键词 关键词', { exact: true }).waitFor();
    await panel.getByRole('button', { name: '删除' }).click();
    await panel.getByText('暂无收藏').waitFor();
    assert.equal(await page.locator('[data-rph-workshop-attach="reading-tools"] [aria-pressed="true"]').count(), 0, 'no star stays filled after the favorite is deleted');
    await panel.locator('[data-rph-workshop-panel-close]').click();
    await page.evaluate(async () => {
        const app = document.querySelector('#app').__vue_app__;
        (app._instance || app._container._vnode.component).proxy.chatHistory[99].content = '最新关键词';
        await Vue.nextTick();
    });
    await page.waitForSelector('[data-chat-index="99"] .message-content-wrapper .markdown-body');
    await page.evaluate(() => {
        const body = document.querySelector('[data-chat-index="99"] .message-content-wrapper .markdown-body');
        const text = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode();
        const range = new Range(); range.setStart(text, 0); range.setEnd(text, 2);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.locator('[data-chat-index="99"] [data-rph-workshop-attach="reading-tools"] button').click();
    await clickComposerButton(page, 'reading-tools');
    await panel.getByRole('button', { name: '收藏', exact: true }).click();
    await panel.getByText('最新', { exact: true }).waitFor();
    await panel.locator('[data-rph-workshop-panel-close]').click();
    // 这条消息只收过一小段文字，星也是实心：不选文字再点一次，是取消这条消息的收藏，星变回空心。
    const pickedStar = page.locator('[data-chat-index="99"] [data-rph-workshop-attach="reading-tools"] button');
    assert.equal(await pickedStar.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => getSelection().removeAllRanges());
    await pickedStar.click();
    await page.getByText('已取消收藏', { exact: true }).waitFor();
    assert.equal(await pickedStar.getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => {
        const body = document.querySelector('[data-chat-index="99"] .message-content-wrapper');
        const image = document.createElement('img'); image.width = 80; image.height = 80; image.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='; body.append(image);
    });
    const image = page.locator('[data-chat-index="99"] .message-content-wrapper img');
    await image.click();
    await panel.getByRole('img').waitFor();
    await panel.locator('[data-rph-workshop-panel-close]').click();
    const save = page.locator('[data-chat-index="99"] .rph-reading-save button');
    await save.waitFor();
    const download = page.waitForEvent('download');
    await save.click();
    assert.equal((await download).suggestedFilename().startsWith('聊天图片'), true);
    const clock = await page.evaluate(() => {
        const original = Date.now; let now = original(); Date.now = () => now;
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        now += 120000; Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange'));
        const before = Number(localStorage.getItem('rph_mod_reading-tools::elapsed'));
        now += 180000; Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange'));
        const after = Number(localStorage.getItem('rph_mod_reading-tools::elapsed'));
        Date.now = original; delete document.hidden;
        return { before, after };
    });
    assert.ok(clock.before >= 120000);
    assert.equal(clock.after, clock.before);
    await page.evaluate(async () => {
        const app = document.querySelector('#app').__vue_app__;
        const state = (app._instance || app._container._vnode.component).proxy;
        state.currentView = 'settings'; await Vue.nextTick();
        state.chatContainer.scrollTop = 0; state.currentView = 'chat'; await Vue.nextTick(); await Vue.nextTick();
    });
    assert.equal(await page.evaluate(() => { const app = document.querySelector('#app').__vue_app__; const el = (app._instance || app._container._vnode.component).proxy.chatContainer; return el.scrollTop + el.clientHeight >= el.scrollHeight - 2; }), true);
    assert.deepEqual(errors, []);
    console.log('reading tools: search, favorites, images, foreground time and return to chat passed');
} finally { await browser.close(); await harness.close(); }
