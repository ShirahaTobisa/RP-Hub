import assert from 'node:assert/strict';
import {
    patchRpHubAppJs, patchRpHubCloudBackupJs, RpHubAppPatchError, RP_HUB_APP_PATCH_REVISION, RP_HUB_CLOUD_BACKUP_META_NAME
} from '../DB/app-patches.mjs';

// 上游 2.0.4 起的 cloud-backup.js：三处读整表 'characters'（一处经 storage()）、一处写，都要换成分键角色存储；
// 服务地址的 meta 改读外壳改过的名字。这里用照它写法缩写的片段，真文件在 tests/cloud-backup-restore.runner.mjs 里过。
const upstream = `(function () {
    const apiUrl = String(document.querySelector('meta[name="rphub-update-api"]')?.content || '').trim();
    const storage = () => window.RPHubStorage;
    const createBackup = async () => {
        const { getScopedStoredValue, getStoredValue } = storage();
        const characters = ((await getStoredValue('characters')) || []).filter(character => character?.uuid);
    };
    const fetchBackup = async () => {
        const local = new Map(((await storage().getStoredValue('characters')) || []).map(character => [character?.uuid, character]));
    };
    const applyBackup = async () => {
        const { getStoredValue, setStoredValue } = storage();
        const localCharacters = (await getStoredValue('characters')) || [];
        const merged = localCharacters.slice();
        await setStoredValue('characters', merged, { clone: false, force: true });
    };
})();`;

