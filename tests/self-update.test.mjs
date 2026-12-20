import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../_worker.js';

// 测试版自更新：分发端清单 → 校验发布包 → 按 Cloudflare Pages 直传流程部署；以及回退和各种拒绝情形。
const MIRROR = 'https://mirror.test';
const PASSWORD = 'fixture-sync-password';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

let bundleText = JSON.stringify({
    format: 'rph-release-bundle-v1',
    version: '2026.10.09.2',
    worker: "export default { fetch() { return new Response('new'); } };",
    assets: [
        { path: 'index.html', base64: Buffer.from('<h1>new</h1>').toString('base64') },
        { path: 'DB/module-loader.js', base64: Buffer.from('/* loader */').toString('base64') }
    ]
});
let mirrorManifest;
const resetMirror = () => {
    mirrorManifest = {
        schema: 1,
        versions: [
            { tag: '2026.10.09.2', name: '测试版 2026.10.09.2', notes: '新功能', publishedAt: 2,
                bundle: { path: '/test-releases/2026.10.09.2/bundle.json', sha256: sha256(bundleText) },
                zip: { path: '/test-releases/2026.10.09.2/RP-Hub-2026.10.09.2.zip' } },
            { tag: '2026.10.09', name: '测试版 2026.10.09', publishedAt: 1,
                bundle: { path: '/test-releases/2026.10.09/bundle.json', sha256: 'a'.repeat(64) } },
            { tag: 'not-a-date', bundle: { path: '/test-releases/x/bundle.json', sha256: 'b'.repeat(64) } }
        ]
    };
};

const calls = [];
let accounts = [];
let workersAllowed = true;
const namespaces = [];
const previousDeployment = { id: 'dep-previous' };
const ok = (result) => Response.json({ success: true, result });
globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url: url.href, init });
    if (url.origin === MIRROR) {
        if (url.pathname === '/test-releases/manifest.json') return Response.json(mirrorManifest);
        if (url.pathname === '/test-releases/2026.10.09.2/bundle.json') return new Response(bundleText);
        return new Response('missing', { status: 404 });
    }
    assert.equal(url.origin, 'https://api.cloudflare.com');
    const path = url.pathname.replace('/client/v4', '');
    if (path === '/accounts') return ok(accounts);
    if (path === '/accounts/acc-1/pages/projects') {
        return ok(url.searchParams.get('page') === '1' ? [
            { name: 'other', subdomain: 'other.pages.dev', domains: ['other.pages.dev'] },
            { name: 'rph', subdomain: 'rph-8me.pages.dev', domains: ['rph-8me.pages.dev', 'rph.example'], production_branch: 'main', canonical_deployment: { id: 'dep-current' } }
        ] : []);
    }
    if (path === '/accounts/acc-1/workers/durable_objects/namespaces') {
        return workersAllowed ? ok(namespaces) : Response.json({ success: false, errors: [{ message: 'Authentication error' }] }, { status: 403 });
    }
    if (path === '/accounts/acc-1/workers/scripts/rp-hub-chat-jobs' && init.method === 'PUT') {
        if (!namespaces.length) namespaces.push({ id: 'ns-1', script: 'rp-hub-chat-jobs', class: 'ChatJob' });
        return ok({});
    }
    if (path === '/accounts/acc-1/pages/projects/rph' && init.method === 'PATCH') return ok({});
    if (path === '/accounts/acc-1/pages/projects/rph/upload-token') return ok({ jwt: 'upload-jwt' });
    if (path === '/pages/assets/check-missing') {
        assert.equal(init.headers.authorization, 'Bearer upload-jwt');
        return ok(JSON.parse(init.body).hashes.slice(0, 1));
    }
    if (path === '/pages/assets/upload' || path === '/pages/assets/upsert-hashes') return ok(true);
    if (path === '/accounts/acc-1/pages/projects/rph/deployments' && init.method === 'POST') return ok({ id: 'dep-new', url: 'https://dep-new.rph-8me.pages.dev' });
    if (path === '/accounts/acc-1/pages/projects/rph/deployments') return ok([{ id: 'dep-newer' }, { id: 'dep-current' }, previousDeployment]);
    if (path === '/accounts/acc-1/pages/projects/rph/deployments/dep-previous/rollback') return ok({ id: 'dep-previous', url: 'https://dep-previous.rph-8me.pages.dev' });
    return Response.json({ success: false, errors: [{ message: `unexpected ${path}` }] }, { status: 404 });
};

