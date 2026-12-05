import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    await page.route('**/timeout-probe.js', route => route.fulfill({ contentType: 'text/javascript', body: `
        RPHubSDK.register({ id: 'timeout-probe', name: 'Probe', version: '1', requiresApi: 10, hooks: true,
            init(ctx) { window.timeoutProbe = ctx; } });` }));
    await page.addInitScript(() => {
        window.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; };
        const originalFetch = window.fetch;
        window.pendingRequests = [];
        window.fetch = (url, options) => {
            if (!String(url).endsWith('/v1/chat/completions')) return originalFetch(url, options);
            return new Promise((resolve, reject) => {
                const request = { body: JSON.parse(options.body), aborted: false };
                window.pendingRequests.push(request);
                options.signal.addEventListener('abort', () => {
                    request.aborted = true;
                    const error = new DOMException('Aborted', 'AbortError');
                    if (request.controller) request.controller.error(error);
                    else reject(error);
                }, { once: true });
                request.headers = (status = 200) => resolve(new Response(new ReadableStream({ start(controller) { request.controller = controller; } }), {
                    status, headers: { 'Content-Type': 'text/event-stream' }
                }));
                request.chunk = value => request.controller.enqueue(new TextEncoder().encode(value));
                request.close = () => request.controller.close();
            });
        };
    });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([
            { id: 'chat-no-timeout', url: base + '/DB/modules/chat-no-timeout.js', enabled: true, hooks: true, beforeMount: true },
            { id: 'timeout-probe', url: base + '/timeout-probe.js', enabled: true, hooks: true }
        ]));
        const uuid = 'timeout-card', user = { uuid: 'u', name: '用户', person: 'second' }, db = await fixture.db();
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
    await page.waitForFunction(() => window.timeoutProbe && document.querySelector('#app')?.__vue_app__
        && JSON.parse(localStorage.getItem('rp_hub_workshop_modules_v1')).find(entry => entry.id === 'chat-no-timeout')?.lastStatus === 'ok',
    null, { timeout: 45000 });
    await page.clock.install({ time: Date.now() });
    await page.evaluate(() => { vm().userInput = '继续'; vm().sendMessage(); });
    await page.waitForFunction(() => pendingRequests.length === 1);
    await page.clock.fastForward(11 * 60 * 1000);
    assert.equal(await page.evaluate(() => pendingRequests[0].aborted), false, 'waiting for response headers must not time out');
    await page.evaluate(() => {
        const request = pendingRequests[0]; request.headers();
        request.chunk('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '第一段' }, finish_reason: null }] }) + '\n\n');
    });
    await page.waitForFunction(() => vm().chatHistory.at(-1)?.content.includes('第一段'));
    await page.clock.fastForward(11 * 60 * 1000);
    assert.equal(await page.evaluate(() => pendingRequests[0].aborted), false, 'waiting between stream chunks must not time out');
    await page.evaluate(() => {
        const request = pendingRequests[0];
        request.chunk('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '第二段' }, finish_reason: 'stop' }] }) + '\n\n');
        request.chunk('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } }) + '\n\ndata: [DONE]\n\n');
        request.close();
    });
    await page.waitForFunction(() => !vm().isConversationBusy && vm().chatHistory.at(-1)?.content.includes('第二段'));
    assert.equal(await page.evaluate(() => vm().chatHistory.at(-1).content), '第一段第二段');
    const usage = await page.evaluate(() => vm().tokenUsageHistory[0]);
    assert.equal(usage.totalTokens, 20);
    assert.equal(await page.evaluate(() => Object.hasOwn(pendingRequests[0].body, 'rphChatNoTimeout')), false);
    console.log('PASS chat survives long waits before headers and between chunks, preserving content and usage');

    await page.evaluate(() => { vm().userInput = '再次继续'; vm().sendMessage(); });
    await page.waitForFunction(() => pendingRequests.length === 2);
    await page.evaluate(() => vm().stopGeneration());
    await page.waitForFunction(() => pendingRequests[1].aborted && !vm().isConversationBusy);
    console.log('PASS manual stop aborts the request and clears the busy state');

    await page.evaluate(() => {
        window.auxiliary = { done: false };
        timeoutProbe.hooks.call('requestTrackedChatCompletion', { model: 'fixture', messages: [], stream: false }, 'summary')
            .then(() => { auxiliary.done = true; }, error => { auxiliary.done = true; auxiliary.name = error.name; });
    });
    await page.waitForFunction(() => pendingRequests.length === 3);
    await page.clock.fastForward(121000);
    await page.waitForFunction(() => auxiliary.done);
    assert.equal(await page.evaluate(() => auxiliary.name), 'TimeoutError');
    assert.equal(await page.evaluate(() => pendingRequests[2].aborted), true);
    assert.deepEqual(errors, []);
    console.log('PASS auxiliary requests retain the official timeout');
} finally {
    await browser.close();
    await harness.close();
}
