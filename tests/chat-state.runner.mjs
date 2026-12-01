import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startHarness, initializeFixture, chromium, chrome, defaultUpstream } from './sync-195.helpers.mjs';

const harness = await startHarness({ upstream: defaultUpstream });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
    await page.addInitScript(() => { window.vm = () => { const app = document.querySelector('#app').__vue_app__; return (app._instance || app._container._vnode.component).proxy; }; });
    const code = (await fs.readFile(new URL('../DB/modules/chat-state.js', import.meta.url), 'utf8')).replace('init(ctx) {', 'init(ctx) { window.chatStateTestCtx = ctx;');
    await page.route('**/DB/modules/chat-state.js', route => route.fulfill({ contentType: 'text/javascript', body: code }));
    await page.goto(harness.url + '/seed.html');
    await initializeFixture(page);
    await page.evaluate(async base => {
        localStorage.setItem('roleplay_hub_update_id', '9999999990');
        localStorage.setItem('rp_hub_workshop_modules_v1', JSON.stringify([{ id: 'chat-state', url: base + '/DB/modules/chat-state.js', enabled: true, hooks: true }]));
        const state = value => ({ variableState: { value }, changeLog: [{ id: 'log-' + value, time: value, turn: 1, changes: { value: { from: 0, to: value } } }] });
        const template = (id, name, scope, runtimeByCharacter = {}) => ({ id, name, scope, enabled: true, initialVariableState: { value: 0 }, variableState: { value: 0 }, changeLog: [], htmlTemplate: '<span>{{value}}</span>', runtimeByCharacter });
        const source = { uuid: 'source', name: '来源', first_mes: '开场', uiTemplates: [template('source-status', '角色状态', 'character', { source: state(11), source__branch__side: state(12) })], worldInfo: [], regexScripts: [] };
        const target = { uuid: 'target', name: '目标', first_mes: '开场', uiTemplates: [template('target-status', '角色状态', 'character')], worldInfo: [], regexScripts: [] };
        const global = template('global-status', '全局状态', 'global', { source: state(21), source__branch__side: state(22) });
        const user = { uuid: 'u', name: '用户', person: 'second' }, db = await fixture.db();
        const memory = summary => [{ classicMemory: true, turn: 1, no: 1, summary, sourceUserIds: [], sourceAssistantIds: [] }];
        const chat = text => [{ id: text, role: 'assistant', content: text }];
        await fixture.write(db, [
            ['rp_hub_character_index', { order: ['source', 'target'] }], ['rp_hub_character_source', source], ['rp_hub_character_target', target],
            ['rp_hub_branches_source', { version: 1, activeBranchId: 'side', branches: [{ id: 'main', name: '主线' }, { id: 'side', name: '支线', parentId: 'main' }] }],
            ['rp_hub_chat_source', chat('主线回复')], ['rp_hub_chat_source__branch__side', chat('支线回复')],
            ['rp_hub_classic_memories_source', memory('主线记忆')], ['rp_hub_classic_memories_source__branch__side', memory('支线记忆')],
            ['rp_hub_global_ui_templates', [global]], ['rp_hub_settings', { autoFetchModels: false, uiTemplateEnabled: true }],
            ['rp_hub_user', user], ['rp_hub_user_profiles', [user]], ['rp_hub_active_profile_id', 'u'], ['rp_hub_last_active_char', 0]
        ]);
        db.close();
    }, harness.url);
    await page.goto(harness.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.chatStateTestCtx?.hooks.has('exportCharacterChat') && vm().currentCharacter?.uuid === 'source' && vm().currentStoryBranch?.id === 'side', null, { timeout: 45000 });
    await page.evaluate(() => { window.exportedChat = null; RPHubCardUtils.downloadBlob = async blob => { window.exportedChat = await blob.text(); }; });
    await page.evaluate(() => { vm().openCharacterExportModal(0); vm().confirmCharacterExport('chat'); });
    await page.waitForFunction(() => window.exportedChat !== null);
    const exported = await page.evaluate(() => window.exportedChat);
    const [manifest, ...records] = exported.split('\n').map(line => JSON.parse(line));
    assert.equal(manifest.type, 'rp-hub-branch-chat');
    assert.equal(manifest.activeBranchId, 'side');
    assert.equal(manifest.includesUiState, true); assert.equal(manifest.includesMemories, true);
    assert.deepEqual(manifest.uiTemplateMeta.map(x => [x.name, x.scope]).sort(), [['全局状态', 'global'], ['角色状态', 'character']]);
    assert.deepEqual(records.map(r => [r.branchId, r.messages[0].content, r.memories[0].summary, ...r.uiRuntime.map(t => t.variableState.value).sort((a, b) => a - b)]), [
        ['main', '主线回复', '主线记忆', 11, 21], ['side', '支线回复', '支线记忆', 12, 22]
    ]);
    await page.evaluate(() => vm().selectCharacter(1));
    await page.waitForFunction(() => vm().currentCharacter?.uuid === 'target');
    await page.evaluate(async text => vm().importCharacter({ target: { files: [new File([text], 'chat.jsonl')], value: '' } }), exported);
    await page.getByText('已导入 2 个分支，恢复记忆和状态栏数值', { exact: true }).waitFor({ timeout: 30000 });
    const snapshot = () => page.evaluate(async () => {
        const s = RPHubStorage, b = RPHubStoryBranches;
        const templates = vm().currentUiTemplates;
        const persisted = [...(await s.getStoredValue('global_ui_templates')), ...(await s.getScopedStoredValue('character', 'target')).uiTemplates];
        return { active: vm().currentStoryBranch.id, visibleChat: vm().chatHistory[0].content, visibleMemory: vm().displayedClassicMemories[0].summary,
            visible: templates.map(t => [t.name, t.variableState.value, t.changeLog[0]?.changes.value.to]).sort(),
            branches: await Promise.all(['main', 'side'].map(async id => {
                const key = b.getStoryBranchScopeId('target', id);
                return { id, chat: (await s.getScopedStoredValue('chat', key))[0].content, memory: (await s.getScopedStoredValue('classic_memories', key))[0].summary,
                    templates: persisted.map(t => [t.name, t.runtimeByCharacter[key].variableState.value, t.runtimeByCharacter[key].changeLog[0].changes.value.to]).sort() };
            })) };
    });
    const expected = { active: 'side', visibleChat: '支线回复', visibleMemory: '支线记忆', visible: [['全局状态', 22, 22], ['角色状态', 12, 12]], branches: [
        { id: 'main', chat: '主线回复', memory: '主线记忆', templates: [['全局状态', 21, 21], ['角色状态', 11, 11]] },
        { id: 'side', chat: '支线回复', memory: '支线记忆', templates: [['全局状态', 22, 22], ['角色状态', 12, 12]] }
    ] };
    assert.deepEqual(await snapshot(), expected);
    await page.evaluate(async () => { await RPHubSDK.flush(); await RPH_R2_FLUSH_PERSISTENCE(); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => vm().currentCharacter?.uuid === 'target' && vm().currentStoryBranch?.id === 'side' && vm().displayedClassicMemories[0]?.summary === '支线记忆', null, { timeout: 45000 });
    assert.deepEqual(await snapshot(), expected);
    const { includesUiState, includesMemories, uiTemplateMeta, ...legacyManifest } = manifest;
    const legacy = [legacyManifest, ...records.map(({ branchId, messages }) => ({ branchId, messages }))].map(x => JSON.stringify(x)).join('\n');
    await page.evaluate(async text => vm().importCharacter({ target: { files: [new File([text], 'legacy.jsonl')], value: '' } }), legacy);
    await page.getByText('成功导入 2 个分支，共 2 条聊天记录', { exact: true }).waitFor({ timeout: 30000 });
    assert.equal(await page.evaluate(() => vm().chatHistory[0].content), '支线回复');
    await page.evaluate(() => localStorage.setItem('rp_hub_workshop_modules_v1', '[]'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => vm().currentCharacter?.uuid === 'target', null, { timeout: 45000 });
    await page.evaluate(text => vm().importCharacter({ target: { files: [new File([text], 'extended.jsonl')], value: '' } }), exported);
    await page.getByText('成功导入 2 个分支，共 2 条聊天记录', { exact: true }).waitFor({ timeout: 30000 });
    assert.equal(await page.evaluate(() => vm().chatHistory[0].content), '支线回复');
    assert.deepEqual(errors, []);
    console.log('PASS two-branch state export/import, reload, legacy JSONL, and extended JSONL with the plugin disabled');
} finally { await browser.close(); await harness.close(); }
