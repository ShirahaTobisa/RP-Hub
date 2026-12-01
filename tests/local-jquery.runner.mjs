import assert from 'node:assert/strict';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
const external = [], errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    await page.route('**/jquery*', route => { external.push(route.request().url()); return route.abort(); });
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'local-jquery', url: base + '/DB/modules/local-jquery.js', enabled: true, hooks: true, beforeMount: true }]));
        const html = '<p id="ready">等待</p><script>addEventListener("DOMContentLoaded",()=>jQuery("#ready").text("jQuery " + jQuery.fn.jquery))</script>';
        const uuid = 'jquery-card', user = { uuid: 'user', name: '测试用户', person: 'second' };
        const db = await fixture.db();
        await fixture.write(db, [
            ['rp_hub_character_index', { order: [uuid] }],
            ['rp_hub_character_' + uuid, { uuid, name: '卡片', first_mes: '```html\n' + html + '\n```', worldInfo: [], regexScripts: [], uiTemplates: [{ id: 'status', name: '状态栏', enabled: true, scope: 'character', htmlTemplate: html, initialVariableState: {}, variableState: {} }] }],
            ['rp_hub_chat_' + uuid, [{ id: 'greeting', role: 'assistant', content: '```html\n' + html + '\n```' }]],
            ['rp_hub_settings', { autoFetchModels: false, uiTemplateEnabled: true }],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.executable-html-frame')?.contentDocument?.querySelector('#ready')?.textContent === 'jQuery 3.7.1', null, { timeout: 45000 });
    await page.evaluate(() => {
        const app = document.querySelector('#app').__vue_app__, vm = (app._instance || app._container._vnode.component).proxy;
        const holder = document.createElement('div');
        holder.id = 'status-check';
        holder.innerHTML = RPHubUiTemplateUtils.renderUiTemplateHtml(vm.activeUiTemplates[0]);
        document.body.append(holder);
    });
    await page.waitForFunction(() => document.querySelector('#status-check iframe')?.contentDocument?.querySelector('#ready')?.textContent === 'jQuery 3.7.1');
    const urls = await page.evaluate(() => [...document.querySelectorAll('.executable-html-frame')].map(frame => frame.contentDocument.querySelector('script[src]').src));
    assert.ok(urls.length >= 2);
    assert.equal(new Set(urls).size, 1, 'cards and status bars use one blob');
    assert.ok(urls[0].startsWith('blob:' + harness.url));
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log('PASS card and status frames run shared built-in jQuery with CDN blocked');
} finally {
    await browser.close();
    await harness.close();
}
