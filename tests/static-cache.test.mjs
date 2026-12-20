import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../_worker.js';
import { RP_HUB_APP_PATCH_REVISION } from '../DB/app-patches.mjs';
import { loaderUrls } from './static-cache.helpers.mjs';

// 静态文件缓存：R2 里在线更新的上游文件带 ETag 并支持 304；首页不缓存；带内容哈希的覆盖层长期缓存。
const files = new Map([['assets/js/app.js', 'console.log("app")'], ['index.html', '<html><head></head><body></body></html>']]);
const slots = new Map([['a', files]]);
const manifest = { current: { slot: 'a', upstreamTag: '2.0.0', patchRevision: RP_HUB_APP_PATCH_REVISION, appliedAt: 1 } };
const bucket = {
    async get(key) {
        if (key === 'rp-app-update/manifest.json') return { async json() { return manifest; }, async text() { return JSON.stringify(manifest); } };
        const [, slot, path] = /^rp-app-update\/(\w+)\/(.+)$/.exec(key) || [];
        const content = slots.get(slot)?.get(path);
        if (content === undefined) return null;
        return { body: new Blob([content]).stream(), httpEtag: '"etag-' + path + '"', httpMetadata: {} };
    },
    put: async () => null, delete: async () => {}, list: async () => ({ objects: [] })
};
const digest = text => createHash('sha256').update(text).digest('hex');
const overlay = '/* overlay */';
const assets = { fetch: async (request) => new Response(overlay, { headers: { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=0, must-revalidate' } }) };
const env = { RP_SYNC_R2: bucket, ASSETS: assets };
const get = (path, headers = {}) => worker.fetch(new Request('https://rph.example' + path, { headers }), env, { waitUntil() {} });

let response = await get('/assets/js/app.js');
const key = response.headers.get('etag');
assert.equal(response.status, 200);
assert.equal(key, '"etag-assets/js/app.js"');
assert.equal(response.headers.get('cache-control'), 'no-cache');
assert.equal(await response.text(), 'console.log("app")');
response = await get('/assets/js/app.js', { 'if-none-match': key });
assert.equal(response.status, 304);
assert.equal(await response.text(), '');
response = await get('/');
assert.equal(response.headers.get('etag'), null, 'the injected home page must not be revalidated from R2');
assert.equal(response.headers.get('cache-control'), 'no-store');
console.log('PASS updated upstream files revalidate with ETag/304; the home page stays uncached');
response = await get('/DB/bootstrap.js?v=' + digest(overlay).slice(0, 12));
assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
response = await get('/DB/bootstrap.js?v=0123456789ab');
assert.equal(response.headers.get('cache-control'), 'no-store');
response = await get('/DB/bootstrap.js?v=r2-rebuild-1');
assert.equal(response.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
response = await get('/DB/modules/advice-inject.js');
assert.equal(response.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
console.log('PASS content-hashed overlay files are cached long-term; other files keep the default');

// 更新槽中记录的是补丁落盘后的内容。即使上游版本号相同，改动 app.js 也只应改它的地址。
const descriptors = entries => Array.from(entries, ([path, text]) => ({ path, checksum: digest(text) }));
const app = 'assets/js/app.js';
const ui = 'assets/js/ui-components.js';
files.set('index.html', String.raw`<script>
    (function (stamp) {
        document.write('<link rel="stylesheet" href="assets/css/styles.css?v=' + stamp + '">');
        ['app', 'ui-components', 'legacy'].forEach(name => {
            document.write('<script src="assets/js/' + name + '.js?v=' + stamp + '"><\/script>');
        });
    })(1234567890123);
</script>`);
files.set('assets/css/styles.css', 'html { color: red; }');
files.set(ui, 'countdownEndsAt = Date.now() + 10_000;');
manifest.current.files = descriptors(files);
const urls = async () => loaderUrls(await (await get('/')).text());
const first = await urls();
assert.deepEqual(await urls(), first);
assert.equal(first.length, 4);
assert.equal(first[1], app + '?v=' + digest(files.get(app)).slice(0, 16));
assert.notEqual(first[2], ui + '?v=' + digest(files.get(ui)).slice(0, 16), 'the runtime patch participates in the version');
assert.equal(first[3], 'assets/js/legacy.js?v=1234567890123', 'preserve upstream fallback without a checksum');
for (const url of first.slice(0, 3)) {
    response = await get('/' + url);
    assert.match(response.headers.get('cache-control'), /immutable/);
    if (url === first[2]) assert.equal(await response.text(), 'countdownEndsAt = Date.now();');
    const check = await get('/' + url, { 'if-none-match': response.headers.get('etag') });
    assert.equal(check.status, 304);
    assert.equal(await check.text(), '');
}
const changed = new Map(files);
changed.set(app, 'console.log("new patch")');
slots.set('b', changed);
manifest.previous = manifest.current;
manifest.current = { ...manifest.current, slot: 'b', files: descriptors(changed) };
const second = await urls();
assert.notEqual(second[1], first[1]);
assert.deepEqual(second.with(1, first[1]), first);
assert.equal(await (await get('/' + first[1])).text(), files.get(app), 'a page opened before the switch can finish loading');
assert.equal(await (await get('/' + second[1])).text(), changed.get(app));
[manifest.current, manifest.previous] = [manifest.previous, manifest.current];
assert.deepEqual(await urls(), first, 'rollback restores the original URLs');
manifest.previous.patchRevision = 'incompatible';
response = await get('/' + second[1]);
assert.equal(response.headers.get('cache-control'), 'no-store');
assert.equal(await response.text(), files.get(app));
files.set(app, 'unexpected content');
response = await get('/' + first[1], { 'if-none-match': '"' + first[1].split('=')[1] + '"' });
assert.equal(response.status, 200, 'a stale checksum cannot validate different bytes');
assert.equal(response.headers.get('cache-control'), 'no-store');
assert.equal(response.headers.has('etag'), false);
assert.equal(await response.text(), 'unexpected content');
console.log('PASS online assets follow patch changes and rollback, and mismatched bytes never become immutable');
