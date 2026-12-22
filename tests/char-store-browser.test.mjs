const resultNode = document.getElementById('result');

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function finish(status, message) {
    resultNode.dataset.status = status;
    resultNode.textContent = `${status.toUpperCase()}: ${message}`;
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
    });
}

function transactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
    });
}

async function deleteDatabase() {
    const request = indexedDB.deleteDatabase('RPHubDB');
    await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error || new Error('deleteDatabase failed.'));
        request.onblocked = () => reject(new Error('deleteDatabase was blocked.'));
    });
}

async function openDatabase() {
    const request = indexedDB.open('RPHubDB', 1);
    request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('store')) {
            request.result.createObjectStore('store');
        }
    };
    return requestResult(request);
}

async function seedRecords(records) {
    const db = await openDatabase();
    try {
        const tx = db.transaction(['store'], 'readwrite');
        const done = transactionDone(tx);
        const store = tx.objectStore('store');
        for (const [key, value] of records) store.put(value, key);
        await done;
    } finally {
        db.close();
    }
}

async function readRecord(key) {
    const db = await openDatabase();
    try {
        return await requestResult(db.transaction(['store'], 'readonly').objectStore('store').get(key));
    } finally {
        db.close();
    }
}

async function readAllKeys() {
    const db = await openDatabase();
    try {
        return await requestResult(db.transaction(['store'], 'readonly').objectStore('store').getAllKeys());
    } finally {
        db.close();
    }
}

function wait(ms = 0) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function releaseDeferredWrites(queue) {
    while (queue.length > 0) {
        const entry = queue.shift();
        try {
            entry.resolve(await entry.operation());
        } catch (error) {
            entry.reject(error);
        }
        await Promise.resolve();
    }
}

async function testPullRestoreMutationDeferral() {
    await deleteDatabase();
    await seedRecords([['rp_hub_characters', [{ uuid: 'deferred-seed', name: 'legacy seed' }]]]);
    const deferredWrites = [];
    globalThis.RPH_R2_DEFER_PERSISTENCE_WRITE = (operation) => new Promise((resolve, reject) => {
        deferredWrites.push({ operation, resolve, reject });
    });
    globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS = true;

    const migratePromise = window.RPHubCharStore.migrate();
    await wait(0);
    assert(deferredWrites.length === 1, 'migrate did not defer while pull restore was active');
    assert(Array.isArray(await readRecord('rp_hub_characters')), 'deferred migrate changed the legacy record');

    delete globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS;
    await releaseDeferredWrites(deferredWrites);
    const migrated = await migratePromise;
    assert(migrated[0].uuid === 'deferred-seed', 'released migrate returned an incompatible result');

    globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS = true;
    const savePromise = window.RPHubCharStore.saveAll([{ uuid: 'deferred-latest', name: 'latest local card' }]);
    await wait(0);
    assert(deferredWrites.length === 1, 'saveAll did not defer while pull restore was active');
    assert((await readRecord('rp_hub_character_index')).order[0] === 'deferred-seed',
        'deferred saveAll changed the character index');

    delete globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS;
    await releaseDeferredWrites(deferredWrites);
    const summary = await savePromise;
    assert(summary.writtenKeys.includes('rp_hub_character_deferred-latest'),
        'released saveAll returned an incompatible summary');
    assert((await readRecord('rp_hub_character_index')).order[0] === 'deferred-latest',
        'released saveAll did not persist the latest local card');

    delete globalThis.RPH_R2_DEFER_PERSISTENCE_WRITE;
}

async function testMigrationRollbackAfterQueuedPut() {
    await deleteDatabase();
    const legacyCards = [
        { uuid: 'rollback-a', name: 'queued before failure' },
        { uuid: 'rollback-b', name: 'forced failure' }
    ];
    await seedRecords([['rp_hub_characters', legacyCards]]);

    const nativePut = IDBObjectStore.prototype.put;
    let firstCharacterPutQueued = false;
    let failureInjectedAfterFirstPut = false;
    IDBObjectStore.prototype.put = function patchedPut(value, key) {
        if (key === 'rp_hub_character_rollback-a') {
            firstCharacterPutQueued = true;
            return nativePut.apply(this, arguments);
        }
        if (key === 'rp_hub_character_rollback-b') {
            failureInjectedAfterFirstPut = firstCharacterPutQueued;
            return nativePut.call(this, value);
        }
        return nativePut.apply(this, arguments);
    };

    let migrationError = null;
    try {
        await window.RPHubCharStore.migrate();
    } catch (error) {
        migrationError = error;
    } finally {
        IDBObjectStore.prototype.put = nativePut;
    }

    assert(firstCharacterPutQueued, 'migration fault ran before any character put was queued');
    assert(failureInjectedAfterFirstPut, 'migration fault was not injected after the first queued put');
    assert(migrationError, 'migration unexpectedly committed after the injected put failure');
    assert(
        JSON.stringify(await readRecord('rp_hub_characters')) === JSON.stringify(legacyCards),
        'aborted migration changed or deleted the legacy record'
    );
    assert(await readRecord('rp_hub_character_rollback-a') === undefined,
        'first queued character put survived the transaction abort');
    assert(await readRecord('rp_hub_character_rollback-b') === undefined,
        'failed character record unexpectedly exists');
    assert(await readRecord('rp_hub_character_index') === undefined,
        'aborted migration committed the character index');
}

