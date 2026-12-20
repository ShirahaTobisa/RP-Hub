import assert from 'node:assert/strict';
import worker from '../_worker.js';

// 测试版生图设置（存在 R2）、R2 存储统计与清理、生图插件上传图片。
const PASSWORD = 'fixture-sync-password';
const GB = 1024 ** 3;

function fakeBucket() {
    const store = new Map();
    let version = 0;
    return {
        store,
        lists: [],
        async get(key) {
            const item = store.get(key);
            if (!item) return null;
            return { ...item, body: new Blob([item.bytes]).stream(), async text() { return new TextDecoder().decode(item.bytes); } };
        },
        async put(key, value, options = {}) {
            if (options.onlyIf?.etagDoesNotMatch === '*' && store.has(key)) return null;
            const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
            store.set(key, { key, bytes, version: String(++version), size: options.size ?? bytes.byteLength, uploaded: options.uploaded || new Date(), httpMetadata: options.httpMetadata || {}, customMetadata: options.customMetadata || {} });
            return store.get(key);
        },
        async head(key) { return store.get(key) || null; },
        async delete(keys) { for (const key of [].concat(keys)) store.delete(key); },
        async list({ prefix = '' } = {}) {
            this.lists.push(prefix);
            return { objects: [...store.values()].filter((item) => item.key.startsWith(prefix)).map(({ bytes, ...item }) => item), truncated: false };
        }
    };
}

