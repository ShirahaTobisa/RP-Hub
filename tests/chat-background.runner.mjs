import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const jobs = new Map();
const errors = [];
let starts = 0, postRequests = 0, stops = 0, healthChecks = 0, healthStatus = 200, missingGets = 0;
let heartbeatReads = false, heartbeatGets = 0;
page.on('pageerror', error => errors.push(error.message));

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
async function waitReady() {
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__ &&
        JSON.parse(localStorage.getItem('rp_hub_workshop_modules_v1') || '[]').find(entry => entry.id === 'chat-no-timeout')?.lastStatus === 'ok', null, { timeout: 45000 });
}
async function send(text, expected) {
    await page.evaluate(value => { vm().userInput = value; vm().sendMessage(); }, text);
    return until(() => jobs.size === expected && [...jobs.values()].at(-1), `job ${expected}`);
}

try {
    await context.route('**/api/rp-chat-jobs**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const match = url.pathname.match(/^\/api\/rp-chat-jobs\/([^/]+)(\/stop)?$/);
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
        localStorage.setItem('rph_mod_chat-no-timeout::background-enabled', '1');
        localStorage.setItem('rp_hub_sync_password_v1', 'background-test-password');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([
            { id: 'chat-no-timeout', url: base + '/DB/modules/chat-no-timeout.js', enabled: true, hooks: true, beforeMount: true }
        ]));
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
    await waitReady();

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
} finally {
    await context.close();
    await browser.close();
    await harness.close();
}