async function testAvatarSaveMemory() {
    await deleteDatabase();
    const avatar = `data:image/png;base64,${'a'.repeat(64 * 1024)}`;
    const cards = Array.from({ length: 3 }, (_, index) => ({
        uuid: `avatar-${index}`, name: `Card ${index}`, avatar
    }));
    await seedRecords([
        ['rp_hub_character_index', { order: cards.map((card) => card.uuid) }],
        ...cards.map((card) => [`rp_hub_character_${card.uuid}`, card])
    ]);

    const nativeStringify = JSON.stringify;
    const nativeParse = JSON.parse;
    let jsonCharacters = 0;
    JSON.stringify = function (...args) {
        const serialized = nativeStringify(...args);
        jsonCharacters += serialized?.length || 0;
        return serialized;
    };
    JSON.parse = function (text, ...args) {
        jsonCharacters += text.length;
        return nativeParse(text, ...args);
    };
    try {
        const loaded = await window.RPHubCharStore.loadAll();
        const unchanged = await window.RPHubCharStore.saveAll(loaded);
        assert(unchanged.writtenKeys.length === 0, 'unchanged loaded cards were rewritten');

        loaded[1].recentGenerationTimes = [{ id: 'reply', duration: 100 }];
        const changed = await window.RPHubCharStore.saveAll(loaded);
        const key = 'rp_hub_character_avatar-1';
        assert(changed.writtenKeys.length === 1 && changed.writtenKeys[0] === key,
            'generation timing update did not write exactly the changed card');
        const stored = await readRecord(key);
        assert(stored.avatar === avatar && stored.recentGenerationTimes[0].duration === 100,
            'generation timing save changed the avatar or lost the update');
        assert(jsonCharacters < avatar.length,
            'loading and saving cards copied large avatar strings through JSON');

        loaded[1].avatar = 'data:new-avatar';
        const avatarChanged = await window.RPHubCharStore.saveAll(loaded);
        assert(avatarChanged.writtenKeys.length === 1 && (await readRecord(key)).avatar === loaded[1].avatar,
            'avatar-only change was not saved');
        delete loaded[1].avatar;
        const avatarRemoved = await window.RPHubCharStore.saveAll(loaded);
        assert(avatarRemoved.writtenKeys.length === 1 && !Object.hasOwn(await readRecord(key), 'avatar'),
            'removed avatar remained in storage');
        const reloaded = await window.RPHubCharStore.loadAll();
        assert((await window.RPHubCharStore.saveAll(reloaded)).writtenKeys.length === 0,
            'reloading cards with and without avatars caused unnecessary writes');
    } finally {
        JSON.stringify = nativeStringify;
        JSON.parse = nativeParse;
    }
}

async function testScaledLargeRecordGuard() {
    await deleteDatabase();
    window.__charStoreConsoleErrors.length = 0;
    const card = {
        uuid: 'large-card',
        name: 'scaled 100MiB guard fixture',
        payload: 'x'.repeat(2 * 1024 * 1024)
    };

    const summary = await window.RPHubCharStore.saveAll([card]);
    const key = 'rp_hub_character_large-card';
    const warning = window.__charStoreConsoleErrors.find((message) => message.includes(key));
    assert(warning, 'large-record console.error omitted the record key');
    assert(/约 2\.00MiB/.test(warning), 'large-record console.error omitted the serialized size');
    assert(/仍将尝试写入/.test(warning), 'large-record console.error omitted the continued-write behavior');
    assert(summary.writtenKeys.includes(key), 'large record did not reach the put path after logging');
    assert((await readRecord(key))?.payload?.length === card.payload.length,
        'large record was not persisted after logging');
}

async function snapshotDatabase() {
    const keys = await readAllKeys();
    return JSON.stringify(await Promise.all(keys.map(async (key) => [key, await readRecord(key)])));
}