const bucket = fakeBucket();
const env = { RP_SYNC_R2: bucket, RP_SYNC_PASSWORD: PASSWORD, ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
const call = async (path, init = {}) => {
    const response = await worker.fetch(new Request(`https://rph.example${path}`, {
        ...init, headers: { 'x-rp-sync-password': PASSWORD, 'content-type': 'application/json', ...(init.headers || {}) }
    }), env, { waitUntil() {} });
    return { status: response.status, body: await response.json() };
};

let result = await call('/image/api/settings');
assert.deepEqual(result.body.settings, { storageLimitGb: 9, generator: 'direct', params: { steps: 28, scale: 6, cfg: 0, sampler: 'k_dpmpp_2m_sde', noise_schedule: 'karras', resolution: '', negative: '' } });
result = await call('/image/api/settings', { method: 'PUT', body: JSON.stringify({ storageLimitGb: 0.001, generator: 'nai2api-web', params: { steps: 99, scale: 7.25, sampler: 'bogus', resolution: '8K' } }) });
assert.equal(result.body.settings.storageLimitGb, 9, 'a limit that rounds to 0 would plan deleting every image');
assert.equal(result.body.settings.generator, 'nai2api-web');
assert.deepEqual(result.body.settings.params, { steps: 50, scale: 7.3, cfg: 0, sampler: 'k_dpmpp_2m_sde', noise_schedule: 'karras', resolution: '', negative: '' });
result = await call('/image/api/settings', { method: 'PUT', body: JSON.stringify({ params: { steps: 35 } }) });
assert.equal(result.body.settings.params.steps, 35);
assert.equal(result.body.settings.params.scale, 7.3, 'saving one parameter keeps the others');
assert.equal((await worker.fetch(new Request('https://rph.example/image/api/settings'), env, { waitUntil() {} })).status, 401);
console.log('PASS image settings are stored in R2, clamped, merged and require the sync password');

// 存储：3 张图 + 缩略图 + 同步数据；上限 1 GB 时从最旧的图开始删，直到回到上限以下。
const day = 86_400_000;
const imageKey = (name, n) => `rp-images/characters/${name}/${String(n).repeat(64).slice(0, 64)}`;
await bucket.put(imageKey('甲', 1), new Uint8Array(1), { size: 0.6 * GB, uploaded: new Date(Date.now() - 3 * day) });
await bucket.put(`rp-images/thumbs/甲/${'1'.repeat(64)}.webp`, new Uint8Array(1), { size: 1024 });
await bucket.put(imageKey('乙', 2), new Uint8Array(1), { size: 0.5 * GB, uploaded: new Date(Date.now() - 2 * day) });
await bucket.put(imageKey('甲', 3), new Uint8Array(1), { size: 0.3 * GB, uploaded: new Date(Date.now() - day) });
await bucket.put('rp-sync/default/chunks/a.bin', new Uint8Array(1), { size: 0.2 * GB });
await call('/image/api/settings', { method: 'PUT', body: JSON.stringify({ storageLimitGb: 1 }) });
result = await call('/image/api/storage');
assert.equal(result.body.over, true);
assert.equal(result.body.categories.find((item) => item.id === 'images').count, 3);
assert.equal(result.body.categories.find((item) => item.id === 'sync').bytes, 0.2 * GB);
assert.deepEqual(result.body.cleanup.keys, [imageKey('甲', 1), imageKey('乙', 2)], 'oldest first, only until under the limit');
assert.equal(result.body.cleanup.enough, true);
const cleanup = (plan, start = 0) => call('/image/api/storage/cleanup', {
    method: 'POST', body: JSON.stringify({
        keys: plan.keys.slice(start, start + plan.batchSize),
        versions: plan.versions.slice(start, start + plan.batchSize)
    })
});
assert.equal((await call('/image/api/storage/cleanup', { method: 'POST', body: '{}' })).status, 409, 'old clients must re-preview');
bucket.lists.length = 0;
result = await cleanup(result.body.cleanup);
assert.deepEqual([result.body.deletedCount, result.body.remaining], [2, 0]);
assert.deepEqual(bucket.lists, [''], 'the execution scan already has the original and thumbnail keys');
assert.ok(!bucket.store.has(imageKey('甲', 1)) && !bucket.store.has(`rp-images/thumbs/甲/${'1'.repeat(64)}.webp`));
assert.ok(bucket.store.has(imageKey('甲', 3)));
assert.ok([...bucket.store.keys()].some((key) => key.startsWith('rp-images/_deleted/')), 'cleanup leaves a tombstone so the chat shows “deleted” instead of regenerating');
assert.equal((await call('/image/api/storage')).body.over, false);
console.log('PASS storage report groups usage, plans oldest-first cleanup and deletes with tombstones');

// 上限 1 GiB，初始 1025 MiB。确认后又写入 4 MiB，仍然只能删预览的 1 张。
const MB = 1024 ** 2;
async function preview(count, excess) {
    bucket.store.clear();
    await call('/image/api/settings', { method: 'PUT', body: JSON.stringify({ storageLimitGb: 1 }) });
    for (let i = 0; i < count; ++i) {
        await bucket.put(imageKey('图', i.toString(16).padStart(2, '0')), 'image', { size: 2 * MB, uploaded: new Date(1000 + i) });
    }
    const used = [...bucket.store.values()].reduce((sum, row) => sum + row.size, 0);
    await bucket.put('rp-sync/data', 'data', { size: GB + excess - used });
    return (await call('/image/api/storage')).body.cleanup;
}
let plan = await preview(3, MB);
assert.equal(plan.count, 1);
await bucket.put('rp-h3/jobs/other/video.mp4', 'video', { size: 4 * MB });
assert.equal((await cleanup(plan)).body.deletedCount, 1);
assert.equal((await cleanup(plan)).status, 409, 'replaying a batch must not pick new victims');
assert.equal((await call('/image/api/library')).body.totalCount, 2);

// 最初预计删完 16 张还余 500 字节。第一批的墓碑占用了这部分，不能自动多删第 17 张。
plan = await preview(18, 32 * MB - 500);
assert.equal(plan.count, 16);
assert.equal((await cleanup(plan)).body.deletedCount, 15);
const second = await cleanup(plan, 15);
assert.deepEqual([second.body.deletedCount, second.body.remaining], [1, 1]);
assert.equal((await call('/image/api/library')).body.totalCount, 2);

plan = await preview(3, 3 * MB);
await bucket.delete(plan.keys[0]);
assert.equal((await cleanup(plan)).status, 409, 'another device removed the first image');
assert.ok(bucket.store.has(plan.keys[1]));
plan = await preview(3, 3 * MB);
await bucket.put(plan.keys[0], 'replacement', { size: 2 * MB, uploaded: new Date(1000) });
assert.equal((await cleanup(plan)).status, 409, 'the key and timestamp match but the version changed');
assert.equal(await (await bucket.get(plan.keys[0])).text(), 'replacement');
plan = await preview(3, 3 * MB);
await bucket.put(plan.keys[0].replace('/characters/', '/thumbs/') + '.webp', 'new thumb');
assert.equal((await cleanup(plan)).status, 409);
// 执行阶段的首个列表页已经返回，下一页读取时第二张图被替换。两张图都不能删，也不能留下删除记录。
plan = await preview(3, 3 * MB);
const list = bucket.list.bind(bucket);
bucket.list = async options => {
    if (!options.cursor) return { ...await list(options), truncated: true, cursor: 'last-page' };
    await bucket.put(plan.keys[1], 'changed during listing', { size: 2 * MB, uploaded: new Date(1001) });
    return { objects: [], truncated: false };
};
assert.equal((await cleanup(plan)).status, 409);
assert.equal(await (await bucket.get(plan.keys[1])).text(), 'changed during listing');
assert.ok(bucket.store.has(plan.keys[0]));
assert.ok(![...bucket.store.keys()].some(key => key.startsWith('rp-images/_deleted/')));
bucket.list = list;
plan = await preview(3, 3 * MB);
bucket.store.get('rp-sync/data').size -= 2 * MB;
assert.equal((await cleanup(plan)).body.deletedCount, 1, 'only one of the two confirmed images is still needed');
assert.ok(bucket.store.has(plan.keys[1]));
console.log('PASS cleanup sticks to the confirmed keys and versions across concurrent writes, deletions and retries');

plan = await preview(2, 2 * MB - 10);
const tight = await cleanup(plan);
assert.deepEqual([tight.body.deletedCount, tight.body.remaining, tight.body.over], [1, 0, true]);
assert.equal((await call('/image/api/storage')).body.over, true);

// 缩略图可能在写删除记录时或删除完成后才送达。两种顺序都不能留下失去原图的缩略图。
const put = bucket.put.bind(bucket);
for (const late of [false, true]) {
    plan = await preview(2, MB);
    const thumb = plan.keys[0].replace('/characters/', '/thumbs/') + '.webp';
    const pauseAt = late ? thumb : 'rp-images/_deleted/';
    const ready = Promise.withResolvers(), resume = Promise.withResolvers();
    bucket.put = async (key, ...args) => {
        if (key.startsWith(pauseAt)) {
            ready.resolve();
            await resume.promise;
        }
        return put(key, ...args);
    };
    const upload = () => call('/image/api/thumb?key=' + encodeURIComponent(plan.keys[0]), {
        method: 'PUT', headers: { 'content-type': 'image/webp' }, body: new Uint8Array(12)
    });
    const pending = late ? upload() : cleanup(plan);
    await Promise.race([ready.promise, pending.then(() => assert.fail('expected an in-flight write'))]);
    assert.equal((await (late ? cleanup(plan) : upload())).status, 200);
    resume.resolve();
    assert.equal((await pending).status, late ? 404 : 200);
    assert.ok(!bucket.store.has(thumb) && !bucket.store.has(plan.keys[0]));
    bucket.put = put;
}
console.log('PASS cleanup accounts for deletion records and removes concurrent thumbnails');

// 生图插件：浏览器里生成好图片后 PUT 上传，外壳按参数算出存放位置；需要同步密码，只收图片。
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const query = new URLSearchParams({ tag: '1girl', character_name: '丙', model: 'nai-diffusion-4-5-full', size: '竖图', steps: '35', scale: '6', cfg: '0', sampler: 'k_dpmpp_2m_sde', noise_schedule: 'karras', nocache: '0', provider: 'sta1n' });
const upload = (headers, body = png) => worker.fetch(new Request(`https://rph.example/api/rp-image?${query}`, { method: 'PUT', headers, body }), env, { waitUntil() {} });
assert.equal((await upload({ 'content-type': 'image/png' })).status, 401);
assert.equal((await upload({ 'content-type': 'text/html', 'x-rp-sync-password': PASSWORD }, '<script>')).status, 415);
const uploaded = await upload({ 'content-type': 'image/png', 'x-rp-sync-password': PASSWORD });
assert.equal(uploaded.status, 200, await uploaded.clone().text());
const storedKey = decodeURIComponent(uploaded.headers.get('x-rp-image-key'));
assert.ok(storedKey.startsWith('rp-images/characters/丙/'));
const read = await worker.fetch(new Request(`https://rph.example/api/rp-image?${query}`), env, { waitUntil() {} });
assert.equal(read.headers.get('x-rp-image-cache'), 'HIT', 'the uploaded image is found at the same place a direct-link image would be');
assert.deepEqual(new Uint8Array(await read.arrayBuffer()), png);
console.log('PASS plugin uploads are stored where the same params would be cached, and need the sync password');
