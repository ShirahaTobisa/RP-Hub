// 魔改版（cy-2-u/rp）会给 RPHubDB 加它自己的表，把版本升到 2；RPH 和生图模块固定按版本 1 打开，
// 同一网址换成测试版后浏览器会拒绝（VersionError），页面报“加载保存的数据失败”。
// 按版本 1 打开 RPHubDB 时改为按它现有的版本打开：新库照样建成版本 1，版本 1 的库不受影响。
(function () {
    'use strict';
    if (typeof IDBFactory === 'undefined') return;
    const nativeOpen = IDBFactory.prototype.open;
    if (nativeOpen.rphVersionTolerant) return;
    const open = function (name, version) {
        return name === 'RPHubDB' && version === 1 ? nativeOpen.call(this, name) : nativeOpen.apply(this, arguments);
    };
    open.rphVersionTolerant = true;
    IDBFactory.prototype.open = open;
})();

(function () {
    'use strict';

    const DB_NAME = 'RPHubDB';
    const STORE_NAME = 'store';
    const LEGACY_KEY = 'rp_hub_characters';
    const INDEX_KEY = 'rp_hub_character_index';
    const CHARACTER_KEY_PREFIX = 'rp_hub_character_';
    const LARGE_RECORD_LENGTH = 100 * 1024 * 1024;
    // 官方 2.0.7 的「恢复备份」提交时一定会往旧键写一份角色卡整表。整表太大会撑爆手机浏览器，
    // 所以只让它写这个记号，角色卡照旧分卡保存；记号随下一次保存删掉。
    const RESTORE_MARK = 'rph-restored';

    const hashCache = new Map();
    let dbPromise = null;
    let mutationQueue = Promise.resolve();
    let loaded = false; // 这个页面成功读过或写过角色卡；没有就不许整表保存，免得拿空列表把库里的卡删光

    function isPullRestoreInProgress() {
        return globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS === true;
    }

    function deferPersistenceMutation(operation) {
        const deferWrite = globalThis.RPH_R2_DEFER_PERSISTENCE_WRITE;
        if (typeof deferWrite !== 'function') {
            return Promise.reject(new Error('RP Sync 恢复写入队列不可用，已停止角色卡持久化。'));
        }
        return deferWrite(operation);
    }

    function createSaveSummary() {
        return { writtenKeys: [], deletedKeys: [], indexWritten: false };
    }

    function characterKey(uuid) {
        return `${CHARACTER_KEY_PREFIX}${uuid}`;
    }

    function openDatabase() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);
                }
            };
            request.onerror = () => {
                dbPromise = null;
                reject(request.error || new Error('RPHubDB 打开失败。'));
            };
            request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.close();
                    dbPromise = null;
                    reject(new Error('RPHubDB 缺少 store 对象仓库。'));
                    return;
                }
                db.onversionchange = () => {
                    db.close();
                    dbPromise = null;
                };
                resolve(db);
            };
        });
        return dbPromise;
    }

        // operation 只负责排入请求；事务真正提交后才返回，任何同步错误都回滚本次事务。
    function withStore(db, name, mode, operation) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(name, mode);
            let result, failure;
            const abort = error => {
                if (failure) return;
                failure = error;
                tx.abort();
            };
            tx.oncomplete = () => resolve(result);
            tx.onerror = event => { failure ||= event.target.error; };
            tx.onabort = () => {
                const error = failure || tx.error || new Error('数据库事务已中止。');
                globalThis.RPHubDiagnostics?.failure('database-error', error);
                reject(error);
            };
            try { result = operation(tx.objectStore(name), abort); }
            catch (error) { abort(error); }
        });
    }


    async function readValues(db, keys) {
        const requests = await withStore(db, STORE_NAME, 'readonly', store => keys.map(key => store.get(key)));
        return requests.map(request => request.result);
    }

    function enqueueMutation(task) {
        const result = mutationQueue.then(task, task);
        mutationQueue = result.catch(() => undefined);
        return result;
    }

    function fnv1a(text) {
        let hash = 0x811c9dc5;
        for (let index = 0; index < text.length; index += 1) {
            hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
        }
        return hash.toString(16).padStart(8, '0');
    }

    function valueHash(serialized) {
        return `${serialized.length}:${fnv1a(serialized)}`;
    }

    function serializeCard(card) {
        // 头像通常是整张 PNG 的 data URL；直接比较字符串，避免每次保存都复制它。
        const { avatar, ...content } = card;
        const serialized = JSON.stringify(content);
        if (typeof serialized !== 'string') {
            throw new TypeError(`角色卡 ${card.uuid} 无法序列化。`);
        }
        return { serialized, hash: valueHash(serialized), avatar };
    }

    function cloneCard({ serialized, avatar }) {
        const value = JSON.parse(serialized);
        if (avatar !== undefined) value.avatar = avatar;
        return value;
    }

    function logLargeRecord(key, serializedLength) {
        if (serializedLength <= LARGE_RECORD_LENGTH) return;
        console.error(
            `[RPHubCharStore] ${key} 序列化后约 ${(serializedLength / 1024 / 1024).toFixed(2)}MiB，超过 100MiB；仍将尝试写入。`
        );
    }

    function normalizeUuid(card) {
        const value = card?.uuid;
        if (value !== undefined && value !== null && value !== '') {
            if (typeof value !== 'string') {
                throw new TypeError('角色卡 UUID 必须是字符串，已取消写入以保护关联聊天和记忆。');
            }
            if (value === 'index') {
                throw new Error('角色卡 UUID index 与角色卡索引键冲突，已取消写入。');
            }
            return value;
        }
        const generated = crypto.randomUUID();
        card.uuid = generated;
        return generated;
    }

    function prepareCards(list) {
        if (!Array.isArray(list)) throw new TypeError('角色卡列表必须是数组。');
        const seen = new Set();
        return list.map((card, index) => {
            if (!card || typeof card !== 'object' || Array.isArray(card)) {
                throw new TypeError(`第 ${index + 1} 张角色卡格式无效。`);
            }
            const uuid = normalizeUuid(card);
            if (seen.has(uuid)) {
                throw new Error(`角色卡 UUID 重复：${uuid}。为避免合并存档，已取消写入。`);
            }
            seen.add(uuid);
            const key = characterKey(uuid);
            const prepared = serializeCard(card);
            logLargeRecord(key, prepared.serialized.length + (prepared.avatar?.length || 0));
            return { uuid, key, ...prepared };
        });
    }

    function normalizeIndexOrder(indexValue) {
        if (!indexValue || !Array.isArray(indexValue.order)) {
            throw new TypeError('角色卡索引格式无效。');
        }
        const order = [];
        const seen = new Set();
        for (const value of indexValue.order) {
            if (typeof value !== 'string' || value === '') {
                throw new TypeError('角色卡索引包含无效 UUID。');
            }
            const uuid = value;
            if (uuid === 'index') {
                throw new Error('角色卡索引包含保留 UUID index。');
            }
            if (seen.has(uuid)) {
                throw new Error(`角色卡索引包含重复 UUID：${uuid}。`);
            }
            seen.add(uuid);
            order.push(uuid);
        }
        return order;
    }

    function sameOrder(left, right) {
        return left.length === right.length && left.every((value, index) => value === right[index]);
    }

    function rememberPrepared(prepared) {
        loaded = true;
        hashCache.clear();
        for (const { uuid, hash, avatar } of prepared) hashCache.set(uuid, { hash, avatar });
    }

    async function migrateNow() {
        if (isPullRestoreInProgress()) return deferPersistenceMutation(migrateNow);
        const db = await openDatabase();
        if (isPullRestoreInProgress()) return deferPersistenceMutation(migrateNow);
        let prepared, cards = null;
        await withStore(db, STORE_NAME, 'readwrite', (store, abort) => {
            const index = store.get(INDEX_KEY), legacy = store.get(LEGACY_KEY);
            legacy.onsuccess = () => {
                if (legacy.result === undefined) return;
                try {
                    // 已经分过卡又冒出整表（没打补丁的旧页面或脚本写的）：以分卡为准，只补整表里多出来的卡。
                    const order = index.result === undefined ? [] : normalizeIndexOrder(index.result);
                    prepared = prepareCards(legacy.result).filter(item => !order.includes(item.uuid));
                    cards = prepared.map(cloneCard);
                    prepared.forEach((item, index) => store.put(cards[index], item.key));
                    store.put({ order: [...order, ...prepared.map(item => item.uuid)] }, INDEX_KEY);
                    store.delete(LEGACY_KEY);
                } catch (error) { abort(error); }
            };
        });
        if (prepared) rememberPrepared(prepared);
        return cards;
    }

    function migrate() {
        return enqueueMutation(migrateNow);
    }

    async function loadAll() {
        await mutationQueue;
        const db = await openDatabase();
        const [indexValue, legacy] = await readValues(db, [INDEX_KEY, LEGACY_KEY]);
        const legacyValue = legacy === RESTORE_MARK ? undefined : legacy;
        if (legacyValue !== undefined) {
            await migrate();
            return loadAll();
        }
        if (indexValue === undefined) {
            hashCache.clear();
            return null;
        }

        const order = normalizeIndexOrder(indexValue);
        const cards = [];
        hashCache.clear();
        const values = await readValues(db, order.map(characterKey));
        for (const [index, uuid] of order.entries()) {
            const card = values[index];
            if (card === undefined) {
                console.warn(`[RPHubCharStore] 角色卡索引引用了缺失记录：${characterKey(uuid)}`);
                continue;
            }
            const { hash, avatar } = serializeCard(card);
            hashCache.set(uuid, { hash, avatar });
            cards.push(card);
        }
        loaded = true;
        return cards;
    }

    async function saveAllNow(list) {
        if (isPullRestoreInProgress()) return deferPersistenceMutation(() => saveAllNow(list));
        const prepared = prepareCards(list);
        const newOrder = prepared.map(item => item.uuid);
        const newUuidSet = new Set(newOrder);
        const db = await openDatabase();
        if (isPullRestoreInProgress()) return deferPersistenceMutation(() => saveAllNow(list));
        const summary = createSaveSummary();
        await withStore(db, STORE_NAME, 'readwrite', (store, abort) => {
            const index = store.get(INDEX_KEY), legacy = store.get(LEGACY_KEY);
            // 同一事务按排入顺序完成读取；最后一个返回时再决定哪些卡需要写入。
            legacy.onsuccess = () => {
                try {
                    if (legacy.result === RESTORE_MARK) store.delete(LEGACY_KEY);
                    else if (legacy.result !== undefined && index.result === undefined) throw new Error('旧角色卡记录仍存在，说明迁移尚未成功；已取消保存以保护原始数据。');
                    if (index.result !== undefined && !loaded) throw new Error('角色卡还没有读取成功，已取消保存以保护原始数据。');
                    const oldOrder = index.result === undefined ? [] : normalizeIndexOrder(index.result);
                    for (const item of prepared) {
                        const cached = hashCache.get(item.uuid);
                        if (index.result !== undefined && cached?.hash === item.hash && cached.avatar === item.avatar) continue;
                        store.put(cloneCard(item), item.key);
                        summary.writtenKeys.push(item.key);
                    }
                    for (const uuid of oldOrder) {
                        if (newUuidSet.has(uuid)) continue;
                        const key = characterKey(uuid);
                        store.delete(key);
                        summary.deletedKeys.push(key);
                    }
                    if (index.result === undefined || !sameOrder(oldOrder, newOrder)) {
                        store.put({ order: newOrder }, INDEX_KEY);
                        summary.indexWritten = true;
                    }
                } catch (error) { abort(error); }
            };
        });
        rememberPrepared(prepared);
        window.RPHubDiagnostics?.record('character-save', { count: summary.writtenKeys.length });
        return summary;
    }

    // 官方 2.0.4～2.0.6 恢复云端备份存角色卡时带 force（只有那一处带；这几版页面存角色卡是直接调这里，不经过接管层）。
    // 存完过 1.5 秒页面才刷新，这期间页面里的旧角色卡再存进来会把刚恢复的盖掉，所以从这次起不再收；这次没存成就照常收。
    let restored = false;
    function saveAll(list, { force } = {}) {
        if (restored && !force) return Promise.resolve();
        const saved = enqueueMutation(() => saveAllNow(list));
        if (!force) return saved;
        restored = true;
        return saved.catch((error) => {
            restored = false;
            throw error;
        });
    }

    async function waitForPendingMutations() {
        await mutationQueue;
    }

    // restore 是官方 createRestore() 的结果：暂存的东西在 commit 时和聊天同一笔事务搬到 rp_hub_<名>_<id>，失败整体回滚。
    // 改过的卡和新顺序照这个暂存进去，正好落在分卡的键上；commit 自己要写的那份「整表」只给它记号。
    function commitRestored(list, restore) {
        return enqueueMutation(async () => {
            const prepared = prepareCards(list);
            for (const item of prepared) {
                const cached = hashCache.get(item.uuid);
                if (cached?.hash !== item.hash || cached.avatar !== item.avatar) await restore.stage('character', item.uuid, cloneCard(item));
            }
            await restore.stage('character', 'index', { order: prepared.map(item => item.uuid) });
            await restore.commit(RESTORE_MARK);
            rememberPrepared(prepared);
        });
    }

    globalThis.RPHubCharStore = Object.freeze({
        loadAll,
        saveAll,
        migrate,
        commitRestored,
        waitForPendingMutations
    });
})();