async function testRestoreMark() {
    await deleteDatabase();
    const cards = [{ uuid: 'mark-a', name: 'A' }, { uuid: 'mark-b', name: 'B' }];
    await seedRecords([
        ['rp_hub_characters', 'rph-restored'],
        ['rp_hub_character_index', { order: cards.map((card) => card.uuid) }],
        ...cards.map((card) => [`rp_hub_character_${card.uuid}`, card])
    ]);
    const loaded = await window.RPHubCharStore.loadAll();
    assert(loaded.map((card) => card.name).join(',') === 'A,B', 'restore mark beside the index blocked or changed loading');
    const summary = await window.RPHubCharStore.saveAll(loaded);
    assert(summary.writtenKeys.length === 0, 'unchanged cards were rewritten while clearing the restore mark');
    assert(await readRecord('rp_hub_characters') === undefined, 'saveAll left the restore mark behind');
    assert((await readRecord('rp_hub_character_index')).order.join(',') === 'mark-a,mark-b',
        'clearing the restore mark changed the index');

    await deleteDatabase();
    await seedRecords([['rp_hub_characters', 'rph-restored']]);
    assert(await window.RPHubCharStore.loadAll() === null, 'a lone restore mark was not treated as no characters');
}

// 模拟官方 createRestore()：stage 先记下，commit 把收到的「整表」和暂存的东西一笔写进去。
function fakeRestore(commitError) {
    const staged = [];
    const received = [];
    return {
        staged,
        received,
        stage: async (name, id, value) => { staged.push([`rp_hub_${name}_${id}`, value]); },
        commit: async (value) => {
            received.push(value);
            if (commitError) throw commitError;
            await seedRecords([['rp_hub_characters', value], ...staged]);
        }
    };
}

async function testCommitRestored() {
    await deleteDatabase();
    await seedRecords([
        ['rp_hub_character_index', { order: ['restore-same', 'restore-kept'] }],
        ['rp_hub_character_restore-same', { uuid: 'restore-same', name: 'untouched' }],
        ['rp_hub_character_restore-kept', { uuid: 'restore-kept', name: 'local version' }]
    ]);
    const local = await window.RPHubCharStore.loadAll();
    const list = [local[0], { uuid: 'restore-kept', name: 'backup version' }, { uuid: 'restore-new', name: 'from backup' }];
    const restore = fakeRestore();
    await window.RPHubCharStore.commitRestored(list, restore);
    assert(restore.received.length === 1 && restore.received[0] === 'rph-restored', 'commit did not receive the restore mark');
    assert(restore.staged.map(([key]) => key).join(',') === 'rp_hub_character_restore-kept,rp_hub_character_restore-new,rp_hub_character_index',
        'restore should stage only the changed cards and the index');
    assert((await readRecord('rp_hub_character_index')).order.join(',') === 'restore-same,restore-kept,restore-new',
        'restored index order differs from the list');
    for (const card of list) {
        assert((await readRecord(`rp_hub_character_${card.uuid}`))?.name === card.name, `restored card ${card.uuid} is wrong`);
    }
    // 提交后分卡存储记得刚写的内容：再存同一份不重写任何卡，只把记号删掉。
    const summary = await window.RPHubCharStore.saveAll(list);
    assert(summary.writtenKeys.length === 0 && !summary.indexWritten, 'cards were rewritten after a committed restore');
    assert(await readRecord('rp_hub_characters') === undefined, 'the save after a restore left the mark behind');

    const before = await snapshotDatabase();
    const duplicate = fakeRestore();
    let duplicateError = null;
    try {
        await window.RPHubCharStore.commitRestored([
            { uuid: 'restore-dup', name: 'one' },
            { uuid: 'restore-dup', name: 'two' }
        ], duplicate);
    } catch (error) {
        duplicateError = error;
    }
    assert(duplicateError && /UUID 重复/.test(duplicateError.message), 'duplicate UUID restore was not rejected');
    assert(duplicate.staged.length === 0 && duplicate.received.length === 0, 'duplicate UUID restore still staged or committed');
    assert(await snapshotDatabase() === before, 'rejected restore changed the database');

    const commitFailure = new Error('simulated commit failure');
    const other = { uuid: 'restore-other', name: 'never saved' };
    let thrown = null;
    try {
        await window.RPHubCharStore.commitRestored([...list, other], fakeRestore(commitFailure));
    } catch (error) {
        thrown = error;
    }
    assert(thrown === commitFailure, 'commit failure was not rethrown unchanged');
    assert(await snapshotDatabase() === before, 'failed commit changed the characters');

    // 上一次没提交成的卡不能被当成已经存过。
    const retry = fakeRestore();
    await window.RPHubCharStore.commitRestored([...list, other], retry);
    assert(retry.staged.map(([key]) => key).join(',') === 'rp_hub_character_restore-other,rp_hub_character_index',
        'a card from a failed restore was treated as already saved');
    assert((await readRecord('rp_hub_character_restore-other'))?.name === other.name, 'retried restore did not write the card');
}