const { code, report } = patchRpHubCloudBackupJs(upstream, { version: '2.0.5' });
assert.equal(report.revision, RP_HUB_APP_PATCH_REVISION);
assert.deepEqual(report.detected, { characterLoad: 3, characterSave: 1, metaSelector: 1, residualCharacterLoad: 0, residualCharacterSave: 0 });
assert.equal(code.split('await window.RPHubCharStore.loadAll()').length - 1, 3);
assert.ok(code.includes('await window.RPHubCharStore.saveAll(merged, { force: true });'));
assert.ok(code.includes(`meta[name="${RP_HUB_CLOUD_BACKUP_META_NAME}"]`));
assert.ok(!code.includes('rphub-update-api'));
assert.ok(!/StoredValue\(\s*'characters'/.test(code));
console.log('PASS cloud-backup.js reads and writes characters through the split store and reads the renamed meta');

// 上游换了写法就拒绝：漏掉任何一处都会写回旧的整表键，和分键索引并存后页面加载会停下。
const rejects = (source, label) => assert.throws(() => patchRpHubCloudBackupJs(source, { version: 'x' }), RpHubAppPatchError, label);
rejects(upstream.replace("setStoredValue('characters', merged, { clone: false, force: true })", "setStoredValue('characters', await rebuild(merged), { force: true })"), '写法变了的保存');
rejects(upstream.replace("(await storage().getStoredValue('characters'))", "(storage().getStoredValue('characters'))"), '没有 await 的读取');
rejects(upstream.replace('meta[name="rphub-update-api"]', 'meta[name="rphub-backup-api"]'), '服务地址的 meta 换了名字');
rejects(upstream.replace("await setStoredValue('characters', merged, { clone: false, force: true });", ''), '没有保存');
rejects(42, '不是字符串');
console.log('PASS cloud-backup.js patch refuses an upstream it no longer recognises');

const rejectsAt = (patch, source, stage, label) => assert.throws(() => patch(source, { version: 'x' }),
    (error) => error instanceof RpHubAppPatchError && error.details.stage === stage, label);

// 上游 2.0.7 起恢复备份走 createRestore：角色卡读写交给页面里的存储对象，补丁只改服务地址的 meta 名。
const upstream207 = `(function () {
    const apiUrl = String(document.querySelector('meta[name="rphub-update-api"]')?.content || '').trim();
    const storage = () => window.RPHubStorage;
    const createBackup = async () => {
        const { getScopedStoredValue, getStoredValue } = storage();
        const characters = ((await getStoredValue('characters')) || []).filter(character => character?.uuid);
    };
    const fetchBackup = async () => {
        const local = new Map(((await storage().getStoredValue('characters')) || []).map(character => [character?.uuid, character]));
    };
    const applyBackup = async () => {
        const { createRestore, getScopedStoredValue, getStoredValue } = storage();
        const restore = createRestore();
        const localCharacters = (await getStoredValue('characters')) || [];
        const merged = localCharacters.slice();
        await restore.commit(merged);
    };
})();`;
const patched207 = patchRpHubCloudBackupJs(upstream207, { version: '2.0.7' });
assert.deepEqual(patched207.report.detected, { characterLoad: 0, characterSave: 0, metaSelector: 1, unroutedCharacterAccess: 0 });
rejectsAt(patchRpHubCloudBackupJs, upstream207.replace('await restore.commit(merged);', "await saveList('characters', merged);"), 'cloud-backup-pattern-match', '2.0.7 换了办法存角色卡整表');
assert.equal(patched207.code, upstream207.replace('meta[name="rphub-update-api"]', `meta[name="${RP_HUB_CLOUD_BACKUP_META_NAME}"]`));
rejectsAt(patchRpHubCloudBackupJs, upstream207.replace('meta[name="rphub-update-api"]', 'meta[name="rphub-backup-api"]'), 'cloud-backup-pattern-match', '2.0.7 没有 meta');
rejectsAt(patchRpHubCloudBackupJs, upstream207.replace('const storage =', `const other = document.querySelector('meta[name="rphub-update-api"]');\n    const storage =`), 'cloud-backup-pattern-match', '2.0.7 有两处 meta');
console.log('PASS 2.0.7 cloud-backup.js only gets the renamed meta and keeps its own character reads and restore.commit');

// 上游 2.0.7 起 app.js 用 setStoredValues 批量存：只在 saveConversationMutationNow 前插存盘用的桥、修头像缓存，角色卡读写原样留着。
const upstreamApp207 = `const { getStoredValue, setStoredValues } = window.RPHubStorage;
createApp({
    setup() {
        const isConversationBusy = computed(() => isGenerating.value);
        let _initComplete = false;
        const saveChatHistoryNow = () => setScopedStoredValue('chat', currentId.value, chatHistory.value);
        const flushPendingChatHistorySave = () => chatHistorySaveTimer ? saveChatHistoryNow() : chatHistorySaveQueue;
        const saveData = async () => {
            try {
                await setStoredValues({ characters: characters.value });
                return true;
            } catch (e) {
                console.error('Save failed:', e);
                return false;
            }
        };

        const saveConversationMutationNow = async () => {
            await setStoredValues({ characters: characters.value });
        };
        let avatarDisplayCache = { source: '', url: '' };
        const currentCharacterAvatar = computed(() => {
            const source = currentCharacter.value?.avatar || defaultAvatar;
            if (source.length < 1e6 || !/^data:[^,]*;base64$/.test(source.slice(0, comma))) return source;
            return avatarDisplayCache.url;
        });
    }
});`;
const app207 = patchRpHubAppJs(upstreamApp207, { version: '2.0.7' });
assert.equal(app207.report.revision, RP_HUB_APP_PATCH_REVISION);
assert.equal(app207.report.characterRouting, 'runtime');
assert.equal(app207.report.storageExternalized, true);
assert.deepEqual(app207.report.replacements, { characterSave: 0, characterLoad: 0, persistenceBridge: 1 });
const bridgeAt = app207.code.indexOf('        globalThis.RPH_R2_FLUSH_PERSISTENCE = flushPersistenceForRpSync;');
assert.ok(bridgeAt > 0 && bridgeAt < app207.code.indexOf('        const saveConversationMutationNow = async'), '桥插在 saveConversationMutationNow 前面');
assert.equal(app207.code.split('RPH_R2_FLUSH_PERSISTENCE').length - 1, 1);
assert.equal(app207.code.split('await setStoredValues({ characters: characters.value });').length - 1, 2, '角色卡保存原样留着');
assert.ok(!app207.code.includes('RPHubCharStore'));
assert.ok(app207.code.includes('if (avatarDisplayCache.url) URL.revokeObjectURL(avatarDisplayCache.url);\n                avatarDisplayCache = { source: \'\', url: \'\' };\n                return source;'), '头像缓存释放照打');
console.log('PASS 2.0.7 app.js gets only the persistence bridge and the avatar cache fix');

const memoryCheck = "\n                if (batch.some(job => !job.sourceUserText.trim())) {\n                    throw new Error('部分总结找不到用户原输入');\n                }\n                next();";
for (const eol of ['\n', '\r\n']) {
    const source = (upstreamApp207 + memoryCheck).replaceAll('\n', eol);
    assert.equal(patchRpHubAppJs(source, { version: '2.0.7' }).code, (app207.code + '\n                next();').replaceAll('\n', eol));
}
console.log('PASS a summary without user text no longer stops the memory vectors');

rejectsAt(patchRpHubAppJs, upstreamApp207.replace('        const saveConversationMutationNow = async () => {', '        const saveConversationMutationNow = async () => {};\n        const saveConversationMutationNow = async () => {'), 'pattern-match', '两处插入点');
rejectsAt(patchRpHubAppJs, `${upstreamApp207}\nglobalThis.RPH_R2_FLUSH_PERSISTENCE = null;`, 'pattern-match', '原文已有桥');
rejectsAt(patchRpHubAppJs, `${upstreamApp207}\nprepareListSave('characters', 'all', []);`, 'pattern-match', '换了办法存角色卡整表');
assert.throws(() => patchRpHubAppJs(upstreamApp207.replace('const saveConversationMutationNow', 'const saveConversationNow'), { version: 'x' }), RpHubAppPatchError, '没有插入点');
assert.throws(() => patchRpHubAppJs(upstreamApp207.replace('const isConversationBusy =', 'const isBusy ='), { version: 'x' }),
    (error) => error.details.stage === 'pattern-match' && error.details.detected.missingBridgeDependencies.join() === 'isConversationBusy', '桥用到的名字没了');
assert.throws(() => patchRpHubAppJs(upstreamApp207.replace('                return false;\n', ''), { version: 'x' }),
    (error) => error.details.stage === 'pattern-match' && error.details.detected.nativeSaveResult === 0, 'saveData 不再返回真假');
console.log('PASS 2.0.7 app.js patch refuses an upstream the bridge no longer fits');

// 没有 setStoredValues 的（2.0.6 及更早）照旧走改写角色卡读写的老路。
assert.throws(() => patchRpHubAppJs(upstreamApp207.replaceAll('setStoredValues', 'saveStoredValues'), { version: '2.0.6' }),
    (error) => error.details.stage === 'pattern-match' && error.details.detected.characterSave === 0 && !('missingBridgeDependencies' in error.details.detected));
console.log('PASS app.js without setStoredValues stays on the old character rewrite path');
