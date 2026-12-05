import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const jobs = new Map();
const errors = [];
let starts = 0, postRequests = 0, stops = 0, healthChecks = 0, healthStatus = 200, missingGets = 0, deniedStops = 0;
let heartbeatReads = false, heartbeatGets = 0, serviceAvailable = true;
const requested = [];
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => requested.push(new URL(request.url()).pathname));

function append(job, delta, finish = null) {
    if (job.state !== 'running') return;
    job.bytes = Buffer.concat([job.bytes, Buffer.from(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)]);
}
function complete(job, usage, state = 'done') {
    job.bytes = Buffer.concat([job.bytes, Buffer.from(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`)]);
    job.state = state;
}
async function until(check, message) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
        const value = check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${message}`);
}
// 后台生成是外壳自带的内置模块，初始化到挂出「后台任务」面板时就绪。
async function waitReady() {
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__ && typeof window.RPH_CHAT_BACKGROUND_PANEL === 'function', null, { timeout: 45000 });
}
const setView = view => page.evaluate(value => { vm().currentView = value; }, view);
const toggleRow = page.locator('[data-rph-chat-background]');
const clickToggle = () => toggleRow.getByText('切到其他应用后继续生成').click();
async function send(text, expected) {
    await page.evaluate(value => { vm().userInput = value; vm().sendMessage(); }, text);
    return until(() => jobs.size === expected && [...jobs.values()].at(-1), `job ${expected}`);
}

try {
    await context.route('**/api/rp-chat-jobs**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const match = url.pathname.match(/^\/api\/rp-chat-jobs\/([^/]+)(\/stop)?$/);
        // 和外壳一样：不带同步密码只回答装没装服务（设置页开关用）。
        if (!match && request.headers()['x-rp-sync-password'] === undefined) return route.fulfill({ json: { ok: true, available: serviceAvailable } });
        if (request.headers()['x-rp-sync-password'] !== 'background-test-password') {
            if (match?.[2]) deniedStops++;
            return route.fulfill({ status: 401, json: { ok: false, error: '同步密码错误' } });
        }
        if (!match) {
            healthChecks++;
            return route.fulfill({ status: healthStatus, json: healthStatus === 200 ? { ok: true, available: true } : { ok: false, error: 'Unauthorized' } });
        }
        assert.match(request.headers()['x-rph-chat-token'] || '', /^[a-f0-9]{64}$/i);
        const [, id, stop] = match;
        let job = jobs.get(id);
        if (request.method() === 'POST' && !stop) {
            postRequests++;
            const body = JSON.parse(decodeURIComponent(request.headers()['x-rph-chat-request']));
            assert.equal(typeof body.url, 'string');
            assert.ok(Array.isArray(body.headers));
            assert.ok(request.postDataJSON().model);
            if (!job) {
                job = { id, state: 'running', bytes: Buffer.alloc(0) };
                jobs.set(id, job);
                starts++;
            }
            return route.fulfill({ status: 202, json: { ok: true, state: job.state } });
        }
        assert.ok(job, `unknown task ${id}`);
        if (stop) {
            stops++;
            job.state = 'stopped';
            return route.fulfill({ json: { ok: true, state: job.state } });
        }
        if (job.missing) {
            missingGets++;
            return route.fulfill({ status: 404, json: { ok: false, error: 'not found' } });
        }
        if (heartbeatReads && job.state === 'running') {
            heartbeatGets++;
            job.bytes = Buffer.concat([job.bytes, Buffer.from(': heartbeat\n\n')]);
        }
        const offset = Number(url.searchParams.get('offset') || 0);
        return route.fulfill({ json: { ok: true, state: job.state, status: 200,
            headers: [['content-type', 'text/event-stream']], offset, nextOffset: job.bytes.length,
            data: job.bytes.subarray(offset).toString('base64') } });
    });
    await page.addInitScript(() => {
        window.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; };
    });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_sync_password_v1', 'background-test-password');
        const uuid = 'background-card', user = { uuid: 'u', name: '用户', person: 'second' }, db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [uuid] }],
            ['rp_hub_character_' + uuid, { uuid, name: '角色', first_mes: '开场', worldInfo: [], regexScripts: [], uiTemplates: [] }],
            ['rp_hub_chat_' + uuid, [{ id: 'greeting', role: 'assistant', content: '开场' }]],
            ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture', model: 'fixture', stream: true }],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__, null, { timeout: 45000 });
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.ok(!requested.some(path => path.includes('chat-background')), 'switch off must not load the background script');
    assert.equal(await page.evaluate(() => document.querySelectorAll('[data-rph-workshop-module-script]').length), 0);
    assert.equal(await page.evaluate(() => typeof window.RPH_CHAT_BACKGROUND_PANEL), 'undefined');
    assert.ok(!await page.evaluate(() => (localStorage.getItem('rp_hub_workshop_modules_v1') || '').includes('chat-background')),
        'the built-in module must never be written into the plugin list');
    console.log('PASS switch off with no plugins loads nothing extra');

    await setView('settings');
    await toggleRow.waitFor();
    assert.deepEqual(await page.evaluate(() => {
        const row = document.querySelector('[data-rph-chat-background]');
        return { card: row.closest('.settings-card')?.querySelector('.settings-card__title')?.textContent.trim(),
            nativeRows: row.parentElement.querySelectorAll('label.settings-toggle-row').length > 1,
            checked: row.querySelector('input.settings-toggle-input').checked, buttons: row.querySelectorAll('button').length };
    }), { card: '高级设置', nativeRows: true, checked: false, buttons: 0 });
    serviceAvailable = false;
    await clickToggle();
    await page.getByText(/本站还没有装后台生成服务/).first().waitFor();
    assert.equal(await toggleRow.locator('input').isChecked(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('rp_hub_sync_chat_background_v1')), null);
    console.log('PASS settings switch sits among the native advanced toggles and springs back without the service');

    // 同时装着 1.0 的聊天防超时：开关开着时跳过它，后台生成照常。
    serviceAvailable = true;
    await page.evaluate(base => localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([
        { id: 'chat-no-timeout', url: base + '/DB/modules/chat-no-timeout.js', enabled: true, hooks: true, beforeMount: true }
    ])), harness.url);
    const reloaded = page.waitForEvent('load');
    await clickToggle();
    await page.getByText('已开启，页面即将刷新').first().waitFor();
    requested.length = 0;
    await reloaded;
    await waitReady();
    assert.equal(await page.evaluate(() => localStorage.getItem('rp_hub_sync_chat_background_v1')), '1');
    assert.ok(requested.some(path => path === '/DB/chat-background.js'), 'switch on must load the background script');
    assert.ok(!requested.some(path => path.endsWith('/chat-no-timeout.js')), 'the timeout plugin must be skipped while the built-in module runs');
    assert.ok(!await page.evaluate(() => localStorage.getItem('rp_hub_workshop_modules_v1').includes('chat-background')));
    await setView('settings');
    await toggleRow.locator('button', { hasText: '后台任务' }).waitFor();
    assert.equal(await toggleRow.locator('input').isChecked(), true);
    await setView('chat');

    const first = await send('第一轮', 1);
    append(first, { content: '第一段', reasoning_content: '先想' });
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content === '第一段');
    heartbeatReads = true;
    await new Promise(resolve => setTimeout(resolve, 1200));
    heartbeatReads = false;
    assert.ok(heartbeatGets >= 1 && heartbeatGets <= 3, `expected 1–3 reads while heartbeats arrive; got ${heartbeatGets}`);
    console.log(`PASS small running chunks are paced (${heartbeatGets} reads in 1.2 seconds)`);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    append(first, { content: '第二段', reasoning_content: '再想' }, 'stop');
    complete(first, { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }, 'running');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.at(-1)?.content === '第一段第二段', null, { timeout: 45000 });
    assert.equal(await page.evaluate(() => vm().chatHistory.at(-1).reasoning), '先想再想');
    assert.equal(await page.evaluate(() => vm().tokenUsageHistory.filter(item => item.totalTokens === 20).length), 1);
    assert.equal(starts, 1);
    assert.equal(postRequests, 1);
    await until(() => stops === 1 && first.state === 'stopped', 'cleanup after DONE without EOF');
    console.log('PASS frozen page resumes and completes on DONE even while upstream remains open');

    const second = await send('第二轮', 2);
    append(second, { content: '重载前' });
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content === '重载前');
    await page.reload({ waitUntil: 'domcontentloaded' });
    append(second, { content: '重载后' }, 'stop');
    complete(second, { prompt_tokens: 13, completion_tokens: 9, total_tokens: 22 });
    await waitReady();
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content === '重载前重载后', null, { timeout: 45000 });
    await page.waitForFunction(() => vm().tokenUsageHistory.some(item => item.totalTokens === 22));
    assert.equal(await page.evaluate(() => vm().chatHistory.filter(item => item.content === '重载前重载后').length), 1);
    assert.equal(await page.evaluate(() => vm().tokenUsageHistory.filter(item => item.totalTokens === 22).length), 1);
    assert.equal(starts, 2);
    assert.equal(postRequests, 2);
    console.log('PASS reload resumes the existing job without duplicate responses or model requests');

    const third = await send('第三轮', 3);
    append(third, { content: '停止前' });
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content === '停止前');
    await page.evaluate(() => vm().stopGeneration());
    await until(() => stops === 2 && third.state === 'stopped', 'stop endpoint');
    await page.waitForFunction(() => !vm().isConversationBusy);
    append(third, { content: '停止后' });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(await page.evaluate(() => vm().chatHistory.at(-1)?.content), '停止前');
    assert.equal(starts, 3);
    assert.equal(postRequests, 3);
    console.log('PASS manual stop cancels the server job');

    const fourth = await send('第四轮', 4);
    append(fourth, { content: '已保存的部分回复' });
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content === '已保存的部分回复');
    assert.equal(await page.evaluate(() => RPH_R2_SAVE_CHAT_HISTORY()), true);
    fourth.missing = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady();
    await until(() => missingGets > 0, 'missing job request');
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.some(item => item.content === '已保存的部分回复'), null, { timeout: 15000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady();
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.some(item => item.content === '已保存的部分回复'), null, { timeout: 15000 });
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal(missingGets, 1, 'missing job must not replay after a second reload');
    assert.equal(postRequests, 4);
    console.log('PASS missing job preserves saved partial response across reloads');

    healthStatus = 401;
    const priorChecks = healthChecks;
    const original = await page.evaluate(() => JSON.stringify(vm().chatHistory));
    await page.evaluate(() => { vm().userInput = '保留输入'; return vm().sendMessage(); });
    await until(() => healthChecks > priorChecks, 'send health check');
    assert.equal(await page.evaluate(() => vm().userInput), '保留输入');
    assert.equal(await page.evaluate(() => JSON.stringify(vm().chatHistory)), original);
    assert.equal(await page.evaluate(() => vm().isConversationBusy), false);
    const nextChecks = healthChecks;
    await page.evaluate(() => vm().regenerateMessage(vm().chatHistory.findLastIndex(item => item.role === 'user')));
    await until(() => healthChecks > nextChecks, 'regenerate health check');
    assert.equal(await page.evaluate(() => vm().userInput), '保留输入');
    assert.equal(await page.evaluate(() => JSON.stringify(vm().chatHistory)), original);
    assert.equal(await page.evaluate(() => vm().isConversationBusy), false);
    assert.equal(postRequests, 4);
    assert.deepEqual(errors, []);
    console.log('PASS failed health checks preserve input and conversation for send and retry');

    healthStatus = 200;
    const fifth = await send('第五轮', 5);
    append(fifth, { content: '登录失效前的半截回复' });
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content === '登录失效前的半截回复');
    assert.equal(await page.evaluate(() => RPH_R2_SAVE_CHAT_HISTORY()), true);
    await page.evaluate(() => localStorage.setItem('rp_hub_sync_password_v1', 'expired-password'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady();
    const openPanel = async () => {
        await setView('settings');
        await toggleRow.locator('button', { hasText: '后台任务' }).click();
    };
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.some(item => item.rphBackgroundError));
    await openPanel();
    const panel = page.locator('[data-rph-workshop-panel-body]');
    await panel.getByText(/补收失败：同步密码错误/).waitFor();
    assert.ok(!await panel.textContent().then(text => text.includes('切回原角色、原分支后补收')));
    assert.equal(await panel.locator('.settings-toggle-input').count(), 0, 'the switch lives on the settings page');
    assert.equal(await panel.locator('button.modal-primary-button.rph-ui-button', { hasText: '检查服务并补收' }).count(), 1);
    assert.equal(await toggleRow.locator('input').isChecked(), true, 'opening the panel must not flip the switch');
    await page.locator('[data-rph-workshop-panel-close]').click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitReady();
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.some(item => item.rphBackgroundError));
    await openPanel();
    await panel.getByText(/补收失败：同步密码错误/).waitFor();
    await panel.getByRole('button', { name: '停止后台任务', exact: true }).click();
    await until(() => deniedStops > 0, 'stop denied by expired login');
    await panel.getByText(/本机对话已放开。停止未送达后台：同步密码错误。可关闭后台生成/).waitFor();
    assert.equal(await page.evaluate(() => vm().chatHistory.some(item => item.content === '登录失效前的半截回复')), true);
    await page.locator('[data-rph-workshop-panel-close]').click();
    // 设置页关掉开关：不用刷新，下一条就按普通聊天发；刷新后不再加载后台生成，装着的聊天防超时照常启用。
    await clickToggle();
    await page.waitForFunction(() => localStorage.getItem('rp_hub_sync_chat_background_v1') === '0');
    await setView('chat');
    let directRequests = 0;
    await context.route('**/v1/chat/completions', route => {
        directRequests++;
        return route.fulfill({ json: { choices: [{ message: { role: 'assistant', content: '普通聊天正常回复' }, finish_reason: 'stop' }] } });
    });
    for (const reload of [false, true]) {
        if (reload) {
            requested.length = 0;
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__ &&
                JSON.parse(localStorage.getItem('rp_hub_workshop_modules_v1') || '[]').find(entry => entry.id === 'chat-no-timeout')?.lastStatus === 'ok', null, { timeout: 45000 });
            assert.ok(!requested.some(path => path.includes('chat-background')), 'switch off must stop loading the background script');
            assert.equal(await page.evaluate(() => typeof window.RPH_CHAT_BACKGROUND_PANEL), 'undefined');
        }
        await page.evaluate(() => { vm().userInput = '继续普通聊天'; return vm().sendMessage(); });
        await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.at(-1)?.content === '普通聊天正常回复');
    }
    assert.equal(directRequests, 2, 'stopping locally must unlock sending immediately and after reload');
    assert.equal(postRequests, 5, 'ordinary chat must not start another background task');
    assert.equal(fifth.state, 'running', 'failed stop must not be reported as server cancellation');
    assert.equal(await page.evaluate(() => vm().chatHistory.some(item => item.content === '登录失效前的半截回复')), true);
    assert.deepEqual(errors, []);
    console.log('PASS rejected stop unlocks local chat, retains partial text, and switching off falls back to ordinary chat');
} finally {
    await context.close();
    await browser.close();
    await harness.close();
}