// 官方 2.0.4～2.0.6 恢复备份存角色卡时带 force：存成以后，页面里的旧角色卡不再收。
// 要排在最后跑：存成之后这个页面里的普通保存都不再写。
async function testRestoreSaveStopsPageSaves() {
    await deleteDatabase();
    const fromBackup = [{ uuid: 'force-a', name: 'from backup' }, { uuid: 'force-b', name: 'added by backup' }];
    const pageList = [{ uuid: 'force-a', name: 'page copy' }];
    await window.RPHubCharStore.saveAll([{ uuid: 'force-a', name: 'local' }]);

    // 没存成的那次不算，页面的保存照常收。
    let failure = null;
    try {
        await window.RPHubCharStore.saveAll([fromBackup[0], fromBackup[0]], { force: true });
    } catch (error) {
        failure = error;
    }
    assert(failure && /UUID 重复/.test(failure.message), 'duplicate UUID restore save was not rejected');
    await window.RPHubCharStore.saveAll(pageList);
    assert((await readRecord('rp_hub_character_force-a'))?.name === 'page copy', 'a failed restore save stopped later page saves');

    // 恢复那次还没写完，页面的保存就跟着来了：一样不收。
    const restoreSave = window.RPHubCharStore.saveAll(fromBackup, { force: true });
    const pageSave = window.RPHubCharStore.saveAll(pageList);
    await restoreSave;
    assert(await pageSave === undefined, 'a page save after the restore save was not dropped');
    assert((await readRecord('rp_hub_character_index')).order.join(',') === 'force-a,force-b', 'a page save removed a restored card');
    assert((await readRecord('rp_hub_character_force-a'))?.name === 'from backup', 'a page save overwrote a restored card');
}

// 分卡之外又冒出一份整表（旧页面或脚本绕过分卡存储写的）。要在别的测试之前跑：第一段测的是这个页面还没读成功过。
async function testLegacyTableReappears() {
    const store = window.RPHubCharStore;
    const split = [
        ['rp_hub_character_index', { order: ['a', 'b'] }],
        ['rp_hub_character_a', { uuid: 'a', name: 'A' }],
        ['rp_hub_character_b', { uuid: 'b', name: 'B' }]
    ];
    const names = (cards) => cards.map((card) => card.name).join(',');
    const rejected = (promise) => promise.then(() => false, () => true);

    await deleteDatabase();
    await seedRecords([...split, ['rp_hub_characters', [{ uuid: 'x' }, { uuid: 'x' }]]]);
    assert(await rejected(store.loadAll()), 'an unreadable legacy table was accepted');
    assert(await rejected(store.saveAll([])), 'a page that never loaded its cards could save over them');
    assert((await readRecord('rp_hub_character_a'))?.name === 'A', 'a failed load removed a card');

    await seedRecords([['rp_hub_characters', [{ uuid: 'a', name: 'old A' }, { uuid: 'c', name: 'C' }]]]);
    assert(names(await store.loadAll()) === 'A,B,C', 'split cards did not win over the legacy table, or its extra card was lost');
    assert(await readRecord('rp_hub_characters') === undefined, 'merged legacy table was kept');

    // 页面开着时冒出来：照常能存，下次打开再合并
    const cards = await store.loadAll();
    await seedRecords([['rp_hub_characters', []]]);
    cards[0].name = 'A2';
    await store.saveAll(cards);
    assert(names(await store.loadAll()) === 'A2,B,C', 'a save was lost while a legacy table was present');
}

