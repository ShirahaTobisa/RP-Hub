(function () {
    const SNAPSHOT_FORMAT = 'rp-sync-jsonl-v1';
    // 版本 6：分块 gzip 压缩后上传（快照内容和版本 4 相同，只是传输和存储时压缩）；
    // 浏览器不支持压缩时仍按版本 4 不压缩上传。拉取两种都认。
    const RAW_SCHEMA_VERSION = 4;
    const GZIP_SCHEMA_VERSION = 6;
    const SNAPSHOT_SCHEMA_VERSION = typeof CompressionStream === 'function' ? GZIP_SCHEMA_VERSION : RAW_SCHEMA_VERSION;
    const isStreamSchema = (value) => Number(value) === RAW_SCHEMA_VERSION || Number(value) === GZIP_SCHEMA_VERSION;
    const LEGACY_SNAPSHOT_FORMAT = 'rp-sync-json-v3';
    // 魔改版（cy-2-u/rp）的云端格式，只读：「下载」能导入，上传一律用我们的格式。
    const FORK_SNAPSHOT_FORMAT = 'rp-sync-paged-jsonl-v4';
    const CHUNKER_PROFILE = 'rph-jsonl-cdc-fnv1a-v1';
    const DOWNLOAD_STAGING_DB = 'RPHubSyncStaging';
    const DOWNLOAD_CACHE_DB = 'RPHubSyncChunkCache';
    const DOWNLOAD_STAGING_STORE = 'chunks';
    const PAGE_SCOPE = ['/', '/index.html'];
    if (!PAGE_SCOPE.includes(location.pathname)) {
        return;
    }

    const CONFIG = {
        apiEndpoint: '/api/rp-sync',
        passwordStorageKey: 'rp_hub_sync_password_v1',
        upstreamNoticeKey: 'roleplay_hub_update_id',
        knownDatabases: [
            { name: 'RPHubDB', stores: ['store'] },
            { name: 'AICharGen', stores: ['characters'] },
            { name: 'RPHubWorkshop', stores: ['scripts', 'data'], workshop: true }
        ],
        localStoragePrefixes: ['rp_hub_', 'ai_chargen_', 'rph_mod_'],
        localStorageKeys: [
            'rphub_notes_v1', 'rphub_moments_v1', 'rphub_split_apis_v1', 'rphub_split_apis_v2',
            'rphub_user_temperature_pref', 'rphub_user_stream_pref', 'rphub_user_characterview_pref',
            'rphub_theme_color_v1', 'rphub_theme_custom_slots_v1', 'rphub_theme_custom_names_v1',
            'rphub_splash_custom_v1', 'rphub_splash_list_v1', 'rphub_presence_days_v1',
            'sakura_gramophone_playlist_v6', 'sakura_gramophone_settings_v1', 'rphub_sakura_chat_extra_slots_v1'
        ],
        ignoredLocalStorageKeys: ['roleplay_hub_update_id'],
        chunkSize: 2 * 1024 * 1024,
        maxRecordBytes: 127 * 1024 * 1024, // Chrome/Edge/安卓浏览器单条 IndexedDB 记录的硬上限（133169152 字节），再大同步到那些设备就写不进去
        warnRecordBytes: 32 * 1024 * 1024,
        uploadPartConcurrency: 6,
        downloadPartConcurrency: 3,
        jsonDownloadPartChunks: 8,
        downloadTaskConcurrency: 2,
        downloadRangeBytes: 16 * 1024 * 1024,
        downloadPendingBytes: 32 * 1024 * 1024,
        downloadCacheBytes: 256 * 1024 * 1024,
        requestTimeoutMs: 60_000,
        transferTimeoutMs: 30_000, // 传分片：基础 30 秒，再按 50KB/s 加传输时间；慢网络给够，断网也不用干等太久
        commitTimeoutMs: 120_000,
        retryCount: 3,
        retryDelayMs: 600,
        readBatchSize: 4,
        restoreBatchSize: 16
    };

    const CDC_HARD_MAX_BYTES = 8 * 1024 * 1024;
    const LEGACY_FIXED_CHUNK_BYTES = 8 * 1024 * 1024;
    const FNV1A_OFFSET_BASIS = 0x811c9dc5;
    const FNV1A_PRIME = 0x01000193;
    const UINT32_RANGE = 0x100000000;
    // 下载时云端数据有问题统一这样提示（具体哪一步出错，运行日志里有位置）
    const CLOUD_DATA_INVALID = '云端数据格式不正确。';
    const CLOUD_DATA_MISMATCH = '云端数据校验失败。';

    // ---- 快速上传的记账：哪些键改过了 ----
    // 写库的地方太多（官方代码、插件、生图模块都写），所以挂在 IndexedDB 的原型上记，谁写都记得到。
    // 每个改过的键在本机 localStorage 里占一个 rp_hub_sync_dirty_v1: 开头的条目（这个前缀不进同步），值是写入时的批次记号。
    // 每次开始上传换一个批次记号（存在 localStorage，几个标签页共用）：之后的写入按新记号重新标记，
    // 上传成功后只清掉记号没变的，上传途中又写过的留到下次。
    // 改过的键太多（比如整站恢复）就记一个「全部」标记，快速上传不比完整扫描省，直接完整扫描。
    const DIRTY_PREFIX = 'rp_hub_sync_dirty_v1:';
    const DIRTY_FULL = `${DIRTY_PREFIX}*`;
    const DIRTY_EPOCH = 'rp_hub_sync_dirty_epoch_v1';
    const DIRTY_LIMIT = 3000;
    const LAYOUT_DB = 'RPHubSyncState'; // 上次上传的分片布局和这次要上传的分片暂存在这个单独的小库里（不进同步，写它也不记账）
    const PENDING_UPLOAD_KEY = 'rp_hub_sync_pending_upload_v1'; // 已经开始往服务器传、还没传完；页面关了下次打开提示接着传
    let newMarks = 0;

    // key 不传：整个表都算改过；带 upper：从 key 到 upper 这一段里的键都算改过。
    function markDirty(dbName, storeName, key, upper) {
        if (!CONFIG.knownDatabases.some((dbDef) => dbDef.name === dbName && dbDef.stores.includes(storeName))) return;
        const mark = [dbName, storeName, key === undefined ? null : key];
        if (key !== undefined && upper !== undefined) mark.push(upper);
        const markKey = DIRTY_PREFIX + JSON.stringify(mark);
        try {
            const epoch = localStorage.getItem(DIRTY_EPOCH) || '0';
            if (localStorage.getItem(DIRTY_FULL) === epoch) return; // 这一批已经记了「全部」
            const previous = localStorage.getItem(markKey);
            if (previous === epoch) return;
            if (previous === null && (newMarks += 1) > DIRTY_LIMIT) localStorage.setItem(DIRTY_FULL, epoch);
            else localStorage.setItem(markKey, epoch);
        } catch (_) {
            discardSyncLayout(); // 记不下来就作废上次的布局，下次上传完整扫描
        }
    }

    function markDirtyAll() {
        try { localStorage.setItem(DIRTY_FULL, localStorage.getItem(DIRTY_EPOCH) || '0'); } catch (_) { discardSyncLayout(); }
    }

    // 拉取是直接改本地库，别的标签页内存里还是旧数据：开始时让它们把写延后，完成或失败后让它们刷新，别拿旧数据盖回去。
    // 键以 rp_hub_sync_ 开头，不进快照。
    const RESTORE_BROADCAST_KEY = 'rp_hub_sync_restore_v1';
    const RESTORE_NOTICE_KEY = 'rp_hub_sync_restore_notice_v1';
    function announceRestore(phase) {
        try { localStorage.setItem(RESTORE_BROADCAST_KEY, `${phase}:${Date.now()}`); } catch (_) { /* storage blocked */ }
    }
    window.addEventListener('storage', (event) => {
        if (event.key !== RESTORE_BROADCAST_KEY || !event.newValue) return;
        if (event.newValue.startsWith('start:')) globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS = true;
        else location.reload();
    });
    function showRestoreNotice() {
        const notice = localStorage.getItem(RESTORE_NOTICE_KEY);
        if (!notice) return;
        try { localStorage.removeItem(RESTORE_NOTICE_KEY); } catch (_) { /* storage blocked */ }
        window.RPHubUI?.toast?.(notice, { kind: 'error', duration: 10000 });
    }

    function readDirtyMarks() {
        const marks = new Map();
        let fullMark = null;
        for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index);
            if (!key || !key.startsWith(DIRTY_PREFIX)) continue;
            if (key === DIRTY_FULL) fullMark = localStorage.getItem(key);
            else marks.set(key.slice(DIRTY_PREFIX.length), localStorage.getItem(key));
        }
        return { full: fullMark !== null || marks.size > DIRTY_LIMIT, fullMark, marks };
    }

    function readDirty() {
        const { full, marks } = readDirtyMarks();
        return { full, tokens: [...marks.keys()] };
    }

    // 开始上传时：记下现在的标记，换一个批次记号
    function takeDirty() {
        const taken = readDirtyMarks();
        try { localStorage.setItem(DIRTY_EPOCH, crypto.randomUUID?.() || String(Date.now())); } catch (_) { /* storage blocked */ }
        newMarks = 0;
        return taken;
    }

    // 上传成功后：只清掉记号没变的（上传途中又写过的留着）。完整上传连「全部」标记一起清。
    function clearDirty(taken, uploadedFull) {
        try {
            for (const [token, value] of taken.marks) {
                if (localStorage.getItem(DIRTY_PREFIX + token) === value) localStorage.removeItem(DIRTY_PREFIX + token);
            }
            if (uploadedFull && taken.fullMark !== null && localStorage.getItem(DIRTY_FULL) === taken.fullMark) localStorage.removeItem(DIRTY_FULL);
        } catch (_) { /* storage blocked */ }
    }

    (function hookIndexedDbWrites() {
        if (typeof IDBObjectStore === 'undefined' || typeof IDBCursor === 'undefined' || IDBObjectStore.prototype.put.rphDirtyHooked) return;
        // 只认字符串、数字和由它们组成的数组键（官方 2.0.7 起聊天的小块用数组键），别的键当成整个表都改过
        const simpleKey = (key) => (typeof key === 'string' || typeof key === 'number'
            || (Array.isArray(key) && key.every((part) => simpleKey(part) !== undefined)) ? key : undefined);
        const keyOf = (store, value, key) => {
            if (key !== undefined) return simpleKey(key);
            const path = store.keyPath;
            if (typeof path === 'string' && value && typeof value === 'object') return simpleKey(path.split('.').reduce((node, part) => node?.[part], value));
            return undefined;
        };
        const storeOf = (source) => (typeof IDBIndex !== 'undefined' && source instanceof IDBIndex ? source.objectStore : source);
        const hook = (proto, name, describe) => {
            const native = proto[name];
            const wrapped = function (...args) {
                try {
                    const { store, key, upper } = describe(this, args);
                    markDirty(store.transaction.db.name, store.name, key, upper);
                } catch (_) { /* 记账出错不影响写入本身 */ }
                return native.apply(this, args);
            };
            wrapped.rphDirtyHooked = true;
            proto[name] = wrapped;
        };
        hook(IDBObjectStore.prototype, 'put', (store, [value, key]) => ({ store, key: keyOf(store, value, key) }));
        hook(IDBObjectStore.prototype, 'add', (store, [value, key]) => ({ store, key: keyOf(store, value, key) }));
        // 按范围删（官方 2.0.7 起常见）：记下范围的两头；有一头没有或认不出，就当整个表都改过
        hook(IDBObjectStore.prototype, 'delete', (store, [key]) => {
            if (!(key instanceof IDBKeyRange)) return { store, key: simpleKey(key) };
            const upper = simpleKey(key.upper);
            return { store, key: upper === undefined ? undefined : simpleKey(key.lower), upper };
        });
        hook(IDBObjectStore.prototype, 'clear', (store) => ({ store, key: undefined }));
        hook(IDBCursor.prototype, 'update', (cursor) => ({ store: storeOf(cursor.source), key: simpleKey(cursor.primaryKey) }));
        hook(IDBCursor.prototype, 'delete', (cursor) => ({ store: storeOf(cursor.source), key: simpleKey(cursor.primaryKey) }));
    })();

    const state = {
        syncing: false,
        background: false, // 上传进入「只从本机暂存往上传」那一段：不挡页面，可以关掉同步面板
        syncLockHeld: false,
        reloadPending: false,
        progress: 0,
        statusText: '请选择上传或下载。'
    };

    const deferredPersistenceWrites = [];
    let deferredPersistenceReleasePromise = null;

    function deferPersistenceWrite(operation) {
        if (typeof operation !== 'function') {
            return Promise.reject(new TypeError('延迟持久化操作必须是函数。'));
        }
        if (globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS !== true) {
            return Promise.resolve().then(operation);
        }
        return new Promise((resolve, reject) => {
            deferredPersistenceWrites.push({ operation, resolve, reject });
        });
    }

    {
        // 1.8.1+ 上游存储外置适配：RPHubStorage 赋值拦截门禁（等价于旧版 app.js 内注入的 pull-restore 写门禁），
        // 同一处把角色卡的整表读写接到分卡存储
        let rphubStorageValue;
        const setMethodArguments = new Map([
            ['setStoredValue', { valueIndex: 1, optionsIndex: 2 }],
            ['setScopedStoredValue', { valueIndex: 2, optionsIndex: 3 }]
        ]);
        const writeMethodNames = [
            'setStoredValue',
            'setScopedStoredValue',
            'deleteStoredValue',
            'deleteScopedStoredValue',
            'deleteStorageKeys',
            'setStoredValues', // 2.0.7 起：一次存多项
            'saveUsageRecord'
        ];
        const wrapWriteMethod = (storage, methodName) => {
            const originalMethod = storage[methodName];
            if (typeof originalMethod !== 'function') return originalMethod;
            const setArguments = setMethodArguments.get(methodName);
            return function (...args) {
                if (globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS !== true) {
                    return Reflect.apply(originalMethod, storage, args);
                }
                const defer = globalThis.RPH_R2_DEFER_PERSISTENCE_WRITE;
                if (typeof defer !== 'function') {
                    return Promise.reject(new Error('RP Sync 恢复写入队列不可用，已停止持久化。'));
                }
                const deferredArgs = args.slice();
                if (setArguments) {
                    const options = deferredArgs[setArguments.optionsIndex];
                    if (options?.clone !== false) {
                        deferredArgs[setArguments.valueIndex] = Reflect.apply(
                            storage.cloneForStorage,
                            storage,
                            [deferredArgs[setArguments.valueIndex]]
                        );
                    }
                    deferredArgs[setArguments.optionsIndex] = { ...options, clone: false };
                }
                return defer(() => Reflect.apply(originalMethod, storage, deferredArgs));
            };
        };

        // 整表读写角色卡（'characters'）的地方转给分卡存储 RPHubCharStore。官方 2.0.7 起靠这里接管；
        // 2.0.6 及更早是改 app.js 的文字直接调分卡存储，走不到这里。gated 是已经带延后的那一层。
        const routeCharacters = (storage, gated, replace) => {
            const charStore = () => globalThis.RPHubCharStore;
            const { setStoredValue, setStoredValues } = gated;
            // 官方「恢复备份」提交后马上刷新、读存档失败后停在报错上，这两种时候都不再把页面里的角色卡写回去（官方自己的写入也是这样停的）
            let paused = false;
            const save = (list) => (paused ? Promise.resolve() : charStore().saveAll(list));
            replace('pauseWrites', () => { paused = true; storage.pauseWrites(); });
            replace('getStoredValue', (name, ...rest) => (name === 'characters' ? charStore().loadAll() : storage.getStoredValue(name, ...rest)));
            replace('setStoredValue', (name, ...rest) => (name === 'characters' ? save(rest[0]) : setStoredValue(name, ...rest)));
            replace('setStoredValues', async ({ characters, ...values }) => {
                if (characters !== undefined) await save(characters);
                return setStoredValues(values);
            });
            replace('createRestore', () => {
                const restore = storage.createRestore();
                const commit = async (characters) => {
                    paused = true;
                    try {
                        await charStore().commitRestored(characters, restore);
                    } catch (error) {
                        paused = false;
                        throw error;
                    }
                };
                return { ...restore, commit: wrapWriteMethod({ commit }, 'commit') };
            });
        };

        Object.defineProperty(window, 'RPHubStorage', {
            configurable: true,
            enumerable: true,
            get() {
                return rphubStorageValue;
            },
            set(value) {
                const ownKeys = value !== null && typeof value === 'object'
                    ? Reflect.ownKeys(value)
                    : [];
                if (ownKeys.length === 0) {
                    rphubStorageValue = value;
                    return;
                }
                const wrapped = {};
                for (const key of ownKeys) {
                    Object.defineProperty(wrapped, key, {
                        configurable: true,
                        enumerable: Object.prototype.propertyIsEnumerable.call(value, key),
                        writable: true,
                        value: value[key]
                    });
                }
                // 官方有这个方法才换
                const replace = (methodName, method) => {
                    if (typeof value[methodName] === 'function') wrapped[methodName] = method;
                };
                for (const methodName of writeMethodNames) replace(methodName, wrapWriteMethod(value, methodName));
                // 2.0.7 起聊天只存改动的小块：官方先备好数据、交回一个真正去写的函数，要延后的是这个函数
                replace('prepareListSave', (...args) => wrapWriteMethod({ write: value.prepareListSave(...args) }, 'write'));
                routeCharacters(value, wrapped, replace);
                rphubStorageValue = Object.freeze(wrapped);
            }
        });
    }

    async function releaseDeferredPersistenceWrites() {
        if (deferredPersistenceReleasePromise) return deferredPersistenceReleasePromise;
        deferredPersistenceReleasePromise = (async () => {
            const errors = [];
            while (deferredPersistenceWrites.length > 0) {
                const batch = deferredPersistenceWrites.splice(0);
                for (const entry of batch) {
                    try {
                        entry.resolve(await entry.operation());
                    } catch (error) {
                        entry.reject(error);
                        errors.push(error);
                    }
                }
                await Promise.resolve();
            }
            if (errors.length > 0) throw errors[0];
        })();
        try {
            return await deferredPersistenceReleasePromise;
        } finally {
            deferredPersistenceReleasePromise = null;
        }
    }

    globalThis.RPH_R2_DEFER_PERSISTENCE_WRITE = deferPersistenceWrite;

    let syncEntry = null;
    let syncReturnFocus = null;
    let modalRoot = null;
    let modalStatus = null;
    let modalProgressBar = null;
    let modalProgressValue = null;
    let pullButton = null;
    let pushButton = null;
    let pushFullButton = null;
    let appUpdateCheckButton = null;
    let appUpdateApplyButton = null;
    let appUpdateRollbackButton = null;
    let selfUpdateCheckButton = null;
    let selfUpdateApplyButton = null;
    let selfUpdateRollbackButton = null;
    let selfUpdateInfo = null;
    let selfUpdateStatus = null;
    let selfUpdateVersionButton = null;
    let selfUpdateVersionMenu = null;
    let selfUpdateSelected = null;
    let appUpdateVersionButton = null;
    let appUpdateVersionMenu = null;
    let appUpdateSelectedTarget = '';
    let closeButton = null;
    let estimatedProgressTimer = null;
    let passwordModalRoot = null;
    let passwordInput = null;
    let passwordStatus = null;
    let passwordSubmitButton = null;
    let checkingPassword = false;

    function prepareReleaseNoticeGate() {
        if (localStorage.getItem(CONFIG.upstreamNoticeKey) === '999999999') {
            localStorage.removeItem(CONFIG.upstreamNoticeKey);
        }
    }

    prepareReleaseNoticeGate();

    function wait(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function getStoredSyncPassword() {
        return localStorage.getItem(CONFIG.passwordStorageKey) || '';
    }

    function saveStoredSyncPassword(password) {
        localStorage.setItem(CONFIG.passwordStorageKey, password);
    }

    function clearStoredSyncPassword() {
        localStorage.removeItem(CONFIG.passwordStorageKey);
    }

    function openDbByName(dbName, version) {
        return new Promise((resolve, reject) => {
            const request = typeof version === 'number'
                ? indexedDB.open(dbName, version)
                : indexedDB.open(dbName);
            request.onerror = () => reject(request.error || new Error('打开本地数据库失败。'));
            request.onsuccess = () => resolve(request.result);
        });
    }

    function createObjectStoreFromSnapshot(db, storeDef) {
        if (db.objectStoreNames.contains(storeDef.name)) return;

        const options = {};
        if (storeDef.keyPath !== null && typeof storeDef.keyPath !== 'undefined') {
            options.keyPath = storeDef.keyPath;
        }
        if (storeDef.autoIncrement) {
            options.autoIncrement = true;
        }

        db.createObjectStore(storeDef.name, options);
    }

    function openDbForRestore(dbDef) {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(dbDef.name);

            request.onerror = () => reject(request.error || new Error('打开本地数据库失败。'));
            request.onupgradeneeded = () => {
                const db = request.result;
                for (const storeDef of dbDef.stores || []) {
                    createObjectStoreFromSnapshot(db, storeDef);
                }
            };
            request.onsuccess = () => {
                const db = request.result;
                const missingStores = (dbDef.stores || [])
                    .filter((storeDef) => !db.objectStoreNames.contains(storeDef.name));

                if (missingStores.length === 0) {
                    resolve(db);
                    return;
                }

                const nextVersion = db.version + 1;
                db.close();

                const upgradeRequest = indexedDB.open(dbDef.name, nextVersion);
                upgradeRequest.onerror = () => reject(upgradeRequest.error || new Error('打开本地数据库失败。'));
                upgradeRequest.onupgradeneeded = () => {
                    const upgradedDb = upgradeRequest.result;
                    for (const storeDef of dbDef.stores || []) {
                        createObjectStoreFromSnapshot(upgradedDb, storeDef);
                    }
                };
                upgradeRequest.onsuccess = () => resolve(upgradeRequest.result);
            };
        });
    }

    function isAppLocalStorageKey(key) {
        return key !== CONFIG.passwordStorageKey
            && !key.startsWith('rp_hub_sync_')
            && !CONFIG.ignoredLocalStorageKeys.includes(key)
            && (CONFIG.localStorageKeys.includes(key)
                || CONFIG.localStoragePrefixes.some((prefix) => key.startsWith(prefix)));
    }

    function readLocalStorageSnapshot() {
        const entries = [];
        for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index);
            if (key === null || !isAppLocalStorageKey(key)) continue;
            entries.push({
                key,
                value: localStorage.getItem(key)
            });
        }
        entries.sort((a, b) => a.key.localeCompare(b.key));
        return entries;
    }

    function isWorkshopLocalStorageKey(key) {
        return key === 'rp_hub_workshop_modules_v1' || key.startsWith('rph_mod_')
            || CONFIG.localStorageKeys.includes(key);
    }

    function restoreLocalStorageSnapshot(entries) {
        clearAppLocalStorage();
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (typeof entry?.key === 'string' && isAppLocalStorageKey(entry.key)) {
                localStorage.setItem(entry.key, String(entry.value ?? ''));
            }
        }
    }

    function clearAppLocalStorage() {
        const keysToRemove = [];
        for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index);
            if (key !== null && isAppLocalStorageKey(key) && !isWorkshopLocalStorageKey(key)) {
                keysToRemove.push(key);
            }
        }
        for (const key of keysToRemove) {
            localStorage.removeItem(key);
        }
    }

    async function listIndexedDbNames() {
        const knownNames = CONFIG.knownDatabases.map((dbDef) => dbDef.name);

        if (typeof indexedDB.databases === 'function') {
            try {
                const databases = await indexedDB.databases();
                const existingNames = new Set((databases || [])
                    .map((dbInfo) => dbInfo?.name)
                    .filter((name) => typeof name === 'string' && name));
                return knownNames.filter((name) => existingNames.has(name));
            } catch (error) {
                // Some browsers expose indexedDB.databases but may reject it.
            }
        }

        return knownNames;
    }

    // afterKey 到 upper 之间的记录，按键的顺序；afterOpen / upperOpen 为 true 时不含那一端
    function readObjectStoreRecordBatch(db, storeName, afterKey, hasAfterKey, afterOpen, upper, upperOpen) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction([storeName], 'readonly');
            const store = tx.objectStore(storeName);
            const range = hasAfterKey
                ? (upper === undefined ? IDBKeyRange.lowerBound(afterKey, afterOpen) : IDBKeyRange.bound(afterKey, upper, afterOpen, upperOpen))
                : (upper === undefined ? null : IDBKeyRange.upperBound(upper, upperOpen));
            const records = [];
            const request = store.openCursor(range);

            request.onerror = () => reject(request.error || new Error('读取本地数据失败。'));
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) {
                    resolve({ records, done: true, lastKey: afterKey });
                    return;
                }

                records.push({ key: cursor.key, value: cursor.value });
                if (records.length >= (db.name === 'RPHubWorkshop' ? 1 : CONFIG.readBatchSize)) {
                    resolve({ records, done: false, lastKey: cursor.key });
                    return;
                }
                cursor.continue();
            };
        });
    }

    // lower 到 upper 之间的记录；lowerOpen / upperOpen 为 true 时不含那一端
    async function* iterateObjectStoreRecords(db, storeName, lower, upper, upperOpen = true, lowerOpen = false) {
        let hasAfterKey = lower !== undefined;
        let afterKey = lower;
        let afterOpen = lowerOpen;

        while (true) {
            if (hasAfterKey && upper !== undefined) {
                const order = indexedDB.cmp(afterKey, upper);
                if (order > 0 || (order === 0 && (afterOpen || upperOpen))) return;
            }
            const batch = await readObjectStoreRecordBatch(db, storeName, afterKey, hasAfterKey, afterOpen, upper, upperOpen);
            for (const record of batch.records) yield record;
            if (batch.done) return;
            hasAfterKey = true;
            afterOpen = true;
            afterKey = batch.lastKey;
            await wait(0);
        }
    }

    function readStoreDefinitions(db, storeNames) {
        return storeNames.map((storeName) => {
            const tx = db.transaction([storeName], 'readonly');
            const store = tx.objectStore(storeName);
            return {
                name: storeName,
                keyPath: store.keyPath,
                autoIncrement: Boolean(store.autoIncrement)
            };
        });
    }

    function stableKeyToken(key) {
        return JSON.stringify(key);
    }

    function readObjectStoreKeys(db, storeName) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction([storeName], 'readonly');
            const keys = [];
            const request = tx.objectStore(storeName).openKeyCursor();

            request.onerror = () => reject(request.error || new Error('读取本地数据失败。'));
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) {
                    resolve(keys);
                    return;
                }
                keys.push(cursor.key);
                cursor.continue();
            };
        });
    }

    async function deleteObjectStoreKeys(db, storeName, keys) {
        for (let start = 0; start < keys.length; start += CONFIG.restoreBatchSize) {
            const batch = keys.slice(start, start + CONFIG.restoreBatchSize);
            await new Promise((resolve, reject) => {
                const tx = db.transaction([storeName], 'readwrite');
                const store = tx.objectStore(storeName);
                let firstError = null;
                const abortWith = (error, event) => {
                    event?.preventDefault?.();
                    firstError ||= error;
                    try { tx.abort(); } catch {}
                };
                tx.oncomplete = () => resolve();
                tx.onerror = () => { firstError ||= tx.error || new Error('清理本地数据失败。'); };
                tx.onabort = () => reject(firstError || tx.error || new Error('清理本地数据失败。'));
                for (const key of batch) {
                    const request = store.delete(key);
                    request.onerror = (event) => abortWith(
                        new Error('清理本地数据失败。', { cause: request.error }),
                        event
                    );
                }
            });
            await wait(0);
        }
    }

    async function deleteMissingObjectStoreRecords(db, storeName, incomingKeyTokens) {
        const existingKeys = await readObjectStoreKeys(db, storeName);
        const keysToDelete = existingKeys.filter((key) => !incomingKeyTokens.has(stableKeyToken(key)));
        await deleteObjectStoreKeys(db, storeName, keysToDelete);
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


    function writeObjectStoreRecordBatch(db, storeDef, records) {
        if (!Array.isArray(records) || !records.length) return Promise.resolve();
        return withStore(db, storeDef.name, 'readwrite', (store, abort) => {
            for (const record of records) {
                const request = storeDef.keyPath != null ? store.put(record.value) : store.put(record.value, record.key);
                request.onerror = event => {
                    event.preventDefault();
                    abort(new Error('写入本地数据失败。', { cause: request.error }));
                };
            }
        });
    }

    function clearObjectStore(db, storeName) {
        if (!db.objectStoreNames.contains(storeName)) return Promise.resolve();
        return withStore(db, storeName, 'readwrite', store => { store.clear(); });
    }

    async function clearKnownIndexedDbStores(dbDef, storeNames) {
        const dbNames = await listIndexedDbNames();
        if (!dbNames.includes(dbDef.name)) return;

        const db = await openDbByName(dbDef.name);
        try {
            for (const storeName of storeNames) {
                await clearObjectStore(db, storeName);
            }
        } finally {
            db.close();
        }
    }

    function expandLegacyCharacterRecord(dbName, storeName, record) {
        if (dbName !== 'RPHubDB' || storeName !== 'store' || record?.key !== 'rp_hub_characters' || !Array.isArray(record.value)) {
            return [record];
        }
        const records = [];
        const order = [];
        const seen = new Set();
        for (const [index, character] of record.value.entries()) {
            if (!character || typeof character !== 'object' || Array.isArray(character)) {
                throw new TypeError(`第 ${index + 1} 张角色卡格式不正确。`);
            }
            const rawUuid = character.uuid;
            let uuid;
            if (rawUuid === undefined || rawUuid === null || rawUuid === '') {
                uuid = crypto.randomUUID();
                character.uuid = uuid;
            } else if (typeof rawUuid !== 'string') {
                throw new TypeError(`第 ${index + 1} 张角色卡的 ID 格式不正确。`);
            } else {
                uuid = rawUuid;
            }
            if (uuid === 'index') {
                throw new Error('角色卡 ID 不能为 index。');
            }
            if (seen.has(uuid)) {
                throw new Error(`角色卡 ID 重复：${uuid}。`);
            }
            seen.add(uuid);
            order.push(uuid);
            records.push({ key: `rp_hub_character_${uuid}`, value: character });
        }
        records.push({ key: 'rp_hub_character_index', value: { order } });
        return records;
    }

    async function syncObjectStoreRecords(db, storeDef) {
        const records = (Array.isArray(storeDef.records) ? storeDef.records : [])
            .flatMap((record) => expandLegacyCharacterRecord(storeDef.databaseName, storeDef.name, record));
        const incomingKeys = new Set(records.map((record) => stableKeyToken(record.key)));
        await new Promise((resolve, reject) => {
            const tx = db.transaction([storeDef.name], 'readwrite');
            const store = tx.objectStore(storeDef.name);
            let firstError = null;

            const abortWith = (error, event) => {
                event?.preventDefault?.();
                firstError ||= error;
                try { tx.abort(); } catch {}
            };
            const trackPut = (request, record) => {
                request.onerror = (event) => {
                    const serialized = JSON.stringify(record.value);
                    const size = new TextEncoder().encode(serialized).byteLength;
                    abortWith(new Error(`写入数据「${record.key}」失败（约 ${(size / 1024 / 1024).toFixed(2)}MB，浏览器单条上限约 127MB）。`), event);
                };
            };

            tx.oncomplete = () => resolve();
            tx.onerror = () => {
                firstError ||= tx.error || new Error('写入本地数据失败。');
            };
            tx.onabort = () => reject(firstError || tx.error || new Error('写入本地数据失败。'));

            for (const record of records) {
                const request = storeDef.keyPath !== null && typeof storeDef.keyPath !== 'undefined'
                    ? store.put(record.value)
                    : store.put(record.value, record.key);
                trackPut(request, record);
            }

            const cursorRequest = store.openCursor();
            cursorRequest.onerror = (event) => abortWith(
                cursorRequest.error || new Error('清理本地数据失败。'),
                event
            );
            cursorRequest.onsuccess = () => {
                const cursor = cursorRequest.result;
                if (!cursor) return;
                if (!incomingKeys.has(stableKeyToken(cursor.key))) {
                    const key = cursor.key;
                    const deleteRequest = cursor.delete();
                    deleteRequest.onerror = (event) => abortWith(
                        new Error('清理本地数据失败。', { cause: deleteRequest.error }),
                        event
                    );
                }
                cursor.continue();
            };
        });
    }

    async function replaceIndexedDbSnapshot(databases) {
        const incomingDbMap = new Map((Array.isArray(databases) ? databases : [])
            .filter((dbDef) => dbDef && typeof dbDef.name === 'string')
            .map((dbDef) => [dbDef.name, dbDef]));

        for (const dbDef of Array.isArray(databases) ? databases : []) {
            if (!dbDef || typeof dbDef.name !== 'string') continue;
            const knownDb = CONFIG.knownDatabases.find((item) => item.name === dbDef.name);
            if (!knownDb) continue;

            const stores = (Array.isArray(dbDef.stores) ? dbDef.stores : [])
                .filter((storeDef) => knownDb.stores.includes(storeDef?.name));
            if (stores.length === 0) continue;

            const db = await openDbForRestore(dbDef);
            try {
                for (const storeDef of stores) {
                    if (!db.objectStoreNames.contains(storeDef.name)) continue;
                    await syncObjectStoreRecords(db, { ...storeDef, databaseName: dbDef.name });
                }
            } finally {
                db.close();
            }
        }

        for (const knownDb of CONFIG.knownDatabases) {
            const incomingDb = incomingDbMap.get(knownDb.name);
            if (!incomingDb) {
                if (knownDb.workshop) continue;
                await clearKnownIndexedDbStores(knownDb, knownDb.stores);
                continue;
            }

            const incomingStoreNames = new Set((Array.isArray(incomingDb.stores) ? incomingDb.stores : [])
                .map((storeDef) => storeDef?.name)
                .filter((storeName) => knownDb.stores.includes(storeName)));
            const missingStores = knownDb.stores.filter((storeName) => !incomingStoreNames.has(storeName));
            if (missingStores.length > 0) {
                await clearKnownIndexedDbStores(knownDb, missingStores);
            }
        }
    }

    async function replaceLocalSnapshot(snapshot) {
        if (snapshot && Array.isArray(snapshot.indexedDB)) {
            await replaceIndexedDbSnapshot(snapshot.indexedDB);
        }

        if (snapshot && Array.isArray(snapshot.localStorage)) {
            restoreLocalStorageSnapshot(snapshot.localStorage);
        }
    }

    async function sha256(text) {
        return sha256Bytes(new TextEncoder().encode(text));
    }

    async function transformBytes(bytes, stream) {
        return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
    }

    const gzipBytes = (bytes) => transformBytes(bytes, new CompressionStream('gzip'));
    const gunzipBytes = (bytes) => transformBytes(bytes, new DecompressionStream('gzip'));

    async function sha256Bytes(bytes) {
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }

    function serializeSnapshotLine(value) {
        const json = JSON.stringify(value);
        if (typeof json !== 'string') throw new Error('本地数据中有无法上传的内容。');
        return `${json}\n`;
    }

    const snapshotEncoder = new TextEncoder();

    function serializeStreamRecord(metadata, key, value) {
        const serialized = JSON.stringify(value);
        if (typeof serialized !== 'string') throw new Error(`数据「${String(key)}」无法上传。`);
        const prefix = JSON.stringify(metadata).slice(0, -1) + ',"value":';
        // toJSON may depend on its key; retain the old semantics for it.
        if (value && typeof value.toJSON === 'function') {
            checkStreamRecordSize(key, snapshotEncoder.encode(serialized).byteLength);
            return snapshotEncoder.encode(serializeSnapshotLine({ ...metadata, value }));
        }
        const bytes = snapshotEncoder.encode(prefix + serialized + '}\n');
        checkStreamRecordSize(key, bytes.byteLength - snapshotEncoder.encode(prefix).byteLength - 2);
        return bytes;
    }

    function checkStreamRecordSize(key, size) {
        if (size > CONFIG.maxRecordBytes) {
            throw new Error(`数据「${String(key)}」约 ${(size / 1024 / 1024).toFixed(2)}MB，超过浏览器单条 127MB 的上限。`);
        }
        if (size > CONFIG.warnRecordBytes) {
            console.warn(`[RP Sync] Large record ${String(key)}: ${(size / 1024 / 1024).toFixed(2)}MB`);
        }
    }

    // ---- 快照流按「单元」生成 ----
    // 单元：本机设置一段（ls）、每个库的开头（db）、每条记录（rec）、每个表的结尾（se）、每个库的结尾（de）、整个快照的结尾（end）。
    // 单元在流里的先后顺序固定：本机设置最前，然后按 CONFIG.knownDatabases 的顺序每个库，库里按表、表里按键的顺序。
    // 快速上传只重新生成改过的单元附近，所以要能按位置比较单元，也要能只生成两个位置之间的单元。
    function unitOrder(ref) {
        if (ref.k === 'ls') return [-1, 0, 0];
        if (ref.k === 'end') return [Infinity, 0, 0];
        const dbIndex = CONFIG.knownDatabases.findIndex((dbDef) => dbDef.name === ref.d);
        if (ref.k === 'db') return [dbIndex, -1, 0];
        if (ref.k === 'de') return [dbIndex, Infinity, 0];
        const storeIndex = CONFIG.knownDatabases[dbIndex]?.stores.indexOf(ref.s) ?? -1;
        // 表里：ss（表的开头，只用来比较）< 记录 < se（表的结尾）
        if (ref.k === 'ss') return [dbIndex, storeIndex, -1];
        if (ref.k === 'se') return [dbIndex, storeIndex, 1];
        return [dbIndex, storeIndex, 0, ref.key];
    }

    function compareUnits(a, b) {
        const x = unitOrder(a);
        const y = unitOrder(b);
        for (let index = 0; index < 3; index += 1) {
            if (x[index] !== y[index]) return x[index] < y[index] ? -1 : 1;
        }
        return x.length === 4 && y.length === 4 ? indexedDB.cmp(x[3], y[3]) : 0;
    }

    function recordLines(dbName, storeName, record) {
        if (!Array.isArray(record.value)) {
            return [serializeStreamRecord({ type: 'record', database: dbName, store: storeName, key: record.key }, record.key, record.value)];
        }
        const lines = [serializeSnapshotLine({ type: 'recordArrayStart', database: dbName, store: storeName, key: record.key, length: record.value.length })];
        for (let index = 0; index < record.value.length; index += 1) {
            const value = Object.prototype.hasOwnProperty.call(record.value, index) ? record.value[index] : null;
            lines.push(serializeStreamRecord({ type: 'recordArrayItem', database: dbName, store: storeName, index }, `${String(record.key)}[${index}]`, value));
        }
        lines.push(serializeSnapshotLine({ type: 'recordArrayEnd', database: dbName, store: storeName }));
        return lines;
    }

    // 生成 start（含，可以从这个单元的第 line 行起）到 stop（不含；stop.line > 0 时含 stop 单元的前几行）之间的单元；都不传就是整个快照。
    // 结尾那行要写记录总数，由 recordCount() 给。只取了一部分行的单元，firstLine 记它从整个单元的第几行起。
    async function* iterateSnapshotUnits(bounds = {}) {
        const { start, stop } = bounds;
        const behind = (ref) => Boolean(start) && compareUnits(ref, start.ref) < 0;
        const beyond = (ref) => Boolean(stop) && (compareUnits(ref, stop.ref) > 0 || (stop.line === 0 && compareUnits(ref, stop.ref) === 0));
        const inRange = (ref) => !behind(ref) && !beyond(ref);
        const unit = (ref, lines, records = 0) => {
            const firstLine = start && compareUnits(ref, start.ref) === 0 ? start.line : 0;
            const lastLine = stop && compareUnits(ref, stop.ref) === 0 ? stop.line : lines.length;
            // 记录数算在它第一行所在的那一块上：从中间开始的单元这里不算
            return { ref, firstLine, lines: lines.slice(firstLine, lastLine), records: firstLine > 0 ? 0 : records };
        };

        const localRef = { k: 'ls' };
        if (inRange(localRef)) {
            const entries = bounds.localEntries || readLocalStorageSnapshot();
            yield unit(localRef, [
                serializeSnapshotLine({ type: 'snapshot', format: SNAPSHOT_FORMAT, schemaVersion: SNAPSHOT_SCHEMA_VERSION, workshopVersion: 1 }),
                ...entries.map((entry) => serializeSnapshotLine({ type: 'localStorage', key: entry.key, value: entry.value })),
                serializeSnapshotLine({ type: 'localStorageEnd' })
            ], entries.length);
        }

        for (const dbName of await listIndexedDbNames()) {
            const knownDb = CONFIG.knownDatabases.find((dbDef) => dbDef.name === dbName);
            if (!knownDb || behind({ k: 'de', d: dbName }) || beyond({ k: 'db', d: dbName })) continue;

            let db = null;
            try {
                db = await openDbByName(dbName);
                const storeNames = knownDb.stores.filter((name) => db.objectStoreNames.contains(name));
                if (storeNames.length === 0) continue;
                const stores = readStoreDefinitions(db, storeNames);
                const dbRef = { k: 'db', d: dbName };
                if (inRange(dbRef)) yield unit(dbRef, [serializeSnapshotLine({ type: 'database', name: dbName, version: db.version, stores })]);

                for (const storeDef of stores) {
                    const storeName = storeDef.name;
                    // 记录不逐条判断位置，整表看：表尾不晚于起点，记录都在起点之前；表头不早于终点，记录都在终点之后
                    if (!(start && compareUnits({ k: 'se', d: dbName, s: storeName }, start.ref) <= 0) && !beyond({ k: 'ss', d: dbName, s: storeName })) {
                        const sameStore = (ref) => ref?.k === 'rec' && ref.d === dbName && ref.s === storeName;
                        const lower = sameStore(start?.ref) ? start.ref.key : undefined;
                        const upper = sameStore(stop?.ref) ? stop.ref.key : undefined;
                        // 起点那条记录整条都在上一块里时不用再读它
                        for await (const record of iterateObjectStoreRecords(db, storeName, lower, upper, !(stop?.line > 0), start?.line === Infinity)) {
                            yield unit({ k: 'rec', d: dbName, s: storeName, key: record.key }, recordLines(dbName, storeName, record), 1);
                        }
                    }
                    const storeEndRef = { k: 'se', d: dbName, s: storeName };
                    if (inRange(storeEndRef)) yield unit(storeEndRef, [serializeSnapshotLine({ type: 'storeEnd', database: dbName, store: storeName })]);
                }
                const dbEndRef = { k: 'de', d: dbName };
                if (inRange(dbEndRef)) yield unit(dbEndRef, [serializeSnapshotLine({ type: 'databaseEnd', name: dbName })]);
            } catch (error) {
                throw new Error(`读取本地数据库 ${dbName} 失败。`, { cause: error });
            } finally {
                if (db) db.close();
            }
        }

        const endRef = { k: 'end' };
        if (inRange(endRef)) yield unit(endRef, [serializeSnapshotLine({ type: 'snapshotEnd', recordCount: bounds.recordCount() })]);
    }

    // 整个快照一行一行地给（测试用）
    async function* iterateSnapshotLines(stats) {
        for await (const unit of iterateSnapshotUnits({ recordCount: () => stats.recordCount })) {
            stats.recordCount += unit.records;
            yield* unit.lines;
        }
    }

    function fnv1a32(bytes) {
        let hash = FNV1A_OFFSET_BASIS;
        for (const byte of bytes) {
            hash = Math.imul(hash ^ byte, FNV1A_PRIME) >>> 0;
        }
        return hash >>> 0;
    }

    class CdcChunkingError extends Error {
        constructor(message, options) {
            super(message, options);
            this.name = 'CdcChunkingError';
        }
    }

    class SnapshotChunkWriter {
        constructor(profile, targetBytes, hardMaxBytes) {
            this.profile = profile;
            this.targetBytes = targetBytes;
            this.hardMaxBytes = hardMaxBytes;
            this.encoder = new TextEncoder();
            this.bufferParts = [];
            this.bufferLength = 0;
            this.totalBytes = 0;
        }

        appendBuffer(bytes) {
            if (bytes.byteLength === 0) return;
            this.bufferParts.push(bytes);
            this.bufferLength += bytes.byteLength;
        }

        flushBuffer(completed) {
            if (this.bufferLength === 0) return;
            if (this.bufferLength > this.hardMaxBytes) {
                throw new CdcChunkingError('数据分块失败。');
            }
            const bytes = new Uint8Array(this.bufferLength);
            let offset = 0;
            for (const part of this.bufferParts) {
                bytes.set(part, offset);
                offset += part.byteLength;
            }
            this.bufferParts = [];
            this.bufferLength = 0;
            completed.push(bytes);
        }

        appendFixed(bytes, completed) {
            let offset = 0;
            while (offset < bytes.byteLength) {
                const available = this.hardMaxBytes - this.bufferLength;
                const length = Math.min(available, bytes.byteLength - offset);
                this.appendBuffer(bytes.subarray(offset, offset + length));
                offset += length;
                if (this.bufferLength === this.hardMaxBytes) this.flushBuffer(completed);
            }
        }

        appendCdc(bytes, completed) {
            if (bytes.byteLength >= this.hardMaxBytes) {
                this.flushBuffer(completed);
                for (let offset = 0; offset < bytes.byteLength; offset += this.hardMaxBytes) {
                    const end = Math.min(offset + this.hardMaxBytes, bytes.byteLength);
                    completed.push(bytes.slice(offset, end));
                }
                return;
            }

            if (this.bufferLength > 0 && this.bufferLength + bytes.byteLength > this.hardMaxBytes) {
                this.flushBuffer(completed);
            }
            this.appendBuffer(bytes);
            const threshold = bytes.byteLength >= this.targetBytes
                ? UINT32_RANGE
                : Math.floor((bytes.byteLength / this.targetBytes) * UINT32_RANGE);
            if (this.bufferLength >= this.hardMaxBytes || fnv1a32(bytes) < threshold) {
                this.flushBuffer(completed);
            }
        }

        appendLine(text) {
            const bytes = text instanceof Uint8Array ? text : this.encoder.encode(text);
            this.totalBytes += bytes.byteLength;
            const completed = [];
            if (this.profile === 'fixed') {
                this.appendFixed(bytes, completed);
            } else {
                this.appendCdc(bytes, completed);
            }
            return completed;
        }

        finish() {
            const completed = [];
            this.flushBuffer(completed);
            return completed;
        }
    }

    // 把单元切成分片。每一块记下它从哪个单元开始（from）、到哪个单元结束（to）、有多少条记录从它开始（records）：
    // 快速上传沿用没改的块时，靠这些找改过的键在哪一块、把没改的块的记录数加进总数。bounds 见 iterateSnapshotUnits。
    async function* iterateSnapshotChunks(stats, profile = 'cdc', bounds = {}) {
        const hardMaxBytes = profile === 'fixed' ? LEGACY_FIXED_CHUNK_BYTES : CDC_HARD_MAX_BYTES;
        const writer = new SnapshotChunkWriter(profile, CONFIG.chunkSize, hardMaxBytes);
        let index = 0;
        let chunkStart = 0;
        let from = null; // 当前缓冲区第一条线所属的单元和它在单元里的行号
        let lastRef = null;
        const starts = []; // 还没归到哪一块的记录起点：[字节位置, 记录数]
        const emit = (bytes, ref, lineStart, lineIndex) => {
            if (bytes.byteLength <= 0 || bytes.byteLength > hardMaxBytes) throw new CdcChunkingError('数据分块失败。');
            const chunkEnd = chunkStart + bytes.byteLength;
            let records = 0;
            while (starts.length && starts[0][0] < chunkEnd) records += starts.shift()[1];
            const chunk = {
                index, bytes, length: bytes.byteLength, records,
                from: from ? from.ref : ref, fromLine: from ? from.line : lineIndex,
                to: chunkEnd <= lineStart ? lastRef : ref,
                splitLine: chunkEnd > lineStart && chunkEnd < writer.totalBytes // 一条超大的线被切开了，后面的块接着这条线
            };
            chunkStart = chunkEnd;
            from = chunkEnd < writer.totalBytes ? { ref, line: lineIndex } : null; // 这条线还有字节没进块，下一块从它开始
            index += 1;
            if (index > 10_000) throw new CdcChunkingError('数据块数量超过 10000 个的上限。');
            return chunk;
        };

        for await (const unit of iterateSnapshotUnits({ ...bounds, recordCount: bounds.recordCount || (() => stats.recordCount) })) {
            if (unit.records) starts.push([writer.totalBytes, unit.records]);
            stats.recordCount += unit.records;
            for (const [offset, line] of unit.lines.entries()) {
                const lineIndex = unit.firstLine + offset;
                const lineStart = writer.totalBytes;
                if (from === null) from = { ref: unit.ref, line: lineIndex };
                let completed;
                try {
                    completed = writer.appendLine(line);
                } catch (error) {
                    if (profile === 'cdc' && !(error instanceof CdcChunkingError)) throw new CdcChunkingError('数据分块失败。', { cause: error });
                    throw error;
                }
                for (const bytes of completed) {
                    const chunk = emit(bytes, unit.ref, lineStart, lineIndex);
                    yield { ...chunk, checksum: await sha256Bytes(bytes) };
                    await wait(0);
                }
                lastRef = unit.ref;
            }
        }

        for (const bytes of writer.finish()) {
            const chunk = emit(bytes, lastRef, writer.totalBytes, 0);
            yield { ...chunk, checksum: await sha256Bytes(bytes) };
        }
        stats.totalBytes = writer.totalBytes;
        if (index === 0 && bounds.start === undefined && bounds.stop === undefined) throw new CdcChunkingError('没有可上传的数据。');
    }

    function buildStreamSnapshotChecksumSource(snapshot) {
        return JSON.stringify([
            SNAPSHOT_FORMAT,
            Number(snapshot.schemaVersion ?? SNAPSHOT_SCHEMA_VERSION),
            Number(snapshot.recordCount || 0),
            Number(snapshot.totalBytes || 0),
            snapshot.chunkManifest.map((chunk) => [String(chunk.checksum).toLowerCase(), Number(chunk.length)])
        ]);
    }

    function describeChunk(chunk) {
        return { checksum: chunk.checksum, length: chunk.length, records: chunk.records, from: chunk.from, fromLine: chunk.fromLine, to: chunk.to, splitLine: chunk.splitLine };
    }

    async function scanAllChunks(profile, localEntries) {
        const stats = { recordCount: 0, totalBytes: 0 };
        const chunks = [];
        for await (const chunk of iterateSnapshotChunks(stats, profile, { localEntries })) {
            chunks.push(describeChunk(chunk));
            updateProgress(16, `正在扫描本地数据，已处理 ${chunks.length} 个数据块…`);
        }
        if (chunks.reduce((sum, chunk) => sum + chunk.length, 0) !== stats.totalBytes || chunks.length > 10_000) {
            throw new CdcChunkingError('数据分块失败。');
        }
        return chunks;
    }

    // ---- 上次上传的分片布局：每块的校验码、长度、从它开始的记录数、起止单元（和行号）。数据几 GB 时有一两 MB，放 localStorage 会挤占官方页面的额度，所以存 IndexedDB ----
    const layoutSignature = () => JSON.stringify(CONFIG.knownDatabases.map((dbDef) => [dbDef.name, dbDef.stores]));

    // state 表放上次上传的分片布局；parts 表暂存这次要上传的分片（压缩好的），上传只从这里读，页面接着写也不影响这次上传；
    // uploaded 表记哪些分片已经传成功、什么时候传的（还没提交前断了，续传时跳过它们）。
    function syncStateStore(storeName, mode, operation) {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(LAYOUT_DB, 2);
            request.onupgradeneeded = () => {
                for (const name of ['state', 'parts', 'uploaded']) {
                    if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
                }
            };
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('请关闭其他标签页后重试。'));
            request.onsuccess = () => {
                const db = request.result;
                withStore(db, storeName, mode, operation)
                    .finally(() => db.close())
                    .then(result => resolve(result?.result), reject);
            };
        });
    }
    const layoutStore = (mode, operation) => syncStateStore('state', mode, operation);

    async function loadSyncLayout() {
        try {
            const layout = await layoutStore('readonly', (store) => store.get('layout'));
            if (layout?.v !== 1 || layout.format !== SNAPSHOT_FORMAT || layout.schema !== SNAPSHOT_SCHEMA_VERSION
                || layout.chunkSize !== CONFIG.chunkSize || layout.dbs !== layoutSignature()
                || !Array.isArray(layout.chunks) || !layout.chunks.length
                || layout.chunks.some((chunk) => typeof chunk.c !== 'string' || !Number.isInteger(chunk.l) || !Number.isInteger(chunk.r)
                    || !chunk.f?.k || !Number.isInteger(chunk.fl) || !chunk.t?.k)) {
                return null;
            }
            return layout;
        } catch (_) {
            return null;
        }
    }

    function discardSyncLayout() {
        return layoutStore('readwrite', (store) => store.delete('layout')).catch(() => {});
    }

    async function saveSyncLayout(plan) {
        if (plan.profile !== 'cdc') return discardSyncLayout();
        try {
            await layoutStore('readwrite', (store) => store.put({
                v: 1, format: SNAPSHOT_FORMAT, schema: SNAPSHOT_SCHEMA_VERSION, chunkSize: CONFIG.chunkSize, dbs: layoutSignature(),
                chunks: plan.chunks.map((chunk) => ({ c: chunk.checksum, l: chunk.length, r: chunk.records, f: chunk.from, fl: chunk.fromLine, t: chunk.to, ...(chunk.splitLine ? { sl: 1 } : {}) }))
            }, 'layout'));
        } catch (_) {
            await discardSyncLayout();
        }
    }

    // 要重做的块连成区域，相邻的合并。区域的边界是两头那两块没改的块的起点（单元 + 行号）：没改的记录跨块时只重做落在区域里的那几行，
    // 不牵连邻居；改过的记录跨了几块就整条重做；一条超大的线被切成几块的，整条重做。
    function mergeRegions(chunks, list, isDirty = () => false) {
        const sameUnit = (a, b) => Boolean(a && b) && a.k === b.k && compareUnits(a, b) === 0;
        const extended = list.map(({ start, end }) => {
            while (start > 0 && (chunks[start - 1].splitLine || (sameUnit(chunks[start - 1].to, chunks[start].from) && isDirty(chunks[start].from)))) start -= 1;
            while (end < chunks.length - 1 && (chunks[end].splitLine || (sameUnit(chunks[end].to, chunks[end + 1].from) && isDirty(chunks[end].to)))) end += 1;
            return { start, end };
        }).sort((a, b) => a.start - b.start);
        const merged = [];
        for (const region of extended) {
            const last = merged[merged.length - 1];
            if (last && region.start <= last.end + 1) last.end = Math.max(last.end, region.end);
            else merged.push({ start: region.start, end: region.end });
        }
        // 起点：上一块结束的地方之后——上一块的最后一个单元，跳过它已经写进上一块的那些行（整条都在上一块里就整条跳过），
        // 这样两块之间新加的键也在区域里。终点：下一块开始的地方——下一块的第一个单元，只到它进下一块之前的那些行。
        const after = (index) => {
            const previous = chunks[index - 1];
            return { ref: previous.to, line: sameUnit(previous.to, chunks[index].from) ? chunks[index].fromLine : Infinity };
        };
        return merged.map((region) => ({
            ...region,
            bounds: {
                start: region.start > 0 ? after(region.start) : undefined,
                stop: region.end < chunks.length - 1 ? { ref: chunks[region.end + 1].from, line: chunks[region.end + 1].fromLine } : undefined
            }
        }));
    }

    // 快速上传：按上次的布局找出改过的键在哪些块，只重新生成这些区域；其他块沿用上次的校验码。
    // 本机设置所在的第一块和写着记录总数的最后一块每次都重做。
    async function rebuildDirtyRegions(layout, tokens, localEntries) {
        const old = layout.chunks.map((chunk) => ({ checksum: chunk.c, length: chunk.l, records: chunk.r, from: chunk.f, fromLine: chunk.fl, to: chunk.t, splitLine: chunk.sl === 1 }));
        const marked = new Set([0, old.length - 1]);
        // 每个记号是快照里的一段：整个表、一个键，或一段键（按范围删过）
        const ranges = [];
        for (const token of tokens) {
            let parsed;
            try { parsed = JSON.parse(token); } catch (_) { continue; }
            const [dbName, storeName, key, upper = key] = Array.isArray(parsed) ? parsed : [];
            if (typeof dbName !== 'string' || typeof storeName !== 'string') continue;
            const whole = key === null || key === undefined;
            const start = whole ? { k: 'ss', d: dbName, s: storeName } : { k: 'rec', d: dbName, s: storeName, key };
            const end = whole ? { k: 'se', d: dbName, s: storeName } : { k: 'rec', d: dbName, s: storeName, key: upper };
            ranges.push([start, end]);
            // 从装着这一段开头的块（新键落在两块之间时是后一块）标到这一段结束
            let index = old.findIndex((chunk) => compareUnits(chunk.to, start) >= 0);
            if (index === -1) index = old.length - 1;
            do marked.add(index); while (++index < old.length && compareUnits(old[index].from, end) <= 0);
        }
        const isDirty = (ref) => ref.k === 'ls'
            || (ref.k === 'rec' && ranges.some(([start, end]) => compareUnits(ref, start) >= 0 && compareUnits(ref, end) <= 0));
        const regions = mergeRegions(old, [...marked].map((index) => ({ start: index, end: index })), isDirty);
        const inRegion = (index) => regions.some((region) => index >= region.start && index <= region.end);
        const cleanRecords = old.reduce((sum, chunk, index) => sum + (inRegion(index) ? 0 : chunk.records), 0);
        const chunks = [];
        const rebuilt = [];
        let generated = 0;
        let cursor = 0;
        for (const region of regions) {
            while (cursor < region.start) chunks.push(old[cursor++]);
            const stats = { recordCount: 0, totalBytes: 0 };
            const start = chunks.length;
            const bounds = { ...region.bounds, localEntries, recordCount: () => cleanRecords + generated + stats.recordCount };
            for await (const chunk of iterateSnapshotChunks(stats, 'cdc', bounds)) {
                chunks.push(describeChunk(chunk));
                updateProgress(16, `正在处理改动，已处理 ${chunks.length - start} 个数据块…`);
            }
            generated += stats.recordCount;
            if (chunks.length > start) rebuilt.push({ start, end: chunks.length - 1 });
            cursor = region.end + 1;
        }
        while (cursor < old.length) chunks.push(old[cursor++]);
        if (chunks.length > 10_000) throw new CdcChunkingError('数据块数量超过 10000 个的上限。');
        return { chunks, rebuilt };
    }

    // 整理出这次要上传的东西：清单、每块的描述、要生成的区域。mode 是 fast（只重做改过的）或 full（全部重新扫描）。
    // 没有上次的布局、改动太多或快速路径出错时自动改成 full。
    async function buildSnapshotPlan(mode = 'full') {
        const dirtyState = takeDirty();
        const tokens = [...dirtyState.marks.keys()];
        // 小说页和角色生成页没有记脏的钩子（覆盖层脚本只注入主页），它们各自写的键每次都按改过处理，不然云端会悄悄变旧。
        // 小说从官方 2.0.7 起每本书另存一条（键是 [书库键, 书的 id]），这一段也算上。
        tokens.push(JSON.stringify(['RPHubDB', 'store', 'rp_hub_novel_library']), JSON.stringify(['AICharGen', 'characters', 'ai_chargen_characters']),
            JSON.stringify(['RPHubDB', 'store', ['rp_hub_novel_library'], ['rp_hub_novel_library', []]]));
        // 本机设置只读这一次，两遍生成共用：页面（比如生图模块）在上传中途写个设置项，不会让两遍对不上
        const localEntries = readLocalStorageSnapshot();
        const layout = mode === 'fast' ? await loadSyncLayout() : null;
        let profile = 'cdc';
        let chunks = null;
        let rebuilt = null;
        let reason = '';
        if (mode === 'fast') {
            if (!layout) reason = '没有上次上传的记录，改为完整上传…';
            else if (dirtyState.full) reason = '改动较多，改为完整上传…';
            else {
                try {
                    ({ chunks, rebuilt } = await rebuildDirtyRegions(layout, tokens, localEntries));
                } catch (error) {
                    if (!(error instanceof CdcChunkingError)) throw error;
                    console.warn('[RP Sync] 快速上传切块失败，改为完整扫描。', error);
                    reason = '快速上传失败，改为完整上传…';
                }
            }
            if (reason) updateProgress(16, reason);
        }
        if (!chunks) {
            try {
                chunks = await scanAllChunks('cdc', localEntries);
            } catch (error) {
                if (!(error instanceof CdcChunkingError)) throw error;
                console.warn('[RP Sync] CDC 切块失败，回退旧定长切块。', error);
                profile = 'fixed';
                chunks = await scanAllChunks('fixed', localEntries);
            }
            rebuilt = [{ start: 0, end: chunks.length - 1 }];
        }
        const snapshot = {
            snapshotFormat: SNAPSHOT_FORMAT,
            schemaVersion: SNAPSHOT_SCHEMA_VERSION,
            chunkerProfile: profile === 'cdc' ? CHUNKER_PROFILE : undefined,
            recordCount: chunks.reduce((sum, chunk) => sum + chunk.records, 0),
            totalBytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
            chunkManifest: chunks.map((chunk, index) => ({ index, checksum: chunk.checksum, length: chunk.length }))
        };
        snapshot.checksum = await sha256(buildStreamSnapshotChecksumSource(snapshot));
        // consumed：这次开始时记下的改过的键和它们的批次记号，上传成功后只清掉记号没变的
        return { snapshot, chunks, rebuilt, profile, localEntries, fast: Boolean(layout) && !reason, consumed: dirtyState };
    }

    async function scanStreamSnapshot(profile = 'cdc') {
        const chunks = await scanAllChunks(profile);
        const snapshot = {
            snapshotFormat: SNAPSHOT_FORMAT,
            schemaVersion: SNAPSHOT_SCHEMA_VERSION,
            chunkerProfile: profile === 'cdc' ? CHUNKER_PROFILE : undefined,
            recordCount: chunks.reduce((sum, chunk) => sum + chunk.records, 0),
            totalBytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
            chunkManifest: chunks.map((chunk, index) => ({ index, checksum: chunk.checksum, length: chunk.length }))
        };
        snapshot.checksum = await sha256(buildStreamSnapshotChecksumSource(snapshot));
        return snapshot;
    }

    // 两遍扫描对不上：本地数据还在变（上传遇到这句会自动重新扫描一次）
    const LOCAL_DATA_CHANGED = '本地数据仍在变化，请稍后重试。';
    function assertChunkMatchesManifest(chunk, expected) {
        if (!expected
            || chunk.index !== expected.index
            || chunk.length !== expected.length
            || chunk.checksum !== expected.checksum) {
            throw new Error(LOCAL_DATA_CHANGED);
        }
    }

    // 第二遍：只重新生成服务器缺的块所在的区域（快速上传就是改过的区域，加上服务器碰巧没有的沿用块），生成出来的必须和第一遍一样；
    // 压缩好存进本机暂存。之后上传只从暂存读，页面接着写也不影响这次上传。
    async function stageMissingChunks(plan, missingIndices) {
        const missing = new Set(missingIndices);
        const { snapshot } = plan;
        const gzip = snapshot.schemaVersion === GZIP_SCHEMA_VERSION;
        const extra = [...missing].filter((index) => !plan.rebuilt.some((region) => index >= region.start && index <= region.end))
            .map((index) => ({ start: index, end: index }));
        const regions = mergeRegions(plan.chunks, [...plan.rebuilt, ...extra]);
        let staged = 0;
        for (const region of regions) {
            if (![...missing].some((index) => index >= region.start && index <= region.end)) continue;
            const stats = { recordCount: 0, totalBytes: 0 };
            let index = region.start;
            for await (const chunk of iterateSnapshotChunks(stats, plan.profile, { ...region.bounds, localEntries: plan.localEntries, recordCount: () => snapshot.recordCount })) {
                assertChunkMatchesManifest({ index, length: chunk.length, checksum: chunk.checksum }, snapshot.chunkManifest[index]);
                if (missing.has(index)) {
                    const part = await preparePart({ ...chunk, index }, gzip);
                    await syncStateStore('parts', 'readwrite', (store) => store.put(part, index));
                    staged += 1;
                    updateProgress(36, `正在准备上传 ${staged}/${missing.size}…`);
                }
                index += 1;
            }
            if (index !== region.end + 1) throw new Error(LOCAL_DATA_CHANGED);
        }
    }

    // 从本机暂存把分片传上去，同时传 uploadPartConcurrency 个；一个失败就都停下。
    // 服务器只认已经提交的数据，没提交前断掉的那次传上去的分片它不知道；这些分片在服务器上至少留 24 小时（清理只删 24 小时前上传、没人用的），
    // 所以 12 小时内传成功过的直接跳过。
    const UPLOADED_TRUST_MS = 12 * 60 * 60 * 1000;
    async function sendStagedParts(indices, repair = false) {
        const queue = [...indices];
        let done = 0;
        let failed = null;
        const worker = async () => {
            while (queue.length && !failed) {
                const index = queue.shift();
                try {
                    const part = await syncStateStore('parts', 'readonly', (store) => store.get(index));
                    if (!part) throw new Error('待上传的数据丢失，请重新上传。');
                    const id = `${part.checksum}.${part.encoding === 'gzip' ? 'gz' : 'bin'}`;
                    const uploadedAt = await syncStateStore('uploaded', 'readonly', (store) => store.get(id));
                    if (repair || !(uploadedAt > Date.now() - UPLOADED_TRUST_MS)) {
                        await postUploadPart(part);
                        await syncStateStore('uploaded', 'readwrite', (store) => store.put(Date.now(), id));
                    }
                } catch (error) {
                    failed ||= error;
                    throw error;
                }
                done += 1;
                updateProgress(36 + Math.round((done / indices.length) * 52), `正在上传 ${done}/${indices.length}，可关闭此窗口`);
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONFIG.uploadPartConcurrency, queue.length) }, worker));
    }

    async function downloadLegacyRemoteSnapshot(remote, allowVersionRetry = true) {
        if (!remote || !Number.isInteger(Number(remote.chunkCount)) || Number(remote.chunkCount) <= 0) {
            return null;
        }

        let payload;
        try {
            payload = await downloadLegacySnapshotJsonParts(remote);
        } catch (error) {
            if (allowVersionRetry && error.status === 409) {
                await wait(300);
                const retryResponse = await postSync({ action: 'pull-manifest' });
                const retryRemote = retryResponse.remote;
                if (retryRemote?.snapshotFormat && retryRemote.snapshotFormat !== LEGACY_SNAPSHOT_FORMAT) {
                    throw Object.assign(new Error('云端数据已更新，请重新下载。'), { status: 409 });
                }
                return downloadLegacyRemoteSnapshot(retryRemote, false);
            }
            throw error;
        }

        const json = payload;
        if (remote.checksum && await sha256(json) !== remote.checksum) {
            throw new Error(CLOUD_DATA_MISMATCH);
        }

        return {
            ...remote,
            json
        };
    }

    async function downloadLegacySnapshotJsonParts(remote) {
        const chunkCount = Number(remote.chunkCount || 0);
        if (!Number.isInteger(chunkCount) || chunkCount <= 0) {
            throw new Error(CLOUD_DATA_INVALID);
        }

        const ranges = [];
        for (let start = 0; start < chunkCount; start += CONFIG.jsonDownloadPartChunks) {
            const count = Math.min(CONFIG.jsonDownloadPartChunks, chunkCount - start);
            ranges.push({ start, count });
        }

        const byteParts = new Array(ranges.length);
        let completed = 0;
        let cursor = 0;
        const workerCount = Math.min(CONFIG.downloadPartConcurrency, ranges.length);

        async function downloadNextRange() {
            while (cursor < ranges.length) {
                const rangeIndex = cursor;
                cursor += 1;
                const range = ranges[rangeIndex];
                const response = await postSyncBinary({
                    action: 'pull-json-part',
                    version: Number(remote.version),
                    start: range.start,
                    count: range.count
                }, { timeoutMs: transferTimeout(range.bytes) });
                if (!response.bytes || !(response.bytes instanceof Uint8Array)) {
                    throw new Error(CLOUD_DATA_INVALID);
                }
                const bytes = response.bytes;
                const expectedBytes = Number(response.byteLength || 0);
                if (expectedBytes > 0 && bytes.byteLength !== expectedBytes) {
                    throw new Error(CLOUD_DATA_MISMATCH);
                }
                byteParts[rangeIndex] = bytes;
                completed += 1;
                updateProgress(
                    15 + Math.round((completed / ranges.length) * 35),
                    `正在下载… ${Math.round((completed / ranges.length) * 100)}%`
                );
                await wait(0);
            }
        }

        await Promise.all(Array.from({ length: workerCount }, () => downloadNextRange()));
        updateProgress(52, '正在校验数据…');
        const totalBytes = byteParts.reduce((sum, part) => sum + part.byteLength, 0);
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const part of byteParts) {
            merged.set(part, offset);
            offset += part.byteLength;
        }
        return new TextDecoder().decode(merged);
    }

    function normalizeRemoteChunkManifest(remote) {
        const chunkCount = Number(remote?.chunkCount || 0);
        const manifest = Array.isArray(remote?.chunkManifest) ? remote.chunkManifest : [];
        if (!Number.isInteger(chunkCount) || chunkCount <= 0 || manifest.length !== chunkCount) {
            throw new Error(CLOUD_DATA_INVALID);
        }

        let totalBytes = 0;
        const normalized = manifest.map((chunk, index) => {
            const checksum = String(chunk?.checksum || '').toLowerCase();
            const length = Number(chunk?.length || chunk?.byteLength || 0);
            if (Number(chunk?.index) !== index || !/^[a-f0-9]{64}$/.test(checksum)) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (!Number.isInteger(length) || length <= 0 || length > CDC_HARD_MAX_BYTES) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            totalBytes += length;
            return { index, checksum, length };
        });

        if (totalBytes !== Number(remote.totalBytes)) {
            throw new Error(CLOUD_DATA_MISMATCH);
        }
        return normalized;
    }

    async function validateStreamSnapshotManifest(remote) {
        if (remote?.snapshotFormat !== SNAPSHOT_FORMAT || !isStreamSchema(remote?.schemaVersion)) {
            throw new Error('云端数据格式不受支持。');
        }
        if (Number(remote.schemaVersion) === GZIP_SCHEMA_VERSION && typeof DecompressionStream !== 'function') {
            throw new Error('浏览器版本过旧，请更新浏览器后重试。');
        }
        const recordCount = Number(remote.recordCount || 0);
        if (!Number.isInteger(recordCount) || recordCount < 0) {
            throw new Error(CLOUD_DATA_INVALID);
        }
        const chunkManifest = normalizeRemoteChunkManifest(remote);
        const snapshot = {
            schemaVersion: Number(remote.schemaVersion),
            recordCount,
            totalBytes: Number(remote.totalBytes || 0),
            chunkManifest
        };
        const expectedChecksum = await sha256(buildStreamSnapshotChecksumSource(snapshot));
        if (expectedChecksum !== String(remote.checksum || '').toLowerCase()) {
            throw new Error(CLOUD_DATA_MISMATCH);
        }
        return chunkManifest;
    }

    function openDownloadStagingDb(name = DOWNLOAD_STAGING_DB) {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(name, 1);
            request.onerror = () => reject(request.error || new Error('打开本地临时存储失败。'));
            request.onupgradeneeded = () => {
                const stagingDb = request.result;
                if (!stagingDb.objectStoreNames.contains(DOWNLOAD_STAGING_STORE)) {
                    stagingDb.createObjectStore(DOWNLOAD_STAGING_STORE);
                }
            };
            request.onsuccess = () => resolve(request.result);
        }).catch(async (error) => {
            // 魔改版用同一个名字建过更高版本的临时库，里面只有它的临时数据：删掉重建。
            if (error?.name !== 'VersionError') throw error;
            await new Promise((resolve, reject) => {
                const request = indexedDB.deleteDatabase(name);
                request.onsuccess = resolve;
                request.onerror = () => reject(request.error);
            });
            return openDownloadStagingDb(name);
        });
    }

    function clearDownloadStagingStore(stagingDb) {
        return withStore(stagingDb, DOWNLOAD_STAGING_STORE, 'readwrite', store => { store.clear(); });
    }

    function writeDownloadStagingChunks(stagingDb, chunks) {
        return withStore(stagingDb, DOWNLOAD_STAGING_STORE, 'readwrite', store => {
            for (const chunk of chunks) store.put(chunk.bytes,
                stagingDb.name === DOWNLOAD_CACHE_DB ? chunkCacheKey(chunk) : chunk.index);
        });
    }

    function readDownloadStagingChunk(stagingDb, index) {
        return new Promise((resolve, reject) => {
            const tx = stagingDb.transaction([DOWNLOAD_STAGING_STORE], 'readonly');
            const request = tx.objectStore(DOWNLOAD_STAGING_STORE).get(index);
            request.onsuccess = () => {
                const value = request.result;
                if (value instanceof Uint8Array) {
                    resolve(value);
                } else if (value instanceof ArrayBuffer) {
                    resolve(new Uint8Array(value));
                } else {
                    reject(Object.assign(new Error('临时数据丢失，请重试。'), { chunkUnavailable: true }));
                }
            };
            request.onerror = () => reject(request.error || new Error('读取临时数据失败。'));
        });
    }

    async function downloadSnapshotRange(remote, chunkManifest, start, count, options = {}) {
        const selected = chunkManifest.slice(start, start + count);
        const response = await postSyncBinary(remote.snapshotFormat === FORK_SNAPSHOT_FORMAT
            ? { action: 'fork-packs', checksums: selected.map((chunk) => chunk.checksum) }
            : { action: 'pull-json-part', version: Number(remote.version), start, count,
                ...(remote.etag && remote.offsets ? { range: {
                    etag: remote.etag, offset: remote.offsets[start], length: remote.offsets[start + count] - remote.offsets[start] - 1
                } } : {}) },
        { ...options, timeoutMs: transferTimeout(selected.reduce((sum, chunk) => sum + chunk.length, 0)) });
        const gzip = Number(remote.schemaVersion) === GZIP_SCHEMA_VERSION;
        const storedLengths = gzip ? String(response.partLengths || '').split(',').map(Number) : selected.map((chunk) => chunk.length);
        const expectedLength = storedLengths.reduce((sum, length) => sum + length, 0);
        if (!(response.bytes instanceof Uint8Array)
            || storedLengths.length !== selected.length
            || storedLengths.some((length) => !Number.isInteger(length) || length <= 0)
            || response.bytes.byteLength !== expectedLength
            || (Number(response.byteLength || 0) > 0 && Number(response.byteLength) !== expectedLength)) {
            throw new Error(CLOUD_DATA_MISMATCH);
        }

        const chunks = [];
        let offset = 0;
        for (const [index, chunk] of selected.entries()) {
            const stored = response.bytes.slice(offset, offset + storedLengths[index]);
            offset += storedLengths[index];
            const bytes = gzip ? await gunzipBytes(stored).catch(() => null) : stored;
            if (!bytes || bytes.byteLength !== chunk.length || await sha256Bytes(bytes) !== chunk.checksum) {
                throw new Error(CLOUD_DATA_MISMATCH);
            }
            chunks.push({ ...chunk, bytes });
        }
        return chunks;
    }

    function chunkCacheKey(chunk) {
        return `${chunk.checksum}:${chunk.length}`;
    }

    function retainedChunkKeys(chunkManifest, verified, budget = Infinity) {
        const keep = new Set();
        for (const chunk of chunkManifest) {
            const key = chunkCacheKey(chunk);
            if (keep.has(key) || (verified && !verified.has(key)) || chunk.length > budget) continue;
            keep.add(key);
            budget -= chunk.length;
        }
        return keep;
    }

    function pruneDownloadCache(db, keep) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DOWNLOAD_STAGING_STORE, 'readwrite');
            const store = tx.objectStore(DOWNLOAD_STAGING_STORE);
            const present = new Set();
            const request = store.openKeyCursor();
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (keep.has(cursor.key)) present.add(cursor.key);
                else store.delete(cursor.key);
                cursor.continue();
            };
            tx.oncomplete = () => resolve(present);
            tx.onabort = () => reject(tx.error || new Error('清理缓存失败。'));
        });
    }

    function buildDownloadRanges(chunkManifest, present = new Set(), deduplicate = true) {
        const planned = new Set(present);
        const ranges = [];
        let range = null;
        for (const chunk of chunkManifest) {
            const key = chunkCacheKey(chunk);
            if (deduplicate && planned.has(key)) { range = null; continue; }
            if (deduplicate) planned.add(key);
            if (!range || range.count >= CONFIG.jsonDownloadPartChunks
                || range.bytes + chunk.length > CONFIG.downloadRangeBytes) {
                range = { start: chunk.index, count: 0, bytes: 0 };
                ranges.push(range);
            }
            range.count += 1;
            range.bytes += chunk.length;
        }
        return ranges;
    }

    async function downloadSnapshotToStaging(remote, chunkManifest, stagingDb, options = {}) {
        const cached = stagingDb.name === DOWNLOAD_CACHE_DB;
        if (!cached) await clearDownloadStagingStore(stagingDb);
        // The legacy staging store addresses by index, including duplicate contents.
        const ranges = buildDownloadRanges(chunkManifest, options.present, cached);
        const totalChunks = ranges.reduce((sum, range) => sum + range.count, 0);
        const active = new Set();
        const concurrency = options.concurrency || CONFIG.downloadTaskConcurrency;
        let next = 0;
        let pendingBytes = 0;
        let completedChunks = 0;
        let failure = null;
        while ((!failure && next < ranges.length) || active.size) {
            while (!failure && next < ranges.length && active.size < concurrency) {
                const range = ranges[next];
                const oversized = range.bytes > CONFIG.downloadRangeBytes;
                if (active.size && (oversized || pendingBytes > CONFIG.downloadRangeBytes
                    || pendingBytes + range.bytes > CONFIG.downloadPendingBytes)) break;
                next += 1;
                pendingBytes += range.bytes;
                const task = Promise.resolve().then(async () => {
                    const chunks = await downloadSnapshotRange(remote, chunkManifest, range.start, range.count,
                        { shouldStop: () => Boolean(failure) });
                    await writeDownloadStagingChunks(stagingDb, chunks);
                    for (const chunk of chunks) options.verified?.add(chunkCacheKey(chunk));
                    completedChunks += chunks.length;
                    const percent = Math.round(completedChunks / Math.max(1, totalChunks) * 100);
                    updateProgress(percent, `正在下载… ${percent}%`);
                }).catch((error) => { failure ||= error; }).finally(() => {
                    pendingBytes -= range.bytes;
                    active.delete(task);
                });
                active.add(task);
                if (oversized) break;
            }
            if (active.size) await Promise.race(active);
        }
        if (failure) throw failure;
    }

    async function* iterateStagedSnapshotChunks(stagingDb, chunkManifest, verifyChecksum = true, options = {}) {
        const readChunk = async (chunk) => {
            const key = chunkCacheKey(chunk);
            const readAndCheck = async () => {
                const bytes = await readDownloadStagingChunk(stagingDb,
                    stagingDb.name === DOWNLOAD_CACHE_DB ? key : chunk.index);
                if (bytes.byteLength !== chunk.length
                    || (verifyChecksum && await sha256Bytes(bytes) !== chunk.checksum)) {
                    throw Object.assign(new Error('临时数据校验失败，请重试。'), { chunkUnavailable: true });
                }
                return bytes;
            };
            let bytes;
            try { bytes = await readAndCheck(); }
            catch (error) {
                options.verified?.delete(key);
                if (!verifyChecksum || !error.chunkUnavailable || !options.repair) throw error;
                await options.repair(chunk);
                try { bytes = await readAndCheck(); }
                catch (repairError) { options.verified?.delete(key); throw repairError; }
            }
            if (verifyChecksum) options.verified?.add(key);
            return bytes;
        };
        let pending = null;
        const preload = (chunk) => {
            const task = readChunk(chunk);
            task.catch(() => {}); // The consumer may fail before requesting the prefetched chunk.
            return task;
        };
        try {
            // Keep at most the current and next raw chunks (each capped at 8 MiB).
            if (chunkManifest.length) pending = preload(chunkManifest[0]);
            for (let index = 0; index < chunkManifest.length; index += 1) {
                const bytes = await pending;
                pending = index + 1 < chunkManifest.length ? preload(chunkManifest[index + 1]) : null;
                yield bytes;
            }
        } finally {
            // A repair/write must finish before the caller closes or prunes the cache.
            if (pending) await pending.catch(() => {});
        }
    }

    class SnapshotLineReader {
        constructor(onLine) {
            this.onLine = onLine;
            this.pendingParts = [];
        }

        async push(text) {
            let start = 0;
            while (true) {
                const newlineIndex = text.indexOf('\n', start);
                if (newlineIndex === -1) break;
                const segment = text.slice(start, newlineIndex);
                let line;
                if (this.pendingParts.length > 0) {
                    this.pendingParts.push(segment);
                    line = this.pendingParts.join('');
                    this.pendingParts = [];
                } else {
                    line = segment;
                }
                if (line.endsWith('\r')) line = line.slice(0, -1);
                if (line) {
                    const pending = this.onLine(line);
                    if (pending) await pending;
                }
                start = newlineIndex + 1;
            }
            if (start < text.length) this.pendingParts.push(text.slice(start));
        }

        async finish() {
            if (this.pendingParts.length === 0) return;
            let line = this.pendingParts.join('');
            this.pendingParts = [];
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (line) await this.onLine(line);
        }
    }

    function normalizeLegacyCharacterForStream(character, index, seen, assignMissingUuid) {
        if (!character || typeof character !== 'object' || Array.isArray(character)) {
            throw new TypeError(`第 ${index + 1} 张角色卡格式不正确。`);
        }
        const rawUuid = character.uuid;
        let uuid = rawUuid;
        if (rawUuid === undefined || rawUuid === null || rawUuid === '') {
            if (!assignMissingUuid) return null;
            uuid = crypto.randomUUID();
            character.uuid = uuid;
        } else if (typeof rawUuid !== 'string') {
            throw new TypeError(`第 ${index + 1} 张角色卡的 ID 格式不正确。`);
        }
        if (uuid === 'index') {
            throw new Error('角色卡 ID 不能为 index。');
        }
        if (seen.has(uuid)) {
            throw new Error(`角色卡 ID 重复：${uuid}。`);
        }
        seen.add(uuid);
        return uuid;
    }

    function isLegacyCharacterArrayLine(databaseName, storeName, key) {
        return databaseName === 'RPHubDB'
            && storeName === 'store'
            && key === 'rp_hub_characters';
    }

    class StreamSnapshotRestorer {
        constructor(expectedRecordCount) {
            this.expectedRecordCount = Number(expectedRecordCount || 0);
            this.recordCount = 0;
            this.snapshotStarted = false;
            this.snapshotEnded = false;
            this.localStorageEnded = false;
            this.localStorageKeys = new Set();
            this.seenDatabases = new Set();
            this.currentDatabase = null;
        }

        consume(lineText) {
            let line;
            try {
                line = JSON.parse(lineText);
            } catch (_) {
                throw new Error(CLOUD_DATA_INVALID);
            }

            switch (line?.type) {
                case 'snapshot':
                    this.startSnapshot(line);
                    break;
                case 'localStorage':
                    this.restoreLocalStorageEntry(line);
                    break;
                case 'localStorageEnd':
                    this.finishLocalStorage();
                    break;
                case 'database':
                    return this.startDatabase(line);
                case 'record':
                    return this.restoreRecord(line);
                case 'recordArrayStart':
                    this.startArrayRecord(line);
                    break;
                case 'recordArrayItem':
                    return this.restoreArrayRecordItem(line);
                case 'recordArrayEnd':
                    return this.finishArrayRecord(line);
                case 'storeEnd':
                    return this.finishStore(line);
                case 'databaseEnd':
                    return this.finishDatabase(line);
                case 'snapshotEnd':
                    return this.finishSnapshot(line);
                default:
                    throw new Error(CLOUD_DATA_INVALID);
            }
        }

        startSnapshot(line) {
            if (this.snapshotStarted
                || line.format !== SNAPSHOT_FORMAT
                || !isStreamSchema(line.schemaVersion)) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            this.snapshotStarted = true;
            this.workshopVersion = line.workshopVersion;
        }

        restoreLocalStorageEntry(line) {
            if (!this.snapshotStarted || this.localStorageEnded || this.currentDatabase || typeof line.key !== 'string') {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (!isAppLocalStorageKey(line.key)) throw new Error(CLOUD_DATA_INVALID);
            localStorage.setItem(line.key, String(line.value ?? ''));
            this.localStorageKeys.add(line.key);
            this.recordCount += 1;
        }

        finishLocalStorage() {
            if (!this.snapshotStarted || this.localStorageEnded || this.currentDatabase) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            for (const entry of readLocalStorageSnapshot()) {
                if (this.workshopVersion !== 1 && isWorkshopLocalStorageKey(entry.key)) continue;
                if (!this.localStorageKeys.has(entry.key)) localStorage.removeItem(entry.key);
            }
            this.localStorageEnded = true;
        }

        async startDatabase(line) {
            if (!this.localStorageEnded || this.currentDatabase || typeof line.name !== 'string') {
                throw new Error(CLOUD_DATA_INVALID);
            }

            const knownDb = CONFIG.knownDatabases.find((dbDef) => dbDef.name === line.name);
            if (!knownDb) {
                this.currentDatabase = { name: line.name, ignored: true, arrayRecord: null };
                return;
            }

            const seenStoreNames = new Set();
            const stores = (Array.isArray(line.stores) ? line.stores : []).filter((storeDef) => {
                if (!storeDef || !knownDb.stores.includes(storeDef.name) || seenStoreNames.has(storeDef.name)) return false;
                seenStoreNames.add(storeDef.name);
                return true;
            }).map((storeDef) => ({
                name: storeDef.name,
                keyPath: storeDef.keyPath,
                autoIncrement: Boolean(storeDef.autoIncrement)
            }));

            const db = stores.length > 0 ? await openDbForRestore({ name: line.name, stores }) : null;
            this.currentDatabase = {
                name: line.name,
                db,
                knownDb,
                stores: new Map(stores.map((storeDef) => [storeDef.name, {
                    definition: storeDef,
                    incomingKeys: new Set(),
                    batch: [],
                    arrayRecord: null,
                    finished: false
                }]))
            };
            this.seenDatabases.add(line.name);
        }

        getStoreState(line) {
            const current = this.currentDatabase;
            if (!current || line.database !== current.name || typeof line.store !== 'string') {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (current.ignored) return null;
            const storeState = current.stores.get(line.store);
            if (!storeState || storeState.finished) throw new Error(CLOUD_DATA_INVALID);
            return storeState;
        }

        queueStoreRecord(storeState, record, countRecord = true) {
            storeState.incomingKeys.add(stableKeyToken(record.key));
            storeState.batch.push(record);
            if (countRecord) this.recordCount += 1;
            if (storeState.batch.length >= CONFIG.restoreBatchSize) return this.flushStore(storeState);
        }

        async restoreRecord(line) {
            const storeState = this.getStoreState(line);
            if (!storeState) {
                this.recordCount += 1;
                return;
            }
            if (storeState.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
            const record = {
                key: line.key,
                value: Object.prototype.hasOwnProperty.call(line, 'value') ? line.value : undefined
            };
            const expanded = expandLegacyCharacterRecord(this.currentDatabase.name, line.store, record);
            if (expanded.length === 1 && expanded[0] === record) {
                await this.queueStoreRecord(storeState, record);
                return;
            }
            for (const item of expanded) await this.queueStoreRecord(storeState, item, false);
            this.recordCount += 1;
        }

        startArrayRecord(line) {
            const storeState = this.getStoreState(line);
            const length = Number(line.length);
            if (!Number.isInteger(length) || length < 0) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (!storeState) {
                if (this.currentDatabase.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
                this.currentDatabase.arrayRecord = { expectedLength: length, nextIndex: 0 };
                return;
            }
            if (storeState.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
            const splitLegacyCharacters = isLegacyCharacterArrayLine(
                this.currentDatabase.name,
                line.store,
                line.key
            );
            storeState.arrayRecord = {
                key: line.key,
                value: splitLegacyCharacters ? null : [],
                expectedLength: length,
                nextIndex: 0,
                splitLegacyCharacters,
                order: splitLegacyCharacters ? [] : null,
                seen: splitLegacyCharacters ? new Set() : null
            };
        }

        restoreArrayRecordItem(line) {
            const storeState = this.getStoreState(line);
            if (!storeState) {
                const arrayRecord = this.currentDatabase.arrayRecord;
                if (!arrayRecord || Number(line.index) !== arrayRecord.nextIndex) {
                    throw new Error(CLOUD_DATA_INVALID);
                }
                arrayRecord.nextIndex += 1;
                return;
            }
            const arrayRecord = storeState.arrayRecord;
            if (!arrayRecord || Number(line.index) !== arrayRecord.nextIndex) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            const value = Object.prototype.hasOwnProperty.call(line, 'value') ? line.value : null;
            let pending;
            if (arrayRecord.splitLegacyCharacters) {
                const uuid = normalizeLegacyCharacterForStream(
                    value,
                    arrayRecord.nextIndex,
                    arrayRecord.seen,
                    true
                );
                arrayRecord.order.push(uuid);
                pending = this.queueStoreRecord(storeState, {
                    key: `rp_hub_character_${uuid}`,
                    value
                }, false);
            } else {
                arrayRecord.value.push(value);
            }
            arrayRecord.nextIndex += 1;
            return pending;
        }

        async finishArrayRecord(line) {
            const storeState = this.getStoreState(line);
            if (!storeState) {
                const arrayRecord = this.currentDatabase.arrayRecord;
                if (!arrayRecord || arrayRecord.nextIndex !== arrayRecord.expectedLength) {
                    throw new Error(CLOUD_DATA_INVALID);
                }
                this.currentDatabase.arrayRecord = null;
                this.recordCount += 1;
                return;
            }
            const arrayRecord = storeState.arrayRecord;
            if (!arrayRecord || arrayRecord.nextIndex !== arrayRecord.expectedLength) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            storeState.arrayRecord = null;
            if (arrayRecord.splitLegacyCharacters) {
                await this.queueStoreRecord(storeState, {
                    key: 'rp_hub_character_index',
                    value: { order: arrayRecord.order }
                }, false);
                this.recordCount += 1;
            } else {
                await this.queueStoreRecord(storeState, {
                    key: arrayRecord.key,
                    value: arrayRecord.value
                });
            }
            await this.flushStore(storeState);
        }

        async flushStore(storeState) {
            if (storeState.batch.length === 0) return;
            const batch = storeState.batch;
            storeState.batch = [];
            await writeObjectStoreRecordBatch(this.currentDatabase.db, storeState.definition, batch);
            await wait(0);
        }

        async finishStore(line) {
            const current = this.currentDatabase;
            if (!current || line.database !== current.name || typeof line.store !== 'string') {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (current.ignored) {
                if (current.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
                return;
            }
            const storeState = current.stores.get(line.store);
            if (!storeState || storeState.finished) throw new Error(CLOUD_DATA_INVALID);
            if (storeState.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
            await this.flushStore(storeState);
            await deleteMissingObjectStoreRecords(current.db, line.store, storeState.incomingKeys);
            storeState.incomingKeys.clear();
            storeState.finished = true;
        }

        async finishDatabase(line) {
            const current = this.currentDatabase;
            if (!current || line.name !== current.name) throw new Error(CLOUD_DATA_INVALID);
            if (!current.ignored) {
                if ([...current.stores.values()].some((storeState) => !storeState.finished)) {
                    throw new Error(CLOUD_DATA_INVALID);
                }
                if (current.db) current.db.close();
                const missingStores = current.knownDb.stores.filter((storeName) => !current.stores.has(storeName));
                if (missingStores.length > 0) await clearKnownIndexedDbStores(current.knownDb, missingStores);
            }
            this.currentDatabase = null;
        }

        async finishSnapshot(line) {
            if (!this.snapshotStarted || this.snapshotEnded || !this.localStorageEnded || this.currentDatabase) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (Number(line.recordCount) !== this.recordCount || this.recordCount !== this.expectedRecordCount) {
                throw new Error(CLOUD_DATA_MISMATCH);
            }
            for (const knownDb of CONFIG.knownDatabases) {
                if (knownDb.workshop && this.workshopVersion !== 1) continue;
                if (!this.seenDatabases.has(knownDb.name)) {
                    await clearKnownIndexedDbStores(knownDb, knownDb.stores);
                }
            }
            this.snapshotEnded = true;
        }

        finish() {
            if (!this.snapshotEnded) throw new Error(CLOUD_DATA_INVALID);
        }

        abort() {
            if (this.currentDatabase?.db) this.currentDatabase.db.close();
            this.currentDatabase = null;
        }
    }

    class StreamSnapshotValidator {
        constructor(expectedRecordCount) {
            this.expectedRecordCount = Number(expectedRecordCount || 0);
            this.recordCount = 0;
            this.snapshotStarted = false;
            this.snapshotEnded = false;
            this.localStorageEnded = false;
            this.currentDatabase = null;
            this.currentStore = null;
            this.arrayRecord = null;
        }

        consume(lineText) {
            let line;
            try {
                line = JSON.parse(lineText);
            } catch (_) {
                throw new Error(CLOUD_DATA_INVALID);
            }

            switch (line?.type) {
                case 'snapshot':
                    if (this.snapshotStarted
                        || line.format !== SNAPSHOT_FORMAT
                        || !isStreamSchema(line.schemaVersion)
                        || (line.workshopVersion !== undefined && line.workshopVersion !== 1)) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.snapshotStarted = true;
                    break;
                case 'localStorage':
                    if (!this.snapshotStarted
                        || this.localStorageEnded
                        || this.currentDatabase
                        || typeof line.key !== 'string'
                        || !isAppLocalStorageKey(line.key)) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.recordCount += 1;
                    break;
                case 'localStorageEnd':
                    if (!this.snapshotStarted || this.localStorageEnded || this.currentDatabase) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.localStorageEnded = true;
                    break;
                case 'database': {
                    if (!this.localStorageEnded
                        || this.currentDatabase
                        || typeof line.name !== 'string'
                        || !Array.isArray(line.stores)) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    const storeNames = line.stores.map((store) => store?.name);
                    if (storeNames.some((name) => typeof name !== 'string')
                        || new Set(storeNames).size !== storeNames.length) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.currentDatabase = {
                        name: line.name,
                        stores: new Set(storeNames),
                        finishedStores: new Set()
                    };
                    break;
                }
                case 'record':
                    this.validateStoreLine(line);
                    if (this.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
                    if (isLegacyCharacterArrayLine(this.currentDatabase.name, line.store, line.key)) {
                        if (!Array.isArray(line.value)) throw new Error('角色卡数据格式不正确。');
                        const seen = new Set();
                        line.value.forEach((character, index) => {
                            normalizeLegacyCharacterForStream(character, index, seen, false);
                        });
                    }
                    this.recordCount += 1;
                    break;
                case 'recordArrayStart': {
                    this.validateStoreLine(line);
                    const length = Number(line.length);
                    if (this.arrayRecord || !Number.isInteger(length) || length < 0) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.arrayRecord = {
                        length,
                        nextIndex: 0,
                        splitLegacyCharacters: isLegacyCharacterArrayLine(
                            this.currentDatabase.name,
                            line.store,
                            line.key
                        ),
                        seen: new Set()
                    };
                    break;
                }
                case 'recordArrayItem':
                    this.validateStoreLine(line);
                    if (!this.arrayRecord || Number(line.index) !== this.arrayRecord.nextIndex) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    if (this.arrayRecord.splitLegacyCharacters) {
                        normalizeLegacyCharacterForStream(
                            Object.prototype.hasOwnProperty.call(line, 'value') ? line.value : null,
                            this.arrayRecord.nextIndex,
                            this.arrayRecord.seen,
                            false
                        );
                    }
                    this.arrayRecord.nextIndex += 1;
                    break;
                case 'recordArrayEnd':
                    this.validateStoreLine(line);
                    if (!this.arrayRecord || this.arrayRecord.nextIndex !== this.arrayRecord.length) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.arrayRecord = null;
                    this.recordCount += 1;
                    break;
                case 'storeEnd':
                    this.validateStoreLine(line);
                    if (this.arrayRecord) throw new Error(CLOUD_DATA_INVALID);
                    this.currentDatabase.finishedStores.add(line.store);
                    this.currentStore = null;
                    break;
                case 'databaseEnd':
                    if (!this.currentDatabase
                        || line.name !== this.currentDatabase.name
                        || this.currentStore
                        || this.arrayRecord
                        || this.currentDatabase.finishedStores.size !== this.currentDatabase.stores.size) {
                        throw new Error(CLOUD_DATA_INVALID);
                    }
                    this.currentDatabase = null;
                    break;
                case 'snapshotEnd':
                    if (!this.snapshotStarted
                        || this.snapshotEnded
                        || !this.localStorageEnded
                        || this.currentDatabase
                        || Number(line.recordCount) !== this.recordCount
                        || this.recordCount !== this.expectedRecordCount) {
                        throw new Error(CLOUD_DATA_MISMATCH);
                    }
                    this.snapshotEnded = true;
                    break;
                default:
                    throw new Error(CLOUD_DATA_INVALID);
            }
        }

        validateStoreLine(line) {
            if (!this.currentDatabase
                || line.database !== this.currentDatabase.name
                || typeof line.store !== 'string'
                || !this.currentDatabase.stores.has(line.store)
                || this.currentDatabase.finishedStores.has(line.store)) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (this.currentStore && this.currentStore !== line.store) {
                throw new Error(CLOUD_DATA_INVALID);
            }
            if (!this.currentStore) this.currentStore = line.store;
        }

        finish() {
            if (!this.snapshotEnded) throw new Error(CLOUD_DATA_INVALID);
        }
    }

    async function parseStagedStreamSnapshot(stagingDb, chunkManifest, consumer, options = {}) {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        const lineReader = new SnapshotLineReader((line) => consumer.consume(line));
        let completed = 0;
        for await (const bytes of iterateStagedSnapshotChunks(
            stagingDb,
            chunkManifest,
            options.verifyChecksum !== false,
            options
        )) {
            await lineReader.push(decoder.decode(bytes, { stream: true }));
            completed += 1;
            if (typeof options.onProgress === 'function') {
                options.onProgress(completed, chunkManifest.length);
            }
        }
        await lineReader.push(decoder.decode());
        await lineReader.finish();
        await consumer.finish();
    }

    // 魔改版的清单：根清单 → 分页（每页最多 32 个数据包，校验码逐页串起来）→ 按内容 SHA-256 存放的数据包。
    async function readForkPackList(root) {
        const packs = [];
        let chain = '0'.repeat(64);
        for (let index = 0; index < Number(root.pageCount); index += 1) {
            const { packs: items } = await postSync({ action: 'fork-page', checksum: root.checksum, index });
            chain = await sha256(JSON.stringify(['rp-sync-manifest-page-v1', index, chain,
                items.map((pack) => [pack.bucketKey, pack.group, pack.part, pack.checksum, pack.length, pack.entryCount])]));
            packs.push(...items);
        }
        const checksum = await sha256(JSON.stringify([FORK_SNAPSHOT_FORMAT, 13, root.totalBytes, packs.length,
            root.entryCount, root.pageCount, chain, root.bloomChecksum]));
        if (chain !== root.pageRoot || checksum !== root.checksum) throw new Error('魔改版云端数据校验失败。');
        return packs.map((pack, index) => ({ index, checksum: pack.checksum, length: pack.length }));
    }

    function readLocalPresets() {
        return new Promise((resolve) => {
            const request = indexedDB.open('RPHubDB');
            request.onupgradeneeded = () => request.transaction.abort(); // 本机还没有数据库：不顺手建一个空的
            request.onerror = () => resolve(undefined);
            request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains('store')) { db.close(); resolve(undefined); return; }
                const read = db.transaction('store').objectStore('store').get('rp_hub_presets');
                read.onsuccess = () => { db.close(); resolve(read.result); };
                read.onerror = () => { db.close(); resolve(undefined); };
            };
        });
    }

    // 魔改版的数据包里是同一套记录（每行一条，顺序也一样），只是没有我们的开头、本地设置结束和结尾标记，
    // 数组的长度写在数组结尾而不是开头，还夹着它自己的本地设置。这里补上标记、把长度挪到开头、
    // 去掉它自己的设置，再交给原来的校验和恢复。
    // 它从不上传 API 预设：把本机的预设当成云端有的记录写回，不然恢复会当成云端没有而删掉。
    class ForkSnapshotLines {
        constructor(target, presets) {
            this.target = target;
            this.presets = presets;
            this.recordCount = 0;
            this.started = false;
            this.localStorageEnded = false;
            this.array = null;
        }

        async consume(lineText) {
            let line;
            try { line = JSON.parse(lineText); } catch (_) { throw new Error('魔改版云端数据格式不正确。'); }
            await this.start();
            if (line?.type === 'recordArrayStart') {
                this.array = { start: line, items: [] };
                return;
            }
            if (this.array) {
                if (line?.type === 'recordArrayItem') {
                    this.array.items.push(lineText);
                    return;
                }
                const { start, items } = this.array;
                if (line?.type !== 'recordArrayEnd' || Number(line.length) !== items.length) throw new Error('魔改版云端数据格式不正确。');
                this.array = null;
                await this.emit({ ...start, length: items.length });
                for (const text of items) await this.emit({ type: 'recordArrayItem' }, text);
            }
            if (line?.type === 'localStorage') {
                if (!isAppLocalStorageKey(String(line.key))) return;
            } else {
                await this.endLocalStorage();
            }
            const presetsStore = line?.database === 'RPHubDB' && line.store === 'store';
            if (presetsStore && line.type === 'record' && line.key === 'rp_hub_presets') this.presets = undefined;
            if (presetsStore && line.type === 'storeEnd' && this.presets !== undefined) {
                await this.emit({ type: 'record', database: 'RPHubDB', store: 'store', key: 'rp_hub_presets', value: this.presets });
            }
            await this.emit(line, lineText);
        }

        async start() {
            if (this.started) return;
            this.started = true;
            await this.emit({ type: 'snapshot', format: SNAPSHOT_FORMAT, schemaVersion: RAW_SCHEMA_VERSION });
        }

        async endLocalStorage() {
            if (this.localStorageEnded) return;
            this.localStorageEnded = true;
            await this.emit({ type: 'localStorageEnd' });
        }

        async emit(line, text = JSON.stringify(line)) {
            if (['localStorage', 'record', 'recordArrayEnd'].includes(line.type)) this.recordCount += 1;
            await this.target.consume(text);
        }

        async finish() {
            await this.start();
            await this.endLocalStorage();
            this.target.expectedRecordCount = this.recordCount;
            await this.emit({ type: 'snapshotEnd', recordCount: this.recordCount });
            this.target.finish();
        }
    }

    // ---- 换成魔改版：把云端数据转成魔改版（cy-2-u/rp）schema 13 存进同一个桶 ----
    // 魔改版读不懂我们的格式（会当成旧数据跳过），只能趁站点还是测试版时转。来源是云端（和「下载」一样），写法照它的规则：
    // 每条记录一行规范 JSON（键名排序）；头尾各一桶、数组 32 项一页、其余按 id 哈希分 256 桶；桶内按排序键打包
    // （≤1MiB、≤512 条），清单 32 包一页、哈希逐页串起来，外加它清理旧数据用的布隆过滤器。
    // 魔改版不同步的不导出：插件、API 预设、它不认的本地设置（都还在各设备本机和测试版的云端备份里）。
    const FORK_STORES = { RPHubDB: ['store'], AICharGen: ['characters'] };
    const FORK_PACK_BYTES = 1024 * 1024;
    const FORK_PACK_ENTRIES = 512;
    const FORK_BLOOM_BYTES = 32 * 1024;

    function forkHash(text) {
        let hash = 2166136261;
        for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
        return hash >>> 0;
    }

    function canonicalJson(value) {
        if (Array.isArray(value)) return value.map(canonicalJson);
        if (!value || typeof value !== 'object') return value;
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
    }

    // 照魔改版的 snapshotEntryGroup / Source / Bucket 算分组、桶和桶内排序键。
    function forkPlacement(value) {
        const { type } = value;
        const source = type === 'localStorage' ? `ls:${value.key}` : type === 'database' ? `db:${value.name}`
            : type === 'databaseEnd' ? `db-end:${value.name}` : type === 'storeEnd' ? `store-end:${value.database}/${value.store}`
            : `${value.database}/${value.store}/${JSON.stringify(value.key)}`;
        const group = type === 'localStorage' ? 'localStorage' : type === 'database' ? `db:${value.name}:header`
            : type === 'databaseEnd' ? `db:${value.name}:footer` : type === 'storeEnd' ? `store:${value.database}/${value.store}:footer`
            : `store:${value.database}/${value.store}:data`;
        const sequence = { recordArrayStart: '0', recordArrayItem: `1:${String(value.index).padStart(12, '0')}`, recordArrayEnd: '2' }[type] || '1';
        const sortKey = `${source}|${sequence}`;
        if (group.endsWith(':header')) return { group, bucketKey: `${group}|h`, sortKey };
        if (group.endsWith(':footer')) return { group, bucketKey: `${group}|z`, sortKey };
        if (type.startsWith('recordArray')) {
            const page = type === 'recordArrayItem' ? Math.floor(value.index / 32) : type === 'recordArrayEnd' ? Math.floor(value.length / 32) : 0;
            const token = `${forkHash(`a:${source}`).toString(16).padStart(8, '0')}${forkHash(`b:${source}`).toString(16).padStart(8, '0')}-${source.length}`;
            return { group, bucketKey: `${group}|a${token}|q${String(page).padStart(10, '0')}`, sortKey };
        }
        const id = type === 'localStorage' ? source : `record:${source}`;
        return { group, bucketKey: `${group}|s${String(forkHash(id) % 256).padStart(3, '0')}`, sortKey };
    }

    // 照魔改版的 buildCachedPacks：条目依次写入，写满 1MiB 就换下一包（一行可以跨包），每包最多 512 条。
    function buildForkPacks(entries) {
        const packs = [];
        let parts = [];
        let used = 0;
        let entryCount = 0;
        const flush = () => {
            if (!used) return;
            const bytes = new Uint8Array(used);
            let offset = 0;
            for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
            packs.push({ bytes, entryCount });
            parts = [];
            used = 0;
            entryCount = 0;
        };
        for (const bytes of entries) {
            for (let offset = 0; offset < bytes.byteLength;) {
                const length = Math.min(FORK_PACK_BYTES - used, bytes.byteLength - offset);
                parts.push(bytes.subarray(offset, offset + length));
                used += length;
                offset += length;
                if (used === FORK_PACK_BYTES) flush();
            }
            parts.push(new Uint8Array([10]));
            used += 1;
            entryCount += 1;
            if (used === FORK_PACK_BYTES || entryCount === FORK_PACK_ENTRIES) flush();
        }
        flush();
        return packs;
    }

    // 我们的生图记录 → 魔改版：分支记到 storyScopeId，哈希去掉补的零，key 按它的拼法，再记上图片在 R2 的准确位置
    // （按记录参数问一次本站，有图才有）。其余字段原样留着，换回测试版时还用得上。
    async function toForkImageRecord(record) {
        if (!record || typeof record !== 'object') return record;
        const unpad = (hash) => String(hash || '').replace(/^0+(?=.)/, '');
        const scope = String(record.branchId || 'main');
        const contentHash = unpad(record.contentHash);
        const promptHash = unpad(record.promptHash);
        const slot = record.messageId || ((record.messageIndex ?? null) !== null ? `index:${record.messageIndex}` : contentHash || 'message');
        const url = record.status !== 'skipped' && record.paramsSnapshot ? globalThis.RPHubImageModule?.buildImageRenderUrl(record.paramsSnapshot) : '';
        const response = url ? await fetch(url, { method: 'HEAD', credentials: 'same-origin' }).catch(() => null) : null;
        const found = response?.ok && response.headers.get('x-rp-image-cache') === 'HIT' ? decodeURIComponent(response.headers.get('x-rp-image-key') || '') : '';
        const imageKey = found || record.paramsSnapshot?.imageKey;
        return {
            ...record, storyScopeId: scope, contentHash, promptHash,
            key: [encodeURIComponent(scope), slot, record.occurrenceIndex ?? 0, promptHash].join(':'),
            ...(imageKey ? { imageKey } : {})
        };
    }

    // 把我们的快照行换成魔改版的条目：数组每一行都带上 key、长度写在数组结尾，去掉开头结尾标记和它不同步的东西。
    class ForkExportLines {
        constructor() {
            this.buckets = new Map();
            this.groups = [];
            this.skipDatabase = null;
            this.array = null;
            this.images = [];
        }

        async consume(lineText) {
            const line = JSON.parse(lineText);
            if (line.type === 'snapshot' || line.type === 'localStorageEnd' || line.type === 'snapshotEnd') return;
            if (line.type === 'localStorage') {
                if (/^(?:rp_hub_|ai_chargen_)/.test(line.key) && !line.key.startsWith('rp_hub_sync_')) this.add(line);
                return;
            }
            if (line.type === 'database') {
                const stores = FORK_STORES[line.name];
                this.skipDatabase = stores ? null : line.name;
                if (stores) this.add({ ...line, stores: line.stores.filter((store) => stores.includes(store.name)) });
                return;
            }
            const database = line.type === 'databaseEnd' ? line.name : line.database;
            if (database === this.skipDatabase || (line.store && !FORK_STORES[database]?.includes(line.store))) return;
            if (line.type === 'recordArrayStart') {
                this.array = { key: line.key, length: line.length };
                delete line.length;
            } else if (line.type === 'recordArrayItem' || line.type === 'recordArrayEnd') {
                line.key = this.array.key;
                if (line.type === 'recordArrayEnd') line.length = this.array.length;
            }
            if (database === 'RPHubDB' && line.key === 'rp_hub_presets') return;
            if (line.type === 'recordArrayItem' && database === 'RPHubDB' && String(line.key).startsWith('rp_hub_image_renders_')) {
                this.images.push(line);
                if (this.images.length >= 12) await this.flushImages();
                return;
            }
            this.add(line);
        }

        async flushImages() {
            const lines = this.images.splice(0);
            await Promise.all(lines.map(async (line) => { line.value = await toForkImageRecord(line.value); }));
            lines.forEach((line) => this.add(line));
        }

        add(value) {
            const bytes = new TextEncoder().encode(JSON.stringify(canonicalJson(value)));
            if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('有一条数据超过魔改版单条 64MB 的上限，无法转换。');
            const { group, bucketKey, sortKey } = forkPlacement(value);
            if (!this.groups.includes(group)) this.groups.push(group);
            if (!this.buckets.has(bucketKey)) this.buckets.set(bucketKey, { group, entries: [] });
            this.buckets.get(bucketKey).entries.push({ sortKey, bytes });
        }

        finish() {
            return this.flushImages();
        }
    }

    async function sendForkPack(pack) {
        for (let attempt = 0; ; attempt += 1) {
            const response = await fetch(`${CONFIG.apiEndpoint}?action=fork-export-pack&checksum=${pack.checksum}`, {
                method: 'POST', headers: { ...buildSyncHeaders(), 'content-type': 'application/octet-stream' }, body: pack.bytes, credentials: 'same-origin'
            }).catch(() => null);
            if (response?.ok) return;
            if (attempt >= CONFIG.retryCount) throw new Error(`数据上传失败：${response ? `HTTP ${response.status}` : '网络错误'}`);
            await wait(CONFIG.retryDelayMs);
        }
    }

    async function exportForkSnapshot() {
        updateProgress(5, '正在读取云端数据…');
        const { remote, rootEtag } = await postSync({ action: 'pull-manifest', ranges: true });
        if (remote?.snapshotFormat !== SNAPSHOT_FORMAT || !isStreamSchema(remote.schemaVersion)) throw new Error('云端暂无测试版数据，请先上传。');
        const chunkManifest = await validateStreamSnapshotManifest(remote);
        const exporter = new ForkExportLines();
        const validator = new StreamSnapshotValidator(remote.recordCount);
        const stagingDb = await openDownloadStagingDb();
        try {
            await downloadSnapshotToStaging(remote, chunkManifest, stagingDb);
            updateProgress(0, '正在转换格式…');
            await parseStagedStreamSnapshot(stagingDb, chunkManifest, {
                consume: (line) => { validator.consume(line); return exporter.consume(line); },
                finish: () => { validator.finish(); return exporter.finish(); }
            });
        } finally {
            await clearDownloadStagingStore(stagingDb).catch(() => { });
            stagingDb.close();
        }

        const descriptors = [];
        const running = new Set();
        for (const [bucketKey, { group, entries }] of exporter.buckets) {
            entries.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
            for (const [part, pack] of buildForkPacks(entries.map((entry) => entry.bytes)).entries()) {
                pack.checksum = await sha256Bytes(pack.bytes);
                descriptors.push({ bucketKey, group, part, checksum: pack.checksum, length: pack.bytes.byteLength, entryCount: pack.entryCount });
                const task = sendForkPack(pack);
                running.add(task);
                task.then(() => running.delete(task), () => { });
                if (running.size >= 4) await Promise.race(running);
            }
            exporter.buckets.delete(bucketKey);
            updateProgress(50, `正在上传，已处理 ${descriptors.length} 个数据包…`);
        }
        await Promise.all(running);

        const order = new Map(exporter.groups.map((group, index) => [group, index]));
        descriptors.sort((a, b) => order.get(a.group) - order.get(b.group) || a.bucketKey.localeCompare(b.bucketKey) || a.part - b.part);
        const pages = [];
        let previousPageHash = '0'.repeat(64);
        for (let index = 0; index * 32 < descriptors.length; index += 1) {
            const packs = descriptors.slice(index * 32, index * 32 + 32);
            const pageHash = await sha256(JSON.stringify(['rp-sync-manifest-page-v1', index, previousPageHash,
                packs.map((pack) => [pack.bucketKey, pack.group, pack.part, pack.checksum, pack.length, pack.entryCount])]));
            pages.push({ previousPageHash, pageHash, packs });
            previousPageHash = pageHash;
        }
        const bloom = new Uint8Array(FORK_BLOOM_BYTES);
        for (const { checksum } of descriptors) {
            for (const offset of [0, 8, 16, 24]) {
                const bit = parseInt(checksum.slice(offset, offset + 8), 16) % (FORK_BLOOM_BYTES * 8);
                bloom[bit >>> 3] |= 1 << (bit & 7);
            }
        }
        const totalBytes = descriptors.reduce((sum, pack) => sum + pack.length, 0);
        const entryCount = descriptors.reduce((sum, pack) => sum + pack.entryCount, 0);
        const checksum = await sha256(JSON.stringify([FORK_SNAPSHOT_FORMAT, 13, totalBytes, descriptors.length, entryCount,
            pages.length, previousPageHash, await sha256Bytes(bloom)]));
        let binary = '';
        for (let index = 0; index < bloom.length; index += 0x2000) binary += String.fromCharCode(...bloom.subarray(index, index + 0x2000));
        updateProgress(85, '正在完成转换…');
        await postSync({ action: 'fork-export-commit', expectedChecksum: remote.checksum, expectedRoot: rootEtag, checksum, pages, bloom: btoa(binary) },
            { retryCount: 0, timeoutMs: CONFIG.commitTimeoutMs });
    }

    async function restoreStreamSnapshot(remote, onRestoreStart) {
        const fork = remote.snapshotFormat === FORK_SNAPSHOT_FORMAT;
        const chunkManifest = fork ? await readForkPackList(remote) : await validateStreamSnapshotManifest(remote);
        const presets = fork ? await readLocalPresets() : undefined;
        const lines = (consumer) => (fork ? new ForkSnapshotLines(consumer, presets) : consumer);
        let useCache = state.syncLockHeld;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            let stagingDb;
            try { stagingDb = await openDownloadStagingDb(useCache ? DOWNLOAD_CACHE_DB : DOWNLOAD_STAGING_DB); }
            catch (error) {
                if (!useCache) throw error;
                console.warn('[RP Sync] 缓存库不可用，使用临时存储。', error);
                useCache = false;
                stagingDb = await openDownloadStagingDb();
            }
            const verified = new Set();
            let restoreStarted = false;
            let retryTemporary = false;
            try {
                const present = useCache
                    ? await pruneDownloadCache(stagingDb, retainedChunkKeys(chunkManifest)) : new Set();
                await downloadSnapshotToStaging(remote, chunkManifest, stagingDb, {
                    present, verified, concurrency: useCache ? CONFIG.downloadTaskConcurrency : 1
                });
                updateProgress(0, '正在校验数据…');
                const repaired = new Set();
                const repair = useCache ? async (chunk) => {
                    const key = chunkCacheKey(chunk);
                    if (repaired.has(key)) throw new Error('缓存数据修复失败，请重试。');
                    repaired.add(key);
                    verified.delete(key);
                    const keep = retainedChunkKeys(chunkManifest);
                    keep.delete(key);
                    await pruneDownloadCache(stagingDb, keep);
                    await downloadSnapshotToStaging(remote, chunkManifest, stagingDb, { present: keep, verified });
                } : null;
                await parseStagedStreamSnapshot(stagingDb, chunkManifest, lines(new StreamSnapshotValidator(remote.recordCount)), {
                    repair, verified,
                    onProgress: (completed, total) => {
                        const percent = Math.round((completed / total) * 100);
                        updateProgress(percent, `正在校验数据… ${percent}%`);
                    }
                });
                updateProgress(100, '正在核对云端数据…');
                const confirmation = await postSync({ action: 'status' });
                const current = fork ? confirmation.fork : confirmation.remote;
                if (!current
                    || Number(current.version) !== Number(remote.version)
                    || current.checksum !== remote.checksum) {
                    throw Object.assign(new Error('云端数据已更新，请重新下载。'), { status: 409 });
                }
                updateProgress(0, '正在写入本地数据…');
                restoreStarted = true;
                if (typeof onRestoreStart === 'function') onRestoreStart();
                const restorer = new StreamSnapshotRestorer(remote.recordCount);
                try {
                    await parseStagedStreamSnapshot(stagingDb, chunkManifest, lines(restorer), {
                        verifyChecksum: false,
                        onProgress: (completed, total) => {
                            const percent = Math.round((completed / total) * 100);
                            updateProgress(percent, `正在写入本地数据… ${percent}%`);
                        }
                    });
                } catch (error) { restorer.abort(); throw error; }
                return;
            } catch (error) {
                retryTemporary = useCache && !restoreStarted && error?.name === 'QuotaExceededError' && attempt === 0;
                if (!retryTemporary) throw error;
                // All scheduler tasks and aborted write transactions have settled here.
                await clearDownloadStagingStore(stagingDb);
                console.warn('[RP Sync] 缓存空间不足，重试一次临时存储。');
            } finally {
                try {
                    if (useCache) await pruneDownloadCache(stagingDb,
                        retainedChunkKeys(chunkManifest, verified, CONFIG.downloadCacheBytes));
                    else await clearDownloadStagingStore(stagingDb);
                } catch (error) { console.warn('[RP Sync] 同步暂存清理失败。', error); }
                stagingDb.close();
            }
            if (retryTemporary) useCache = false;
        }
    }

    function runSyncLocked(operation) {
        if (state.syncing || state.reloadPending) return Promise.resolve();
        if (!navigator.locks?.request) return operation();
        return new Promise((resolve, reject) => {
            navigator.locks.request('RPHubSync', { mode: 'exclusive', ifAvailable: true }, async (lock) => {
                if (!lock) {
                    updateProgress(100, '其他标签页正在同步，请稍后重试。');
                    return;
                }
                if (state.syncing || state.reloadPending) return;
                state.syncLockHeld = true;
                try {
                    const result = await operation();
                    if (state.reloadPending) {
                        resolve(result);
                        await new Promise((release) => window.addEventListener('pagehide', release, { once: true }));
                    }
                    return result;
                } finally { state.syncLockHeld = false; }
            }).then(resolve, reject);
        });
    }

    function buildSyncHeaders(options = {}) {
        const password = typeof options.password === 'string' ? options.password : getStoredSyncPassword();
        return { 'content-type': 'application/json', ...(password ? { 'x-rp-sync-password': password } : {}) };
    }

    function buildPartHeaders(chunk, options = {}) {
        return { ...buildSyncHeaders(options), 'content-type': 'application/octet-stream',
            'x-rp-part-checksum': chunk.checksum, 'x-rp-part-length': String(chunk.length) };
    }

    function shouldRetrySyncError(error) {
        const status = Number(error?.status || 0);
        return !status || status === 408 || status === 429 || status >= 500;
    }

    const transferTimeout = bytes => CONFIG.transferTimeoutMs + Math.ceil(bytes / 50);

    async function requestSync(url, init, options = {}) {
        const retries = Number.isInteger(options.retryCount) ? options.retryCount : CONFIG.retryCount;
        const timeout = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : CONFIG.requestTimeoutMs;
        for (let attempt = 0; ; attempt += 1) {
            if (options.shouldStop?.()) throw new Error('其他下载任务已失败，停止重试。');
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeout);
            try {
                const response = await fetch(url, { ...init, method: 'POST', credentials: 'same-origin', signal: controller.signal });
                if (response.ok && options.binary) {
                    const bytes = new Uint8Array(await response.arrayBuffer());
                    return { ok: true, bytes,
                        byteLength: Number(response.headers.get('x-rp-sync-byte-length') || bytes.byteLength),
                        partLengths: response.headers.get('x-rp-sync-part-lengths') || '' };
                }
                const data = await response.json().catch(() => ({}));
                if (response.ok && data.ok) return data;
                if (response.status === 401 && !options.keepPasswordOnAuthError) clearStoredSyncPassword();
                throw Object.assign(new Error(data.error || '请求失败（HTTP ' + response.status + '）'), { response: data, status: response.status });
            } catch (cause) {
                const error = cause?.name === 'AbortError'
                    ? Object.assign(new Error('请求超时，请检查网络后重试。'), { status: 0 })
                    : cause?.name === 'TypeError' ? Object.assign(new Error('网络连接失败，请检查网络后重试。'), { status: 0 })
                    : cause instanceof Error ? cause : new Error(String(cause));
                if (attempt >= retries || !shouldRetrySyncError(error)) throw error;
            } finally { clearTimeout(timer); }
            await wait(CONFIG.retryDelayMs * (attempt + 1));
        }
    }

    function postSync(payload, options = {}) {
        return requestSync(CONFIG.apiEndpoint, { headers: buildSyncHeaders(options), body: JSON.stringify(payload) }, options);
    }

    function postSyncBinary(payload, options = {}) {
        return postSync(payload, { ...options, binary: true });
    }

    // 版本 6 分片先压缩，再按压缩后的长度和校验码上传。
    async function preparePart(chunk, gzip = false) {
        const body = gzip ? await gzipBytes(chunk.bytes) : chunk.bytes;
        return { index: chunk.index, checksum: chunk.checksum, length: chunk.length, body,
            ...(gzip ? { encoding: 'gzip', storedLength: body.byteLength, storedChecksum: await sha256Bytes(body) } : {}) };
    }

    async function postUploadPart(chunk) {
        const headers = { ...buildPartHeaders(chunk), ...(chunk.encoding === 'gzip' ? {
            'x-rp-part-encoding': 'gzip', 'x-rp-part-stored-length': String(chunk.storedLength),
            'x-rp-part-stored-checksum': chunk.storedChecksum } : {}) };
        const params = new URLSearchParams({ action: 'upload-part', index: String(chunk.index), partNumber: String(chunk.index + 1) });
        const data = await requestSync(CONFIG.apiEndpoint + '?' + params, { headers, body: chunk.body }, {
            timeoutMs: transferTimeout(chunk.body.byteLength) });
        return { partNumber: Number(data.partNumber), index: chunk.index, byteLength: chunk.length, checksum: chunk.checksum, key: data.key };
    }

    function updateProgress(progress, text) {
        state.progress = Math.max(0, Math.min(100, progress));
        state.statusText = text || state.statusText;
        if (modalProgressBar) {
            modalProgressBar.style.width = `${state.progress}%`;
        }
        if (modalProgressValue) {
            modalProgressValue.textContent = `${Math.round(state.progress)}%`;
        }
        if (modalStatus) {
            modalStatus.textContent = state.statusText;
        }
        if (state.background && floatRoot && !floatRoot.hidden && floatRoot.dataset.kind === 'busy') {
            showFloat({ text: `上传中… ${Math.round(state.progress)}%`, progress: state.progress });
        }
    }

    function stopEstimatedProgress() {
        if (estimatedProgressTimer) {
            clearInterval(estimatedProgressTimer);
            estimatedProgressTimer = null;
        }
    }

    function startEstimatedProgress(options = {}) {
        stopEstimatedProgress();
        const startedAt = Date.now();
        const from = Number(options.from || state.progress || 8);
        const to = Number(options.to || 88);
        const durationMs = Number(options.durationMs || 150_000);
        const text = options.text || '正在下载更新';

        updateProgress(from, `${text}，已等待 0 秒…`);
        estimatedProgressTimer = setInterval(() => {
            const elapsedMs = Date.now() - startedAt;
            const elapsedSeconds = Math.floor(elapsedMs / 1000);
            const ratio = Math.min(1, elapsedMs / durationMs);
            const eased = 1 - Math.pow(1 - ratio, 2);
            const nextProgress = Math.min(to, Math.round(from + (to - from) * eased));
            updateProgress(nextProgress, `${text}，已等待 ${elapsedSeconds} 秒…`);
        }, 800);
    }

    function updateButtonState() {
        syncEntry?.update({ label: state.syncing ? '处理中' : '同步', busy: state.syncing });
    }

    function setActionButtonsDisabled(disabled) {
        if (pullButton) pullButton.disabled = disabled;
        if (pushButton) pushButton.disabled = disabled;
        if (pushFullButton) pushFullButton.disabled = disabled;
        if (appUpdateCheckButton) appUpdateCheckButton.disabled = disabled;
        if (appUpdateApplyButton) appUpdateApplyButton.disabled = disabled;
        if (appUpdateRollbackButton) appUpdateRollbackButton.disabled = disabled;
        for (const button of [selfUpdateCheckButton, selfUpdateApplyButton, selfUpdateRollbackButton, selfUpdateVersionButton]) {
            if (button) button.disabled = disabled;
        }
        if (appUpdateVersionButton) appUpdateVersionButton.disabled = disabled;
        if (closeButton) closeButton.disabled = disabled;
    }

    function getVueProxy() {
        const app = document.getElementById('app')?.__vue_app__;
        return app?._instance?.proxy || app?._container?._vnode?.component?.proxy || null;
    }

    async function flushAppState() {
        if (typeof globalThis.RPH_R2_FLUSH_PERSISTENCE !== 'function') {
            throw new Error('程序尚未加载完成，请稍后重试。');
        }
        await globalThis.RPH_R2_FLUSH_PERSISTENCE();
        await globalThis.RPHubSDK?.flush?.();
    }

    async function getAuthStatus(password = getStoredSyncPassword()) {
        return postSync({ action: 'auth-status' }, {
            password,
            keepPasswordOnAuthError: true
        });
    }

    function ensurePasswordModal() {
        if (passwordModalRoot) return;

        passwordModalRoot = document.createElement('div');
        passwordModalRoot.className = 'rp-sync-modal rp-sync-password-modal';
        passwordModalRoot.innerHTML = `
            <div class="rp-sync-modal__backdrop"></div>
            <form class="rp-sync-modal__panel compact-modal-panel rp-sync-password-panel">
                <div class="rp-sync-modal__header editor-modal-header">
                    <h3 class="rp-sync-modal__title">同步密码</h3>
                    <button type="button" class="rp-sync-modal__close modal-close-button" aria-label="关闭"><svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg></button>
                </div>
                <p class="rp-sync-modal__intro">输入一次后，本浏览器会记住密码。</p>
                <label class="rp-sync-password-field">
                    <span>密码</span>
                    <input type="password" autocomplete="current-password" placeholder="请输入同步密码">
                </label>
                <p class="rp-sync-password-status">请输入同步密码。</p>
                <div class="rp-sync-modal__actions">
                    <button type="button" class="rp-sync-modal__button modal-secondary-button" data-action="cancel-password">取消</button>
                    <button type="submit" class="rp-sync-modal__button modal-primary-button" data-action="submit-password">确定</button>
                </div>
            </form>
        `;

        document.body.appendChild(passwordModalRoot);
        passwordInput = passwordModalRoot.querySelector('input');
        passwordStatus = passwordModalRoot.querySelector('.rp-sync-password-status');
        passwordSubmitButton = passwordModalRoot.querySelector('[data-action="submit-password"]');

        const closePasswordModal = () => {
            if (checkingPassword) return;
            passwordModalRoot.classList.remove('is-open');
            returnSyncFocus();
        };

        passwordModalRoot.querySelector('.rp-sync-modal__close').addEventListener('click', closePasswordModal);
        passwordModalRoot.querySelector('[data-action="cancel-password"]').addEventListener('click', closePasswordModal);
        passwordModalRoot.querySelector('.rp-sync-modal__backdrop').addEventListener('click', closePasswordModal);
        passwordModalRoot.querySelector('form').addEventListener('submit', (event) => {
            event.preventDefault();
            submitSyncPassword().catch(() => { });
        });
    }

    function openPasswordModal() {
        rememberSyncFocus();
        ensurePasswordModal();
        passwordStatus.textContent = '';
        passwordInput.value = '';
        passwordSubmitButton.disabled = false;
        passwordModalRoot.classList.add('is-open');
        setTimeout(() => passwordInput.focus(), 0);
    }

    function openSyncPanel() {
        state.statusText = '请选择上传或下载。';
        state.progress = 0;
        openModal();
    }

    // 确认框用 DB/ui-kit.js 的原生样式弹窗，叠在同步面板上面。
    function openInlineConfirm(options = {}) {
        return window.RPHubUI.confirm({
            title: options.title,
            message: options.message || '继续执行这个操作吗？',
            confirmText: options.confirmText,
            danger: options.variant === 'danger'
        });
    }

    function formatShortSha(value) {
        return typeof value === 'string' && value ? value.slice(0, 18) : '未知';
    }

    function formatCurrentAppVersion(result) {
        const current = result?.current || {};
        if (current.label) return current.label;
        if (current.version) return current.source === 'bundle' ? `内置 ${current.version}` : current.version;
        if (current.tag) return current.tag;
        if (current.source === 'bundle') return '内置版本';
        return formatShortSha(current.sha);
    }

    function getSelectedAppUpdateTarget() {
        return appUpdateSelectedTarget || '';
    }

    function formatAppUpdateVersionLabel(version, index = 0) {
        if (!version) return '最新版';
        const tag = version.tag || version.sha || '未知版本';
        const title = String(version.name || version.message || '').split('\n')[0].replace(tag, '').trim();
        const date = version.date ? new Date(version.date).toLocaleDateString('zh-CN') : '';
        const parts = [
            index === 0 ? `最新版：${tag}` : tag,
            date,
            title.slice(0, 36)
        ].filter(Boolean);
        return parts.join(' · ');
    }

    // 版本下拉：程序更新和测试版更新共用。默认选中第一项（最新版），选中时回调 onSelect(版本)。
    function renderVersionPicker(button, menu, versions, formatLabel, onSelect) {
        const list = Array.isArray(versions) ? versions : [];
        const choose = (version, index) => {
            button.textContent = version ? formatLabel(version, index) : '最新版';
            onSelect(version || null);
        };
        menu.innerHTML = '';
        choose(list[0], 0);
        list.forEach((version, index) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'rp-sync-version-option';
            item.textContent = formatLabel(version, index);
            item.addEventListener('click', () => {
                choose(version, index);
                menu.classList.remove('is-open');
            });
            menu.appendChild(item);
        });
    }

    function renderAppUpdateVersions(versions) {
        if (!appUpdateVersionButton || !appUpdateVersionMenu) return;
        renderVersionPicker(appUpdateVersionButton, appUpdateVersionMenu, versions, formatAppUpdateVersionLabel, (version) => {
            appUpdateSelectedTarget = version?.tag || version?.sha || '';
        });
    }

    async function checkAppUpdate() {
        if (state.syncing) return;

        state.syncing = true;
        updateButtonState();
        openModal();
        setActionButtonsDisabled(true);

        try {
            updateProgress(15, '正在检查更新…');
            const result = await postSync({ action: 'app-update-check' });
            renderAppUpdateVersions(result?.versions);
            const current = formatCurrentAppVersion(result);
            const latest = result?.latest?.tag || formatShortSha(result?.latest?.sha);
            const previous = result?.previous?.tag || result?.previous?.sha ? `，可回退到 ${result?.previous?.tag || formatShortSha(result.previous.sha)}` : '';
            if (result?.updateAvailable) {
                updateProgress(100, `发现新版本 ${latest}，当前版本 ${current}${previous}。`);
            } else {
                updateProgress(100, `已是最新版本：${current}${previous}。`);
            }
        } catch (error) {
            updateProgress(100, error.message || '检查更新失败，请稍后重试。');
        } finally {
            state.syncing = false;
            setActionButtonsDisabled(false);
            updateButtonState();
        }
    }

    async function applyAppUpdate() {
        if (state.syncing) return;

        const target = getSelectedAppUpdateTarget();
        const targetText = target || '最新版';
        const confirmed = await openInlineConfirm({
            title: '更新程序',
            message: `程序将更新到 ${targetText}，云同步数据不受影响。`,
            confirmText: '更新'
        });
        if (!confirmed) return;

        state.syncing = true;
        updateButtonState();
        openModal();
        setActionButtonsDisabled(true);

        try {
            await flushAppState();
            startEstimatedProgress({
                from: 10,
                to: 88,
                durationMs: 165_000,
                text: '正在下载更新'
            });
            let result = await postSync({ action: 'app-update-apply', target }, { timeoutMs: 180_000, retryCount: 1 });
            // 站点每个请求只处理一部分文件（Cloudflare 每个请求的子请求有限），没处理完就带着进度接着请求。
            while (result?.done === false) {
                startEstimatedProgress({ to: 88, durationMs: 165_000, text: `正在下载更新 ${result.staged}/${result.total}` });
                result = await postSync({ action: 'app-update-apply', target, slot: result.slot, offset: result.staged }, { timeoutMs: 180_000, retryCount: 1 });
            }
            stopEstimatedProgress();
            const latest = result?.latest?.tag || formatShortSha(result?.latest?.sha);
            if (result?.alreadyUpToDate) {
                updateProgress(100, `已是最新版本：${latest}。`);
                setActionButtonsDisabled(false);
                return;
            }
            updateProgress(100, `更新完成：${latest}，页面即将刷新…`);
            setTimeout(() => {
                location.reload();
            }, 900);
        } catch (error) {
            stopEstimatedProgress();
            updateProgress(100, error.message || '更新失败，请稍后重试。');
            setActionButtonsDisabled(false);
        } finally {
            stopEstimatedProgress();
            state.syncing = false;
            updateButtonState();
        }
    }

    async function rollbackAppUpdate() {
        if (state.syncing) return;
        state.syncing = true;
        updateButtonState();
        openModal();
        setActionButtonsDisabled(true);

        try {
            updateProgress(10, '正在读取可回退的版本…');
            const { expectedSlot, targetSlot, targetTag, expectedEtag } = await postSync({ action: 'app-update-check', localOnly: true });
            if (!targetSlot || typeof expectedSlot !== 'string') throw new Error('请刷新页面后再回退程序。');
            const confirmed = await openInlineConfirm({
                title: '回退上一版',
                message: `程序将回退到 ${targetTag}，云同步数据不受影响。`,
                confirmText: '回退',
                variant: 'danger'
            });
            if (!confirmed) {
                updateProgress(0, '已取消回退。');
                setActionButtonsDisabled(false);
                return;
            }
            await flushAppState();
            updateProgress(20, '正在回退…');
            const result = await postSync({ action: 'app-update-rollback', expectedSlot, targetSlot, expectedEtag }, {
                timeoutMs: 120_000,
                retryCount: 1
            });
            updateProgress(100, `已回退到 ${result?.rolledBackTo?.tag || formatShortSha(result?.rolledBackTo?.sha)}，页面即将刷新…`);
            setTimeout(() => {
                location.reload();
            }, 900);
        } catch (error) {
            updateProgress(100, error.message || '回退失败，请稍后重试。');
            setActionButtonsDisabled(false);
        } finally {
            state.syncing = false;
            updateButtonState();
        }
    }

    async function submitSyncPassword() {
        if (checkingPassword) return;

        const password = passwordInput.value;
        if (!password) {
            passwordStatus.textContent = '请输入同步密码。';
            passwordInput.focus();
            return;
        }

        checkingPassword = true;
        passwordSubmitButton.disabled = true;
        passwordStatus.textContent = '正在验证密码…';

        try {
            const auth = await getAuthStatus(password);
            if (auth.authRequired && !auth.authenticated) {
                clearStoredSyncPassword();
                passwordStatus.textContent = '密码错误，请重新输入。';
                passwordInput.select();
                return;
            }

            if (auth.authRequired) {
                saveStoredSyncPassword(password);
            } else {
                clearStoredSyncPassword();
            }
            passwordModalRoot.classList.remove('is-open');
            openSyncPanel();
        } catch (error) {
            passwordStatus.textContent = error.message || '密码验证失败，请稍后重试。';
        } finally {
            checkingPassword = false;
            passwordSubmitButton.disabled = false;
        }
    }

    async function handleSyncButtonClick() {
        if (state.syncing) return openModal(); // 正在同步（比如后台上传）：打开面板看进度
        if (checkingPassword) return;

        syncEntry?.update({ busy: true });
        try {
            const auth = await getAuthStatus();
            if (!auth.authRequired || auth.authenticated) {
                openSyncPanel();
                return;
            }

            clearStoredSyncPassword();
            openPasswordModal();
        } catch (error) {
            if (error.status === 401) {
                clearStoredSyncPassword();
                openPasswordModal();
                return;
            }

            window.RPHubUI.toast(error.message || '连接失败，请稍后重试。', { kind: 'error' });
        } finally {
            updateButtonState();
        }
    }

    function ensureModal() {
        if (modalRoot) return;

        modalRoot = document.createElement('div');
        modalRoot.className = 'rp-sync-modal';
        modalRoot.innerHTML = `
            <div class="rp-sync-modal__backdrop"></div>
            <div class="rp-sync-modal__panel compact-modal-panel">
                <div class="rp-sync-modal__header editor-modal-header">
                    <h3 class="rp-sync-modal__title">云同步</h3>
                    <button type="button" class="rp-sync-modal__close modal-close-button" aria-label="关闭"><svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg></button>
                </div>
                <div class="rp-sync-main-actions">
                    <button type="button" class="rp-sync-action-button" data-action="pull">下载</button>
                    <button type="button" class="rp-sync-action-button is-primary" data-action="push">快速上传</button>
                    <button type="button" class="rp-sync-action-button" data-action="push-full">完整上传</button>
                </div>
                <p class="rp-sync-modal__status">请选择上传或下载。</p>
                <div class="rp-sync-progress">
                    <div class="rp-sync-progress__bar"></div>
                </div>
                <div class="rp-sync-progress__value">0%</div>
                <details class="rp-sync-update-details">
                    <summary>程序更新</summary>
                    <div class="rp-sync-update-body">
                        <p class="rp-sync-choice__desc">只显示 RP-Hub 官方正式版。</p>
                        <div class="rp-sync-version-fields">
                            <label>
                                <span>目标版本</span>
                                <div class="rp-sync-version-picker">
                                    <button type="button" class="rp-sync-version-button" data-action="app-update-version-button">最新版</button>
                                    <div class="rp-sync-version-menu" data-action="app-update-version-menu"></div>
                                </div>
                            </label>
                        </div>
                        <div class="rp-sync-inline-actions">
                            <button type="button" class="rp-sync-modal__button modal-secondary-button" data-action="app-update-check">检查更新</button>
                            <button type="button" class="rp-sync-modal__button modal-primary-button" data-action="app-update-apply">立即更新</button>
                            <button type="button" class="rp-sync-modal__button modal-secondary-button" data-action="app-update-rollback">回退上一版</button>
                        </div>
                    </div>
                </details>
                <details class="rp-sync-update-details">
                    <summary>测试版更新</summary>
                    <div class="rp-sync-update-body">
                        <p class="rp-sync-choice__desc" data-role="self-update-info">从分发站获取测试版，设置 CF_API_TOKEN 后可直接更新。</p>
                        <div class="rp-sync-version-fields">
                            <label>
                                <span>目标版本</span>
                                <div class="rp-sync-version-picker">
                                    <button type="button" class="rp-sync-version-button" data-action="self-update-version-button">最新版</button>
                                    <div class="rp-sync-version-menu" data-action="self-update-version-menu"></div>
                                </div>
                            </label>
                        </div>
                        <div class="rp-sync-inline-actions">
                            <button type="button" class="rp-sync-modal__button modal-secondary-button" data-action="self-update-check">检查更新</button>
                            <button type="button" class="rp-sync-modal__button modal-primary-button" data-action="self-update-apply">立即更新</button>
                            <button type="button" class="rp-sync-modal__button modal-secondary-button" data-action="self-update-rollback">回退上一版</button>
                        </div>
                    </div>
                </details>
            </div>
        `;

        document.body.appendChild(modalRoot);
        modalStatus = modalRoot.querySelector('.rp-sync-modal__status');
        modalProgressBar = modalRoot.querySelector('.rp-sync-progress__bar');
        modalProgressValue = modalRoot.querySelector('.rp-sync-progress__value');
        pullButton = modalRoot.querySelector('[data-action="pull"]');
        pushButton = modalRoot.querySelector('[data-action="push"]');
        pushFullButton = modalRoot.querySelector('[data-action="push-full"]');
        appUpdateCheckButton = modalRoot.querySelector('[data-action="app-update-check"]');
        appUpdateApplyButton = modalRoot.querySelector('[data-action="app-update-apply"]');
        appUpdateRollbackButton = modalRoot.querySelector('[data-action="app-update-rollback"]');
        selfUpdateCheckButton = modalRoot.querySelector('[data-action="self-update-check"]');
        selfUpdateApplyButton = modalRoot.querySelector('[data-action="self-update-apply"]');
        selfUpdateRollbackButton = modalRoot.querySelector('[data-action="self-update-rollback"]');
        selfUpdateInfo = modalRoot.querySelector('[data-role="self-update-info"]');
        selfUpdateVersionButton = modalRoot.querySelector('[data-action="self-update-version-button"]');
        selfUpdateVersionMenu = modalRoot.querySelector('[data-action="self-update-version-menu"]');
        appUpdateVersionButton = modalRoot.querySelector('[data-action="app-update-version-button"]');
        appUpdateVersionMenu = modalRoot.querySelector('[data-action="app-update-version-menu"]');
        closeButton = modalRoot.querySelector('.rp-sync-modal__close');

        modalRoot.querySelector('.rp-sync-modal__backdrop').addEventListener('click', () => closeModal());
        pullButton.addEventListener('click', () => pullFromServer().catch(() => { }));
        pushButton.addEventListener('click', () => pushToServer('fast').catch(() => { }));
        pushFullButton.addEventListener('click', () => pushToServer('full').catch(() => { }));
        appUpdateCheckButton.addEventListener('click', () => checkAppUpdate().catch(() => { }));
        appUpdateApplyButton.addEventListener('click', () => applyAppUpdate().catch(() => { }));
        appUpdateRollbackButton.addEventListener('click', () => rollbackAppUpdate().catch(() => { }));
        selfUpdateCheckButton.addEventListener('click', () => checkSelfUpdate().catch(() => { }));
        selfUpdateApplyButton.addEventListener('click', () => applySelfUpdate().catch(() => { }));
        selfUpdateRollbackButton.addEventListener('click', () => rollbackSelfUpdate().catch(() => { }));
        for (const [button, menu] of [[appUpdateVersionButton, appUpdateVersionMenu], [selfUpdateVersionButton, selfUpdateVersionMenu]]) {
            button.addEventListener('click', () => {
                if (!state.syncing) menu.classList.toggle('is-open');
            });
        }
        document.addEventListener('click', (event) => {
            if (!modalRoot?.contains(event.target)) return;
            const picker = event.target.closest('.rp-sync-version-picker');
            modalRoot.querySelectorAll('.rp-sync-version-menu.is-open').forEach((menu) => {
                if (menu.parentElement !== picker) menu.classList.remove('is-open');
            });
        });
        if (closeButton) closeButton.addEventListener('click', closeModal);
    }

    function rememberSyncFocus() {
        const active = document.activeElement;
        if (!modalRoot?.contains(active) && !passwordModalRoot?.contains(active)) syncReturnFocus = active;
    }

    // 测试版：外壳从分发端取发布包部署到本站；站点没设置 CF_API_TOKEN 时改为下载部署包。
    async function runSelfUpdateTask(task) {
        if (state.syncing) return;
        state.syncing = true;
        updateButtonState();
        openModal();
        setActionButtonsDisabled(true);
        try {
            await task();
        } catch (error) {
            updateProgress(100, error.message || '操作失败，请稍后重试。');
        } finally {
            state.syncing = false;
            setActionButtonsDisabled(false);
            updateButtonState();
        }
    }

    function reloadAfterDeploy(text) {
        updateProgress(100, `${text}约 30 秒后生效，页面将自动刷新。`);
        setTimeout(() => location.reload(), 40_000);
    }

    function checkSelfUpdate() {
        return runSelfUpdateTask(async () => {
            updateProgress(20, '正在检查更新…');
            selfUpdateStatus = await postSync({ action: 'self-update-status' });
            selfUpdateApplyButton.textContent = selfUpdateStatus.selfDeploy ? '立即更新' : '下载部署包';
            const current = selfUpdateStatus.current;
            const formatLabel = (version, index) => [index === 0 ? `最新版：${version.tag}` : version.tag,
                version.publishedAt ? new Date(version.publishedAt).toLocaleDateString('zh-CN') : '',
                version.tag === current ? '当前' : ''].filter(Boolean).join(' · ');
            renderVersionPicker(selfUpdateVersionButton, selfUpdateVersionMenu, selfUpdateStatus.versions, formatLabel, (version) => {
                selfUpdateSelected = version;
                selfUpdateInfo.textContent = version ? `${version.tag}：${version.notes || '暂无更新说明'}` : '暂无测试版。';
            });
            updateProgress(100, selfUpdateStatus.updateAvailable
                ? `发现新版本 ${selfUpdateStatus.latest}，当前版本 ${selfUpdateStatus.current}。`
                : `已是最新版本：${selfUpdateStatus.current}。`);
        });
    }

    async function applySelfUpdate() {
        if (!selfUpdateStatus) await checkSelfUpdate();
        const target = selfUpdateSelected;
        if (!target) return;
        if (!selfUpdateStatus.selfDeploy) {
            if (target.zipUrl) window.open(target.zipUrl, '_blank', 'noopener');
            updateProgress(100, `未设置 CF_API_TOKEN，请下载部署包并上传到 Cloudflare Pages：${target.zipUrl || '暂无下载地址'}`);
            return;
        }
        const confirmed = await openInlineConfirm({
            title: '更新测试版',
            message: `将更新到测试版 ${target.tag}，云同步数据不受影响。`,
            confirmText: '更新'
        });
        if (!confirmed) return;
        await runSelfUpdateTask(async () => {
            await flushAppState();
            updateProgress(30, `正在更新到 ${target.tag}…`);
            const result = await postSync({ action: 'self-update-apply', target: target.tag }, { timeoutMs: 180_000, retryCount: 0 });
            const chatJobs = result.chatJobs?.ready === false ? `后台生成服务安装失败：${result.chatJobs.error}。` : '';
            reloadAfterDeploy(`${chatJobs}测试版 ${result.version} 正在部署，`);
        });
    }

    async function rollbackSelfUpdate() {
        const confirmed = await openInlineConfirm({
            title: '回退上一版',
            message: '将回退到上一次部署的版本，云同步数据不受影响。',
            confirmText: '回退',
            variant: 'danger'
        });
        if (!confirmed) return;
        await runSelfUpdateTask(async () => {
            updateProgress(30, '正在回退…');
            await postSync({ action: 'self-update-rollback' }, { timeoutMs: 120_000, retryCount: 0 });
            reloadAfterDeploy('正在回退，');
        });
    }

    // 换成魔改版的第一步：本站把云端数据转成它的格式。程序由魔改版自己的部署页「更新」这个站点来换，测试版不替别人部署代码。
    async function convertToFork() {
        const confirmed = await openInlineConfirm({
            title: '迁移到魔改版',
            message: '云端数据将转换为魔改版（cy-2-u/rp）格式，测试版数据另存一份；插件、API 预设等魔改版不同步的数据不会转换，仍保留在各设备上。',
            confirmText: '转换'
        });
        if (!confirmed) return;
        await runSelfUpdateTask(async () => {
            await exportForkSnapshot();
            updateProgress(100, '转换完成。请用魔改版的一键部署页更新本站，完成后在每台设备的魔改版里点击「从云端恢复」。');
        });
    }

    // 这个按钮很少用，怕误触，不放同步面板，放在 RPH 设置页最底下「空间管理」里。
    function ensureForkExportEntry() {
        const headings = [...document.querySelectorAll('h4.settings-subheading')];
        if (!headings.length || document.querySelector('[data-action="fork-export"]')) return;
        // 2.0.3 及更早放进上游的「空间管理」；2.0.4 起上游删了这一段，就在设置页最底下自己补一段。
        let section = headings.find((node) => node.textContent.trim() === '空间管理')?.closest('.pt-6');
        const row = document.createElement('div');
        row.className = `flex items-center justify-between gap-3 text-xs text-gray-500${section ? ' mt-6' : ''}`;
        row.innerHTML = '<span>迁移到魔改版（cy-2-u/rp）</span><button type="button" class="settings-action flex-shrink-0 whitespace-nowrap" data-action="fork-export">转换数据</button>';
        row.lastChild.addEventListener('click', () => convertToFork().catch(() => { }));
        if (!section) {
            const last = headings[headings.length - 1].closest('.pt-6');
            if (!last?.parentElement) return;
            section = document.createElement('div');
            section.className = 'pt-6 border-t border-gray-100 mt-6';
            last.parentElement.appendChild(section);
        }
        section.appendChild(row);
    }

    // 上游 2.0.4 起的「备份与转移」是传到原作者服务器的云端备份。只留「下载备份」，给从官方 RP-Hub 搬过来的人用；
    // 「上传备份」会把这个站的数据送到原作者那里，藏掉。
    function ensureCloudBackupEntry() {
        const heading = [...document.querySelectorAll('h4.settings-subheading')].find((node) => node.textContent.trim() === '备份与转移');
        const grid = heading?.parentElement.querySelector('.grid');
        if (!grid || grid.dataset.rphCloudRestore) return;
        grid.dataset.rphCloudRestore = '1';
        grid.classList.replace('grid-cols-2', 'grid-cols-1');
        for (const button of grid.children) if (button.textContent.includes('上传备份')) button.hidden = true;
        grid.insertAdjacentHTML('afterend', '<p class="mt-3 text-xs text-gray-500">从官方 RP-Hub 迁移：在官方设置页点击「上传备份」获取密钥，再在这里点击「下载备份」输入，角色卡和聊天记录会合并到本机。</p>');
    }

    // 「后台生成」：只记在本机。开着时模块管理把外壳自带的 DB/chat-background.js 当内置模块加载，所以打开要刷新一次。
    const CHAT_BACKGROUND_KEY = 'rp_hub_sync_chat_background_v1';

    async function toggleChatBackground(input) {
        if (!input.checked) {
            localStorage.setItem(CHAT_BACKGROUND_KEY, '0');
            return;
        }
        const service = await fetch('/api/rp-chat-jobs', { cache: 'no-store' }).then((response) => response.json()).catch(() => null);
        if (service?.available !== true) {
            input.checked = false;
            window.RPHubUI.toast(service ? '站点未安装后台生成服务，请新建令牌后到分发站「一键部署」重新部署' : '网络连接失败，请稍后重试', { kind: 'error', duration: 6000 });
            return;
        }
        localStorage.setItem(CHAT_BACKGROUND_KEY, '1');
        window.RPHubUI.toast('已开启，页面即将刷新', { kind: 'success' });
        // 先把脚本下进浏览器缓存：刷新后模块管理最多等 3 秒就挂载页面，网慢时现下会赶不上。
        await Promise.all([flushAppState(), fetch(globalThis.RPH_CHAT_BACKGROUND_URL, { credentials: 'omit' })]).catch(() => { });
        setTimeout(() => location.reload(), 800);
    }

    // 开关放进设置页「高级设置」的原生开关里；上游改版找不到时，在设置页最底下自己补一段。
    function ensureChatBackgroundToggle() {
        let row = document.querySelector('[data-rph-chat-background]');
        if (!row) {
            const title = [...document.querySelectorAll('.settings-card__title')].find((node) => node.textContent.trim() === '高级设置');
            let grid = title?.closest('.settings-card')?.querySelector('.settings-toggle-row')?.parentElement;
            if (!grid) {
                const last = [...document.querySelectorAll('h4.settings-subheading')].pop()?.closest('.pt-6');
                if (!last?.parentElement) return;
                grid = document.createElement('div');
                grid.className = 'pt-6 border-t border-gray-100 mt-6';
                last.parentElement.appendChild(grid);
            }
            row = document.createElement('label');
            row.className = 'settings-toggle-row group';
            row.dataset.rphChatBackground = '';
            // 指明这一行对应的是开关：不写的话，点文字会点到行里排在前面的「后台任务」按钮。
            row.htmlFor = 'rph-chat-background-toggle';
            row.innerHTML = '<span class="text-sm font-medium text-gray-600 group-hover:text-gray-900 transition-colors">后台生成</span><div class="relative inline-flex flex-none items-center"><input id="rph-chat-background-toggle" type="checkbox" class="settings-toggle-input sr-only"><div class="settings-toggle"></div></div>';
            const input = row.querySelector('input');
            input.checked = localStorage.getItem(CHAT_BACKGROUND_KEY) === '1';
            input.addEventListener('change', () => toggleChatBackground(input));
            grid.appendChild(row);
        }
        // 后台生成在跑时，开关旁给个按钮看待补收的任务；按钮在 label 里，点它不切换开关。
        if (globalThis.RPH_CHAT_BACKGROUND_PANEL && !row.querySelector('button')) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'settings-action ml-auto flex-shrink-0 whitespace-nowrap';
            button.textContent = '后台任务';
            button.addEventListener('click', (event) => {
                event.preventDefault();
                globalThis.RPH_CHAT_BACKGROUND_PANEL();
            });
            row.firstChild.after(button);
        }
    }

    function decorateSettingsView() {
        ensureChatBackgroundToggle();
        ensureForkExportEntry();
        ensureCloudBackupEntry();
    }

    // 只在某个页面（设置页、角色卡管理）打开时观察页面变化，离开就停，不影响聊天时的性能。
    function watchView(name, decorate) {
        let observer = null;
        const start = setInterval(() => {
            const proxy = getVueProxy();
            if (!proxy || !globalThis.Vue?.watch) return;
            clearInterval(start);
            globalThis.Vue.watch(() => proxy.currentView, (view) => {
                observer?.disconnect();
                observer = null;
                if (view !== name) return;
                decorate();
                observer = new MutationObserver(decorate);
                observer.observe(document.getElementById('app'), { childList: true, subtree: true });
            }, { immediate: true });
        }, 1000);
    }

    function returnSyncFocus() {
        if (syncReturnFocus?.isConnected && syncReturnFocus.getClientRects().length) syncReturnFocus.focus();
        syncReturnFocus = null;
    }

    function openModal() {
        rememberSyncFocus();
        ensureModal();
        hideFloat();
        modalRoot.classList.add('is-open');
        updateProgress(state.progress, state.statusText || '请选择上传或下载。');
        setActionButtonsDisabled(state.syncing);
        if (!modalRoot.contains(document.activeElement)) closeButton?.focus();
    }

    // 后台上传时也能关，关了进度显示在悬浮条上
    function closeModal() {
        if ((state.syncing && !state.background) || !modalRoot) return;
        modalRoot.classList.remove('is-open');
        returnSyncFocus();
        if (state.background) showFloat({ text: `上传中… ${Math.round(state.progress)}%`, progress: state.progress });
    }

    // ---- 万相广场的卡有新版本：打开角色卡管理时自动查（每天最多一次），点右上角的「检查更新」马上查全部，
    // 点卡片上的「检查更新」只查那一张（认不出对应广场上哪张时自己选）；
    // 点「更新」在内嵌的万相广场打开那张卡，在那里点「导入」就原地换成新版，聊天记录不动 ----
    const CARD_UPDATES_KEY = 'rp_hub_card_updates_v1';
    const CARD_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
    // 本机和广场的时钟可能差几分钟：导入前后 10 分钟内的改动不算更新。
    const CARD_CLOCK_SLACK_MS = 10 * 60 * 1000;
    const CARD_UPDATE_BATCH = 5;
    const REFRESH_ICON = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>';
    const seenCardActions = new WeakSet();
    let cardUpdates = null;
    let cardCheck = null;
    let pendingCardUpdate = null;
    let cardCleanup = null;

    function readCardUpdates() {
        if (!cardUpdates) {
            try { cardUpdates = JSON.parse(localStorage.getItem(CARD_UPDATES_KEY)); } catch (_) { /* 读不到就重新查 */ }
            if (!cardUpdates?.cards) cardUpdates = { checkedAt: 0, cards: {} };
        }
        return cardUpdates;
    }

    function saveCardUpdates(next) {
        cardUpdates = next;
        try { localStorage.setItem(CARD_UPDATES_KEY, JSON.stringify(next)); } catch (_) { /* storage full or blocked */ }
    }

    function cleanDeletedCards(chars) {
        const state = readCardUpdates(), ids = new Set(chars.map(char => char.uuid));
        const missing = [...new Set([...Object.keys(state.cards), ...(state.backups || [])])].filter(id => !ids.has(id));
        if (!missing.length || cardCleanup || globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS) return;
        cardCleanup = (async () => {
            const index = await window.RPHubStorage.getStoredValue('character_index');
            if (!Array.isArray(index?.order)) return;
            const deleted = missing.filter(id => !index.order.includes(id));
            for (const id of deleted) await window.RPHubStorage.deleteScopedStoredValue('card_backup', id);
            if (!deleted.length) return;
            const latest = readCardUpdates();
            for (const id of deleted) delete latest.cards[id];
            latest.backups = (latest.backups || []).filter(id => !deleted.includes(id));
            saveCardUpdates(latest);
        })().catch(error => window.RPHubUI.toast(`清理角色卡留底失败：${error.message}`))
            .finally(() => { cardCleanup = null; });
    }

    // 从广场下载的卡，头像就是广场给的 PNG：紧跟在 IHDR 后面的是存卡片数据的 tEXt「chara」块。
    function isForumDownload(char) {
        const prefix = 'data:image/png;base64,';
        if (typeof char?.avatar !== 'string' || !char.avatar.startsWith(prefix) || !Number.isFinite(char.createdAt)) return false;
        try { return atob(char.avatar.slice(prefix.length, prefix.length + 64)).slice(37, 47) === 'tEXtchara\0'; } catch (_) { return false; }
    }

    // 广场上的卡在本机导入（或上次原地更新）之后改过，而且本机还没有改过之后再导入的同名卡。
    function isOutdated(char, entry, chars) {
        return Boolean(entry) && !(entry.ignoredId === entry.id && entry.ignoredAt === entry.updatedAt) && entry.updatedAt > Math.max(char.createdAt, entry.syncedAt || 0) + CARD_CLOCK_SLACK_MS
            && !chars.some((other) => other.name === char.name && other.createdAt > entry.updatedAt);
    }

    function outdatedCards() {
        const { cards } = readCardUpdates();
        const chars = getVueProxy()?.characters || [];
        return chars.filter((char) => isOutdated(char, cards[char.uuid], chars)).map((char) => ({ char, ...cards[char.uuid] }));
    }

    // 本机的卡对应广场上哪张：认出过或选过的那张（作者改卡后要重新审核，审核期间搜不到就先不变）
    // → 导入前就有、简介和作者备注都一样的那张 → 导入前就有的唯一一张同名卡。
    function matchForumCard(char, found, known) {
        if (known) return found.find((card) => card.id === known.id);
        const before = found.filter((card) => card.createdAt <= char.createdAt + CARD_CLOCK_SLACK_MS);
        return before.find((card) => card.same) || (before.length === 1 ? before[0] : undefined);
    }

    // 万相广场的地址跟着官方页面走（2.0.6 和 2.0.7 的域名不一样）；页面上没有广场时用新域名。
    function forumOrigin() {
        try { return new URL(getVueProxy()?.squareUrl).origin; } catch (_) { return 'https://rphforum.sta1n.cn'; }
    }

    // 广场没开跨域，由本站代查同名的卡；每张卡的结果是同名卡的列表，查不到那张时是 null。
    async function searchForumCards(chars) {
        const { results } = await postSync({ action: 'forum-cards', forum: forumOrigin(), cards: chars.map((char) => (
            { name: char.name, description: char.description, creatorNotes: char.creator_notes })) },
        { retryCount: 0, keepPasswordOnAuthError: true });
        return results || [];
    }

    // 每天自动查一次，点右上角「检查更新」时（force）马上查；正在查就等这次查完。
    function checkCardUpdates(force) {
        const chars = getVueProxy()?.characters || [];
        if (!cardCheck && chars.length && (force || Date.now() - readCardUpdates().checkedAt >= CARD_UPDATE_INTERVAL_MS)) {
            cardCheck = queryCardUpdates(chars.filter(isForumDownload)).finally(() => {
                cardCheck = null;
                decorateCharactersView();
            });
        }
        return cardCheck || Promise.resolve();
    }

    // 本站接口或广场暂时不可用时，之前查到的照旧显示，并报错给「检查更新」。
    async function queryCardUpdates(chars) {
        const state = readCardUpdates();
        const cards = { ...state.cards };
        let failed = false;
        try {
            for (let index = 0; index < chars.length; index += CARD_UPDATE_BATCH) {
                const batch = chars.slice(index, index + CARD_UPDATE_BATCH);
                const results = await searchForumCards(batch);
                batch.forEach((char, offset) => {
                    const known = state.cards[char.uuid];
                    if (!Array.isArray(results[offset])) failed = true;
                    const match = matchForumCard(char, results[offset] || [], known);
                    const entry = match ? { ...known, id: match.id, updatedAt: match.updatedAt } : known;
                    if (entry) cards[char.uuid] = entry;
                });
            }
        } catch (error) {
            saveCardUpdates({ ...state, checkedAt: Date.now() });
            throw error;
        }
        saveCardUpdates({ ...state, checkedAt: Date.now(), cards });
        if (failed) throw new Error('万相广场暂时不可用');
    }

    // 在 RP-Hub 内嵌的万相广场里打开这张卡；离开广场之前在那里导入同名的卡，就原地更新这张卡。
    // 页面上没有万相广场时开新标签页，只能手动导入。
    async function openCardUpdate(char, id) {
        const url = `${forumOrigin()}/card/${encodeURIComponent(id)}`;
        const proxy = getVueProxy();
        if (!proxy || !('squareUrl' in proxy)) return void window.open(url, '_blank', 'noopener');
        if (proxy.currentView !== 'square') {
            proxy.currentView = 'square';
            await globalThis.Vue.nextTick(); // 切到广场时官方会把地址换回广场首页，等它换完再改成这张卡
        }
        proxy.squareUrl = `${url}?t=${Date.now()}`;
        pendingCardUpdate = { uuid: char.uuid, name: char.name };
        const stop = globalThis.Vue.watch(() => proxy.currentView, (view) => {
            if (view === 'square') return;
            pendingCardUpdate = null;
            stop();
        });
        window.RPHubUI.toast('在万相广场点「导入」即可更新，聊天记录保留');
    }

    // 状态栏的数值是剧情进度，接着用；作者新版里新加的变量（包括对象里新加的项）用作者给的初始值。
    function withNewVariables(state, initial) {
        const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
        if (state === undefined) return structuredClone(initial);
        if (!isObject(state) || !isObject(initial)) return state;
        const next = { ...state };
        for (const key of Object.keys(initial)) next[key] = withNewVariables(state[key], initial[key]);
        return next;
    }

    // 分块更新和回退上一版功能参考 MyRP v1.24.5（作者 chenyifeiai）。
    function* pngImageChunks(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let offset = 8;
        while (offset + 12 <= bytes.length) {
            const end = offset + view.getUint32(offset) + 12;
            if (end > bytes.length) throw new Error('PNG 数据不完整');
            const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
            if (!['tEXt', 'zTXt', 'iTXt'].includes(type)) yield bytes.subarray(offset, end);
            offset = end;
        }
        if (offset !== bytes.length) throw new Error('PNG 数据不完整');
    }

    function sameCover(avatar, buffer) {
        const prefix = 'data:image/png;base64,';
        if (typeof avatar !== 'string' || !avatar.startsWith(prefix)) return false;
        try {
            const decoded = atob(avatar.slice(prefix.length)), first = new Uint8Array(decoded.length), second = new Uint8Array(buffer);
            for (let i = 0; i < decoded.length; i++) first[i] = decoded.charCodeAt(i);
            for (let i = 0; i < 8; i++) if (first[i] !== second[i]) return false;
            const a = pngImageChunks(first), b = pngImageChunks(second);
            for (;;) {
                const left = a.next(), right = b.next();
                if (left.done || right.done) return left.done && right.done;
                if (left.value.length !== right.value.length) return false;
                for (let i = 0; i < left.value.length; i++) if (left.value[i] !== right.value[i]) return false;
            }
        } catch (_) { return false; }
    }

    function mergeTemplateRuntime(templates, current, byId = false) {
        const oldTemplates = [...(current || [])];
        return templates.map((next) => {
            const index = oldTemplates.findIndex(template => byId ? template.id === next.id : template.name === next.name);
            if (index < 0) return next;
            const [old] = oldTemplates.splice(index, 1);
            const keep = (state) => withNewVariables(state, next.initialVariableState);
            return { ...next, id: old.id, variableState: keep(old.variableState), changeLog: old.changeLog,
                runtimeByCharacter: Object.fromEntries(Object.entries(old.runtimeByCharacter || {}).map(([scope, runtime]) => (
                    [scope, { ...runtime, variableState: keep(runtime?.variableState) }]))) };
        });
    }

    const cloneCardValue = (value) => value === null || typeof value !== 'object' ? value : JSON.parse(JSON.stringify(value));

    async function updateCardInPlace(char, data, buffer, selected, fromForum) {
        const cards = window.RPHubCardUtils, ui = window.RPHubUiTemplateUtils, config = window.RPHubConfig;
        const imported = cards.parseImportedCharacterCard(data);
        const changes = {};
        if (selected.setting) Object.assign(changes, { name: imported.name, description: imported.description,
            personality: imported.personality, creator_notes: imported.creator_notes });
        if (selected.greeting) changes.first_mes = imported.first_mes;
        if (selected.world) changes.worldInfo = imported.worldInfoEntries.map((entry) => cards.normalizeWorldInfoEntry({ ...entry, scope: 'character' },
            { systemNames: config.systemWorldInfoNames })).filter((entry) => entry.scope !== 'global');
        if (selected.regex) changes.regexScripts = imported.regexScripts.map((script) => cards.normalizeImportedRegexScript({ ...script, scope: 'character' },
            { fallbackScope: 'character', systemNames: config.systemRegexNames })).filter((script) => script.scope !== 'global');
        if (selected.templates) changes.uiTemplates = mergeTemplateRuntime(imported.uiTemplates.map((template) => (
            ui.normalizeUiTemplate({ ...ui.sanitizeUiTemplateImportEntry(template), id: window.RPHubUtils.generateUUID(), scope: 'character' })
        )), char.uiTemplates);
        if (selected.cover && buffer && !sameCover(char.avatar, buffer)) changes.avatar = await cards.blobToDataUrl(new Blob([buffer], { type: 'image/png' }));
        if (!Object.keys(changes).length) throw new Error('所选内容没有变化');
        await flushAppState();
        const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, cloneCardValue(char[key])]));
        const backup = { fields: { ...previous } };
        if (fromForum) backup.syncedAt = readCardUpdates().cards[char.uuid]?.syncedAt || 0;
        const storage = window.RPHubStorage;
        const oldBackup = await storage.getScopedStoredValue('card_backup', char.uuid);
        const state = readCardUpdates();
        state.backups ||= [];
        if (!state.backups.includes(char.uuid)) state.backups.push(char.uuid);
        saveCardUpdates(state);
        await storage.setScopedStoredValue('card_backup', char.uuid, backup);
        try {
            Object.assign(char, changes);
            await flushAppState();
        } catch (error) {
            Object.assign(char, previous);
            try {
                await flushAppState();
                if (oldBackup === undefined) await storage.deleteScopedStoredValue('card_backup', char.uuid);
                else await storage.setScopedStoredValue('card_backup', char.uuid, oldBackup);
            } catch (_) { /* 保存失败时保留备份 */ }
            throw error;
        }
        if (fromForum) {
            const state = readCardUpdates();
            if (state.cards[char.uuid]) state.cards[char.uuid].syncedAt = Date.now();
            saveCardUpdates(state);
        }
    }

    async function rollbackCard(char) {
        const storage = window.RPHubStorage;
        const backup = await storage.getScopedStoredValue('card_backup', char.uuid);
        if (!backup) throw new Error('暂无上一版');
        if (!await window.RPHubUI.confirm({ title: '回退上一版', message: `将「${char.name}」回退到上一版。`, confirmText: '回退' })) return;
        await flushAppState();
        const previous = Object.fromEntries(Object.keys(backup.fields).map((key) => [key, cloneCardValue(char[key])]));
        const changes = { ...backup.fields };
        if (changes.uiTemplates) changes.uiTemplates = mergeTemplateRuntime(changes.uiTemplates, char.uiTemplates, true);
        try {
            Object.assign(char, changes);
            await flushAppState();
        } catch (error) {
            Object.assign(char, previous);
            await flushAppState().catch(() => {});
            throw error;
        }
        await storage.deleteScopedStoredValue('card_backup', char.uuid);
        const state = readCardUpdates();
        state.backups = (state.backups || []).filter(id => id !== char.uuid);
        if (Object.hasOwn(backup, 'syncedAt') && state.cards[char.uuid]) {
            state.cards[char.uuid].syncedAt = backup.syncedAt;
        }
        saveCardUpdates(state);
        window.RPHubUI.toast('已回退上一版', { kind: 'success' });
        decorateCharactersView();
    }

    // 官方样式的开关（默认打开）：label 里依次是藏起来的勾选框、开关的样子、文字。
    function toggleRow(label, className = 'rph-ui-check') {
        const row = document.createElement('label'); row.className = className;
        const input = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'settings-toggle-input sr-only', checked: true });
        const track = document.createElement('span'); track.className = 'settings-toggle';
        row.append(input, track, document.createTextNode(label));
        return { row, input };
    }

    function chooseCardParts() {
        return new Promise((resolve) => {
            let selected = null;
            window.RPHubUI.openModal({ title: '更新角色卡', size: 'sm', onClose: () => resolve(selected), render(body, modal) {
                const options = [['setting', '设定'], ['world', '世界书'], ['regex', '正则'],
                    ['templates', '状态栏'], ['cover', '封面'], ['greeting', '开场白']];
                const group = document.createElement('div'); group.className = 'rph-ui-checks';
                for (const [key, label] of options) {
                    const { row, input } = toggleRow(label);
                    input.dataset.cardPart = key;
                    group.appendChild(row);
                }
                body.appendChild(group);
                const actions = document.createElement('div'); actions.className = 'rph-ui-actions';
                const cancel = actionButton('取消', 'secondary', () => modal.close());
                const accept = actionButton('更新', 'primary', () => {
                    const inputs = [...body.querySelectorAll('[data-card-part]')];
                    if (!inputs.some((input) => input.checked)) return window.RPHubUI.toast('请选择更新内容');
                    selected = Object.fromEntries(inputs.map((input) => [input.dataset.cardPart, input.checked]));
                    modal.close();
                });
                actions.append(cancel, accept); body.appendChild(actions);
            } });
        });
    }

    async function updateFromFile(char, file) {
        const bytes = await file.arrayBuffer(), header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8));
        const png = header.length === 8 && header.every((byte, i) => byte === [137, 80, 78, 71, 13, 10, 26, 10][i]);
        let data;
        try { data = png ? window.RPHubCardUtils.parsePngCharacterData(bytes).data : JSON.parse(new TextDecoder().decode(bytes)); }
        catch (_) { throw new Error('这个文件不是角色卡'); }
        const name = (data?.data || data)?.name || (data?.data || data)?.char_name;
        if (typeof name !== 'string' || !name.trim()) throw new Error('这个文件不是角色卡');
        const selected = await chooseCardParts();
        if (!selected) return;
        await updateCardInPlace(char, data, png ? bytes : null, selected, false);
        window.RPHubUI.toast(`已更新「${char.name}」`, { kind: 'success' });
        decorateCharactersView();
    }

    function cardLocalActions(body, char) {
        const actions = document.createElement('div'); actions.className = 'rph-ui-actions';
        const file = document.createElement('input'); file.type = 'file'; file.accept = '.png,.json,application/json,image/png'; file.hidden = true;
        const showError = (error) => window.RPHubUI.toast(`操作失败：${error?.message || '请重试'}`, { kind: 'error' });
        const local = actionButton('本地更新', 'secondary', () => file.click());
        const rollback = actionButton('回退上一版', 'secondary', () => rollbackCard(char).then(refreshBackup).catch(showError));
        rollback.disabled = true;
        const refreshBackup = () => window.RPHubStorage.getScopedStoredValue('card_backup', char.uuid).then((backup) => { rollback.disabled = !backup; });
        file.addEventListener('change', () => {
            const selected = file.files[0]; file.value = '';
            if (selected) updateFromFile(char, selected).then(refreshBackup).catch(showError);
        });
        refreshBackup().catch(showError);
        actions.append(local, rollback, file); body.appendChild(actions);
    }

    // 从「更新」打开的广场里导入同名的卡：不新建角色卡，原地更新；别的导入照旧交给官方。
    // 在捕获阶段先于官方的监听处理，处理了就拦下，并替官方给广场回导入结果。
    window.addEventListener('message', (event) => {
        const target = pendingCardUpdate;
        const { type, requestId, buffer } = event.data || {};
        if (!target || type !== 'RPH_FORUM_IMPORT_CARD' || event.origin !== forumOrigin()) return;
        if (![...document.querySelectorAll('iframe')].some((frame) => frame.contentWindow === event.source)) return;
        if (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId) || !(buffer instanceof ArrayBuffer)) return;
        let data;
        try { data = window.RPHubCardUtils.parsePngCharacterData(buffer).data; } catch (_) { return; }
        const char = getVueProxy()?.characters?.find((item) => item.uuid === target.uuid);
        if (!char || String((data?.data || data)?.name || '').trim() !== target.name) return;
        event.stopImmediatePropagation();
        const reply = (result) => event.source.postMessage({ type: 'RPHUB_IMPORT_RESULT', requestId, ...result }, event.origin);
        if (target.busy) return reply({ error: '正在更新，请稍后重试' });
        target.busy = true;
        chooseCardParts().then((selected) => {
            if (!selected) { reply({ error: '已取消更新' }); return false; }
            return updateCardInPlace(char, data, buffer, selected, true).then(() => true);
        }).then((updated) => {
            if (!updated) return;
            if (pendingCardUpdate === target) pendingCardUpdate = null;
            reply({ name: char.name });
            window.RPHubUI.toast(`已更新「${char.name}」`, { kind: 'success' });
            decorateCharactersView();
        }, (error) => reply({ error: `更新失败：${error?.message || '请重试'}` })).finally(() => { target.busy = false; });
    }, true);

    function formatDay(time) {
        const date = new Date(time);
        return date.toLocaleDateString('zh-CN', { ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), month: 'long', day: 'numeric' });
    }

    function actionButton(label, kind, onClick) {
        const button = window.RPHubUI.button(label, kind);
        button.addEventListener('click', onClick);
        return button;
    }

    // 弹窗里的列表：每行一个标题、一行灰字，右边一个按钮或一段灰字。
    function updateList(items) {
        const list = document.createElement('div');
        list.className = 'rph-ui-list';
        for (const [title, detail, action] of items) {
            const row = document.createElement('div');
            row.className = 'rph-ui-row';
            row.innerHTML = '<div class="rph-ui-row-main"><div></div><div class="rph-ui-muted"></div></div><div class="rph-ui-row-actions"></div>';
            const [main, muted] = row.firstChild.children;
            main.textContent = title;
            muted.textContent = detail;
            row.lastChild.append(typeof action === 'string' ? Object.assign(document.createElement('span'), { className: 'rph-ui-muted', textContent: action }) : action);
            list.appendChild(row);
        }
        return list;
    }

    // 弹窗开头的一行灰字：先显示「正在检查…」，查完换成结果。
    function openCheckModal(title, check) {
        window.RPHubUI.openModal({ title, size: 'sm', render(body, modal) {
            const note = Object.assign(document.createElement('div'), { className: 'rph-ui-muted', textContent: '正在检查…' });
            body.appendChild(note);
            check(body, note, modal).catch((error) => { note.textContent = `检查失败：${error.message}`; });
        } });
    }

    // 右上角的「检查更新」：先查一次全部，再列出有新版本的卡；查不成时也列出之前查到的。
    function ignoreCardUpdate(char) {
        const state = readCardUpdates(), entry = state.cards[char.uuid];
        if (entry) { entry.ignoredId = entry.id; entry.ignoredAt = entry.updatedAt; saveCardUpdates(state); }
        decorateCharactersView();
    }

    function openCardUpdates() {
        openCheckModal('角色卡更新', async (body, note, modal) => {
            const error = await checkCardUpdates(true).then(() => null, (failure) => failure);
            const { row: filter, input: onlyUpdates } = toggleRow('只看有更新的卡', 'rph-ui-check rph-ui-field');
            const list = document.createElement('div');
            const show = () => {
                const outdated = new Map(outdatedCards().map((item) => [item.char.uuid, item]));
                const chars = getVueProxy()?.characters || [];
                const items = onlyUpdates.checked ? chars.filter((char) => outdated.has(char.uuid)) : chars;
                note.textContent = error ? `检查失败：${error.message}` : outdated.size ? '' : '已是最新版本';
                list.replaceChildren(updateList(items.map((char) => {
                    const entry = outdated.get(char.uuid);
                    const buttons = document.createElement('div'); buttons.className = 'rph-ui-row-actions';
                    if (entry) buttons.append(actionButton('更新', 'primary', () => { modal.close(); openCardUpdate(char, entry.id); }),
                        actionButton('忽略', 'secondary', () => { ignoreCardUpdate(char); show(); }));
                    else buttons.append(actionButton('管理', 'secondary', () => { modal.close(); openCardCheck(char.uuid); }));
                    return [char.name, entry ? `万相广场 ${formatDay(entry.updatedAt)}更新` : '暂无更新', buttons];
                })));
            };
            onlyUpdates.addEventListener('change', show);
            body.append(filter, list); show();
        });
    }

    // 卡片上的「检查更新」：只查这一张。认出来就说有没有新版本；广场上有几张同名卡时都列出来（新上传的在前），
    // 可以选对应的一张，选过的记住，以后按它检查和更新。
    function openCardCheck(uuid) {
        const find = () => (getVueProxy()?.characters || []).find((item) => item.uuid === uuid);
        openCheckModal('检查更新', async (body, note, modal) => {
            const target = find();
            if (!target) return modal.close();
            const results = document.createElement('div'); results.className = 'rph-ui-section'; body.appendChild(results);
            cardLocalActions(body, target);
            if (!isForumDownload(target)) { note.textContent = '这张卡不是从万相广场下载的，无法检查更新'; return; }
            await cardCheck?.catch(() => { /* 等自动检查查完，免得它把这里选的覆盖掉 */ });
            const [found] = await searchForumCards([find()]);
            if (!Array.isArray(found)) throw new Error('万相广场暂时不可用');
            found.sort((a, b) => b.createdAt - a.createdAt);
            const show = () => {
                const char = find();
                if (!char) return modal.close();
                const state = readCardUpdates();
                const match = matchForumCard(char, found, state.cards[uuid]);
                if (match) state.cards[uuid] = { ...state.cards[uuid], id: match.id, updatedAt: match.updatedAt };
                saveCardUpdates(state);
                const outdated = Boolean(match) && isOutdated(char, state.cards[uuid], getVueProxy().characters);
                note.textContent = !found.length ? `万相广场上没有找到「${char.name}」`
                    : !match ? '请选择万相广场上对应的卡'
                        : outdated ? `「${char.name}」有新版本` : `「${char.name}」已是最新版本`;
                results.replaceChildren();
                const rows = found.length > 1 || !match || outdated ? found : [];
                if (rows.length) results.appendChild(updateList(rows.map((card) => [`${formatDay(card.createdAt)}上传`, `${formatDay(card.updatedAt)}更新`,
                    card !== match ? actionButton('选择', 'secondary', () => {
                        const next = readCardUpdates();
                        next.cards[uuid] = { ...next.cards[uuid], id: card.id, updatedAt: card.updatedAt };
                        saveCardUpdates(next);
                        show();
                    }) : outdated ? (() => {
                        const actions = document.createElement('div'); actions.className = 'rph-ui-row-actions';
                        actions.append(actionButton('更新', 'primary', () => { modal.close(); openCardUpdate(char, card.id); }),
                            actionButton('忽略', 'secondary', () => { ignoreCardUpdate(char); show(); }));
                        return actions;
                    })() : '当前'])));
                decorateCharactersView();
            };
            show();
        });
    }

    // 页面上每张卡片是哪个角色：卡片组件带着 char 参数，从 Vue 的组件树里按卡片的根元素找
    // （同一张卡导入两次时头像一模一样，靠图片认不出）。
    function cardOwners() {
        const owners = new Map();
        const walk = (vnode) => {
            const instance = vnode?.component;
            if (instance) {
                if (instance.props?.char?.uuid) owners.set(instance.subTree?.el, instance.props.char.uuid);
                walk(instance.subTree);
            } else if (Array.isArray(vnode?.children)) vnode.children.forEach(walk);
        };
        walk(getVueProxy()?.$?.subTree);
        return owners;
    }

    // 角色卡管理右上角（手机、电脑各一组按钮）在「添加角色卡」那组按钮最前面放「检查更新」，有新版本时带数字；
    // 每张从广场下载的卡，右上角那列按钮（编辑、导出、收藏、删除）里也放一个，只查这一张。没有广场下载的卡就都不放。
    function decorateCharactersView() {
        checkCardUpdates().catch(() => { /* 明天再查，或点「检查更新」 */ });
        const chars = getVueProxy()?.characters || [];
        cleanDeletedCards(chars);
        const forum = chars.some(isForumDownload);
        const count = outdatedCards().length;
        const label = count ? `${count} 张卡可更新` : '检查更新';
        for (const add of document.querySelectorAll('.character-management-header .settings-create-button')) {
            let button = add.parentElement.querySelector('[data-rph-card-updates]');
            if (!forum) {
                button?.remove();
                continue;
            }
            if (!button) {
                button = document.createElement('button');
                button.type = 'button';
                button.className = 'settings-icon-button rph-card-updates';
                button.dataset.rphCardUpdates = '';
                button.innerHTML = `<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">${REFRESH_ICON}</svg><span></span>`;
                button.addEventListener('click', openCardUpdates);
                add.parentElement.prepend(button);
            }
            if (button.title !== label) {
                button.title = label;
                button.setAttribute('aria-label', label);
                button.lastChild.textContent = count || '';
            }
        }
        const fresh = [...document.querySelectorAll('.char-grid-item .character-card-actions')].filter((actions) => !seenCardActions.has(actions));
        if (!fresh.length) return;
        const owners = cardOwners();
        for (const actions of fresh) {
            // 网格里的卡片拿到的是精简过的角色，按编号找回完整的。
            const uuid = owners.get(actions.closest('.char-grid-item'));
            const char = uuid && chars.find((item) => item.uuid === uuid);
            if (!char) continue;
            seenCardActions.add(actions);
            const button = document.createElement('button');
            button.type = 'button';
            button.className = actions.firstElementChild.className;
            button.title = '检查更新';
            button.setAttribute('aria-label', '检查更新');
            button.dataset.rphCardCheck = '';
            button.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">${REFRESH_ICON}</svg>`;
            button.addEventListener('click', (event) => { event.stopPropagation(); openCardCheck(uuid); });
            (actions.querySelector('[title="导出角色"]') || actions.lastElementChild).after(button);
        }
    }

    function pullFromServer() { return runSyncLocked(performPullSync); }

    async function performPullSync() {
        if (state.syncing) return;
        window.RPHubDiagnostics?.record('sync-pull-start');

        state.syncing = true;
        updateButtonState();
        openModal();
        setActionButtonsDisabled(true);
        let restoreStarted = false;
        let restoreSucceeded = false;

        try {
            updateProgress(0, '正在检查云端数据…');
            const manifestResponse = await postSync({ action: 'pull-manifest', ranges: true });
            const remote = manifestResponse.remote || manifestResponse.fork;
            if (!remote) {
                updateProgress(100, '云端暂无数据。');
                setActionButtonsDisabled(false);
                return;
            }

            if (remote.snapshotFormat === 'rp-sync-jsonl-v2' || Number(remote.schemaVersion) === 5) {
                throw new Error('云端数据格式不受支持。');
            }

            if ((remote.snapshotFormat === SNAPSHOT_FORMAT && isStreamSchema(remote.schemaVersion))
                || remote.snapshotFormat === FORK_SNAPSHOT_FORMAT) {
                await restoreStreamSnapshot(remote, () => {
                    globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS = true;
                    restoreStarted = true;
                    announceRestore('start');
                });
            } else if (!remote.snapshotFormat || remote.snapshotFormat === LEGACY_SNAPSHOT_FORMAT) {
                const response = await downloadLegacyRemoteSnapshot(remote);
                if (!response) throw new Error('云端暂无数据。');
                updateProgress(55, '正在写入本地数据…');
                const remoteSnapshot = JSON.parse(response.json);
                if (!remoteSnapshot
                    || (!Array.isArray(remoteSnapshot.indexedDB)
                        && !Array.isArray(remoteSnapshot.localStorage))) {
                    throw new Error(CLOUD_DATA_INVALID);
                }
                globalThis.RPH_R2_PULL_RESTORE_IN_PROGRESS = true;
                restoreStarted = true;
                announceRestore('start');
                await replaceLocalSnapshot(remoteSnapshot);
            } else {
                throw new Error('云端数据格式不受支持。');
            }

            restoreSucceeded = true;
            window.RPHubDiagnostics?.record('sync-pull-end');
            markDirtyAll(); // 本地数据整个换过了，下次上传完整扫描
            try { localStorage.removeItem(RESTORE_NOTICE_KEY); } catch (_) { /* storage blocked */ }
            announceRestore('done');
            state.reloadPending = true;
            updateProgress(100, '下载完成，页面即将刷新…');
            setTimeout(() => {
                location.reload();
            }, 700);
        } catch (error) {
            window.RPHubDiagnostics?.failure('sync-pull-error', error);
            if (restoreStarted && !restoreSucceeded) {
                // 本地库可能只换了一半。内存里的旧数据不能写回去（会把换好的部分盖掉，角色卡还会因为哈希缓存没变而漏写），
                // 写闸门保持关着，刷新让页面按现在的库重新加载，刷新后提示一次让用户重新拉取。
                announceRestore('failed');
                try {
                    localStorage.setItem(RESTORE_NOTICE_KEY, `上次下载未完成，本地数据可能不完整，请重新下载后再上传。原因：${error?.message || '未知错误。'}`);
                } catch (_) { /* storage blocked */ }
                state.reloadPending = true;
                updateProgress(100, '下载未完成，页面即将刷新…');
                setTimeout(() => {
                    location.reload();
                }, 700);
                return;
            }
            updateProgress(100, `下载失败：${error?.message || '请稍后重试。'}`);
            setActionButtonsDisabled(false);
        } finally {
            state.syncing = state.reloadPending;
            updateButtonState();
        }
    }

    // 扫描本地（或只重做改过的）、和云端比对、传缺的分片、提交；返回给用户看的结果。
    async function uploadLocalSnapshot(mode) {
        updateProgress(16, mode === 'fast' ? '正在检查改动…' : '正在扫描本地数据…');
        const plan = await buildSnapshotPlan(mode);
        const { snapshot } = plan;
        // 云端和本地一致了：记下这次的布局，改过的键清掉
        const finishPlan = async () => {
            await saveSyncLayout(plan);
            clearDirty(plan.consumed, !plan.fast);
        };

        updateProgress(24, '正在检查云端数据…');
        const readStatus = () => postSync({ action: 'status', verifyChecksum: snapshot.checksum });
        let observed = await readStatus();
        const staged = new Set();
        const send = async (indices, repair = false) => {
            if (!Array.isArray(indices) || new Set(indices).size !== indices.length
                || indices.some(index => !Number.isInteger(index) || index < 0 || index >= snapshot.chunkManifest.length)) {
                throw new Error('服务器返回的数据格式不正确。');
            }
            const toStage = indices.filter(index => !staged.has(index));
            if (toStage.length) {
                updateProgress(36, repair ? '正在补齐云端缺失的分片…' : '正在准备上传…');
                await stageMissingChunks(plan, toStage);
                toStage.forEach(index => staged.add(index));
            }
            if (indices.length) enterBackgroundUpload();
            await sendStagedParts(indices, repair);
        };
        const metadata = {
            checksum: snapshot.checksum, snapshotFormat: snapshot.snapshotFormat, schemaVersion: snapshot.schemaVersion,
            chunkerProfile: snapshot.chunkerProfile, recordCount: snapshot.recordCount, chunkSize: CONFIG.chunkSize,
            chunkCount: snapshot.chunkManifest.length, totalBytes: snapshot.totalBytes, chunkManifest: snapshot.chunkManifest
        };

        for (let attempt = 0; ; attempt++) {
            const same = observed.remote?.snapshotFormat === SNAPSHOT_FORMAT
                && Number(observed.remote.schemaVersion) === SNAPSHOT_SCHEMA_VERSION
                && observed.remote.checksum === snapshot.checksum;
            if (same && !observed.repair?.length) {
                await finishPlan();
                return '云端数据已是最新，无需上传。';
            }
            // 仅在用户看到并确认新的云端数据后，才允许同一份本地快照换用新的提交基准。
            if (observed.fork || (attempt && !same)) {
                if (state.background) {
                    openModal();
                    leaveBackgroundUpload(false);
                }
                const fork = observed.fork;
                const accepted = await openInlineConfirm({
                    title: fork ? '替换云端数据' : '其他设备已更新云端数据',
                    message: fork
                        ? `云端是魔改版 ${new Date(fork.updatedAt).toLocaleString('zh-CN')} 同步的数据，上传后会被本机数据替换；本机数据不是最新时请先下载。`
                        : '继续会用本次上传的快照覆盖云端的新内容。要保留云端内容，请取消并先下载。',
                    confirmText: fork ? '上传' : '覆盖云端', variant: 'danger'
                });
                if (!accepted) return '已取消上传。';
            }

            if (!attempt) await syncStateStore('parts', 'readwrite', store => store.clear());
            const expectedRoot = observed.rootEtag;
            try {
                const uploadSession = await postSync({ action: 'upload-create', ...metadata, expectedRoot });
                if (uploadSession.alreadyUpToDate) {
                    await finishPlan();
                    return '云端数据已是最新，无需上传。';
                }
                if (uploadSession.previousVersion !== Number(observed.remote?.version || 0)) {
                    throw Object.assign(new Error('云端数据已更新。'), { status: 409 });
                }
                await send(uploadSession.missingIndices ?? snapshot.chunkManifest.map(chunk => chunk.index), uploadSession.repair);
                const commit = () => postSync({
                    action: 'upload-complete', ...metadata, expectedRoot, expectedVersion: uploadSession.previousVersion
                }, { retryCount: 2, timeoutMs: CONFIG.commitTimeoutMs });
                updateProgress(92, '正在完成上传…');
                let committed;
                try {
                    committed = await commit();
                } catch (error) {
                    if (error.response?.code !== 'RP_SYNC_MISSING') throw error;
                    // 上传中断后，本机的成功记录可能已失效。这些块必须绕过 12 小时缓存。
                    await send(error.response.missingIndices, true);
                    committed = await commit();
                }
                const { remote } = await postSync({ action: 'status' });
                if (!remote || remote.checksum !== snapshot.checksum || Number(remote.version) !== Number(committed.version)
                    || remote.snapshotFormat !== SNAPSHOT_FORMAT || Number(remote.schemaVersion) !== SNAPSHOT_SCHEMA_VERSION) {
                    throw new Error('上传结果校验失败，请重新上传。');
                }
            } catch (error) {
                if (error.status !== 409 || attempt >= 2 || error.response?.code === 'RP_SYNC_MISSING') throw error;
                const latest = await readStatus();
                if (latest.rootEtag === observed.rootEtag
                    && latest.remote?.checksum === observed.remote?.checksum && latest.remote?.version === observed.remote?.version
                    && latest.fork?.checksum === observed.fork?.checksum) throw error;
                observed = latest;
                continue;
            }
            await syncStateStore('uploaded', 'readwrite', store => store.clear()).catch(() => {});
            await finishPlan();
            const rebuilt = plan.rebuilt.reduce((sum, region) => sum + region.end - region.start + 1, 0);
            return plan.fast ? `快速上传成功：更新了 ${rebuilt} 个数据块，共 ${snapshot.chunkManifest.length} 个。` : '上传成功。';
        }
    }

    // mode：fast 只重做改过的数据（没有上次的记录时自动完整扫描），full 全部重新扫描。
    function pushToServer(mode = 'full') { return runSyncLocked(() => performPushSync(mode)); }

    async function performPushSync(mode = 'full') {
        if (state.syncing) return;
        window.RPHubDiagnostics?.record('sync-push-start');

        state.syncing = true;
        updateButtonState();
        openModal();
        setActionButtonsDisabled(true);
        let succeeded = false;

        try {
            updateProgress(8, '正在保存本地数据…');
            await flushAppState();

            // 整理途中本地数据被改了（第二遍生成的分片和第一遍对不上）就重新来一次；已经在后台上传时不再自动重来
            let status;
            for (let attempt = 0; ; attempt += 1) {
                try {
                    status = await uploadLocalSnapshot(mode);
                    break;
                } catch (error) {
                    if (attempt >= 1 || state.background || error?.message !== LOCAL_DATA_CHANGED) throw error;
                    updateProgress(16, '本地数据有变动，正在重新扫描…');
                }
            }
            updateProgress(100, status);
            succeeded = true;
            window.RPHubDiagnostics?.record('sync-push-end');
            setActionButtonsDisabled(false);
        } catch (error) {
            window.RPHubDiagnostics?.failure('sync-push-error', error);
            updateProgress(100, `上传失败：${error?.message || '请稍后重试。'}`);
            setActionButtonsDisabled(false);
        } finally {
            syncStateStore('parts', 'readwrite', (store) => store.clear()).catch(() => {});
            leaveBackgroundUpload(succeeded);
            state.syncing = false;
            updateButtonState();
        }
    }

    // ---- 不挡页面的上传：分片都进了本机暂存以后，同步面板可以关掉，进度显示在屏幕上方的小悬浮条上 ----
    function warnBeforeUnload(event) {
        event.preventDefault();
        event.returnValue = '';
    }

    function enterBackgroundUpload() {
        if (state.background) return;
        state.background = true;
        try { localStorage.setItem(PENDING_UPLOAD_KEY, String(Date.now())); } catch (_) { /* storage blocked */ }
        window.addEventListener('beforeunload', warnBeforeUnload);
        if (closeButton) closeButton.disabled = false;
    }

    function clearPendingUpload() {
        try { localStorage.removeItem(PENDING_UPLOAD_KEY); } catch (_) { /* storage blocked */ }
    }

    function leaveBackgroundUpload(succeeded) {
        const wasBackground = state.background;
        state.background = false;
        window.removeEventListener('beforeunload', warnBeforeUnload);
        if (succeeded) clearPendingUpload();
        if (!wasBackground || modalRoot?.classList.contains('is-open')) return hideFloat();
        // 面板关着：结果显示在悬浮条上
        if (succeeded) showFloat({ text: '上传成功', progress: 100, kind: 'done', autoHide: 3000 });
        else showFloat({ text: state.statusText, kind: 'error', action: { label: '重试', onClick: () => pushToServer('fast') } });
    }

    let floatRoot = null;
    let floatTimer = null;
    function showFloat({ text, progress = null, kind = 'busy', action = null, autoHide = 0 }) {
        if (!floatRoot) {
            floatRoot = document.createElement('div');
            floatRoot.className = 'rp-sync-float';
            floatRoot.dataset.rphSyncFloat = '';
            floatRoot.innerHTML = '<button type="button" class="rp-sync-float__main" data-open></button>'
                + '<button type="button" class="rp-sync-float__action" data-act hidden></button>'
                + '<button type="button" class="rp-sync-float__close" data-close aria-label="关闭">×</button>'
                + '<span class="rp-sync-float__bar"></span>';
            floatRoot.querySelector('[data-open]').addEventListener('click', () => openModal());
            floatRoot.querySelector('[data-close]').addEventListener('click', () => {
                if (floatRoot.dataset.kind === 'resume') clearPendingUpload();
                hideFloat();
            });
            document.body.appendChild(floatRoot);
        }
        clearTimeout(floatTimer);
        floatRoot.hidden = false;
        floatRoot.dataset.kind = kind;
        floatRoot.querySelector('[data-open]').textContent = text;
        floatRoot.querySelector('.rp-sync-float__bar').style.width = progress === null ? '0' : `${progress}%`;
        const actionButton = floatRoot.querySelector('[data-act]');
        actionButton.hidden = !action;
        if (action) {
            actionButton.textContent = action.label;
            actionButton.onclick = () => {
                hideFloat();
                action.onClick();
            };
        }
        floatRoot.querySelector('[data-close]').hidden = kind === 'busy';
        if (autoHide) floatTimer = setTimeout(hideFloat, autoHide);
    }

    function hideFloat() {
        clearTimeout(floatTimer);
        if (floatRoot) floatRoot.hidden = true;
    }

    // 上次上传传到一半页面就关了：提示接着传（服务器已经有的分片不会再传）
    function offerResumeUpload() {
        let pending = null;
        try { pending = localStorage.getItem(PENDING_UPLOAD_KEY); } catch (_) { /* storage blocked */ }
        if (pending && !state.syncing) {
            showFloat({ text: '上次上传未完成', kind: 'resume', action: { label: '继续上传', onClick: () => pushToServer('fast') } });
        }
    }

    function mountSyncButton() {
        if (syncEntry) return;
        syncEntry = window.RPHubNavAdapter.registerEntry({
            id: 'sync', label: '同步', attributes: { 'data-rph-sync-entry': '' },
            iconPaths: ['M20 7h-9m9 0-3-3m3 3-3 3M4 17h9m-9 0 3 3m-3-3 3-3', 'M6 7a7 7 0 0112-2M18 17a7 7 0 01-12 2'],
            onClick: handleSyncButtonClick, waitForClose: true
        });
        updateButtonState();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            ensureModal();
            mountSyncButton();
            offerResumeUpload();
            showRestoreNotice();
        }, { once: true });
    } else {
        ensureModal();
        mountSyncButton();
        offerResumeUpload();
        showRestoreNotice();
    }
    watchView('settings', decorateSettingsView);
    watchView('characters', decorateCharactersView);
})();