const fakeBucket = { get: async () => null, put: async () => null, delete: async () => {}, list: async () => ({ objects: [] }) };
const baseEnv = { RP_SYNC_PASSWORD: PASSWORD, RP_SYNC_R2: fakeBucket, APP_UPDATE_MIRROR_BASE: MIRROR };
async function call(action, env, body = {}) {
    const response = await worker.fetch(new Request('https://rph.example/api/rp-sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-rp-sync-password': PASSWORD },
        body: JSON.stringify({ action, ...body })
    }), env, { waitUntil() {} });
    return { status: response.status, body: await response.json() };
}
const cfCalls = () => calls.filter((item) => item.url.startsWith('https://api.cloudflare.com'));

resetMirror();
let result = await call('self-update-status', baseEnv);
assert.equal(result.status, 200);
assert.equal(result.body.current, 'dev');
assert.equal(result.body.latest, '2026.10.09.2');
assert.equal(result.body.updateAvailable, true);
assert.equal(result.body.selfDeploy, false);
assert.deepEqual(result.body.versions.map((version) => version.tag), ['2026.10.09.2', '2026.10.09']);
assert.equal(result.body.versions[0].zipUrl, `${MIRROR}/test-releases/2026.10.09.2/RP-Hub-2026.10.09.2.zip`);
console.log('PASS status lists valid mirror test releases and flags the update');

