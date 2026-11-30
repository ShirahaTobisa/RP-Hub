import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream, root } from './sync-195.helpers.mjs';

await mkdir(root + '/evidence/b-group', { recursive: true });
const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const view = name => page.evaluate(name => { (document.querySelector('#app').__vue_app__._instance || document.querySelector('#app').__vue_app__._container._vnode.component).proxy.currentView = name; }, name);
const set = (name, value) => page.evaluate(([name, value]) => { (document.querySelector('#app').__vue_app__._instance || document.querySelector('#app').__vue_app__._container._vnode.component).proxy[name] = value; }, [name, value]);
try {
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ url: base + '/DB/modules/library-tools.js', enabled: true }]));
        const user = { uuid: 'fixture-user', name: '测试', person: 'second' };
        const uuid = 'library-card';
        const character = { uuid, name: '测试角色', description: '隔离验收', first_mes: '准备完成', worldInfo: [], regexScripts: [], uiTemplates: [] };
        const db = await fixture.db();
        await fixture.write(db, [['rp_hub_character_index', { order: [uuid] }], ['rp_hub_character_' + uuid, character], ['rp_hub_chat_' + uuid, [{ id: 'greeting', role: 'assistant', content: character.first_mes }]], ['rp_hub_settings', { autoFetchModels: false, apiUrl: base + '/v1', apiKey: 'fixture-key', model: 'fixture-model', stream: false }], ['rp_hub_global_worldinfo', []], ['rp_hub_worldinfo', []], ['rp_hub_global_regex', []], ['rp_hub_regex', []], ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', user.uuid], ['rp_hub_last_active_char', 0]]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#app')?.__vue_app__, null, { timeout: 45000 }).catch(async e => { console.log('ERRORS', errors, await page.title(), (await page.locator('body').innerText()).slice(0, 500)); throw e; });
    const cases = [
        ['worldinfo', 'worldInfo', [{ comment: '甲', keys: ['触发词'], content: '世界正文', enabled: true }, { comment: '乙', content: '其他' }], '世界正文', '甲'],
        ['presets', 'presets', [{ name: '第二人称', content: '隐藏内容' }, { name: '甲预设', content: '预设正文' }, { name: '第三人称' }, { name: 'COT', content: '其他' }], '预设正文', '甲预设'],
        ['regex', 'regexScripts', [{ name: '甲脚本', regex: '匹配表达式', replacement: '替换正文' }, { name: 'RPHub 自动生图正则', regex: '其他' }], '替换正文', '甲脚本']
    ];
    for (const [name, key, items, query, title] of cases) {
        console.log('testing', name); await view(name);
        const input = page.locator('.rph-library-search input'); await input.waitFor(); await set(key, items);
        await page.waitForFunction(({ id, count }) => document.querySelectorAll('#' + id + '-list .sortable-list-item').length === count, { id: name, count: items.length });
        await input.fill(query);
        const list = page.locator(`#${name === 'worldinfo' ? 'worldinfo' : name}-list`);
        await page.waitForFunction(({ id, title }) => [...document.querySelectorAll(`#${id}-list .sortable-list-item`)].filter(x => getComputedStyle(x).display !== 'none').map(x => x.querySelector('h3')?.textContent.trim()).join() === title, { id: name, title });
        assert.equal(await page.locator('.rph-library-search span').textContent(), '1 / 2');
        if (name !== 'presets') {
            await input.fill(name === 'worldinfo' ? '触发词' : '匹配表达式');
            assert.equal(await page.locator('.rph-library-search span').textContent(), '1 / 2');
            await input.fill(query);
        }
        await page.evaluate(key => { const app = document.querySelector('#app').__vue_app__; (app._instance || app._container._vnode.component).proxy[key].reverse(); }, key);
        await page.waitForFunction(({ id, title }) => [...document.querySelectorAll('#' + id + '-list .sortable-list-item')].filter(x => getComputedStyle(x).display !== 'none').map(x => x.querySelector('h3')?.textContent.trim()).join() === title, { id: name, title });
        await input.fill('没有结果');
        assert.equal(await page.locator('.rph-library-search span').textContent(), '0 / 2');
        await page.locator('.rph-library-search button').click();
        assert.equal(await page.locator('.rph-library-search span').textContent(), '2 / 2');
        await input.fill(query);
        await page.evaluate(key => { (document.querySelector('#app').__vue_app__._instance || document.querySelector('#app').__vue_app__._container._vnode.component).proxy[key].push({ name: '新项目', comment: '新项目', content: '新增内容', regex: '新增匹配' }); }, key);
        await page.waitForFunction(() => document.querySelector('.rph-library-search span')?.textContent === '1 / 3');
        await page.evaluate(key => { (document.querySelector('#app').__vue_app__._instance || document.querySelector('#app').__vue_app__._container._vnode.component).proxy[key].pop(); }, key);
        await page.waitForFunction(() => document.querySelector('.rph-library-search span')?.textContent === '1 / 2');
        await list.locator('.sortable-list-item:visible [title="编辑"]').click();
        const flag = name === 'worldinfo' ? 'showWorldInfoEditor' : name === 'presets' ? 'showPresetEditor' : 'showRegexEditor';
        await page.waitForFunction(flag => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy[flag]; }, flag);
        await set(flag, false);
    }
    await view('settings');
    const tabs = page.locator('.rph-settings-tabs'); await tabs.waitFor();
    await page.evaluate(() => { const x = document.createElement('div'); x.className = 'settings-card'; x.dataset.testExtra = ''; x.innerHTML = '<button>额外插件</button>'; document.querySelector('.settings-stack').append(x); });
    await tabs.getByText('个人').click();
    assert.equal(await page.locator('[data-test-extra]').isVisible(), false);
    await tabs.getByText('数据').click();
    assert.equal(await page.locator('[data-test-extra]').isVisible(), true);
    await tabs.getByText('全部').click();
    assert.equal(await page.locator('.settings-stack > .settings-card:visible').count(), 4);
    for (const theme of ['light', 'dark']) for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
        await page.setViewportSize(size);
        await page.evaluate(theme => { document.documentElement.dataset.appTheme = theme; }, theme);
        await page.screenshot({ path: `${root}/evidence/b-group/library-tools-${theme}-${size.width}.png` });
    }
    await view('presets'); await view('settings');
    await page.waitForFunction(() => document.querySelector('.rph-settings-tabs [aria-selected="true"]')?.textContent === '全部');
    assert.deepEqual(errors, []);
    console.log('PASS library searches, live counts, hidden presets, editing, settings tabs and screenshots');
} finally { await browser.close(); await harness.close(); }
