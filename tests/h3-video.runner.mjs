import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import worker from '../_worker.js';
import { startHarness, initializeFixture, chromium, chrome, root, defaultUpstream } from './sync-195.helpers.mjs';
import { MemoryBucket, installVideoService } from './h3-video.helpers.mjs';

// 「H3 视频」插件（在真的页面里）。/__h3 和 /image/api 的请求交给真的外壳代码处理，视频服务和聊天接口是假的：
// - 打开页面不连服务端；导航里有入口；消息操作栏里有按钮，点了带着这条消息打开工作台；
// - 填接口地址和卡密，卡密只进 HttpOnly Cookie；下拉框是自己画的，不露出浏览器的；选项记在插件自己的存储里；
// - 让聊天模型写提示词（请求内容和上游一样，别的插件改写不到它）；下单、查进度、成片存进 R2；删除用抽屉里的确认框。
const PASSWORD = 'sync-secret';
const CARD = 'card-secret-123';
const DIRECTOR = [
    'subject_definitions: <Subject 1>: a young woman with long black hair in a white dress, holding a clear umbrella.',
    'summary: PART 1 of 1 (0-15s total) — single 0-15s, portrait 9:16, rainy street at dusk.',
    'retention_analysis: keep her face, hair, dress and the umbrella consistent.',
    'detailed_description: PART RULE: one continuous beat. Speaker mapping: (S1) = <Subject 1>',
    '[Shot 1] At 00:00.000: medium shot, she opens the umbrella and glances back. (S1) <d>[Chinese]等我一下。</d>',
    'overall_soundscape: steady rain, cloth rustle, soft breath.',
    'non_diegetic_music: N/A'
].join('\n');
const shots = path.join(root, 'evidence/h3-video');
const service = installVideoService(CARD);
const bucket = new MemoryBucket();
const env = { RP_SYNC_R2: bucket, RP_SYNC_PASSWORD: PASSWORD };
const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const siteRequests = [], chatRequests = [], imageRequests = [], pageErrors = [], nativeDialogs = [];
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="768"><rect width="512" height="768" fill="#6b7fd8"/></svg>';

async function toWorker(route) {
    const request = route.request();
    siteRequests.push(request.method() + ' ' + new URL(request.url()).pathname);
    const response = await worker.fetch(new Request(request.url(), {
        method: request.method(), headers: await request.allHeaders(),
        body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postDataBuffer()
    }), env, { waitUntil() {} });
    const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== 'set-cookie'));
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies.join('\n');
    await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
}

