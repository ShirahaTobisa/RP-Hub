import assert from 'node:assert/strict';
import worker from '../_worker.js';

const site = 'https://rph.example', env = { RP_SYNC_PASSWORD: 'site-password' }, calls = [];
const originalFetch = globalThis.fetch;
const request = (target, { password = env.RP_SYNC_PASSWORD, config = env, method = 'POST' } = {}) => worker.fetch(new Request(site + '/api/rp-userscript-proxy', {
    method: 'POST', body: method === 'GET' ? undefined : 'script body',
    headers: { origin: site, 'x-rp-sync-password': password,
        'x-rph-proxy-request': encodeURIComponent(JSON.stringify({ url: target, method, headers: [['authorization', 'Bearer script-key']] })) }
}), config, {});
try {
    globalThis.fetch = async (url, init) => {
        calls.push({ url, method: init.method, headers: Object.fromEntries(init.headers), body: init.body });
        assert.equal(init.redirect, 'manual');
        if (url.endsWith('/redirect')) return new Response(null, { status: 302, headers: { location: 'https://cdn.example/result' } });
        if (url.endsWith('/private')) return new Response(null, { status: 307, headers: { location: 'https://127.0.0.1/secret' } });
        return new Response(new Uint8Array([0, 255, 65]), { status: 201, statusText: 'Created', headers: { 'content-type': 'application/test', 'set-cookie': 'upstream=private' } });
    };
    assert.equal((await request('https://api.example/result', { config: {} })).status, 403);
    assert.equal((await request('https://api.example/result', { password: '' })).status, 401);
    assert.equal((await request('https://127.0.0.1/secret')).status, 400);
    assert.equal(calls.length, 0);
    const response = await request('https://api.example/result');
    assert.equal(response.status, 200);
    const meta = JSON.parse(decodeURIComponent(response.headers.get('x-rph-proxy-response')));
    assert.deepEqual([meta.status, meta.statusText, meta.url], [201, 'Created', 'https://api.example/result']);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 255, 65]);
    assert.equal(new Headers(meta.headers).get('content-type'), 'application/test');
    assert.equal(response.headers.has('set-cookie'), false, 'upstream cookies are metadata, not site cookies');
    assert.equal(calls[0].headers.authorization, 'Bearer script-key');
    assert.equal(calls[0].headers['x-rp-sync-password'], undefined);
    assert.equal(new TextDecoder().decode(calls[0].body), 'script body');
    const redirected = await request('https://api.example/redirect');
    assert.equal(JSON.parse(decodeURIComponent(redirected.headers.get('x-rph-proxy-response'))).url, 'https://cdn.example/result');
    assert.equal(calls.at(-1).method, 'GET');
    assert.equal(calls.at(-1).headers.authorization, undefined);
    const count = calls.length;
    assert.equal((await request('https://api.example/private')).status, 400);
    assert.equal(calls.length, count + 1, 'private redirect is rejected before fetching');
    console.log('PASS authenticated public HTTPS userscript proxy, binary response, credentials and redirects');
} finally { globalThis.fetch = originalFetch; }