async function runStorageTests() {
    await testLegacyTableReappears();
    await deleteDatabase();
    const legacyCards = [
        { uuid: 'char-a', name: 'A', avatar: 'data:a' },
        { name: 'B', avatar: 'data:b' },
        { uuid: 'char-c', name: 'C', avatar: 'data:c' }
    ];
    const chatKey = 'rp_hub_chat_char-a';
    const memoryKey = 'rp_hub_memories_char-a';
    await seedRecords([
        ['rp_hub_characters', legacyCards],
        [chatKey, [{ role: 'user', content: 'hello' }]],
        [memoryKey, [{ summary: 'memory' }]]
    ]);

    const migrated = await window.RPHubCharStore.loadAll();
    assert(migrated.length === 3, 'migration did not return all cards');
    assert(migrated[0].uuid === 'char-a' && migrated[2].uuid === 'char-c', 'migration changed card order');
    assert(typeof migrated[1].uuid === 'string' && migrated[1].uuid.length > 0, 'missing UUID was not generated');
    assert(await readRecord('rp_hub_characters') === undefined, 'legacy record still exists');

    const index = await readRecord('rp_hub_character_index');
    assert(index.order.join(',') === migrated.map((card) => card.uuid).join(','), 'index order is incorrect');
    for (const card of migrated) {
        assert((await readRecord(`rp_hub_character_${card.uuid}`)).name === card.name, `missing split record ${card.uuid}`);
    }

    const loadedAgain = await window.RPHubCharStore.loadAll();
    assert(loadedAgain.length === 3, 'second load repeated or lost migration data');

    loadedAgain[1].name = 'B changed';
    const changedSummary = await window.RPHubCharStore.saveAll(loadedAgain);
    assert(changedSummary.writtenKeys.length === 1, 'incremental save rewrote more than one card');
    assert(changedSummary.writtenKeys[0] === `rp_hub_character_${loadedAgain[1].uuid}`, 'wrong card was rewritten');
    assert(changedSummary.indexWritten === false, 'unchanged order rewrote index');

    const removed = loadedAgain.pop();
    const deleteSummary = await window.RPHubCharStore.saveAll(loadedAgain);
    assert(deleteSummary.deletedKeys.length === 1, 'deleted card record was not removed exactly once');
    assert(deleteSummary.deletedKeys[0] === `rp_hub_character_${removed.uuid}`, 'wrong card record was deleted');
    assert(await readRecord(`rp_hub_character_${removed.uuid}`) === undefined, 'deleted card record remains');
    assert(Array.isArray(await readRecord(chatKey)), 'chat record was deleted with a card');
    assert(Array.isArray(await readRecord(memoryKey)), 'memory record was deleted with a card');

    const keys = await readAllKeys();
    assert(keys.includes('rp_hub_character_index'), 'character index disappeared');
    assert(!keys.includes('rp_hub_characters'), 'legacy monolithic key reappeared');

    await deleteDatabase();
    await seedRecords([
        ['rp_hub_characters', [
            { uuid: 'duplicate', name: 'one' },
            { uuid: 'duplicate', name: 'two' }
        ]]
    ]);
    let duplicateRejected = false;
    try {
        await window.RPHubCharStore.migrate();
    } catch (_) {
        duplicateRejected = true;
    }
    assert(duplicateRejected, 'duplicate UUID migration was not rejected');
    assert(Array.isArray(await readRecord('rp_hub_characters')), 'failed migration deleted the legacy record');
    assert(await readRecord('rp_hub_character_index') === undefined, 'failed migration committed an index');

    let followupSaveRejected = false;
    try {
        await window.RPHubCharStore.saveAll([]);
    } catch (_) {
        followupSaveRejected = true;
    }
    assert(followupSaveRejected, 'saveAll created an empty index after failed migration');
    assert(Array.isArray(await readRecord('rp_hub_characters')), 'follow-up save deleted failed migration data');
    assert(await readRecord('rp_hub_character_index') === undefined, 'follow-up save created an index over legacy data');

    await deleteDatabase();
    await seedRecords([['rp_hub_characters', [{ uuid: 'index', name: 'reserved' }]]]);
    let reservedRejected = false;
    try {
        await window.RPHubCharStore.migrate();
    } catch (_) {
        reservedRejected = true;
    }
    assert(reservedRejected, 'reserved UUID index was not rejected');
    assert(Array.isArray(await readRecord('rp_hub_characters')), 'reserved UUID failure deleted legacy data');
    assert(await readRecord('rp_hub_character_index') === undefined, 'reserved UUID overwrote the index key');

    await testMigrationRollbackAfterQueuedPut();
    await testPullRestoreMutationDeferral();
    await testAvatarSaveMemory();
    await testRestoreMark();
    await testCommitRestored();
    await testRestoreSaveStopsPageSaves();
}

async function run() {
    const mode = new URLSearchParams(location.search).get('mode') || 'main';
    if (mode === 'large-record') {
        await testScaledLargeRecordGuard();
        finish('pass', 'scaled 100MiB guard logged key/size and still persisted the card');
        return;
    }
    await runStorageTests();
    finish('pass', 'migration, incremental save, deletion isolation, queued-put rollback, pull deferral, avatar save memory, and restore commit');
}

try {
    await run();
} catch (error) {
    console.error(error);
    finish('fail', error?.stack || error?.message || String(error));
}