async function openSite(viewport) {
    const page = await browser.newPage(viewport);
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('dialog', (dialog) => { nativeDialogs.push(dialog.message()); dialog.dismiss(); });
    await page.route('**/__h3/**', toWorker);
    await page.route('**/image/api/**', toWorker);
    await page.route('**/api/rp-image-thumb*', (route) => route.fulfill({ json: { ok: true } }));
    await page.route('**/api/rp-image?*', (route) => {
        imageRequests.push(route.request().method());
        return route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
    });
    // 另一个插件：登记了「改写聊天请求」，往每条主聊天请求后面加一条消息。
    await page.route('**/DB/modules/test-onchat.js', (route) => route.fulfill({
        contentType: 'application/javascript',
        body: "RPHubSDK.register({ id: 'test-onchat', name: '改写测试', version: '1.0.0', requiresApi: 3, init(ctx) { ctx.requests.onChat((body) => { body.messages.push({ role: 'system', content: 'ONCHAT-MARK' }); }); } });"
    }));
    await page.route('https://chat.example/**', (route) => {
        // 官方页面自己会来取模型列表，不算在内。
        if (!route.request().url().endsWith('/chat/completions')) return route.fulfill({ json: { data: [] }, headers: { 'access-control-allow-origin': '*' } });
        const body = route.request().postDataJSON();
        chatRequests.push({ url: route.request().url(), auth: route.request().headers().authorization, body });
        // 要 30 秒一段时，回前后两半（中间一行 ---------）。
        const content = body.messages[0].content.includes('30s Part') ? DIRECTOR + '\n---------\n' + DIRECTOR : DIRECTOR;
        return route.fulfill({
            json: { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } },
            headers: { 'access-control-allow-origin': '*' }
        });
    });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async ({ base, password }) => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_sync_password_v1', password);
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ url: base + '/DB/modules/h3-video.js', enabled: true }, { url: base + '/DB/modules/test-onchat.js', enabled: true }]));
        const uuid = 'h3-video-card';
        const character = { uuid, name: '夕', description: '黑色长发，白色连衣裙，总带着一把透明雨伞。', first_mes: '下雨了。', worldInfo: [], regexScripts: [], uiTemplates: [] };
        const user = { uuid: 'fixture-user', name: '用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [uuid] }], ['rp_hub_character_' + uuid, character],
            ['rp_hub_chat_' + uuid, [
                { id: 'ask-1', role: 'user', isSelf: true, content: '下雨了，我们走吧。' },
                { id: 'reply-1', role: 'assistant', name: character.name, content: '她撑开伞，回头看了你一眼，雨水顺着伞沿落下来。“等我一下。”' }
            ]],
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: 'https://chat.example/v1', apiKey: 'chat-key', model: 'story-model', imageGenKey: 'STD-isolated', fontFamily: 'modern', fontFamilyVersion: 4 }],
            ['rp_hub_global_worldinfo', [{ comment: '自动生图', constant: true, enabled: true, content: 'fixture', scope: 'global' }]], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, { base: harness.url, password: PASSWORD });
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.addLocatorHandler(page.getByRole('button', { name: /^(?:我)?知道了/ }).first(), (button) => button.click());
    await page.locator('#rph-h3-addon-root').waitFor({ state: 'attached', timeout: 45000 });
    return page;
}

const openNavEntry = async (page) => {
    await page.evaluate(() => [...document.querySelectorAll('.app-nav-trigger')].find((trigger) => trigger.offsetParent)?.click());
    await page.locator('[data-rph-workshop-nav-entry="h3-video"]').waitFor({ state: 'attached' });
    const label = (await page.locator('[data-rph-workshop-nav-entry="h3-video"]').textContent()).trim();
    await page.evaluate(() => document.querySelector('[data-rph-workshop-nav-entry="h3-video"]').click());
    return label;
};

