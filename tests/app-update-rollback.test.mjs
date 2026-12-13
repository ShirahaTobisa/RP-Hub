import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../_worker.js';
import { RP_HUB_APP_PATCH_REVISION } from '../DB/app-patches.mjs';

const endpoint = 'https://worker.test/api/rp-sync';
const key = 'rp-app-update/manifest.json';
const version = (tag) => ({ slot: 'versions/' + tag, upstreamTag: tag, patchRevision: RP_HUB_APP_PATCH_REVISION });
const preview = { action: 'app-update-check', localOnly: true };
const rollback = { action: 'app-update-rollback' };

function fixture() {
    const bucket = {
        revision: 1, manifest: { current: version('v2'), previous: version('v1') },
        async get(name) {
            assert.equal(name, key);
            const text = JSON.stringify(this.manifest);
            return { etag: String(this.revision), text: async () => text };
        },
        async put(name, text, options) {
            assert.equal(name, key);
            if (options.onlyIf.etagMatches !== String(this.revision)) return null;
            this.manifest = JSON.parse(text);
            this.revision += 1;
            if (this.loseWriteReply) throw new Error('R2 reply lost');
            return { etag: String(this.revision) };
        },
        async list() { assert.fail(); }, async delete() { assert.fail(); }
    };
    // 分发站不可用时，回退仍然只读写本站的清单。
    const env = { RP_SYNC_R2: bucket, APP_UPDATE_MIRROR_BASE: 'invalid' };
    const post = body => worker.fetch(new Request(endpoint, { method: 'POST', body: JSON.stringify(body) }), env);
    const plan = async () => {
        const { expectedSlot, targetSlot, expectedEtag } = await (await post(preview)).json();
        return { ...rollback, expectedSlot, targetSlot, expectedEtag };
    };
    return { bucket, post, plan };
}

// 执行实际页面的确认逻辑和 HTTP 重试。初次请求未送达、写完后 HTTP 回包丢失、R2 回包丢失都只切换一次。
const bootstrap = fs.readFileSync(new URL('../DB/bootstrap.js', import.meta.url), 'utf8');
const segment = (start, end) => bootstrap.slice(bootstrap.indexOf(start), bootstrap.indexOf(end, bootstrap.indexOf(start)));
const client = segment('function buildSyncHeaders(', 'function postSyncBinary(')
    + segment('async function rollbackAppUpdate(', 'async function submitSyncPassword(');
for (const failure of ['none', 'before', 'after', 'r2', 'changed', 'cancel']) {
    const { bucket, post } = fixture();
    const writes = [];
    const progress = [];
    let reloads = 0;
    let confirmations = 0;
    bucket.loseWriteReply = failure === 'r2';
    const context = {
        state: {}, AbortController, CONFIG: { apiEndpoint: endpoint, retryCount: 1, retryDelayMs: 0 },
        getStoredSyncPassword: () => '', wait() {}, clearTimeout() {},
        setTimeout(fn, delay) { if (delay === 900) fn(); },
        openModal() {}, updateButtonState() {}, setActionButtonsDisabled() {}, flushAppState() {},
        location: { reload() { reloads += 1; } },
        updateProgress(_, message) { progress.push(message); },
        openInlineConfirm({ message }) {
            confirmations += 1;
            assert.match(message, /v1/);
            if (failure === 'changed') {
                bucket.manifest.current = version('v3');
                bucket.revision += 1;
            }
            return failure !== 'cancel';
        },
        async fetch(_, init) {
            const body = JSON.parse(init.body);
            if (body.action === preview.action) return post(body);
            writes.push(body);
            if (failure === 'before' && writes.length === 1) throw new TypeError('not delivered');
            const response = await post(body);
            if (failure === 'after' && writes.length === 1) throw new TypeError('lost HTTP reply');
            return response;
        }
    };
    await vm.runInNewContext(client + '\nrollbackAppUpdate()', context);
    assert.equal(confirmations, 1);
    assert.equal(context.state.syncing, false);
    if (failure === 'changed' || failure === 'cancel') {
        assert.equal(reloads, 0);
        assert.equal(writes.length, failure === 'changed' ? 1 : 0);
        assert.equal(bucket.manifest.current.upstreamTag, failure === 'changed' ? 'v3' : 'v2');
        assert.match(progress.at(-1), failure === 'changed' ? /其他页面/ : /取消/);
        continue;
    }
    assert.equal(writes.length, ['before', 'after'].includes(failure) ? 2 : 1);
    assert.deepEqual(writes.at(-1), writes[0]);
    assert.equal(bucket.revision, 2, failure);
    assert.equal(bucket.manifest.current.upstreamTag, 'v1');
    assert.equal(reloads, 1);
    assert.match(progress.at(-1), /已回退到 v1/);
}

{
    const { bucket, post, plan } = fixture();
    const first = await plan();
    const responses = await Promise.all([post(first), post(first)]);
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    assert.equal(bucket.revision, 2);
    assert.equal((await post(await plan())).status, 200, 'a new explicit rollback can switch back');
    assert.equal((await post(first)).status, 409, 'an old retry cannot override a subsequent reverse rollback');
    assert.equal(bucket.manifest.current.upstreamTag, 'v2');
    bucket.manifest.previous.patchRevision = 'old';
    assert.equal((await post(preview)).status, 409);
    assert.equal((await post(rollback)).status, 409);
}
{
    const { bucket, post, plan } = fixture();
    delete bucket.manifest.current.slot;
    delete bucket.manifest.previous.slot;
    assert.equal((await post(rollback)).status, 200);
    assert.equal((await post(rollback)).status, 200);
    assert.equal(bucket.revision, 2, 'legacy clients retry without slot IDs');
    assert.equal(bucket.manifest.current.slot, 'previous');
    assert.equal((await post(await plan())).status, 200);
    assert.equal(bucket.manifest.current.slot, 'current');
}
console.log('PASS program rollback confirms a slot once, survives lost replies and rejects stale requests');