result = await call('self-update-apply', baseEnv);
assert.equal(result.status, 409);
assert.match(result.body.error, /CF_API_TOKEN/);
result = await call('self-update-apply', { ...baseEnv, CF_API_TOKEN: 'cf-token' });
assert.equal(result.status, 409);
assert.match(result.body.error, /帐户设置：读取|CF_ACCOUNT_ID/);
result = await call('self-update-apply', { ...baseEnv, RP_SYNC_PASSWORD: '', CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1' });
assert.equal(result.status, 409);
assert.match(result.body.error, /RP_SYNC_PASSWORD/);
result = await call('self-update-rollback', { ...baseEnv, RP_SYNC_PASSWORD: '', CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1' });
assert.equal(result.status, 409);
console.log('PASS apply refuses without a token or sync password, and explains how to provide the account');

calls.length = 0;
accounts = [{ id: 'acc-1' }];
result = await call('self-update-apply', { ...baseEnv, CF_API_TOKEN: 'cf-token' });
assert.equal(result.status, 200, JSON.stringify(result.body));
assert.deepEqual(result.body, { ok: true, version: '2026.10.09.2', deployment: { id: 'dep-new', url: 'https://dep-new.rph-8me.pages.dev', uploaded: 1 } });
const deploy = cfCalls().find((item) => item.url.endsWith('/pages/projects/rph/deployments') && item.init.method === 'POST');
assert.equal(deploy.init.headers.authorization, 'Bearer cf-token');
const form = deploy.init.body;
assert.equal(form.get('branch'), 'main');
assert.deepEqual(Object.keys(JSON.parse(form.get('manifest'))).sort(), ['/DB/module-loader.js', '/index.html']);
const workerBundleText = await form.get('_worker.bundle').text();
const boundary = workerBundleText.match(/^--(.+)\r\n/)[1];
const workerBundle = await new Response(workerBundleText, { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }).formData();
assert.deepEqual(JSON.parse(workerBundle.get('metadata')), { main_module: '_worker.js' });
assert.equal(await workerBundle.get('_worker.js').text(), "export default { fetch() { return new Response('new'); } };");
const uploads = JSON.parse(cfCalls().find((item) => item.url.endsWith('/pages/assets/upload')).init.body);
assert.equal(uploads.length, 1);
assert.equal(uploads[0].base64, true);
console.log('PASS apply finds the project by host, uploads only missing assets and deploys the bundled worker');

calls.length = 0;
mirrorManifest.versions[0].bundle.sha256 = 'c'.repeat(64);
result = await call('self-update-apply', { ...baseEnv, CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1' });
assert.equal(result.status, 502);
assert.match(result.body.error, /校验失败/);
assert.ok(!cfCalls().some((item) => item.url.includes('upload-token')), 'nothing may be uploaded after a failed checksum');
resetMirror();
result = await call('self-update-apply', { ...baseEnv, CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1' }, { target: '2099.01.01' });
assert.equal(result.status, 404);
console.log('PASS checksum mismatch and unknown versions are rejected before deploying');

result = await worker.fetch(new Request('https://rph.example/api/rp-sync', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'self-update-apply' })
}), { ...baseEnv, CF_API_TOKEN: 'cf-token' }, { waitUntil() {} });
assert.equal(result.status, 401);
console.log('PASS self-update actions require the sync password');

calls.length = 0;
result = await call('self-update-rollback', { ...baseEnv, CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1' });
assert.deepEqual(result.body, { ok: true, deployment: { id: 'dep-previous', url: 'https://dep-previous.rph-8me.pages.dev' } });
console.log('PASS rollback switches to the deployment before the current one');

// 站点已经在用官方 2.0.7：2026.12.11 及更早的测试版读不全它存的数据，换不回去；认不出版本的部署也按旧的算。
const paged = { ...baseEnv, CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1', ASSETS: { fetch: async () => new Response('/* RP-Hub v2.0.7 */') } };
calls.length = 0;
result = await call('self-update-apply', paged);
assert.equal(result.status, 409);
assert.equal(result.body.code, 'RP_HUB_RELEASE_DOWNGRADE_BLOCKED');
result = await call('self-update-rollback', paged);
assert.equal(result.body.code, 'RP_HUB_RELEASE_DOWNGRADE_BLOCKED');
previousDeployment.deployment_trigger = { metadata: { commit_message: 'RP-Hub 测试版 2026.12.11（站内更新）' } };
result = await call('self-update-rollback', paged);
assert.equal(result.body.code, 'RP_HUB_RELEASE_DOWNGRADE_BLOCKED');
assert.ok(!cfCalls().some((item) => item.init.method === 'POST'), 'a blocked downgrade must not deploy or roll back');
previousDeployment.deployment_trigger.metadata.commit_message = 'RP-Hub 测试版 2026.12.20（分发站一键部署）';
result = await call('self-update-rollback', paged);
assert.equal(result.body.ok, true);
delete previousDeployment.deployment_trigger;
console.log('PASS a site on official 2.0.7 cannot switch or roll back to a test release from before it');

// 发布包带后台生成服务时：令牌有权限就建 Worker 并绑到站点，没有权限就带回原因，都不挡更新。
const chatJobs = { name: 'rp-hub-chat-jobs', binding: 'RP_CHAT_JOBS', className: 'ChatJob', compatibilityDate: '2026-07-15',
    compatibilityFlags: ['durable_object_io_tasks_prevent_eviction'], tag: 'v1', script: 'export class ChatJob {}' };
bundleText = JSON.stringify({ ...JSON.parse(bundleText), chatJobs });
resetMirror();
const applyWithChatJobs = async () => {
    calls.length = 0;
    result = await call('self-update-apply', { ...baseEnv, CF_API_TOKEN: 'cf-token', CF_ACCOUNT_ID: 'acc-1' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const upload = cfCalls().find((item) => item.url.endsWith('/workers/scripts/rp-hub-chat-jobs'));
    return { upload, metadata: upload && JSON.parse(upload.init.body.get('metadata')),
        bind: cfCalls().findIndex((item) => item.init.method === 'PATCH'),
        deploy: cfCalls().findIndex((item) => item.url.endsWith('/deployments') && item.init.method === 'POST') };
};
let applied = await applyWithChatJobs();
assert.deepEqual(result.body.chatJobs, { ready: true });
assert.deepEqual(applied.metadata, { main_module: 'worker.js', compatibility_date: '2026-07-15', compatibility_flags: ['durable_object_io_tasks_prevent_eviction'],
    bindings: [{ type: 'durable_object_namespace', name: 'RP_CHAT_JOBS', class_name: 'ChatJob' }],
    migrations: { new_tag: 'v1', steps: [{ new_sqlite_classes: ['ChatJob'] }] } });
assert.equal(await applied.upload.init.body.get('worker.js').text(), 'export class ChatJob {}');
assert.deepEqual(JSON.parse(cfCalls()[applied.bind].init.body),
    { deployment_configs: { production: { durable_object_namespaces: { RP_CHAT_JOBS: { namespace_id: 'ns-1' } } } } });
assert.ok(applied.bind >= 0 && applied.bind < applied.deploy, 'the binding must be set before the deployment is created');
applied = await applyWithChatJobs();
assert.equal(applied.metadata.migrations, undefined, 'an existing class must not be migrated again');
assert.deepEqual(result.body.chatJobs, { ready: true });
console.log('PASS apply installs the chat worker once, binds it before deploying and later only updates it');

workersAllowed = false;
applied = await applyWithChatJobs();
assert.deepEqual(result.body.chatJobs, { ready: false, error: '令牌缺少权限，请新建令牌后到分发站「一键部署」重新部署' });
assert.equal(applied.upload, undefined);
assert.equal(applied.bind, -1);
assert.ok(applied.deploy >= 0);
console.log('PASS a token without Workers permission still updates the site and reports why the chat worker was not installed');
