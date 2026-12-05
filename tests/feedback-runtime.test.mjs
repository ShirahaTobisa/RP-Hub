import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';

const root = fileURLToPath(new URL('../', import.meta.url));
const sent = [];
let redirect = false;
// Node 的 fetch 支持 redirect:error；实际 Pages 的兼容日期不支持，必须在 workerd 中检查。
const runtime = new Miniflare(convertV4MiniflareOptions({
    modulesRoot: root,
    modules: ['_worker.js', 'DB/app-patches.mjs'].map(file => ({ type: 'ESModule', path: root + file })),
    compatibilityDate: '2026-05-29',
    r2Buckets: ['RP_SYNC_R2'],
    bindings: { CF_ACCOUNT_ID: 'fixture-account', RP_SYNC_PASSWORD: 'fixture-password', APP_UPDATE_MIRROR_BASE: 'https://mirror.test' },
    outboundService: async request => {
        const url = new URL(request.url);
        sent.push({ url: request.url, body: request.method === 'POST' ? await request.json() : null });
        assert.ok(['https://mirror.test', 'https://rphforum.zeabur.app'].includes(url.origin), 'all external requests stay in this local fixture');
        if (redirect) return new Response(null, { status: 307, headers: { location: 'https://redirect-target.test/' } });
        return Response.json(url.origin === 'https://mirror.test' ? { ok: true, id: 'fixture-report' } : []);
    }
}));
const call = (body, pathname = '/api/rp-feedback', password = 'fixture-password') => runtime.dispatchFetch('https://site.test' + pathname, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-rp-sync-password': password }, body: JSON.stringify(body)
});
try {
    assert.equal((await call({ action: 'usage' }, undefined, '')).status, 401);
    assert.equal(sent.length, 0);
    let response = await call({ action: 'usage' });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await response.json(), { ok: true, counted: true });
    assert.match(sent[0].body.account, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(sent).includes('fixture-account'));
    await call({ action: 'usage' });
    assert.equal(sent.length, 1, 'only successful delivery is deduplicated');

    const report = { schema: 1, issue: 'other', events: [], plugins: [] };
    response = await call({ action: 'report', report });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).id, 'fixture-report');
    response = await call({ action: 'forum-cards', cards: [{ name: 'fixture-card' }] }, '/api/rp-sync');
    assert.deepEqual((await response.json()).results, [[]]);
    assert.equal(sent.length, 4, 'usage, report and both card search zones reached the receiver');

    const bucket = await runtime.getR2Bucket('RP_SYNC_R2');
    await bucket.delete('_feedback/usage.json');
    redirect = true;
    const before = sent.length;
    for (const body of [{ action: 'usage' }, { action: 'report', report }]) {
        response = await call(body);
        assert.equal(response.status, 502, 'redirected feedback is rejected');
    }
    assert.equal(await bucket.get('_feedback/usage.json'), null, 'a redirect does not mark usage delivered');
    response = await call({ action: 'forum-cards', cards: [{ name: 'fixture-card' }] }, '/api/rp-sync');
    assert.deepEqual((await response.json()).results, [null]);
    assert.equal(sent.length - before, 4, 'redirect destinations are never contacted');
    console.log('PASS workerd: usage, reports and card queries work on existing Pages compatibility dates; redirects are rejected');
} finally {
    await runtime.dispose();
}
