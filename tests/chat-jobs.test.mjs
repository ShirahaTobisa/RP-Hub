import assert from 'node:assert/strict';
import worker from '../_worker.js';

// 外壳的后台生成入口的来源检查。站点经优选域名或反代访问时，自己看到的地址和浏览器里的不同，浏览器标了 same-origin 就放行。
const site = 'https://rph.example', proxied = 'https://rph-proxied.example', forwarded = [];
const env = {
    RP_SYNC_PASSWORD: 'site-password',
    RP_CHAT_JOBS: { idFromName: name => name, get: () => ({ fetch: async (url, init) => { forwarded.push(init.method + ' ' + new URL(url).pathname); return Response.json({ ok: true }, { status: 202 }); } }) }
};
const job = '/api/rp-chat-jobs/11111111-2222-4333-8444-555555555555';
const request = (path, headers, method = 'POST') => worker.fetch(new Request(site + path, {
    method, body: path === job && method === 'POST' ? '{"model":"test"}' : undefined,
    headers: { ...headers, 'x-rp-sync-password': env.RP_SYNC_PASSWORD, 'x-rph-chat-token': 'a'.repeat(64),
        'x-rph-chat-request': encodeURIComponent(JSON.stringify({ url: 'https://api.example/v1/chat/completions', headers: [] })) }
}), env, {});
const denied = async (path, headers) => {
    const response = await request(path, headers);
    assert.deepEqual([response.status, (await response.json()).error], [403, '请从当前站点操作']);
};

for (const path of [job, job + '/stop']) {
    await denied(path, { origin: proxied });
    await denied(path, { origin: proxied, 'sec-fetch-site': 'same-site' });
    await denied(path, { origin: site, 'sec-fetch-site': 'cross-site' });
}
assert.deepEqual(forwarded, []);
assert.equal((await request(job, { origin: proxied, 'sec-fetch-site': 'same-origin' })).status, 202);
assert.equal((await request(job + '/stop', { origin: proxied, 'sec-fetch-site': 'same-origin' })).status, 202);
assert.equal((await request(job, { origin: site })).status, 202);
assert.equal((await request(job + '?offset=0', {}, 'GET')).status, 202);
assert.deepEqual(forwarded, ['POST /', 'POST /stop', 'POST /', 'GET /']);
console.log('PASS chat job origin check follows the browser same-origin mark behind an optimized domain or reverse proxy');