try {
    await fs.mkdir(shots, { recursive: true });
    const page = await openSite({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const drawer = page.locator('#rph-h3-addon-root');
    const field = (selector) => drawer.locator(selector);
    const opened = drawer.locator('dialog:not(.ask)[open]');
    await page.waitForTimeout(1500);
    assert.deepEqual(siteRequests.filter((item) => item.includes('/__h3/')), [], 'opening the page does not contact the video endpoints');
    console.log('PASS the plugin loads without contacting the server');

    // 导航入口 → 工作台；用同步密码自动过口令，先让填接口地址和卡密。
    assert.equal(await openNavEntry(page), 'H3 视频');
    await opened.waitFor();
    await field('#conn-editor').waitFor({ state: 'visible' });
    assert.equal(await field('#generate').textContent(), '请先填写接口地址和卡密');
    await field('#h3-base-url').fill('https://h3.example');
    await field('#h3-card-code').fill(CARD);
    await field('#save-conn').click();
    await field('#conn-summary').waitFor({ state: 'visible' });
    const cookies = await page.context().cookies();
    assert.ok(cookies.filter((cookie) => cookie.name.startsWith('__h3_')).length >= 3, 'auth, card and address cookies are set');
    assert.ok(cookies.filter((cookie) => cookie.name.startsWith('__h3_')).every((cookie) => cookie.httpOnly));
    assert.ok(!(await page.evaluate(() => document.cookie + JSON.stringify(localStorage))).includes(CARD), 'the card is not readable from the page');
    console.log('PASS the nav entry opens the workspace and the card only lives in HttpOnly cookies');

    // 下拉框：原生的藏着存值，露出来的是自己画的按钮和菜单；选了以后值、按钮上的字、记下的选项都跟着变。
    await page.waitForFunction(() => document.querySelector('#rph-h3-addon-root').shadowRoot.querySelector('.pick[data-for="preset"]').textContent === '15 秒竖屏（768×1344）');
    assert.equal(await field('select:visible').count(), 0, 'no browser dropdown is shown');
    await field('.pick[data-for="opt-style"]').click();
    await field('.pick-menu [role=option]').filter({ hasText: '日系动漫' }).click();
    assert.equal(await field('#opt-style').evaluate((select) => select.value), 'anime');
    assert.equal(await field('.pick[data-for="opt-style"]').textContent(), '日系动漫');
    assert.equal(await field('.pick-menu').count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('rph_mod_h3-video::rph-h3-compile-prefs-v2')).style), 'anime');
    await page.screenshot({ path: path.join(shots, 'phone-compose.png') });
    await field('.pick[data-for="opt-pov"]').click();
    await page.screenshot({ path: path.join(shots, 'phone-menu.png') });
    await page.keyboard.press('Escape');
    assert.deepEqual([await field('.pick-menu').count(), await opened.count()], [0, 1], 'Escape closes the menu, not the workspace');
    console.log('PASS dropdowns are drawn by the plugin and choices are kept in the plugin storage');

    // 「回复里附带视频提示词」：默认关着；打开后预设里多一条「H3 视频分镜」（名字和正文是上游原样），再点就停用。
    const presetItem = () => page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__;
        const item = (app._instance?.proxy || app._container._vnode.component.proxy).presets.find((preset) => preset?.name === 'H3 视频分镜');
        return item ? { enabled: item.enabled !== false, role: item.role, head: String(item.content).split('\n')[0], tag: String(item.content).includes('h3video###中文视频提示词###') } : null;
    });
    await field('.body').evaluate((body) => body.scrollTo(0, 0));
    await field('#rphub-preset-bar').waitFor({ state: 'visible' });
    assert.deepEqual([await field('#rphub-preset-toggle').isChecked(), await presetItem()], [false, null]);
    await field('#rphub-preset-bar .switch').click();
    assert.deepEqual(await presetItem(), { enabled: true, role: 'system', head: '[H3 视频高光分镜规则]', tag: true });
    assert.equal(await field('#rphub-preset-toggle').isChecked(), true);
    assert.equal(await field('#notice').textContent(), '已开启，预设里多了一条「H3 视频分镜」。');
    // 写进的是页面自己的预设列表，页面照常把它存下来（刷新后还在，聊天时照常带上）。
    const storedPreset = () => page.evaluate(async () => {
        const db = await new Promise((resolve) => { indexedDB.open('RPHubDB').onsuccess = (event) => resolve(event.target.result); });
        const list = await new Promise((resolve) => { db.transaction('store').objectStore('store').get('rp_hub_presets').onsuccess = (event) => resolve(event.target.result); });
        db.close();
        return (list || []).find((preset) => preset?.name === 'H3 视频分镜')?.enabled;
    });
    for (const deadline = Date.now() + 10000; await storedPreset() !== true; await page.waitForTimeout(200)) assert.ok(Date.now() < deadline, 'the preset is saved by the page');
    await page.screenshot({ path: path.join(shots, 'phone-preset.png') });
    // 「编辑」：收起工作台，转到 RPH 的预设管理。
    const view = (next) => page.evaluate((next) => {
        const app = document.querySelector('#app').__vue_app__, proxy = app._instance?.proxy || app._container._vnode.component.proxy;
        return next ? proxy.currentView = next : proxy.currentView;
    }, next);
    const chatView = await view();
    await field('#open-preset-mgr').click();
    assert.deepEqual([await opened.count(), await view()], [0, 'presets']);
    await view(chatView);
    await openNavEntry(page);
    await opened.waitFor();
    await field('#rphub-preset-bar .switch').click();
    assert.equal((await presetItem()).enabled, false);
    console.log('PASS the reply-prompt switch is off by default and adds or disables the upstream preset');

    // 消息操作栏里的按钮：带着这条消息的正文打开工作台。
    await field('.close').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-rph-h3-btn="msg"]').length > 0);
    await page.screenshot({ path: path.join(shots, 'phone-chat.png') });

    // 划选一段正文：冒出「生成视频」，点了只带选中的这段。
    await page.evaluate(() => {
        getSelection().selectAllChildren([...document.querySelectorAll('.markdown-body')].at(-1));
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const selectionPill = page.locator('.magic-h3-selection-pill');
    await selectionPill.waitFor({ state: 'visible' });
    assert.equal((await selectionPill.textContent()).trim(), '生成视频');
    await selectionPill.click();
    await opened.waitFor();
    await selectionPill.waitFor({ state: 'hidden' });
    assert.match(await field('#dialogue-summary').textContent(), /^已选中文字（\d+ 字）$/);
    await field('.close').click();
    await page.evaluate(() => [...document.querySelectorAll('[data-rph-h3-btn="msg"]')].at(-1).click());
    await opened.waitFor();
    assert.match(await field('#prompt').inputValue(), /回头看了你一眼/);

    // 让聊天模型写提示词：用站点设置里的接口和模型，正文和角色设定都在里面。请求内容和上游的一字不差：
    // 就算页面正在生成回复、别的插件登记了「改写聊天请求」，这条请求也原样发出（普通的聊天请求这时会被改写，作对照）。
    const setGenerating = (value) => page.evaluate((flag) => {
        const app = document.querySelector('#app').__vue_app__;
        (app._instance?.proxy || app._container._vnode.component.proxy).isGenerating = flag;
    }, value);
    await setGenerating(true);
    await field('#compile').click();
    await page.waitForFunction(() => document.querySelector('#rph-h3-addon-root').shadowRoot.querySelector('#prompt').value.startsWith('subject_definitions:'), null, { timeout: 20000 });
    await page.evaluate(() => fetch('https://chat.example/v1/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })
    }));
    await setGenerating(false);
    assert.equal(chatRequests.length, 2);
    assert.deepEqual([chatRequests[0].url, chatRequests[0].auth, chatRequests[0].body.model], ['https://chat.example/v1/chat/completions', 'Bearer chat-key', 'story-model']);
    assert.deepEqual(chatRequests[0].body.messages.map((message) => message.role), ['system', 'user'], 'another plugin\'s chat rewriting does not touch this request');
    assert.ok(chatRequests[0].body.messages[0].content.startsWith('Universal Cinematic Director Protocol aligned with official MiniMax H3 (H3-Context-IR).'));
    assert.equal(chatRequests[1].body.messages.at(-1).content, 'ONCHAT-MARK', 'an ordinary chat request is rewritten at the same moment');
    assert.ok(!('max_tokens' in chatRequests[0].body), 'no output cap is sent unless the user sets one');
    const asked = chatRequests[0].body.messages.at(-1).content;
    assert.ok(asked.includes('回头看了你一眼') && asked.includes('主要角色：夕') && asked.includes('透明雨伞'));
    await field('#toggle-dialogue-picker').click();
    await field('#bible-box > summary').click();
    for (const [name, top] of [['phone-compose-2.png', 560], ['phone-compose-3.png', 1250], ['phone-compose-4.png', 99999]]) {
        await field('.body').evaluate((body, y) => body.scrollTo(0, y), top);
        await page.screenshot({ path: path.join(shots, name) });
    }
    console.log('PASS a message opens the workspace and the chat model writes the prompt from it');

    // 下单 → 视频列表里看进度 → 出完后成片存进 R2。
    await field('#generate').click();
    const job = field('.job[data-job-id="' + service.job.id + '"]');
    await job.waitFor();
    assert.equal(await field('#tab-badge').textContent(), '1');
    assert.ok(service.calls.find((call) => call.method === 'POST' && call.url.endsWith('/api/v1/jobs')).body.prompt.startsWith('subject_definitions:'));
    Object.assign(service.job, { status: 'done', has_video: true, has_poster: true, created_at: new Date().toISOString() });
    await job.locator('.state.ok', { hasText: '已保存' }).waitFor({ timeout: 60000 });
    assert.ok(bucket.records.has('rp-h3/jobs/' + service.job.id + '/video.mp4') && bucket.records.has('rp-h3/jobs/' + service.job.id + '/meta.json'));
    assert.equal(JSON.parse(await (await bucket.get('rp-h3/jobs/' + service.job.id + '/meta.json')).text()).characterName, '夕');
    await page.screenshot({ path: path.join(shots, 'phone-library.png') });
    console.log('PASS a job is ordered, followed in the list and archived to R2 under the character');

    // 删除：抽屉里的确认框，不是浏览器自带的。
    await job.locator('button', { hasText: '删除' }).click();
    const askBox = field('dialog.ask[open]');
    await askBox.waitFor();
    assert.equal(await askBox.locator('h3').textContent(), '删除视频');
    await page.screenshot({ path: path.join(shots, 'phone-ask.png') });
    await askBox.locator('button[value=ok]').click();
    await job.waitFor({ state: 'detached' });
    assert.ok(bucket.records.has('rp-h3/jobs/' + service.job.id + '/deleted') && !bucket.records.has('rp-h3/jobs/' + service.job.id + '/video.mp4'));
    assert.deepEqual(nativeDialogs, [], 'no browser confirm or alert was used');
    const history = await page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open('RPHubWorkshop');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const read = open.result.transaction('data').objectStore('data').get('h3-video::rph-h3-jobs-v2');
            read.onsuccess = () => resolve(read.result);
            read.onerror = () => reject(read.error);
        };
    }));
    assert.equal(history, '[]', 'the job list is kept in the plugin data store');
    console.log('PASS deleting asks in the workspace and the list is stored with the plugin data');

    // 翻到第二页，删掉页尾，再加载第三页：直接接着往后，已经看过的不会从头再来。
    for (let index = 0; index < 45; index++) {
        const id = 'page' + String(index).padStart(2, '0'), time = new Date(Date.UTC(2026, 10, 1) + index * 1000);
        await bucket.put('rp-h3/jobs/' + id + '/video.mp4', service.video, { httpMetadata: { contentType: 'video/mp4' } });
        await bucket.put('rp-h3/jobs/' + id + '/meta.json', JSON.stringify({ h3JobId: id, preset: 'standard_portrait', prompt: id, characterName: '夕', createdAt: time.toISOString(), persistedAt: time.toISOString(), hasPoster: false }));
        bucket.records.get('rp-h3/jobs/' + id + '/meta.json').uploaded = time;
    }
    await field('#compose-tab').click();
    await field('#library-tab').click();
    await field('.job[data-job-id="page25"]').waitFor();
    await field('#load-more').click();
    const pageEnd = field('.job[data-job-id="page05"]');
    await pageEnd.waitFor();
    await pageEnd.getByRole('button', { name: '删除', exact: true }).click();
    await askBox.locator('button[value=ok]').click();
    await pageEnd.waitFor({ state: 'detached' });
    await field('#load-more').click();
    await field('.job[data-job-id="page00"]').waitFor();
    await field('#load-more').waitFor({ state: 'hidden' });
    assert.equal(await field('#jobs .job').count(), 44);
    console.log('PASS loading more after deleting page two’s last video continues with page three');

    // 图库：先换到「图片管理」的登录 Cookie，再列图。
    await field('#compose-tab').click();
    await field('#pick-gallery').click();
    await field('#gallery-status').filter({ hasText: '暂无图片' }).waitFor();
    assert.ok((await page.context().cookies()).some((cookie) => cookie.name === 'rp_image_admin_auth'));
    assert.ok(siteRequests.indexOf('GET /image/api/auth-status') < siteRequests.indexOf('GET /image/api/library'));
    console.log('PASS the gallery picker signs in to the image library first');

    // 聊天里的图：图片框上有「生成视频」按钮（字是样式画的，不往正文里加文字），点了带着这张图打开工作台；生图模块不受影响。
    // 回复里带着 h3video###…### 的话（开了「H3 视频分镜」预设时模型会写）：换成一张卡片，点了带着这段提示词和这条消息的图打开工作台。
    await field('.close').click();
    await page.evaluate(async () => {
        await RPHubImageModule.reloadGenerationSettings();
        const a = document.querySelector('#app').__vue_app__;
        (a._instance?.proxy || a._container._vnode.component.proxy).chatHistory[1].content += '\nimage###rainy street, clear umbrella###\n\nh3video###雨夜街头，她撑着透明雨伞回头，微微一笑###';
        await Vue.nextTick();
        await RPHubImageModule.scan();
    });
    await page.locator('.rp-generated-image-frame .rp-image-reroll-button').click();
    const pill = page.locator('.rp-generated-image-frame [data-rph-h3-btn="img"]');
    await pill.waitFor({ state: 'visible', timeout: 20000 });
    const card = page.locator('.magic-h3-inline-card');
    await card.waitFor();
    assert.equal(await card.locator('.magic-h3-inline-text').textContent(), '雨夜街头，她撑着透明雨伞回头，微微一笑');
    assert.equal(await page.locator('.markdown-body').last().evaluate((body) => body.textContent.includes('h3video###')), false);
    await card.locator('.magic-h3-inline-btn.is-primary').click();
    await opened.waitFor();
    assert.equal(await field('#prompt').inputValue(), '雨夜街头，她撑着透明雨伞回头，微微一笑');
    assert.equal(await field('#refs img').count(), 1, 'the image in the same message comes along as the reference');
    await field('.close').click();
    const fetched = imageRequests.length;
    await page.waitForTimeout(2000);
    assert.equal(await page.locator('.rp-generated-image-frame').evaluate((frame) => frame.textContent), '', 'the button adds no text to the message');
    assert.deepEqual([await page.locator('.rp-generated-image-frame').count(), await page.locator('[data-rph-h3-btn="img"]').count()], [1, 1]);
    assert.equal(imageRequests.length, fetched, 'adding the button does not make the image module fetch or draw the image again');
    await page.screenshot({ path: path.join(shots, 'phone-chat-image.png') });
    await pill.click();
    await opened.waitFor();
    assert.equal(await field('#prompt').inputValue(), '@图片1 ');
    assert.equal(await field('#refs img').count(), 1);
    await field('.body').evaluate((body) => body.scrollTo(0, 99999));
    await page.screenshot({ path: path.join(shots, 'phone-compose-image.png') });
    console.log('PASS a chat image gets a button that opens the workspace with that image as the reference');

    // 60 秒：分两段，一段一段让模型写；每段可以整段用，也可以拆成前后两半。
    const requestsBefore = chatRequests.length;
    await field('.body').evaluate((body) => body.scrollTo(0, 0));
    await field('.pick[data-for="opt-total-duration"]').click();
    await field('.pick-menu [role=option]').filter({ hasText: '60 秒（2 段）' }).click();
    await field('#compile').click();
    await field('#parts-title').filter({ hasText: '分段提示词（共 2 段）' }).waitFor({ timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('#rph-h3-addon-root').shadowRoot.querySelectorAll('#parts-list .part-card').length === 2, null, { timeout: 20000 });
    assert.equal(chatRequests.length, requestsBefore + 2, 'one request per 30-second part');
    assert.deepEqual(await field('#parts-list .part-card .field-label').allTextContents(), ['第 1 / 2 段', '第 2 / 2 段']);
    assert.deepEqual(await field('#parts-list .part-card').first().locator('button').allTextContents(),
        ['使用整段（30 秒）', '使用前半（0–15 秒）', '使用后半（15–30 秒）', '复制', '重新生成']);
    assert.equal(await field('.pick[data-for="preset"]').textContent(), '30 秒横屏（1184×672）', 'the 30-second spec is picked for a 30-second part');
    await field('#parts-box').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'phone-parts.png') });
    console.log('PASS a 60-second film is written part by part and each part can be used whole or in halves');

    // 模板：8 套；「套用」把思路填进「只拍哪一幕」，「填入范例」把现成的提示词填进去（思路和范例正文是上游原样）。
    await field('#recipe-box > summary').click();
    assert.equal(await field('.recipe-card').count(), 8);
    await field('[data-recipe-idea="action-physics-chain"]').click();
    assert.match(await field('#focus-note').inputValue(), /^按起势、蓄力、出招轨迹/);
    assert.equal(await field('#notice').textContent(), '已套用「打戏」，点「AI 生成提示词」继续。');
    await field('[data-recipe-fill="official-ref2va-starter"]').click();
    assert.match(await field('#prompt').inputValue(), /^subject_definitions:\n<Subject 1>: An adult East Asian woman/);
    assert.equal(await field('#notice').textContent(), '已填入「官方范例（六段）」。');
    await field('#recipe-box').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'phone-recipes.png') });
    console.log('PASS the eight templates fill in the idea or a ready-made prompt');
    await page.close();

    // 电脑宽度下截一张图，人工看版面。
    const desktop = await openSite({ viewport: { width: 1280, height: 800 } });
    await openNavEntry(desktop);
    await desktop.locator('#rph-h3-addon-root dialog:not(.ask)[open]').waitFor();
    await desktop.locator('#rph-h3-addon-root #conn-editor').waitFor({ state: 'visible' });
    await desktop.waitForTimeout(600);
    await desktop.screenshot({ path: path.join(shots, 'desktop-compose.png') });
    await desktop.locator('#rph-h3-addon-root .close').click();
    await desktop.waitForFunction(() => document.querySelectorAll('[data-rph-h3-btn="msg"]').length > 0);
    await desktop.screenshot({ path: path.join(shots, 'desktop-chat.png') });
    // 深色模式：抽屉跟着页面换色，自己画的下拉菜单也一样。
    await desktop.evaluate(() => { document.documentElement.dataset.appTheme = 'dark'; });
    await openNavEntry(desktop);
    await desktop.locator('#rph-h3-addon-root dialog:not(.ask)[open]').waitFor();
    await desktop.locator('#rph-h3-addon-root .pick[data-for="opt-style"]').click();
    await desktop.screenshot({ path: path.join(shots, 'desktop-dark.png') });
    assert.equal(await desktop.locator('#rph-h3-addon-root').getAttribute('data-theme'), 'dark');
    // 「图片管理」看大图时点「生成视频」会带着图片回到这里（地址里的 #h3Image）：那张图成了参考图，地址里的标记用完就去掉。
    await desktop.keyboard.press('Escape');
    await desktop.evaluate(() => { location.hash = 'h3Image=' + encodeURIComponent('rp-images/characters/xi/a.png') + '&h3Char=' + encodeURIComponent('夕'); });
    await desktop.locator('#rph-h3-addon-root #refs img').waitFor();
    assert.match(await desktop.locator('#rph-h3-addon-root #refs img').getAttribute('src'), /\/image\/api\/image\?key=rp-images%2Fcharacters%2Fxi%2Fa\.png$/);
    assert.equal(await desktop.evaluate(() => location.hash), '');
    assert.deepEqual(pageErrors, []);
    console.log('PASS no page errors; screenshots are in evidence/h3-video');
} finally {
    await browser.close();
    await harness.close();
}
