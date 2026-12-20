import {
    patchRpHubAppJs,
    patchRpHubCloudBackupJs,
    RpHubAppPatchError,
    RP_HUB_APP_PATCH_REVISION,
    RP_HUB_CLOUD_BACKUP_PATH,
    RP_HUB_CLOUD_BACKUP_META_NAME
} from './DB/app-patches.mjs';

// 测试版版本号，打包时由 scripts/package.mjs --version 写入；本地源码保持 dev。
const RPH_RELEASE_VERSION = 'dev';
const DATASET_ID = 'main';
const R2_BINDING = 'RP_SYNC_R2';
const SYNC_PASSWORD_ENV = 'RP_SYNC_PASSWORD';
const SYNC_PASSWORD_HEADER = 'x-rp-sync-password';
const API_PATH = '/api/rp-sync';
const R2_PREFIX = `rp-sync/${DATASET_ID}`;
const MANIFEST_KEY = `${R2_PREFIX}/manifest.json`;
const CHUNK_PREFIX = `${R2_PREFIX}/chunks`;
const MANIFEST_HISTORY_PREFIX = `${R2_PREFIX}/manifest-history`;
// 魔改版（cy-2-u/rp）的云端数据：根清单和我们的清单在同一个位置，分页清单、数据包在旁边。
// 「下载」能把它导进来；第一次上传会覆盖根清单，先另存一份，退回魔改版时放回原处就行。
const FORK_ROOT_FORMAT = 'rp-sync-manifest-root-v1';
const FORK_ROOT_BACKUP_KEY = `${R2_PREFIX}/fork-root-backup.json`;
const APP_UPDATE_PREFIX = 'rp-app-update';
const APP_UPDATE_MANIFEST_KEY = `${APP_UPDATE_PREFIX}/manifest.json`;
const APP_RELEASE_CACHE_KEY = `${APP_UPDATE_PREFIX}/release-cache.json`;
const APP_RELEASE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const APP_RELEASE_VERSION_LIMIT = 12;
const UPSTREAM_REPO = 'STA1N156/RP-Hub';
const UPSTREAM_BRANCH = 'main';
const CURRENT_UPSTREAM_VERSION = '1.9.8';
const CURRENT_UPSTREAM_SHA = '53a8d80951e594e717b8081873b2f77eb809d0fc';
// 打包时按打过补丁的文件计算。在线更新的同一份信息在版本清单的 files[].checksum 里。
const BUNDLED_APP_ASSET_HASHES = {};
const APP_UPDATE_DOWNLOAD_TIMEOUT_MS = 20000;
const APP_UPDATE_MIRROR_ENV = 'APP_UPDATE_MIRROR_BASE';
const DEFAULT_APP_UPDATE_MIRROR_BASE = 'https://update.rph.mornye.uk';
const APP_UPDATE_DOWNLOAD_PROXY_ENV = 'APP_UPDATE_DOWNLOAD_PROXIES';
const MAX_APP_UPDATE_EXTERNAL_REQUESTS = 50;
const MAX_APP_UPDATE_REDIRECTS = 5;
const DEFAULT_APP_UPDATE_DOWNLOAD_PROXIES = [
    'https://ghfast.top/',
    'https://gh.llkk.cc/',
    'https://ghproxy.net/',
    'https://ghproxy.cc/'
];
const PRESERVED_APP_UPDATE_ROOTS = new Set([
    'DB',
    '_worker.js',
    'work.js',
    'wrangler.toml',
    'update-upstream.bat',
    '.git',
    '.github'
]);
const REQUIRED_UPSTREAM_FILES = new Set([
    'index.html',
    'assets/css/styles.css',
    'assets/js/app.js'
]);
const MAX_APP_UPDATE_FILES = 200;
const MAX_APP_UPDATE_TOTAL_BYTES = 160 * 1024 * 1024;
const MAX_APP_UPDATE_FILE_BYTES = 32 * 1024 * 1024;
const APP_UPDATE_FILE_CONCURRENCY = 4;
// Cloudflare 免费版每个请求最多 50 次子请求（下载和 R2 读写都算），每个文件要下载一次、写一次，所以一次只处理 8 个，剩下的由页面接着请求。
const APP_UPDATE_FILES_PER_REQUEST = 8;
const MAX_PART_BYTES = 64 * 1024 * 1024;
const MAX_CHUNK_COUNT = 10000;
const MAX_PULL_CHUNKS = 8;
const MANIFEST_HISTORY_KEEP = 5;
const CHUNK_GC_GRACE_MS = 24 * 60 * 60 * 1000;
const CHUNK_GC_MAX_DELETE = 100;
const STREAM_SNAPSHOT_FORMAT = 'rp-sync-jsonl-v1';
const STREAM_SNAPSHOT_SCHEMA_VERSION = 4;
// 分块压缩后上传（gzip，由手机压缩和解压，服务器只存取不计算）。压缩块单独存放，和不压缩的块互不顶替。
const STREAM_GZIP_SCHEMA_VERSION = 6;
const STREAM_SCHEMA_VERSIONS = [STREAM_SNAPSHOT_SCHEMA_VERSION, STREAM_GZIP_SCHEMA_VERSION];

function chunkEncodingForSchema(schemaVersion) {
    return Number(schemaVersion) === STREAM_GZIP_SCHEMA_VERSION ? 'gzip' : 'raw-bytes';
}
const LEGACY_SNAPSHOT_FORMAT = 'rp-sync-json-v3';

const IMAGE_ADMIN_AUTH_COOKIE = 'rp_image_admin_auth';
const IMAGE_API_PATH = '/api/rp-image';
const IMAGE_THUMB_API_PATH = '/api/rp-image-thumb';
const IMAGE_TOKEN_HEADER = 'x-rp-image-token';
const IMAGE_ADMIN_PATH = '/image';
const IMAGE_PREFIX = 'rp-images';
const IMAGE_OBJECT_PREFIX = `${IMAGE_PREFIX}/characters`;
const IMAGE_THUMB_PREFIX = `${IMAGE_PREFIX}/thumbs`;
const IMAGE_DELETED_PREFIX = `${IMAGE_PREFIX}/_deleted`;
const IMAGE_MAX_BYTES = 64 * 1024 * 1024;
const IMAGE_THUMB_MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_MAX_REQUEST_URL_LENGTH = 32 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 300000;
const IMAGE_THUMB_READ_TIMEOUT_MS = 30000;
const IMAGE_DEFAULT_MODEL = 'nai-diffusion-4-5-full';
const IMAGE_DEFAULT_SIZE = '竖图';
const IMAGE_DEFAULT_STEPS = '40';
const IMAGE_DEFAULT_SCALE = '6';
const IMAGE_DEFAULT_CFG = '0';
const IMAGE_DEFAULT_SAMPLER = 'k_dpmpp_2m_sde';
const IMAGE_DEFAULT_NOISE_SCHEDULE = 'karras';
const IMAGE_PROVIDER_STD_ENV = 'IMAGE_PROVIDER_STD_URL';
const IMAGE_PROVIDER_STA1N_ENV = 'IMAGE_PROVIDER_STA1N_URL';
const IMAGE_RASTER_CONTENT_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/avif',
    'image/gif'
]);
const IMAGE_SIGNATURE_KEYS = [
    'provider',
    'tag',
    'model',
    'artist',
    'size',
    'steps',
    'scale',
    'cfg',
    'sampler',
    'negative',
    'nocache',
    'noise_schedule'
];
const IMAGE_NON_GENERATION_QUERY_KEYS = new Set([
    ...IMAGE_SIGNATURE_KEYS,
    'character_id',
    'character_uuid',
    'character_name',
    'provider',
    'requested_provider',
    'reroll_nonce',
    'token',
    'image_key',
    '_rph_retry'
]);
const IMAGE_GENERATION_PARAM_NAME_PATTERN = /^[A-Za-z0-9_.~-]{1,80}$/;

function buildInjectedBootstrap(updateInfo = null, mirrorBase = '', usage = false) {
    const safeInfo = updateInfo && typeof updateInfo === 'object'
        ? JSON.stringify(updateInfo).replace(/</g, '\\u003c')
        : 'null';
    // 分发端地址给模块管理的“工坊”用；分发端关闭时为空字符串。
    const safeMirrorBase = JSON.stringify(String(mirrorBase || '')).replace(/</g, '\\u003c');
    const diagnostics = JSON.stringify({ release: RPH_RELEASE_VERSION, upstream: updateInfo?.tag || CURRENT_UPSTREAM_VERSION, usage }).replace(/</g, '\\u003c');
    // 后台生成脚本只在设置页开关开着时由模块管理加载，这里只给地址（打包时按内容改写 ?v=）。
return `
<script>window.RPH_R2_UPDATE_INFO=${safeInfo};window.RPH_R2_MIRROR_BASE=${safeMirrorBase};window.RPH_R2_DIAGNOSTICS=${diagnostics};window.RPH_CHAT_BACKGROUND_URL="/DB/chat-background.js?v=r2-bg-1";</script>
<link rel="stylesheet" href="/DB/styles.css?v=r2-rebuild-1">
<script src="/DB/ui-kit.js?v=r2-ui-1"></script>
<script src="/DB/nav-adapter.js?v=sync-195"></script>
<script src="/DB/char-store.js?v=r2-rebuild-1"></script>
<script src="/DB/bootstrap.js?v=r2-rebuild-1"></script>
<script src="/DB/image-module.js?v=r2-img-1"></script>
<script src="/DB/module-loader.js?v=r2-workshop-1"></script>
`;
}

const updateNoticeButtonRewriter = {
    element(element) {
        if (element.getAttribute('@click') !== 'closeUpdateModal') return;
        element.setAttribute('@click', 'updateCountdown = 0; closeUpdateModal()');
        element.removeAttribute(':disabled');
        element.removeAttribute(':class');
    }
};

// 1.9.x 起公告弹窗在 ui-components.js 里倒计时 10 秒才能关闭；返回该文件时去掉倒计时，公告可以直接跳过。
const UPDATE_NOTICE_SCRIPT_PATH = 'assets/js/ui-components.js';
const UPDATE_NOTICE_COUNTDOWN_PATTERN = /countdownEndsAt = Date\.now\(\) \+ [\d_]+;/;
const UPDATE_NOTICE_COUNTDOWN_REPLACEMENT = 'countdownEndsAt = Date.now();';

async function skipUpdateNoticeCountdown(response) {
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    const text = (await response.text()).replace(UPDATE_NOTICE_COUNTDOWN_PATTERN, UPDATE_NOTICE_COUNTDOWN_REPLACEMENT);
    return new Response(text, { status: response.status, headers });
}

// Upstream 1.8.4/1.8.5 phone-home switches: presence.js / update-check.js
// no-op when their meta is absent. The script files themselves must keep
// being served (ui-components hard-references their globals).
const remotePingMetaRewriter = {
    element(element) {
        element.remove();
    }
};

// 2.0.4 起 cloud-backup.js 也从 rphub-update-api 这个 meta 拿服务地址。改个名留给它（打过补丁的 cloud-backup.js
// 读新名字），update-check.js 照旧找不到、不心跳。只有用户自己输入密钥点「下载备份」时才会连原作者的服务器。
const cloudBackupMetaRewriter = {
    element(element) {
        element.setAttribute('name', RP_HUB_CLOUD_BACKUP_META_NAME);
    }
};

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store'
        }
    });
}

function error(message, status = 400, extra = {}) {
    return json({ ok: false, error: message, ...extra }, status);
}

function createHttpError(message, status) {
    const failure = new Error(message);
    failure.status = status;
    return failure;
}

function getErrorStatus(err, fallback = 500) {
    const status = Number(err?.status);
    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : fallback;
}

function shouldInject(pathname) {
    return pathname === '/' || pathname === '/index.html';
}

function normalizeStaticPath(pathname) {
    if (pathname === '/') return 'index.html';
    const normalized = pathname.replace(/^\/+/, '');
    if (!normalized || normalized.includes('..') || normalized.startsWith('/')) return null;
    return normalized;
}

function getContentType(path) {
    if (path.endsWith('.html')) return 'text/html; charset=utf-8';
    if (path.endsWith('.css')) return 'text/css; charset=utf-8';
    if (path.endsWith('.js')) return 'application/javascript; charset=utf-8';
    if (path.endsWith('.json')) return 'application/json; charset=utf-8';
    if (path.endsWith('.png')) return 'image/png';
    if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
    if (path.endsWith('.webp')) return 'image/webp';
    if (path.endsWith('.svg')) return 'image/svg+xml; charset=utf-8';
    return 'application/octet-stream';
}

async function sha256Text(text) {
    return sha256Bytes(new TextEncoder().encode(text));
}

async function sha256Bytes(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function getSyncPassword(env) {
    const password = env?.[SYNC_PASSWORD_ENV];
    return typeof password === 'string' && password.length > 0 ? password : '';
}

async function timingSafeTextEqual(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    const [leftHash, rightHash] = await Promise.all([sha256Text(left), sha256Text(right)]);
    return leftHash === rightHash;
}

async function isRequestAuthorized(request, env) {
    const expectedPassword = getSyncPassword(env);
    if (!expectedPassword) return true;
    const providedPassword = request.headers.get(SYNC_PASSWORD_HEADER) || '';
    if (!providedPassword) return false;
    return timingSafeTextEqual(providedPassword, expectedPassword);
}

// 站点经优选域名或反代访问时，自己看到的地址和浏览器里的不同；浏览器标了 same-origin 的请求按本站处理。
function isCrossSiteRequest(request, url) {
    const site = request.headers.get('sec-fetch-site'), from = request.headers.get('origin');
    return site === 'cross-site' || (from !== null && from !== url.origin && site !== 'same-origin');
}

async function handleAuthStatus(request, env) {
    const authRequired = Boolean(getSyncPassword(env));
    const authenticated = !authRequired || await isRequestAuthorized(request, env);
    return json({ ok: true, authRequired, authenticated });
}

function getBucket(env) {
    const bucket = env?.[R2_BINDING];
    if (
        bucket
        && typeof bucket.get === 'function'
        && typeof bucket.put === 'function'
        && typeof bucket.delete === 'function'
        && typeof bucket.list === 'function'
    ) {
        return bucket;
    }
    throw new Error('Missing R2 binding: RP_SYNC_R2');
}

function imageJson(data, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            ...extraHeaders
        }
    });
}

function normalizeImageParam(value, maxLength = 30000) {
    const text = String(value || '').trim();
    return text.length > maxLength ? text.slice(0, maxLength) : text;
}

function collectExtraImageParams(url) {
    const entries = [];
    for (const [rawKey, rawValue] of url.searchParams.entries()) {
        const key = String(rawKey || '').trim();
        if (!IMAGE_GENERATION_PARAM_NAME_PATTERN.test(key)) continue;
        if (IMAGE_NON_GENERATION_QUERY_KEYS.has(key.toLowerCase())) continue;
        entries.push([key, normalizeImageParam(rawValue)]);
    }
    entries.sort((left, right) => {
        if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
        if (left[1] === right[1]) return 0;
        return left[1] < right[1] ? -1 : 1;
    });
    return entries;
}

function sanitizeImageKeySegment(value, fallback = '未命名角色') {
    const normalized = String(value || '')
        .normalize('NFKC')
        .trim()
        .replace(/[\\/:*?"<>|#%&{}$!`'@+=\s]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 96);
    return normalized || fallback;
}

function normalizeImageCharacterId(value) {
    const normalized = String(value || '').normalize('NFKC').trim();
    if (!normalized || normalized.length > 256 || /[\u0000-\u001f\u007f]/.test(normalized)) return '';
    return normalized;
}

function getImageProviderBase(provider, token) {
    const normalized = String(provider || '').trim().toLowerCase();
    if (normalized === 'sta1n') return 'https://nai.sta1n.cn';
    if (normalized === 'std') return 'https://std.loliyc.com';
    return String(token || '').trim().toUpperCase().startsWith('STA1N')
        ? 'https://nai.sta1n.cn'
        : 'https://std.loliyc.com';
}

function getImageProviderName(provider, token) {
    return getImageProviderBase(provider, token).includes('nai.sta1n.cn') ? 'sta1n' : 'std';
}

function getImageTokenProviderName(token) {
    const normalized = String(token || '').trim().toUpperCase();
    if (normalized.startsWith('STA1N')) return 'sta1n';
    if (normalized.startsWith('STD')) return 'std';
    return '';
}

function getImageClientToken(request, url) {
    return normalizeImageParam(request?.headers?.get(IMAGE_TOKEN_HEADER), 1000)
        || normalizeImageParam(url.searchParams.get('token'), 1000);
}

function getImageRequestToken(request, url, env) {
    return getImageClientToken(request, url)
        || normalizeImageParam(env?.IMAGE_GEN_TOKEN, 1000);
}

function assertImageTokenProvider(params, token) {
    const tokenProvider = getImageTokenProviderName(token);
    const requestedProvider = String(params.requested_provider || '').trim();
    if (tokenProvider && requestedProvider && tokenProvider !== requestedProvider) {
        throw createHttpError('生图密钥与图片使用的服务不一致', 409);
    }
}

function buildImageParams(url, token) {
    const params = {};
    for (const key of IMAGE_SIGNATURE_KEYS) {
        params[key] = normalizeImageParam(url.searchParams.get(key));
    }
    params.reroll_nonce = normalizeImageParam(url.searchParams.get('reroll_nonce'), 120);
    params.extra_params = collectExtraImageParams(url);
    const requestedProvider = String(params.provider || '').trim().toLowerCase();
    params.requested_provider = requestedProvider === 'sta1n' || requestedProvider === 'std'
        ? requestedProvider
        : '';
    // Keep the legacy provider normalization so old image signatures remain stable.
    params.provider = getImageProviderName(requestedProvider, token);
    params.character_id = normalizeImageCharacterId(
        url.searchParams.get('character_id') || url.searchParams.get('character_uuid')
    );
    params.character_name = normalizeImageParam(url.searchParams.get('character_name'), 300) || '未命名角色';
    params.model = params.model || IMAGE_DEFAULT_MODEL;
    params.size = params.size || IMAGE_DEFAULT_SIZE;
    params.steps = params.steps || IMAGE_DEFAULT_STEPS;
    params.scale = params.scale || IMAGE_DEFAULT_SCALE;
    params.cfg = params.cfg || IMAGE_DEFAULT_CFG;
    params.sampler = params.sampler || IMAGE_DEFAULT_SAMPLER;
    params.nocache = params.nocache || '0';
    params.noise_schedule = params.noise_schedule || IMAGE_DEFAULT_NOISE_SCHEDULE;
    return params;
}

function buildImageSignature(params) {
    const signature = {};
    for (const key of IMAGE_SIGNATURE_KEYS) signature[key] = params[key] || '';
    if (params.reroll_nonce) signature.reroll_nonce = params.reroll_nonce;
    if (params.extra_params?.length) signature.extra_params = params.extra_params;
    return JSON.stringify(signature);
}

async function buildImageLookupCandidates(params, token, allowProviderFallback = false) {
    const providers = allowProviderFallback && !params.requested_provider
        ? [params.provider, 'std', 'sta1n']
        : [params.provider];
    const candidates = [];
    for (const provider of [...new Set(providers.filter(Boolean))]) {
        const candidateParams = provider === params.provider
            ? params
            : { ...params, provider };
        const checksum = await sha256Text(buildImageSignature(candidateParams));
        candidates.push({
            params: candidateParams,
            checksum,
            key: createImageKey(candidateParams.character_name, checksum),
            deletedKey: createImageDeletedKey(candidateParams.character_name, checksum)
        });
    }
    return candidates;
}

function createImageKey(characterName, checksum) {
    return `${IMAGE_OBJECT_PREFIX}/${sanitizeImageKeySegment(characterName)}/${checksum}`;
}

function createImageThumbKey(characterName, checksum) {
    return `${IMAGE_THUMB_PREFIX}/${sanitizeImageKeySegment(characterName)}/${checksum}.webp`;
}

function createImageDeletedKey(characterName, checksum) {
    return `${IMAGE_DELETED_PREFIX}/${sanitizeImageKeySegment(characterName)}/${checksum}.json`;
}

function getImageChecksumFromKey(key) {
    const fileName = String(key || '').split('/').pop() || '';
    const match = fileName.match(/^([a-f0-9]{64})$/i);
    return match ? match[0].toLowerCase() : '';
}

function parseImageObjectKey(key) {
    const parts = String(key || '').split('/');
    if (parts[0] !== IMAGE_PREFIX || parts[1] !== 'characters') return null;
    const checksum = getImageChecksumFromKey(key);
    if (!checksum) return null;
    if (parts.length !== 4 || !parts[2]) return null;
    return {
        key: String(key),
        checksum,
        characterName: parts[2],
        groupId: parts[2]
    };
}

function createImageThumbKeyFromImageKey(key) {
    const parsed = parseImageObjectKey(key);
    if (!parsed) return '';
    return createImageThumbKey(parsed.characterName, parsed.checksum);
}

function getImageProviderOverride(params, env) {
    const provider = getImageProviderName(params?.provider, '');
    const configured = provider === 'sta1n'
        ? env?.[IMAGE_PROVIDER_STA1N_ENV]
        : env?.[IMAGE_PROVIDER_STD_ENV];
    const value = String(configured || '').trim();
    if (!value) return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        return url.origin;
    } catch (_) {
        return '';
    }
}

function buildImageUpstreamUrl(params, token, env) {
    if (!params.tag) throw new Error('缺少生图提示词');
    if (!token) throw new Error('请先填写生图密钥');
    const upstream = new URL('/generate', getImageProviderOverride(params, env) || getImageProviderBase(params.provider, token));
    upstream.searchParams.set('tag', params.tag);
    upstream.searchParams.set('token', token);
    upstream.searchParams.set('model', params.model);
    upstream.searchParams.set('artist', params.artist || '');
    upstream.searchParams.set('size', params.size);
    upstream.searchParams.set('steps', params.steps);
    upstream.searchParams.set('scale', params.scale);
    upstream.searchParams.set('cfg', params.cfg);
    upstream.searchParams.set('sampler', params.sampler);
    upstream.searchParams.set('negative', params.negative || '');
    upstream.searchParams.set('nocache', params.nocache);
    upstream.searchParams.set('noise_schedule', params.noise_schedule);
    if (params.reroll_nonce) upstream.searchParams.set('reroll_nonce', params.reroll_nonce);
    for (const [key, value] of params.extra_params || []) upstream.searchParams.append(key, value);
    return upstream.toString();
}

async function fetchImageWithTimeout(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
    try {
        return await fetch(url, {
            headers: {
                accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif',
                'user-agent': 'RPH-R2-Image-Cache'
            },
            signal: controller.signal
        });
    } catch (err) {
        if (err?.name === 'AbortError') throw createHttpError('生图服务请求超时', 504);
        throw err;
    } finally {
        clearTimeout(timeout);
    }
}

// 不用的 R2 对象把流关掉，不留给 GC。
async function discardBody(object) {
    try { await object?.body?.cancel?.(); } catch (_) { }
}

function imageResponse(body, contentType, extraHeaders = {}) {
    return new Response(body, {
        headers: {
            'content-type': contentType || 'image/png',
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
            ...extraHeaders
        }
    });
}

function imageHeaderValue(value) {
    return encodeURIComponent(String(value || ''));
}

function normalizeRasterContentType(value) {
    const contentType = String(value || '').split(';', 1)[0].trim().toLowerCase();
    return IMAGE_RASTER_CONTENT_TYPES.has(contentType) ? contentType : '';
}

function deletedImagePlaceholder(characterName) {
    const safeName = String(characterName || 'character')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .slice(0, 80);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
<rect width="960" height="640" rx="28" fill="#f6f7f9"/>
<rect x="56" y="56" width="848" height="528" rx="24" fill="#ffffff" stroke="#dfe3e8" stroke-width="2"/>
<text x="480" y="292" text-anchor="middle" font-family="Arial, sans-serif" font-size="34" font-weight="700" fill="#3f4652">图片已删除</text>
<text x="480" y="348" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" fill="#7b8491">${safeName}</text>
</svg>`;
}

async function readStreamChunk(reader, deadline, label) {
    if (!deadline) return reader.read();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw createHttpError(`${label}读取超时`, 504);
    let timeout;
    try {
        return await Promise.race([
            reader.read(),
            new Promise((_, reject) => {
                timeout = setTimeout(() => reject(createHttpError(`${label}读取超时`, 504)), remaining);
            })
        ]);
    } finally {
        if (timeout) clearTimeout(timeout);
    }
}

// 生图服务出错时常常照样回 200，只是正文不是图：Nai2API 直链回一张写着原因的 SVG，别的服务回 JSON 或网页。把原因挖出来给用户看。
async function describeNonImageReply(response, contentType) {
    let text = '';
    try { text = new TextDecoder().decode(await readLimitedBody(response.body, 64 * 1024, '生图服务回复', 502, 0, IMAGE_FETCH_TIMEOUT_MS)); } catch (_) { /* 读不到正文就只报类型 */ }
    let reason = '';
    try {
        const data = JSON.parse(text);
        reason = [data.error?.message, data.message, data.detail, data.error].find((item) => typeof item === 'string' && item) || '';
    } catch (_) {
        reason = (text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    }
    return reason ? reason.slice(0, 200) : `内容类型为 ${contentType || '未知'}`;
}

async function readLimitedBody(body, maxBytes, label, emptyStatus = 400, expectedBytes = 0, timeoutMs = 0) {
    if (!body || typeof body.getReader !== 'function') {
        throw createHttpError(`${label}为空`, emptyStatus);
    }
    const reader = body.getReader();
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
    const expected = Number(expectedBytes);
    let capacity = Number.isFinite(expected) && expected > 0
        ? Math.min(maxBytes, Math.max(1, Math.floor(expected)))
        : Math.min(maxBytes, 64 * 1024);
    let bytes = new Uint8Array(capacity);
    let total = 0;
    try {
        while (true) {
            const next = await readStreamChunk(reader, deadline, label);
            if (next.done) break;
            const chunk = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
            const required = total + chunk.byteLength;
            if (required > maxBytes) {
                await reader.cancel();
                throw createHttpError(`${label}过大：${required}/${maxBytes}`, 413);
            }
            if (required > bytes.byteLength) {
                let nextCapacity = Math.max(1, bytes.byteLength);
                while (nextCapacity < required) nextCapacity = Math.min(maxBytes, nextCapacity * 2);
                const expanded = new Uint8Array(nextCapacity);
                expanded.set(bytes.subarray(0, total));
                bytes = expanded;
            }
            bytes.set(chunk, total);
            total = required;
        }
    } catch (error) {
        try {
            await reader.cancel(error);
        } catch {
            // The upstream stream may already be closed.
        }
        throw error;
    } finally {
        reader.releaseLock();
    }
    if (total === 0) throw createHttpError(`${label}为空`, emptyStatus);
    return bytes.subarray(0, total);
}

async function readCachedImage(request, bucket, candidates) {
    // 墓碑和原图一起并行查，不再逐个等：有墓碑就回占位图（删掉的图不能再显示），否则按候选顺序取第一张存在的图。
    const [tombstones, objects] = await Promise.all([
        Promise.all(candidates.map((candidate) => bucket.get(candidate.deletedKey))),
        Promise.all(candidates.map((candidate) => bucket.get(candidate.key)))
    ]);
    const deletedAt = tombstones.findIndex(Boolean);
    const hitAt = deletedAt >= 0 ? -1 : objects.findIndex(Boolean);
    await Promise.all([...tombstones, ...objects.filter((object, index) => index !== hitAt)].map(discardBody));
    if (deletedAt >= 0) {
        const candidate = candidates[deletedAt];
        return imageResponse(request.method === 'HEAD' ? null : deletedImagePlaceholder(candidate.params.character_name), 'image/svg+xml; charset=utf-8', {
            'cache-control': 'private, no-store',
            'content-security-policy': "default-src 'none'; sandbox",
            'x-rp-image-cache': 'DELETED',
            'x-rp-image-key': imageHeaderValue(candidate.key)
        });
    }
    if (hitAt >= 0) {
        const candidate = candidates[hitAt];
        const cached = objects[hitAt];
        const contentType = normalizeRasterContentType(cached.httpMetadata?.contentType);
        if (!contentType) {
            await discardBody(cached);
            return error('图片格式不受支持', 415);
        }
        // 存好的图不会再变（重新生成会换 seed，地址就不同）：让浏览器留一份，每次显示前只带 ETag 问一句“变了没”，
        // 没变回 304 不传正文；删掉的图在上面已经回了占位图。
        const headers = {
            'cache-control': 'private, no-cache',
            etag: cached.httpEtag,
            'x-rp-image-cache': 'HIT',
            'x-rp-image-key': imageHeaderValue(candidate.key)
        };
        if (cached.httpEtag && request.headers.get('if-none-match') === cached.httpEtag) {
            await discardBody(cached);
            return new Response(null, { status: 304, headers });
        }
        if (request.method === 'HEAD') await discardBody(cached);
        return imageResponse(request.method === 'HEAD' ? null : cached.body, contentType, {
            'content-length': String(cached.size || 0),
            ...headers
        });
    }
    return null;
}

async function handleImageRender(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST' && request.method !== 'PUT') {
        return error('Method not allowed.', 405);
    }
    if (request.url.length > IMAGE_MAX_REQUEST_URL_LENGTH) {
        return error('生图请求参数过长', 414);
    }
    const url = new URL(request.url);
    const clientToken = getImageClientToken(request, url);
    const serverToken = normalizeImageParam(env?.IMAGE_GEN_TOKEN, 1000);
    const token = clientToken || serverToken;
    const params = buildImageParams(url, token);
    const candidates = await buildImageLookupCandidates(params, token, request.method !== 'POST');
    const primary = candidates[0];
    if (!primary) return error('缺少有效的角色名称', 400);
    // 从魔改版迁移来的图：记录里存着它在 R2 的准确位置，按参数找不到时就用它（只用于显示，不用于生成）。
    const migrated = request.method === 'POST' ? null : parseImageObjectKey(url.searchParams.get('image_key'));
    if (migrated) candidates.push({ params, key: migrated.key, deletedKey: createImageDeletedKey(migrated.characterName, migrated.checksum) });
    const bucket = getBucket(env);
    const cached = await readCachedImage(request, bucket, candidates);
    if (cached) return cached;

    if (request.method === 'PUT') return storeUploadedImage(request, env, bucket, primary);
    if (request.method !== 'POST') {
        return new Response(null, {
            status: 404,
            headers: {
                'cache-control': 'no-store',
                'x-rp-image-cache': 'MISS',
                'x-rp-image-key': imageHeaderValue(primary.key),
                'x-rp-image-generate-method': 'POST'
            }
        });
    }

    if (!token) return error('请先填写生图密钥', 401);
    if (!clientToken && !getSyncPassword(env)) return error('使用 IMAGE_GEN_TOKEN 时必须设置 RP_SYNC_PASSWORD', 503);
    // 配了同步密码就一律要带（和上传接口一样）：不然谁拿个生图密钥都能往这个站的 R2 里写图、把站主最旧的图挤掉。
    if (getSyncPassword(env) && !await isRequestAuthorized(request, env)) {
        return error('同步密码错误', 401, { authRequired: true });
    }
    assertImageTokenProvider(primary.params, token);

    // 不同页面可能由不同 Worker 处理。只有通过上面的校验，才可以登记任务或等另一页的结果。
    // R2 只存随机任务号。接手时使用本次请求的密钥，不保存或转发上一位调用者的密钥和错误。
    const jobKey = primary.key.replace(IMAGE_OBJECT_PREFIX, `${IMAGE_PREFIX}/_generating`);
    const owner = crypto.randomUUID();
    // 等响应头和读取正文各有一次超时，另留 30 秒写入。占用者中断时，用旧任务的 ETag 争取接手。
    const expires = job => job.uploaded.getTime() + 2 * IMAGE_FETCH_TIMEOUT_MS + 30000;
    let job = await bucket.put(jobKey, owner, { onlyIf: { etagDoesNotMatch: '*' } });
    // 给取得任务后的复查、生成、存图和释放任务留出子请求额度。等待时逐步放慢，最长间隔 30 秒。
    let waitBudget = 34;
    for (let poll = 0; !job && waitBudget > 0; poll++) {
        const active = await bucket.head(jobKey);
        waitBudget--;
        const remaining = active ? expires(active) - Date.now() : 0;
        if (remaining <= 0) {
            waitBudget -= 3;
            const result = await readCachedImage(request, bucket, candidates);
            if (result) return result;
            job = await bucket.put(jobKey, owner, {
                onlyIf: active ? { etagMatches: active.etag } : { etagDoesNotMatch: '*' }
            });
        } else {
            // 对方可能在写好原图之后、释放任务之前中断。
            if (poll % 6 === 1) {
                waitBudget--;
                if (await bucket.head(primary.key)) break;
            }
            await new Promise(resolve => setTimeout(resolve, Math.min(125 * 2 ** poll, 30000, remaining)));
        }
    }
    if (!job) return await readCachedImage(request, bucket, candidates) || error('图片仍在生成，请稍后重试', 504);
    try {
        // 首次查缓存和取得任务之间，另一页可能已经写好图并释放了任务。
        const result = await readCachedImage(request, bucket, candidates);
        if (result) return result;
        const upstreamUrl = buildImageUpstreamUrl(primary.params, token, env);
        const generated = await fetchGeneratedImage(upstreamUrl);
        if (generated instanceof Response) return generated;
        if ((await bucket.head(jobKey))?.etag !== job.etag || Date.now() >= expires(job)) {
            return await readCachedImage(request, bucket, candidates) || error('生图任务已过期，请重试', 504);
        }
        return await saveRenderedImage(request, bucket, primary, generated.imageBytes, generated.contentType, primary.params.provider);
    } finally {
        // 留出删除的时间，已到期或已由别的 Worker 接手时不能删它的任务。
        try {
            const current = await bucket.head(jobKey);
            if (current?.etag === job.etag && Date.now() < expires(job) - 10000) await bucket.delete(jobKey);
        } catch (_) { /* 释放失败时由后续请求按期限接手，保留本次生图的结果。 */ }
    }
}

async function fetchGeneratedImage(upstreamUrl) {
    const upstreamResponse = await fetchImageWithTimeout(upstreamUrl);
    if (!upstreamResponse.ok) {
        await discardBody(upstreamResponse);
        return error(`生图服务返回异常：HTTP ${upstreamResponse.status}`, upstreamResponse.status);
    }
    const contentType = (upstreamResponse.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (!IMAGE_RASTER_CONTENT_TYPES.has(contentType)) return error(`生图服务未返回图片：${await describeNonImageReply(upstreamResponse, contentType)}`, 502);
    const contentLength = Number(upstreamResponse.headers.get('content-length') || 0);
    if (contentLength > IMAGE_MAX_BYTES) {
        await discardBody(upstreamResponse);
        return error(`图片过大：${contentLength}/${IMAGE_MAX_BYTES}`, 413);
    }
    const imageBytes = await readLimitedBody(
        upstreamResponse.body,
        IMAGE_MAX_BYTES,
        '图片',
        502,
        contentLength,
        IMAGE_FETCH_TIMEOUT_MS
    );
    return { imageBytes, contentType };
}

// 直链与插件共用同一张缓存图。先写入的版本保留，迟到的上传不能替换已经列入清理计划的图。
async function saveRenderedImage(request, bucket, primary, imageBytes, contentType, provider) {
    const written = !await bucket.head(primary.deletedKey) && await bucket.put(primary.key, imageBytes, {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType },
        customMetadata: {
            checksum: primary.checksum,
            characterName: primary.params.character_name,
            provider,
            createdAt: String(Date.now())
        }
    });
    if (!written) return await readCachedImage(request, bucket, [primary]) || error('图片已变化，请重试', 409);
    return imageResponse(imageBytes, contentType, {
        'content-length': String(imageBytes.byteLength),
        'x-rp-image-cache': 'MISS',
        'x-rp-image-key': imageHeaderValue(primary.key)
    });
}

// 生图插件在浏览器里生成好图片后上传到这里；存放位置由参数算出（和直链生图同一个位置），插件不能指定。
async function storeUploadedImage(request, env, bucket, primary) {
    if (getSyncPassword(env) && !await isRequestAuthorized(request, env)) {
        return error('同步密码错误', 401, { authRequired: true });
    }
    const contentType = (request.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (!IMAGE_RASTER_CONTENT_TYPES.has(contentType)) return error('只支持 PNG、JPEG、WebP、AVIF 或 GIF 图片', 415);
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > IMAGE_MAX_BYTES) return error(`图片过大：${contentLength}/${IMAGE_MAX_BYTES}`, 413);
    const imageBytes = await readLimitedBody(request.body, IMAGE_MAX_BYTES, '图片', 413, contentLength, IMAGE_FETCH_TIMEOUT_MS);
    if (!imageBytes.byteLength) return error('图片为空', 400);
    return saveRenderedImage(request, bucket, primary, imageBytes, contentType, 'plugin');
}

async function readThumbnailBytes(request) {
    const contentType = (request.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (contentType !== 'image/webp') throw createHttpError('缩略图必须是 WebP 格式', 415);
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > IMAGE_THUMB_MAX_BYTES) {
        throw createHttpError(`缩略图过大：${contentLength}/${IMAGE_THUMB_MAX_BYTES}`, 413);
    }
    return readLimitedBody(
        request.body,
        IMAGE_THUMB_MAX_BYTES,
        '缩略图',
        413,
        contentLength,
        IMAGE_THUMB_READ_TIMEOUT_MS
    );
}

async function putImageThumbnail(bucket, imageKey, bytes) {
    const parsed = parseImageObjectKey(imageKey);
    if (!parsed) throw new Error('图片路径无效');
    const thumbKey = createImageThumbKey(parsed.characterName, parsed.checksum);
    const written = await bucket.put(thumbKey, bytes, {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'image/webp' },
        customMetadata: {
            imageKey,
            checksum: parsed.checksum,
            characterName: parsed.characterName,
            createdAt: String(Date.now())
        }
    });
    // 上传可能在删除原图之前开始，在批量删除之后才写完。
    if (await bucket.head(createImageDeletedKey(parsed.characterName, parsed.checksum))) {
        if (written) await bucket.delete(thumbKey);
        throw createHttpError('原图已删除，无法保存缩略图', 404);
    }
    return thumbKey;
}

async function handleImageThumbUpload(request, env) {
    if (request.method !== 'PUT' && request.method !== 'POST') return error('Method not allowed.', 405);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401, { authRequired: true });
    const url = new URL(request.url);
    const token = getImageRequestToken(request, url, env);
    const params = buildImageParams(url, token);
    const candidates = await buildImageLookupCandidates(params, token, true);
    const bucket = getBucket(env);
    let imageKey = '';
    let thumbKey = '';
    for (const candidate of candidates) {
        if (await bucket.head(candidate.key)) {
            imageKey = candidate.key;
            thumbKey = createImageThumbKey(candidate.params.character_name, candidate.checksum);
            break;
        }
    }
    if (!imageKey) return error('原图不存在，无法保存缩略图', 404);
    if (await bucket.head(thumbKey)) return json({ ok: true, existed: true, key: thumbKey });
    const bytes = await readThumbnailBytes(request);
    await putImageThumbnail(bucket, imageKey, bytes);
    return json({ ok: true, key: thumbKey, bytes: bytes.byteLength });
}

function readCookie(request, name) {
    const header = request.headers.get('cookie') || '';
    const prefix = `${name}=`;
    return header.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length) || '';
}

async function imageAdminSessionToken(password) {
    return sha256Text(`rp-image-admin:${password}`);
}

function imageAdminSessionCookie(value) {
    return `${IMAGE_ADMIN_AUTH_COOKIE}=${value}; Path=/image; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`;
}

async function isImageAdminAuthorized(request, env) {
    const expectedPassword = getSyncPassword(env);
    if (!expectedPassword) return true;
    const providedPassword = request.headers.get(SYNC_PASSWORD_HEADER) || '';
    if (providedPassword && await timingSafeTextEqual(providedPassword, expectedPassword)) return true;
    const sessionToken = readCookie(request, IMAGE_ADMIN_AUTH_COOKIE);
    return Boolean(sessionToken) && await timingSafeTextEqual(sessionToken, await imageAdminSessionToken(expectedPassword));
}

function formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = Math.max(0, Number(bytes) || 0);
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${value.toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
}

async function listImageThumbKeys(bucket) {
    const keys = new Set();
    let cursor;
    do {
        const page = await bucket.list({ prefix: `${IMAGE_THUMB_PREFIX}/`, cursor, limit: 1000 });
        for (const object of page.objects || []) keys.add(object.key);
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
}

async function listImageObjects(bucket) {
    const rawObjects = [];
    const thumbKeysPromise = listImageThumbKeys(bucket);
    let cursor;
    do {
        const page = await bucket.list({
            prefix: `${IMAGE_OBJECT_PREFIX}/`,
            cursor,
            limit: 1000,
            include: ['httpMetadata', 'customMetadata']
        });
        for (const object of page.objects || []) {
            const parsed = parseImageObjectKey(object.key);
            if (!parsed) continue;
            const thumbKey = createImageThumbKeyFromImageKey(object.key);
            rawObjects.push({
                ...parsed,
                thumbKey,
                hasThumb: false,
                size: Number(object.size || 0),
                uploaded: object.uploaded ? new Date(object.uploaded).toISOString() : '',
                contentType: object.httpMetadata?.contentType || 'image/png',
                characterName: object.customMetadata?.characterName || parsed.characterName
            });
        }
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    const thumbKeys = await thumbKeysPromise;
    return rawObjects.map((object) => ({
        ...object,
        hasThumb: object.thumbKey ? thumbKeys.has(object.thumbKey) : false
    }));
}

function buildImageLibrary(objects) {
    const groups = new Map();
    for (const object of objects) {
        const groupId = object.groupId || object.characterName || '未命名角色';
        if (!groups.has(groupId)) {
            groups.set(groupId, {
                id: groupId,
                name: object.characterName || '未命名角色',
                count: 0,
                size: 0,
                sizeHuman: '0 B',
                images: []
            });
        }
        const group = groups.get(groupId);
        group.count += 1;
        group.size += object.size;
        group.sizeHuman = formatBytes(group.size);
        group.images.push({
            key: object.key,
            thumbKey: object.thumbKey,
            hasThumb: object.hasThumb,
            size: object.size,
            sizeHuman: formatBytes(object.size),
            uploaded: object.uploaded,
            contentType: object.contentType,
            characterName: object.characterName,
            groupId
        });
    }
    return Array.from(groups.values())
        .map((group) => ({
            ...group,
            images: group.images.sort((a, b) => String(b.uploaded).localeCompare(String(a.uploaded)))
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN') || a.id.localeCompare(b.id));
}

async function writeImageTombstone(bucket, object, reason = 'manual-delete') {
    const parsed = parseImageObjectKey(object.key);
    if (!parsed) return 0;
    const record = await bucket.put(
        createImageDeletedKey(parsed.characterName, parsed.checksum),
        JSON.stringify({
            key: object.key,
            characterName: object.characterName || parsed.characterName,
            deletedAt: new Date().toISOString(),
            reason
        }),
        { httpMetadata: { contentType: 'application/json; charset=utf-8' } }
    );
    return record.size;
}

// ---- 测试版生图设置（存在 R2，不进 RPH 设置数据）与 R2 存储管理 ----
const IMAGE_SETTINGS_KEY = `${IMAGE_PREFIX}/_settings.json`;
const IMAGE_SAMPLERS = ['k_euler', 'k_euler_ancestral', 'k_dpmpp_2s_ancestral', 'k_dpmpp_2m', 'k_dpmpp_2m_sde', 'k_dpmpp_sde'];
// 分辨率和 RPH 的「生图比例」拼成尺寸名，如「2K竖图」；上游 2026-08-21 删掉了 2K/4K 选项，这里补回。
const IMAGE_RESOLUTIONS = ['', '2K', '4K'];
const IMAGE_NOISE_SCHEDULES = ['karras', 'native', 'exponential', 'polyexponential'];
// generator：'direct' 是现在的直链；其他值是生图插件注册的接口 id。负面提示词留空表示用生图模块自带的默认值。
const IMAGE_SETTINGS_DEFAULTS = Object.freeze({
    storageLimitGb: 9,
    generator: 'direct',
    params: Object.freeze({ steps: 28, scale: 6, cfg: 0, sampler: IMAGE_DEFAULT_SAMPLER, noise_schedule: 'karras', resolution: '', negative: '' })
});
const R2_FREE_BYTES = 10 * 1024 ** 3;
// 一次请求最多删多少张：免费版每个请求只有 50 次子请求（列表、写墓碑、删除都算），超了会在写完墓碑、还没删原图时中断，
// 图就成了"已删除"却还占着空间，下次清理又选中同一批、在同一处失败。剩下的由前端继续调用。
const STORAGE_CLEANUP_BATCH = 15;

function clampNumber(value, min, max, fallback, digits = 0) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    const factor = 10 ** digits;
    return Math.min(max, Math.max(min, Math.round(number * factor) / factor));
}

function normalizeImageSettings(value = {}) {
    // 上限至少 0.1 GB：填 0 或太小的数会把所有图都列进清理计划，按无效处理。
    const limit = Math.round(Number(value.storageLimitGb) * 10) / 10;
    const params = value.params && typeof value.params === 'object' ? value.params : {};
    const defaults = IMAGE_SETTINGS_DEFAULTS.params;
    const generator = String(value.generator || '').trim();
    return {
        storageLimitGb: Number.isFinite(limit) && limit >= 0.1 ? Math.min(1024, limit) : IMAGE_SETTINGS_DEFAULTS.storageLimitGb,
        generator: /^[a-z0-9-]{3,32}$/.test(generator) || generator === 'direct' ? generator : 'direct',
        params: {
            steps: clampNumber(params.steps, 1, 50, defaults.steps),
            scale: clampNumber(params.scale, 0, 10, defaults.scale, 1),
            cfg: clampNumber(params.cfg, 0, 1, defaults.cfg, 2),
            sampler: IMAGE_SAMPLERS.includes(params.sampler) ? params.sampler : defaults.sampler,
            noise_schedule: IMAGE_NOISE_SCHEDULES.includes(params.noise_schedule) ? params.noise_schedule : defaults.noise_schedule,
            resolution: IMAGE_RESOLUTIONS.includes(params.resolution) ? params.resolution : defaults.resolution,
            negative: typeof params.negative === 'string' ? params.negative.slice(0, 2000) : defaults.negative
        }
    };
}

async function readImageSettings(bucket) {
    const object = await bucket.get(IMAGE_SETTINGS_KEY);
    if (!object) return normalizeImageSettings();
    try {
        return normalizeImageSettings(JSON.parse(await object.text()));
    } catch (_) {
        return normalizeImageSettings();
    }
}

async function writeImageSettings(bucket, value) {
    const settings = normalizeImageSettings(value);
    await bucket.put(IMAGE_SETTINGS_KEY, JSON.stringify(settings), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' }
    });
    return settings;
}

const STORAGE_CATEGORIES = [
    [`${IMAGE_OBJECT_PREFIX}/`, 'images', '图片'],
    [`${IMAGE_THUMB_PREFIX}/`, 'thumbs', '缩略图'],
    [`${IMAGE_PREFIX}/`, 'imageMeta', '生图记录'],
    ['rp-sync/', 'sync', '云同步数据'],
    ['rp-h3/', 'videos', '视频'],
    [`${APP_UPDATE_PREFIX}/`, 'appUpdate', '程序更新文件']
];

function imageCleanupVersion(object) {
    return object.version || (object.etag && object.uploaded ? `${object.etag}:${new Date(object.uploaded).getTime()}` : '');
}

// 预览和每批执行都要核对当前用量。一次遍历同时取到待删原图和缩略图，无需再拉取图库。
async function scanImageStorage(bucket) {
    const categories = new Map(STORAGE_CATEGORIES.map(([, id, label]) => [id, { id, label, bytes: 0, count: 0 }]));
    categories.set('other', { id: 'other', label: '其他', bytes: 0, count: 0 });
    const images = [];
    const thumbs = new Map();
    let totalBytes = 0;
    let pages = 0;
    let cursor;
    do {
        const page = await bucket.list({ cursor, limit: 1000 });
        pages += 1;
        for (const object of page.objects || []) {
            const size = Number(object.size || 0);
            totalBytes += size;
            const id = STORAGE_CATEGORIES.find(([prefix]) => object.key.startsWith(prefix))?.[1] || 'other';
            const category = categories.get(id);
            category.bytes += size;
            category.count += 1;
            if (id === 'images' && parseImageObjectKey(object.key)) {
                images.push({ key: object.key, size, version: imageCleanupVersion(object), uploaded: object.uploaded ? new Date(object.uploaded).getTime() : 0 });
            } else if (id === 'thumbs') {
                thumbs.set(object.key, { size, version: imageCleanupVersion(object) });
            }
        }
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    const settings = await readImageSettings(bucket);
    const limitBytes = settings.storageLimitGb * 1024 ** 3;
    const targets = [];
    let freed = 0;
    for (const image of images.sort((a, b) => a.uploaded - b.uploaded)) {
        if (totalBytes - freed <= limitBytes) break;
        const thumbKey = createImageThumbKeyFromImageKey(image.key);
        const thumb = thumbs.get(thumbKey);
        const size = image.size + (thumb?.size || 0);
        targets.push({ key: image.key, size, thumbKey, version: image.version, thumbVersion: thumb?.version ?? null });
        freed += size;
    }
    const report = {
        ok: true,
        totalBytes,
        totalHuman: formatBytes(totalBytes),
        freeBytes: R2_FREE_BYTES,
        limitBytes,
        limitHuman: formatBytes(limitBytes),
        over: totalBytes > limitBytes,
        categories: [...categories.values()].map((item) => ({ ...item, human: formatBytes(item.bytes) })),
        cleanup: {
            keys: targets.map((item) => item.key),
            versions: targets.map((item) => [item.version, item.thumbVersion]),
            batchSize: STORAGE_CLEANUP_BATCH,
            count: targets.length, bytes: freed, human: formatBytes(freed), enough: totalBytes - freed <= limitBytes
        }
    };
    return { report, targets, pages };
}

// 先写删除记录（聊天里显示“已删除”而不是重新生成），再把原图和缩略图一次删掉；返回释放的字节数。
async function deleteImageObjects(bucket, objects, reason) {
    const records = await Promise.all(objects.map((object) => writeImageTombstone(bucket, object, reason)));
    const keys = objects.flatMap((object) => object.thumbKey ? [object.key, object.thumbKey] : [object.key]);
    for (let index = 0; index < keys.length; index += 1000) await bucket.delete(keys.slice(index, index + 1000));
    return {
        deletedBytes: objects.reduce((sum, object) => sum + object.size, 0),
        recordBytes: records.reduce((sum, size) => sum + size, 0)
    };
}

// 只允许删确认范围中仍需清理的前几张。重放、换图或别处已删时，不能用后面的图补足数量。
async function runStorageCleanup(bucket, plan) {
    const { keys, versions } = plan || {};
    const stale = () => createHttpError('清理计划已变化，请到图片管理重新确认。', 409);
    if (!Array.isArray(keys) || !keys.length || keys.length > STORAGE_CLEANUP_BATCH ||
        !Array.isArray(versions) || keys.length !== versions.length) throw stale();
    const { report, targets, pages } = await scanImageStorage(bucket);
    // 50 次子请求中，还要扣掉列表、读取设置和批量删除。每张图各查一次原图和缩略图，再写一条删除记录。
    let budget = 50 - pages - 2;
    const objects = [];
    for (const [index, object] of targets.slice(0, keys.length).entries()) {
        const version = versions[index];
        if (object.key !== keys[index] || !object.version || object.thumbVersion === '' || !Array.isArray(version) ||
            object.version !== version[0] || object.thumbVersion !== version[1]) throw stale();
        budget -= 3;
        if (budget < 0) break;
        objects.push(object);
    }
    if (targets.length && !objects.length) throw createHttpError('存储对象过多，请在图库中分批删除。', 503);
    // 列表可能跨很多页，首批对象在扫描结束时已经变化。写任何删除记录前先逐个核对这批版本。
    const checkVersion = async (key, version) => {
        const current = await bucket.head(key);
        if ((current ? imageCleanupVersion(current) : null) !== version) throw stale();
    };
    await Promise.all(objects.flatMap(object => [
        checkVersion(object.key, object.version),
        checkVersion(object.thumbKey, object.thumbVersion)
    ]));
    const { deletedBytes, recordBytes } = await deleteImageObjects(bucket, objects, 'storage-cleanup');
    return {
        ok: true,
        deletedCount: objects.length,
        deletedHuman: formatBytes(deletedBytes),
        over: report.totalBytes - deletedBytes + recordBytes > report.limitBytes,
        remaining: report.cleanup.count - objects.length
    };
}

function imageAdminHtml() {
    return new Response(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>图片管理</title>
<style>
:root{color-scheme:light;--bg:#f7f8fa;--surface:#fff;--raised:#eef0f4;--hover:#f1f3f7;--line:#e4e7ec;--text:#1a1d23;--muted:#7a8191;--accent:#3b6cf6;--accent-soft:#e8eefe;--danger:#e04646;--danger-soft:#fdecec}
:root[data-theme=dark]{color-scheme:dark;--bg:#16171b;--surface:#1e1f24;--raised:#2a2b31;--hover:#26272d;--line:#31323a;--text:#e5e6ea;--muted:#8e92a0;--accent:#7f9cff;--accent-soft:#283157;--danger:#f07070;--danger-soft:#3b2326}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;font:13px/1.45 Inter,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:var(--bg);color:var(--text)}
button,input,a{font:inherit;color:inherit}.hidden{display:none!important}svg{width:15px;height:15px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 11px;border:1px solid var(--line);border-radius:8px;background:var(--surface);font-weight:600;cursor:pointer;text-decoration:none;white-space:nowrap;transition:background .15s,border-color .15s,transform .1s}.btn:hover{background:var(--hover)}.btn:active{transform:scale(.97)}.btn:disabled{opacity:.45;cursor:not-allowed;transform:none}.btn.icon{width:32px;padding:0}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}.btn.danger{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 35%,var(--line))}.btn.danger:hover{background:var(--danger-soft)}.btn.danger-fill{background:var(--danger);border-color:var(--danger);color:#fff}.btn.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}
.sub{color:var(--muted);font-size:11px}
.auth{min-height:100%;display:grid;place-items:center;padding:20px}.card{width:min(360px,100%);padding:26px;background:var(--surface);border:1px solid var(--line);border-radius:14px}.card h2{margin:0 0 4px;font-size:18px}.card input{width:100%;height:40px;margin:18px 0 12px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:var(--raised)}.card .btn{width:100%;height:40px}.msg{min-height:20px;margin-top:10px;color:var(--danger)}
#app{height:100%;display:grid;grid-template-columns:240px minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.side{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--line);background:var(--surface)}.side-head{padding:14px 12px 10px}.side-head h1{margin:0;font-size:15px}.search{position:relative;display:block;margin-top:10px}.search svg{position:absolute;left:10px;top:50%;margin-top:-7.5px;color:var(--muted)}.search input{width:100%;height:33px;padding:0 10px 0 31px;border:1px solid var(--line);border-radius:8px;background:var(--raised)}.search input:focus,.card input:focus{outline:none;border-color:var(--accent)}
.char-list{flex:1;min-height:0;overflow:auto;padding:2px 8px 10px}.char{display:flex;align-items:center;gap:9px;width:100%;height:36px;margin-bottom:2px;padding:0 8px;border:0;border-radius:8px;background:none;text-align:left;cursor:pointer}.char:hover{background:var(--hover)}.char.active{background:var(--accent-soft);color:var(--accent)}
.avatar{flex:none;width:22px;height:22px;border-radius:50%;background:var(--raised);display:grid;place-items:center;font-size:11px;font-weight:700;color:var(--muted);overflow:hidden}.avatar img{width:100%;height:100%;object-fit:cover}.char.active .avatar{background:var(--accent);color:#fff}.char-name{flex:1;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.char-count{color:var(--muted);font-size:11px}
.main{min-width:0;min-height:0;display:flex;flex-direction:column}
.main-head{display:flex;align-items:center;gap:10px;padding:12px 18px;border-bottom:1px solid var(--line);background:var(--surface)}.main-title{flex:1;min-width:0}.main-title h2{margin:0;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.actions{display:flex;gap:6px}
.scroll{flex:1;min-height:0;overflow:auto;padding:14px 18px 90px}
.notice{margin-bottom:12px;padding:8px 12px;border-radius:8px;background:var(--accent-soft);color:var(--text)}.notice:empty{display:none}.notice.error{background:var(--danger-soft);color:var(--danger)}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:10px}.photo{position:relative;padding:0;border:0;border-radius:10px;overflow:hidden;background:var(--raised);cursor:pointer;aspect-ratio:2/3;content-visibility:auto;contain-intrinsic-size:112px 168px}.photo img{width:100%;height:100%;object-fit:cover;display:block;transition:filter .2s}
.photo-size{position:absolute;left:7px;bottom:6px;font-size:10px;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.6)}.photo-owner{position:absolute;left:7px;top:6px;max-width:calc(100% - 14px);font-size:10px;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.blurred .photo img{filter:blur(18px) saturate(.6);opacity:.35}.blurred .photo::after{content:"";position:absolute;left:50%;top:50%;width:22px;height:22px;margin:-11px 0 0 -11px;background:var(--muted);-webkit-mask:var(--eye-off) center/contain no-repeat;mask:var(--eye-off) center/contain no-repeat}.blurred .photo-size,.blurred .photo-owner{color:var(--muted);text-shadow:none}
:root{--eye-off:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22'/%3E%3C/svg%3E")}
.check{position:absolute;top:7px;right:7px;width:20px;height:20px;border-radius:50%;border:2px solid #fff;background:rgba(0,0,0,.25);box-shadow:0 1px 4px rgba(0,0,0,.3);display:none}.selecting .check{display:block}.photo.selected{box-shadow:0 0 0 3px var(--accent) inset}.photo.selected .check{background:var(--accent)}.photo.selected .check::after{content:"";position:absolute;left:5px;top:1px;width:5px;height:10px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
.empty{padding:70px 20px;text-align:center;color:var(--muted)}
.storage{grid-column:1/-1;max-width:720px}.storage h3{margin:18px 0 10px;font-size:13px}.meter{position:relative;height:12px;border-radius:999px;background:var(--raised);overflow:hidden}.meter-bar{height:100%;border-radius:inherit;background:var(--accent)}.meter-bar.over{background:var(--danger)}.meter-limit{position:absolute;top:0;bottom:0;width:3px;background:var(--text)}.meter-text{margin-top:8px;color:var(--muted)}.big{font-size:22px;font-weight:700;color:var(--text)}.cat{display:grid;grid-template-columns:110px minmax(0,1fr) 90px;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--line)}.cat .meter{height:8px}.cat-size{text-align:right;color:var(--muted)}.cleanup{margin-top:18px;padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}.cleanup p{margin:0 0 10px}.limit-row{display:flex;align-items:center;gap:8px;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}.limit-input{width:80px;height:32px;margin:0 4px;padding:0 8px;border:1px solid var(--line);border-radius:8px;background:var(--raised)}
.select-bar{position:fixed;left:calc(50% + 120px);bottom:18px;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:8px 8px 8px 16px;border:1px solid var(--line);border-radius:12px;background:var(--surface);box-shadow:0 10px 30px -12px rgba(0,0,0,.35);z-index:5;white-space:nowrap}
.viewer{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;background:rgba(10,10,14,.94)}.viewer img{max-width:calc(100vw - 140px);max-height:calc(100vh - 100px);object-fit:contain;border-radius:6px;user-select:none}.viewer-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;color:#ddd}.viewer-top .btn{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14);color:#fff}.viewer-top .btn.danger{color:#ff9d9d}
.nav{position:absolute;top:50%;width:44px;height:44px;margin-top:-22px;border:0;border-radius:50%;background:rgba(255,255,255,.1);color:#fff;font-size:26px;cursor:pointer}.nav:hover{background:rgba(255,255,255,.2)}.nav:disabled{opacity:.2;cursor:default}.prev{left:14px}.next{right:14px}
.dialog{position:fixed;inset:0;z-index:30;display:grid;place-items:center;padding:16px;background:rgba(0,0,0,.4);backdrop-filter:blur(4px)}.dialog-box{width:min(360px,100%);padding:20px;border:1px solid var(--line);border-radius:14px;background:var(--surface);animation:pop .18s ease-out}.dialog-box h3{margin:0 0 8px;font-size:16px}.dialog-box p{margin:0 0 18px;color:var(--muted);line-height:1.6}.dialog-actions{display:flex;justify-content:flex-end;gap:8px}@keyframes pop{from{opacity:0;transform:translateY(8px) scale(.97)}}
.mobile-only{display:none}
@media(max-width:720px){#app{grid-template-columns:minmax(0,1fr)}.side{border-right:0}.show-main .side{display:none}body:not(.show-main) .main{display:none}.mobile-only{display:inline-flex}.main-head{padding:10px 12px;flex-wrap:wrap}.actions{width:100%}.actions .btn{flex:1}.scroll{padding:10px 10px 90px}.gallery{grid-template-columns:repeat(3,1fr);gap:6px}.viewer img{max-width:100vw;max-height:calc(100vh - 110px);border-radius:0}.nav{display:none}.select-bar{left:10px;right:10px;bottom:10px;transform:none;justify-content:space-between}}
</style></head><body>
<section id="auth" class="auth hidden"><div class="card"><h2>图片管理</h2><div class="sub">请输入同步密码</div><input id="password" type="password" placeholder="同步密码" autocomplete="current-password"><button id="login" class="btn primary">进入</button><div id="authMsg" class="msg"></div></div></section>
<section id="app" class="hidden">
<aside class="side"><div class="side-head"><h1>图片管理</h1><div id="stats" class="sub">加载中…</div><label class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg><input id="filter" type="search" placeholder="搜索角色"></label></div><div id="characters" class="char-list"></div></aside>
<main class="main"><div class="main-head"><button id="back" class="btn icon mobile-only" type="button" aria-label="返回">‹</button><div class="main-title"><h2 id="groupTitle"></h2><div id="groupMeta" class="sub"></div></div><div class="actions">
<button id="refresh" class="btn icon" title="刷新"><svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>
<button id="blurToggle" class="btn icon" title="隐藏图片"><svg viewBox="0 0 24 24"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22"/></svg></button>
<button id="exportZip" class="btn"><svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>导出</button>
<button id="selectMode" class="btn danger"><svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>删除</button>
</div></div><div id="scroll" class="scroll"><div id="notice" class="notice"></div><div id="gallery" class="gallery"></div><div id="sentinel"></div></div></main>
<div id="selectBar" class="select-bar hidden"><span id="selectCount">已选 0 张</span><button id="selectAll" class="btn">全选</button><button id="cancelSelect" class="btn">取消</button><button id="deleteSelected" class="btn danger-fill" disabled>删除</button></div>
</section>
<section id="viewer" class="viewer hidden"><div class="viewer-top"><span id="viewerInfo"></span><div class="actions"><a id="viewerDownload" class="btn" download>下载</a><button id="viewerVideo" class="btn hidden">生成视频</button><button id="viewerDelete" class="btn danger">删除</button><button id="closeViewer" class="btn">关闭</button></div></div><button id="prev" class="nav prev" aria-label="上一张">‹</button><img id="viewerImage" alt=""><button id="next" class="nav next" aria-label="下一张">›</button></section>
<div id="dialog" class="dialog hidden"><div class="dialog-box" role="dialog" aria-modal="true"><h3 id="dialogTitle"></h3><p id="dialogText"></p><div class="dialog-actions"><button id="dialogCancel" class="btn">取消</button><button id="dialogOk" class="btn danger-fill">删除</button></div></div></div>
<script>
var passwordStorageKey='rp_hub_sync_password_v1',themeStorageKey='rphub-appearance',blurStorageKey='rph_image_admin_blur',ALL='__all__',STORAGE='__storage__',BATCH=60,EXPORT_WARN_BYTES=500*1024*1024;
function $(id){return document.getElementById(id);}
var passwordInput=$('password'),authBox=$('auth'),appBox=$('app'),authMsg=$('authMsg'),stats=$('stats'),notice=$('notice'),filter=$('filter'),characters=$('characters'),gallery=$('gallery'),groupTitle=$('groupTitle'),groupMeta=$('groupMeta'),selectBar=$('selectBar'),selectCount=$('selectCount'),deleteSelectedButton=$('deleteSelected'),viewer=$('viewer'),viewerImage=$('viewerImage'),viewerInfo=$('viewerInfo'),viewerDownload=$('viewerDownload'),blurToggle=$('blurToggle'),exportButton=$('exportZip');
var data=null,current=ALL,selecting=false,selected=new Set(),shown=0,viewIndex=-1,thumbQueue=[],thumbBusy=0,exporting=false;
function esc(s){return String(s||'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function stored(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}
function store(k,v){try{localStorage.setItem(k,v);}catch(e){}}
function pass(){return stored(passwordStorageKey);}
function applyTheme(){document.documentElement.dataset.theme=stored(themeStorageKey)==='dark'?'dark':'light';}
function headers(){return {'x-rp-sync-password':pass(),'content-type':'application/json'};}
async function api(path,options){var res=await fetch(path,Object.assign({},options||{},{headers:Object.assign(headers(),(options&&options.headers)||{})})),body=await res.json().catch(function(){return {ok:false,error:'响应异常'};});if(!res.ok||body.ok===false)throw new Error(body.error||('请求失败（HTTP '+res.status+'）'));return body;}
function imgUrl(k){return '/image/api/image?key='+encodeURIComponent(k);}
function thumbUrl(k){return '/image/api/thumb?key='+encodeURIComponent(k);}
function fmt(bytes){var u=['B','KB','MB','GB'],v=Math.max(0,Number(bytes)||0),i=0;while(v>=1024&&i<u.length-1){v/=1024;i++;}return v.toFixed(i?2:0)+' '+u[i];}
function day(s){return s?String(s).slice(0,16).replace('T',' '):'';}
function sum(list){var n=0;list.forEach(function(img){n+=img.size||0;});return n;}
function setNotice(s,b){notice.textContent=s||'';notice.classList.toggle('error',Boolean(b));}
function groups(){return (data&&data.characters)||[];}
function allImages(){var list=[];groups().forEach(function(g){g.images.forEach(function(img){list.push(img);});});return list.sort(function(a,b){return String(b.uploaded).localeCompare(String(a.uploaded));});}
var cachedAll=null;
function images(){if(current===STORAGE)return [];if(current===ALL)return cachedAll||(cachedAll=allImages());var list=groups();for(var i=0;i<list.length;i++)if(list[i].id===current)return list[i].images;return [];}
function viewName(){if(current===STORAGE)return '存储空间';if(current===ALL)return '全部图片';var g=groups().filter(function(x){return x.id===current;})[0];return g?g.name:'';}
function renderStats(){var all=allImages();stats.textContent=all.length+' 张图片 · '+fmt(sum(all));}
function renderCharacters(){var q=filter.value.trim().toLowerCase(),list=groups().filter(function(g){return !q||String(g.name||'').toLowerCase().indexOf(q)>=0;});var html='<button class="char'+(current===ALL?' active':'')+'" data-group="'+ALL+'"><span class="avatar"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></span><span class="char-name">全部图片</span><span class="char-count">'+allImages().length+'</span></button><button class="char'+(current===STORAGE?' active':'')+'" data-group="'+STORAGE+'"><span class="avatar"><svg viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg></span><span class="char-name">存储空间</span><span class="char-count"></span></button>';html+=list.map(function(g){return '<button class="char'+(g.id===current?' active':'')+'" data-group="'+esc(g.id)+'" title="'+esc(g.name)+'"><span class="avatar">'+esc(String(g.name||'?').replace(/^[“"'「『【[(（]+/,'').slice(0,1)||'?')+'</span><span class="char-name">'+esc(g.name)+'</span><span class="char-count">'+g.images.length+'</span></button>';}).join('');if(q&&!list.length)html+='<div class="empty">未找到匹配的角色</div>';characters.innerHTML=html;}
function renderHead(){var list=images(),storage=current===STORAGE;groupTitle.textContent=viewName();groupMeta.textContent=storage?'R2 存储用量':list.length+' 张 · '+fmt(sum(list));[blurToggle,exportButton,$('selectMode')].forEach(function(b){b.classList.toggle('hidden',storage);});exportButton.disabled=!list.length||exporting;$('selectMode').disabled=!list.length;}
function tile(img,index){return '<button class="photo'+(selected.has(img.key)?' selected':'')+'" data-index="'+index+'"><img loading="lazy" decoding="async" src="'+esc(img.hasThumb?thumbUrl(img.key):imgUrl(img.key))+'" alt=""'+(img.hasThumb?'':' data-needs-thumb="1"')+'>'+(current===ALL?'<span class="photo-owner">'+esc(img.characterName)+'</span>':'')+'<span class="photo-size">'+esc(img.sizeHuman)+'</span><span class="check"></span></button>';}
function appendBatch(){var list=images();if(shown>=list.length)return;var html='',end=Math.min(list.length,shown+BATCH);for(var i=shown;i<end;i++)html+=tile(list[i],i);shown=end;gallery.insertAdjacentHTML('beforeend',html);}
function renderGallery(){shown=0;gallery.innerHTML='';renderHead();if(current===STORAGE){renderStorage();return;}if(!images().length){gallery.innerHTML='<div class="empty">暂无图片</div>';return;}appendBatch();fillGallery();}
// 底部标记离屏幕底部不到 800px 就继续加载，直到填满；按屏幕位置判断，不管是图片区还是整个页面在滚动。
function fillGallery(){var sentinel=$('sentinel');for(var i=0;i<20&&shown<images().length&&sentinel.getBoundingClientRect().top<window.innerHeight+800;i++)appendBatch();}
function selectGroup(id){current=id;setSelecting(false);document.body.classList.add('show-main');renderCharacters();renderGallery();$('scroll').scrollTop=0;}
function syncSelectBar(){$('selectMode').classList.toggle('on',selecting);selectBar.classList.toggle('hidden',!selecting);selectCount.textContent='已选 '+selected.size+' 张';deleteSelectedButton.disabled=!selected.size;gallery.classList.toggle('selecting',selecting);}
function setSelecting(on){selecting=on;selected.clear();gallery.querySelectorAll('.photo.selected').forEach(function(n){n.classList.remove('selected');});syncSelectBar();}
function applyBlur(){var on=stored(blurStorageKey)==='1';gallery.classList.toggle('blurred',on);blurToggle.classList.toggle('on',on);blurToggle.title=on?'显示图片':'隐藏图片';}
function ask(title,text,ok,danger){return new Promise(function(resolve){$('dialogTitle').textContent=title;$('dialogText').textContent=text;$('dialogOk').textContent=ok||'删除';$('dialogOk').className='btn '+(danger===false?'primary':'danger-fill');$('dialog').classList.remove('hidden');function done(v){$('dialog').classList.add('hidden');$('dialogOk').onclick=null;$('dialogCancel').onclick=null;resolve(v);}$('dialogOk').onclick=function(){done(true);};$('dialogCancel').onclick=function(){done(false);};$('dialogOk').focus();});}
function forget(keys){var keySet=new Set(keys);data.characters=groups().map(function(g){g.images=g.images.filter(function(img){return !keySet.has(img.key);});return g;}).filter(function(g){return g.images.length;});cachedAll=null;if(current!==ALL&&!groups().some(function(g){return g.id===current;}))current=ALL;}
async function remove(keys,title,text){if(!keys.length||!await ask(title,text))return false;try{var r,count=0,bytes=0;do{r=await api('/image/api/delete',{method:'POST',body:JSON.stringify({keys:keys})});count+=r.deletedCount;bytes+=r.deletedBytes;}while(r.remaining&&r.deletedCount);forget(keys);selected.clear();renderStats();renderCharacters();renderGallery();syncSelectBar();setNotice('已删除 '+count+' 张图片，释放 '+fmt(bytes));return true;}catch(e){setNotice(e.message,true);return false;}}
function openViewer(index){var list=images(),img=list[index];if(!img)return;viewIndex=index;viewerImage.src=imgUrl(img.key);viewerDownload.href=imgUrl(img.key);viewerDownload.setAttribute('download',fileName(img,index));viewerInfo.textContent=(index+1)+' / '+list.length+' · '+(current===ALL?img.characterName+' · ':'')+img.sizeHuman+(img.uploaded?' · '+day(img.uploaded):'');$('prev').disabled=index===0;$('next').disabled=index===list.length-1;viewer.classList.remove('hidden');}
function closeViewer(){viewer.classList.add('hidden');viewerImage.removeAttribute('src');viewIndex=-1;}
function step(delta){var next=viewIndex+delta;if(viewIndex>=0&&next>=0&&next<images().length)openViewer(next);}
function queueThumb(node){thumbQueue.push(node);pumpThumbs();}
function pumpThumbs(){while(thumbBusy<2&&thumbQueue.length){var node=thumbQueue.shift();thumbBusy++;makeThumb(node).catch(function(){}).then(function(){thumbBusy--;pumpThumbs();});}}
async function makeThumb(node){var tileNode=node.closest('.photo'),img=tileNode&&images()[Number(tileNode.dataset.index)];if(!img||img.hasThumb||!node.naturalWidth)return;var ratio=Math.min(1,360/Math.max(node.naturalWidth,node.naturalHeight)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(node.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(node.naturalHeight*ratio));canvas.getContext('2d').drawImage(node,0,0,canvas.width,canvas.height);var blob=await new Promise(function(resolve){canvas.toBlob(resolve,'image/webp',0.8);});if(!blob||blob.type!=='image/webp')return;var res=await fetch(thumbUrl(img.key),{method:'PUT',headers:{'x-rp-sync-password':pass(),'content-type':'image/webp'},body:blob});if(res.ok)img.hasThumb=true;}
function fileName(img,index){var ext=(String(img.contentType||'').split('/')[1]||'png').replace('jpeg','jpg');return String(index+1).padStart(4,'0')+'-'+String(img.uploaded||'').slice(0,10)+'.'+ext;}
var crcTable=null;function crc32(bytes){if(!crcTable){crcTable=new Uint32Array(256);for(var n=0;n<256;n++){var c=n;for(var k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crcTable[n]=c>>>0;}}var crc=0xffffffff;for(var i=0;i<bytes.length;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
function safePart(s){return String(s||'未命名').replace(/[<>:"|?*]/g,'_').replace(/[\\/]/g,'_').trim().slice(0,80)||'未命名';}
async function exportZip(){var list=images().slice();if(!list.length||exporting)return;var total=sum(list);if(total>EXPORT_WARN_BYTES&&!await ask('导出图片','共 '+fmt(total)+'，手机上可能导出失败，建议按角色分别导出。','导出',false))return;exporting=true;renderHead();var parts=[],central=[],offset=0,enc=new TextEncoder(),now=new Date(),dosTime=(now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1),dosDate=((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate(),counters={};try{for(var i=0;i<list.length;i++){var img=list[i];setNotice('打包中… '+(i+1)+'/'+list.length);var res=await fetch(imgUrl(img.key),{headers:{'x-rp-sync-password':pass()}});if(!res.ok)throw new Error('第 '+(i+1)+' 张下载失败：HTTP '+res.status);var bytes=new Uint8Array(await res.arrayBuffer()),folder=safePart(img.characterName);counters[folder]=(counters[folder]||0)+1;var name=enc.encode((current===ALL?folder+'/':'')+fileName(img,counters[folder]-1)),crc=crc32(bytes),head=new DataView(new ArrayBuffer(30));head.setUint32(0,0x04034b50,true);head.setUint16(4,20,true);head.setUint16(6,0x0800,true);head.setUint16(10,dosTime,true);head.setUint16(12,dosDate,true);head.setUint32(14,crc,true);head.setUint32(18,bytes.length,true);head.setUint32(22,bytes.length,true);head.setUint16(26,name.length,true);parts.push(head.buffer,name,bytes);var dir=new DataView(new ArrayBuffer(46));dir.setUint32(0,0x02014b50,true);dir.setUint16(4,20,true);dir.setUint16(6,20,true);dir.setUint16(8,0x0800,true);dir.setUint16(12,dosTime,true);dir.setUint16(14,dosDate,true);dir.setUint32(16,crc,true);dir.setUint32(20,bytes.length,true);dir.setUint32(24,bytes.length,true);dir.setUint16(28,name.length,true);dir.setUint32(42,offset,true);central.push(dir.buffer,name);offset+=30+name.length+bytes.length;}var size=0;central.forEach(function(p){size+=p.byteLength;});var end=new DataView(new ArrayBuffer(22));end.setUint32(0,0x06054b50,true);end.setUint16(8,list.length,true);end.setUint16(10,list.length,true);end.setUint32(12,size,true);end.setUint32(16,offset,true);var blob=new Blob(parts.concat(central,[end.buffer]),{type:'application/zip'}),link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=safePart(viewName())+'.zip';document.body.appendChild(link);link.click();link.remove();setTimeout(function(){URL.revokeObjectURL(link.href);},60000);setNotice('已导出 '+list.length+' 张图片 · '+fmt(total));}catch(e){setNotice('导出失败：'+e.message,true);}finally{exporting=false;renderHead();}}
function bar(part,whole,cls){return '<div class="meter"><div class="meter-bar'+(cls?' '+cls:'')+'" style="width:'+Math.min(100,whole?part/whole*100:0).toFixed(2)+'%"></div></div>';}
async function renderStorage(){gallery.innerHTML='<div class="storage empty">加载中…</div>';try{var r=await api('/image/api/storage');if(current!==STORAGE)return;var scale=Math.max(r.freeBytes,r.totalBytes),html='<div class="storage"><div class="big">'+esc(r.totalHuman)+'</div><div class="meter" style="margin-top:8px"><div class="meter-bar'+(r.over?' over':'')+'" style="width:'+Math.min(100,r.totalBytes/scale*100).toFixed(2)+'%"></div><div class="meter-limit" style="left:'+Math.min(100,r.limitBytes/scale*100).toFixed(2)+'%"></div></div><div class="meter-text">免费额度 '+fmt(r.freeBytes)+' · 清理上限 '+esc(r.limitHuman)+'（竖线）</div><h3>按类别</h3>';r.categories.filter(function(c){return c.bytes>0;}).sort(function(a,b){return b.bytes-a.bytes;}).forEach(function(c){html+='<div class="cat"><span>'+esc(c.label)+'</span>'+bar(c.bytes,r.totalBytes)+'<span class="cat-size">'+esc(c.human)+'</span></div>';});html+='<div class="cleanup">'+(r.over?'<p>已超出清理上限，可删除最早的 <b>'+r.cleanup.count+'</b> 张图片，释放 <b>'+esc(r.cleanup.human)+'</b>'+(r.cleanup.enough?'':'，删除后仍会超出上限')+'</p><button id="runCleanup" class="btn danger-fill"'+(r.cleanup.count?'':' disabled')+'>立即清理</button>':'<p>未超出清理上限</p>')+'<div class="limit-row"><label>清理上限 <input id="limitInput" class="limit-input" type="number" min="0.1" step="0.5" value="'+(Math.round(r.limitBytes/1073741824*10)/10)+'"> GB</label><button id="saveLimit" class="btn">保存</button></div></div></div>';gallery.innerHTML=html;var run=$('runCleanup');if(run)run.onclick=function(){cleanupStorage(r.cleanup);};$('saveLimit').onclick=async function(){try{var res=await api('/image/api/settings',{method:'PUT',body:JSON.stringify({storageLimitGb:Number($('limitInput').value)})});setNotice('清理上限已改为 '+res.settings.storageLimitGb+' GB');renderStorage();}catch(e){setNotice('保存失败：'+e.message,true);}};}catch(e){gallery.innerHTML='<div class="storage empty">'+esc(e.message)+'</div>';}}
async function cleanupStorage(plan){
    if(!await ask('清理图片','将删除最早的 '+plan.count+' 张图片，释放 '+plan.human+'，删除后无法恢复。','清理'))return;
    var done=0,res;
    try{
        for(var i=0;i<50&&done<plan.count;i++){
            setNotice('清理中… 已删除 '+done+' 张');
            var end=done+plan.batchSize;
            var body=JSON.stringify({keys:plan.keys.slice(done,end),versions:plan.versions.slice(done,end)});
            res=await api('/image/api/storage/cleanup',{method:'POST',body:body});
            done+=res.deletedCount;
            if(!res.remaining||!res.deletedCount)break;
        }
        setNotice('已清理 '+done+' 张图片'+(res.over||res.remaining?'，仍超出上限，请重新确认。':''));
    }catch(e){setNotice('已清理 '+done+' 张图片。'+e.message,true);}
    try{data=await api('/image/api/library');cachedAll=null;renderStats();renderCharacters();}
    catch(e){setNotice('刷新图库失败：'+e.message,true);}
    if(current===STORAGE)renderStorage();
}
async function load(){setNotice('');stats.textContent='加载中…';try{data=await api('/image/api/library');cachedAll=null;if(current!==ALL&&!groups().some(function(g){return g.id===current;}))current=ALL;renderStats();renderCharacters();renderGallery();syncSelectBar();}catch(e){stats.textContent='加载失败';setNotice(e.message,true);}}
function checkAuth(p){return api('/image/api/auth-status',{method:'GET',headers:{'x-rp-sync-password':p||pass()}}).then(function(r){return r.authenticated;}).catch(function(){return false;});}
function showApp(){authBox.classList.add('hidden');appBox.classList.remove('hidden');load();}
function enter(){var p=passwordInput.value;authMsg.textContent='';checkAuth(p).then(function(ok){if(!ok){authMsg.textContent='密码错误';passwordInput.focus();return;}store(passwordStorageKey,p);showApp();});}
$('login').onclick=enter;passwordInput.onkeydown=function(e){if(e.key==='Enter')enter();};
$('refresh').onclick=load;filter.oninput=renderCharacters;exportButton.onclick=exportZip;
blurToggle.onclick=function(){store(blurStorageKey,stored(blurStorageKey)==='1'?'0':'1');applyBlur();};
$('back').onclick=function(){document.body.classList.remove('show-main');setSelecting(false);};
$('selectMode').onclick=function(){setSelecting(!selecting);};$('cancelSelect').onclick=function(){setSelecting(false);};
$('selectAll').onclick=function(){images().forEach(function(img){selected.add(img.key);});gallery.querySelectorAll('.photo').forEach(function(n){n.classList.add('selected');});syncSelectBar();};
deleteSelectedButton.onclick=function(){remove(Array.from(selected),'删除 '+selected.size+' 张图片','删除后无法恢复。').then(function(done){if(done)setSelecting(false);});};
characters.onclick=function(e){var item=e.target.closest('[data-group]');if(item)selectGroup(item.dataset.group);};
gallery.onclick=function(e){var node=e.target.closest('.photo');if(!node)return;var index=Number(node.dataset.index),img=images()[index];if(!img)return;if(selecting){if(selected.has(img.key))selected.delete(img.key);else selected.add(img.key);node.classList.toggle('selected');syncSelectBar();}else openViewer(index);};
gallery.addEventListener('load',function(e){if(e.target.dataset&&e.target.dataset.needsThumb){delete e.target.dataset.needsThumb;queueThumb(e.target);}},true);
$('viewerDelete').onclick=function(){var img=images()[viewIndex];if(!img)return;var at=viewIndex;remove([img.key],'删除图片','删除后无法恢复。').then(function(done){if(!done)return;if(images().length)openViewer(Math.min(at,images().length-1));else closeViewer();});};
// 装了「H3 视频」插件时，看大图可以带着这张图回主页面生成视频（主页面的插件认地址里的 #h3Image）。
try{if(JSON.parse(stored('rp_hub_workshop_modules_v1')||'[]').some(function(m){return m.id==='h3-video'&&m.enabled;}))$('viewerVideo').classList.remove('hidden');}catch(_){}
$('viewerVideo').onclick=function(){var img=images()[viewIndex];if(img)top.location.href='/#h3Image='+encodeURIComponent(img.key)+'&h3Char='+encodeURIComponent(img.characterName||'');};
$('closeViewer').onclick=closeViewer;$('prev').onclick=function(){step(-1);};$('next').onclick=function(){step(1);};
viewer.onclick=function(e){if(e.target===viewer)closeViewer();};
var touchX=null;viewer.addEventListener('touchstart',function(e){touchX=e.touches[0].clientX;},{passive:true});viewer.addEventListener('touchend',function(e){if(touchX===null)return;var dx=e.changedTouches[0].clientX-touchX;touchX=null;if(Math.abs(dx)>50)step(dx<0?1:-1);});
document.addEventListener('keydown',function(e){if(!$('dialog').classList.contains('hidden')){if(e.key==='Escape')$('dialogCancel').click();return;}if(viewIndex<0)return;if(e.key==='Escape')closeViewer();else if(e.key==='ArrowLeft')step(-1);else if(e.key==='ArrowRight')step(1);});
$('scroll').addEventListener('scroll',fillGallery,{passive:true});window.addEventListener('scroll',fillGallery,{passive:true});window.addEventListener('resize',fillGallery);
window.addEventListener('storage',function(e){if(e.key===themeStorageKey)applyTheme();});
applyTheme();applyBlur();passwordInput.value=pass();checkAuth().then(function(ok){if(ok)showApp();else authBox.classList.remove('hidden');});
    </script></body></html>`, { headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
        'x-content-type-options': 'nosniff'
    } });
}

async function handleImageAdmin(request, env, url) {
    if (url.pathname === IMAGE_ADMIN_PATH || url.pathname === `${IMAGE_ADMIN_PATH}/`) {
        if (request.method !== 'GET' && request.method !== 'HEAD') return error('Method not allowed.', 405);
        const page = imageAdminHtml();
        return request.method === 'HEAD' ? new Response(null, { status: page.status, headers: page.headers }) : page;
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/auth-status`) {
        if (request.method !== 'GET') return error('Method not allowed.', 405);
        const authRequired = Boolean(getSyncPassword(env));
        const authenticated = !authRequired || await isImageAdminAuthorized(request, env);
        const headers = authRequired && authenticated
            ? { 'set-cookie': imageAdminSessionCookie(await imageAdminSessionToken(getSyncPassword(env))) }
            : {};
        return imageJson({ ok: true, authRequired, authenticated }, 200, headers);
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/library` && request.method !== 'GET') return error('Method not allowed.', 405);
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/image` && request.method !== 'GET' && request.method !== 'HEAD') {
        return error('Method not allowed.', 405);
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/thumb`
        && request.method !== 'GET' && request.method !== 'HEAD'
        && request.method !== 'PUT' && request.method !== 'POST') {
        return error('Method not allowed.', 405);
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/delete` && request.method !== 'POST') return error('Method not allowed.', 405);
    if (!await isImageAdminAuthorized(request, env)) return error('同步密码错误', 401, { authRequired: true });
    const bucket = getBucket(env);
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/library`) {
        if (request.method !== 'GET') return error('Method not allowed.', 405);
        const objects = await listImageObjects(bucket);
        const totalBytes = objects.reduce((sum, object) => sum + object.size, 0);
        return json({ ok: true, totalCount: objects.length, totalBytes, totalHuman: formatBytes(totalBytes), characters: buildImageLibrary(objects) });
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/image`) {
        if (request.method !== 'GET' && request.method !== 'HEAD') return error('Method not allowed.', 405);
        const key = url.searchParams.get('key') || '';
        if (!key.startsWith(`${IMAGE_OBJECT_PREFIX}/`) || !parseImageObjectKey(key)) return error('图片路径无效', 400);
        const object = await bucket.get(key);
        if (!object) return error('图片不存在', 404);
        const contentType = normalizeRasterContentType(object.httpMetadata?.contentType);
        if (!contentType) return error('图片格式不受支持', 415);
        if (request.method === 'HEAD') await discardBody(object);
        return imageResponse(request.method === 'HEAD' ? null : object.body, contentType, {
            'content-length': String(object.size || 0), 'cache-control': 'private, no-store'
        });
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/thumb`) {
        const key = url.searchParams.get('key') || '';
        if (!key.startsWith(`${IMAGE_OBJECT_PREFIX}/`) || !parseImageObjectKey(key)) return error('图片路径无效', 400);
        const thumbKey = createImageThumbKeyFromImageKey(key);
        if (request.method === 'GET' || request.method === 'HEAD') {
            const object = await bucket.get(thumbKey);
            if (!object) return error('缩略图不存在', 404);
            if (request.method === 'HEAD') await discardBody(object);
        return imageResponse(request.method === 'HEAD' ? null : object.body, object.httpMetadata?.contentType || 'image/webp', {
                'content-length': String(object.size || 0), 'cache-control': 'private, no-store'
            });
        }
        if (request.method !== 'PUT' && request.method !== 'POST') return error('Method not allowed.', 405);
        if (!await bucket.head(key)) return error('原图不存在，无法保存缩略图', 404);
        const bytes = await readThumbnailBytes(request);
        const savedKey = await putImageThumbnail(bucket, key, bytes);
        return json({ ok: true, key: savedKey, bytes: bytes.byteLength });
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/settings`) {
        if (request.method === 'GET') return json({ ok: true, settings: await readImageSettings(bucket) });
        if (request.method !== 'PUT') return error('Method not allowed.', 405);
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') return error('Invalid JSON body.');
        const current = await readImageSettings(bucket);
        return json({ ok: true, settings: await writeImageSettings(bucket, { ...current, ...body, params: { ...current.params, ...(body.params || {}) } }) });
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/storage`) {
        if (request.method !== 'GET') return error('Method not allowed.', 405);
        return json((await scanImageStorage(bucket)).report);
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/storage/cleanup`) {
        if (request.method !== 'POST') return error('Method not allowed.', 405);
        return json(await runStorageCleanup(bucket, await request.json().catch(() => null)));
    }
    if (url.pathname === `${IMAGE_ADMIN_PATH}/api/delete`) {
        if (request.method !== 'POST') return error('Method not allowed.', 405);
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') return error('Invalid JSON body.');
        const objects = await listImageObjects(bucket);
        const keySet = new Set(Array.isArray(body.keys) ? body.keys : []);
        const groupSet = new Set(Array.isArray(body.groupIds) ? body.groupIds : []);
        const characterSet = new Set(Array.isArray(body.characterNames) ? body.characterNames : []);
        const matched = objects.filter((object) => keySet.has(object.key)
            || groupSet.has(object.groupId)
            || characterSet.has(object.characterName));
        const targets = matched.slice(0, STORAGE_CLEANUP_BATCH);
        const { deletedBytes } = await deleteImageObjects(bucket, targets, 'manual-delete');
        return json({ ok: true, deletedCount: targets.length, deletedBytes, deletedHuman: formatBytes(deletedBytes), remaining: matched.length - targets.length });
    }
    return error('Not found.', 404);
}


function createChunkKey(checksum, encoding = 'raw-bytes') {
    return `${CHUNK_PREFIX}/${String(checksum || '').toLowerCase()}.${encoding === 'gzip' ? 'gz' : 'bin'}`;
}

async function readR2JsonObject(bucket, key) {
    const object = await bucket.get(key);
    if (!object) return { object: null, value: null };
    try {
        const text = await object.text();
        return { object, text, value: JSON.parse(text) };
    } catch (err) {
        throw new Error('云端数据已损坏。');
    }
}

async function readR2Json(bucket, key) {
    return (await readR2JsonObject(bucket, key)).value;
}

function buildEmptyRemoteInfo(checksum, recordCount, totalBytes, metadata = {}) {
    return {
        version: 0,
        checksum,
        updatedAt: 0,
        recordCount,
        totalBytes,
        chunkCount: 0,
        chunkSize: 0,
        ...metadata
    };
}

function normalizeSnapshotFormat(value) {
    if (value === undefined || value === null || value === '') return undefined;
    if (value === STREAM_SNAPSHOT_FORMAT || value === LEGACY_SNAPSHOT_FORMAT) return value;
    return null;
}

function normalizeSnapshotMetadata(value) {
    if (!value || typeof value !== 'object') return null;
    const snapshotFormat = normalizeSnapshotFormat(value.snapshotFormat);
    const hasSchemaVersion = value.schemaVersion !== undefined
        && value.schemaVersion !== null
        && value.schemaVersion !== '';
    const schemaVersion = hasSchemaVersion ? Number(value.schemaVersion) : undefined;
    const hasChunkerProfile = Object.prototype.hasOwnProperty.call(value, 'chunkerProfile');
    if (snapshotFormat === null
        || (hasSchemaVersion && (!Number.isInteger(schemaVersion) || ![3, ...STREAM_SCHEMA_VERSIONS].includes(schemaVersion)))
        || (hasChunkerProfile && typeof value.chunkerProfile !== 'string')
        || Number(value.schemaVersion) === 5
        || value.snapshotFormat === 'rp-sync-jsonl-v2') return null;
    if (snapshotFormat === STREAM_SNAPSHOT_FORMAT
        && (!hasSchemaVersion || !STREAM_SCHEMA_VERSIONS.includes(schemaVersion))) return null;
    if (snapshotFormat === LEGACY_SNAPSHOT_FORMAT
        && hasSchemaVersion
        && schemaVersion !== 3) return null;
    if (snapshotFormat === undefined
        && hasSchemaVersion
        && schemaVersion !== 3) return null;

    const metadata = {};
    if (snapshotFormat !== undefined) metadata.snapshotFormat = snapshotFormat;
    if (hasSchemaVersion) metadata.schemaVersion = schemaVersion;
    if (hasChunkerProfile) metadata.chunkerProfile = value.chunkerProfile;
    return metadata;
}

function normalizeChunkManifest(manifest, totalBytes, encoding = 'raw-bytes', firstIndex = 0) {
    if (!Array.isArray(manifest) || manifest.length === 0 || manifest.length > MAX_CHUNK_COUNT) return null;

    let byteOffset = 0;
    const normalized = manifest.map((item, index) => {
        const chunkIndex = Number(item?.index);
        const checksum = typeof item?.checksum === 'string' ? item.checksum : '';
        const length = Number(item?.length);
        const key = typeof item?.key === 'string' ? item.key : createChunkKey(checksum, encoding);

        if (!Number.isInteger(chunkIndex) || chunkIndex !== index + firstIndex) throw new Error('数据格式不正确。');
        if (!/^[a-f0-9]{64}$/i.test(checksum)) throw new Error('数据格式不正确。');
        if (!Number.isInteger(length) || length <= 0 || length > MAX_PART_BYTES) throw new Error('数据格式不正确。');
        if (key !== createChunkKey(checksum, encoding)) throw new Error('数据格式不正确。');

        const nextItem = {
            index,
            checksum: checksum.toLowerCase(),
            length,
            byteOffset,
            byteLength: length,
            key,
            encoding
        };
        byteOffset += length;
        return nextItem;
    });

    if (byteOffset !== totalBytes) throw new Error('数据校验失败。');
    return normalized;
}

function normalizeManifest(value) {
    if (!value || typeof value !== 'object') return null;
    if (value.mode && value.mode !== 'r2-chunk-manifest-v1') return null;
    const snapshotMetadata = normalizeSnapshotMetadata(value);
    if (!snapshotMetadata) return null;
    const version = Number(value.version || 0);
    const recordCount = value.recordCount;
    const chunkCount = Number(value.chunkCount);
    const totalBytes = Number(value.totalBytes);
    const chunkManifest = Array.isArray(value.chunkManifest) ? value.chunkManifest : [];
    if (!Number.isInteger(version) || version < 0) return null;
    if (!Number.isInteger(recordCount) || recordCount < 0) return null;
    if (!Number.isInteger(chunkCount) || chunkCount < 0 || chunkCount > MAX_CHUNK_COUNT) return null;
    if (!Number.isInteger(totalBytes) || totalBytes < 0) return null;
    if (typeof value.checksum !== 'string' || !/^[a-f0-9]{64}$/i.test(value.checksum)) return null;
    if (chunkCount === 0) {
        return {
            version,
            checksum: value.checksum.toLowerCase(),
            updatedAt: Number(value.updatedAt || 0),
            recordCount,
            totalBytes,
            chunkCount: 0,
            chunkSize: Number(value.chunkSize || 0),
            chunkManifest: [],
            mode: 'r2-chunk-manifest-v1',
            ...snapshotMetadata
        };
    }
    if (chunkManifest.length !== chunkCount) return null;
    let normalizedChunks;
    try {
        normalizedChunks = normalizeChunkManifest(chunkManifest, totalBytes, chunkEncodingForSchema(snapshotMetadata.schemaVersion));
    } catch (err) {
        return null;
    }
    if (!normalizedChunks || normalizedChunks.length !== chunkCount) return null;

    return {
        version,
        checksum: value.checksum.toLowerCase(),
        updatedAt: Number(value.updatedAt || 0),
        recordCount,
        totalBytes,
        chunkCount,
        chunkSize: Number(value.chunkSize || 0),
        chunkManifest: normalizedChunks,
        mode: 'r2-chunk-manifest-v1',
        ...snapshotMetadata
    };
}

function getChunkLength(chunk) {
    return Number(chunk?.byteLength || chunk?.length || 0);
}

function isSameChunk(left, right) {
    return Boolean(left && right)
        && String(left.checksum || '').toLowerCase() === String(right.checksum || '').toLowerCase()
        && getChunkLength(left) === getChunkLength(right)
        && (left.encoding || 'raw-bytes') === (right.encoding || 'raw-bytes');
}

function chunkSignature(chunk) {
    const checksum = String(chunk?.checksum || '').toLowerCase();
    const length = getChunkLength(chunk);
    return `${checksum}:${length}:${chunk?.encoding || 'raw-bytes'}`;
}

function buildChunkLookup(manifest) {
    const lookup = new Map();
    for (const chunk of Array.isArray(manifest?.chunkManifest) ? manifest.chunkManifest : []) {
        if (chunk?.checksum) {
            lookup.set(chunkSignature(chunk), chunk);
        }
    }
    return lookup;
}

async function getManifestState(bucket) {
    const state = await readR2JsonObject(bucket, MANIFEST_KEY);
    return {
        manifest: normalizeManifest(state.value),
        rawManifest: state.value,
        text: state.text,
        object: state.object,
        etag: state.object?.etag || state.object?.httpEtag?.replace(/^"|"$/g, '') || '',
        httpEtag: typeof state.object?.httpEtag === 'string' ? state.object.httpEtag : ''
    };
}

async function getManifest(bucket) {
    return (await getManifestState(bucket)).manifest;
}

async function listR2Objects(bucket, prefix) {
    if (typeof bucket.list !== 'function') throw new Error('Missing R2 list support.');
    const objects = [];
    let cursor;
    do {
        const page = await bucket.list({ prefix, cursor, limit: 1000 });
        for (const object of page.objects || []) {
            if (object?.key) objects.push(object);
        }
        if (page.truncated && !page.cursor) throw new Error('R2 list cursor missing.');
        cursor = page.truncated ? page.cursor : null;
    } while (cursor);
    return objects;
}

async function deleteR2Objects(bucket, keys) {
    const uniqueKeys = [...new Set(keys)].filter(Boolean);
    for (let offset = 0; offset < uniqueKeys.length; offset += 1000) {
        await bucket.delete(uniqueKeys.slice(offset, offset + 1000));
    }
}

function manifestHistoryKey(version) {
    return `${MANIFEST_HISTORY_PREFIX}/v${String(version).padStart(20, '0')}.json`;
}

async function writeManifestHistory(bucket, manifest) {
    await bucket.put(manifestHistoryKey(manifest.version), JSON.stringify(manifest), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
        customMetadata: { dataset: DATASET_ID, version: String(manifest.version) }
    });
}

async function readRecentManifestHistory(bucket) {
    const historyObjects = await listR2Objects(bucket, `${MANIFEST_HISTORY_PREFIX}/`);
    historyObjects.sort((left, right) => right.key.localeCompare(left.key));
    const retainedObjects = historyObjects.slice(0, MANIFEST_HISTORY_KEEP);
    const staleHistoryKeys = historyObjects.slice(MANIFEST_HISTORY_KEEP).map((object) => object.key);
    if (staleHistoryKeys.length > 0) await deleteR2Objects(bucket, staleHistoryKeys);

    const manifests = await Promise.all(retainedObjects.map(async (object) => {
        const manifest = normalizeManifest(await readR2Json(bucket, object.key));
        if (!manifest) throw new Error(`历史 manifest 无效：${object.key}`);
        return manifest;
    }));
    manifests.sort((left, right) => right.version - left.version);
    return manifests;
}

function hasContiguousRecentHistory(currentManifest, historyManifests) {
    const requiredCount = Math.min(MANIFEST_HISTORY_KEEP, currentManifest.version);
    if (historyManifests.length < requiredCount) return false;
    for (let index = 0; index < requiredCount; index += 1) {
        if (historyManifests[index]?.version !== currentManifest.version - index) return false;
    }
    return true;
}

function collectReferencedChunkKeys(currentManifest, historyManifests) {
    const referencedKeys = new Set();
    for (const manifest of [currentManifest, ...historyManifests]) {
        for (const chunk of manifest?.chunkManifest || []) {
            if (chunk?.key) referencedKeys.add(chunk.key);
        }
    }
    return referencedKeys;
}

const CHUNK_GC_PREFIX = `${R2_PREFIX}/chunk-gc/`;
const CHUNK_GC_WINDOW_MS = 5 * 60 * 1000;

// R2 的批量删除只认键名。回收先登记，再复查候选对象。提交先检查登记，再核对分片。
// 这样，提交之前已经开始的删除会挡住提交，之后才开始的删除会看到新上传的时间。
async function chunkCleanupPending(bucket) {
    const jobs = await listR2Objects(bucket, CHUNK_GC_PREFIX);
    const expired = jobs.filter(job => new Date(job.uploaded).getTime() < Date.now() - CHUNK_GC_WINDOW_MS);
    if (expired.length) await deleteR2Objects(bucket, expired.map(job => job.key));
    return jobs.length !== expired.length;
}

async function readChunkInventory(bucket, keys) {
    if (!keys.size) return new Map();
    const objects = keys.size <= MAX_PULL_CHUNKS && typeof bucket.head === 'function'
        ? await Promise.all([...keys].map(key => bucket.head(key)))
        : await listR2Objects(bucket, `${CHUNK_PREFIX}/`);
    return new Map(objects.filter(object => object && keys.has(object.key)).map(object => [object.key, object]));
}

async function missingChunkIndices(bucket, chunks, previous) {
    const unique = new Map();
    for (const chunk of chunks) if (!unique.has(chunk.key)) unique.set(chunk.key, chunk);
    const objects = await readChunkInventory(bucket, new Set(unique.keys()));
    const retained = new Set(previous?.chunkManifest.map(chunk => chunk.key));
    // 中断太久的上传必须重新写入未被当前清单保护的旧块，避免它被同时开始的回收选中。
    const cutoff = Date.now() - CHUNK_GC_GRACE_MS / 2;
    const missing = [];
    for (const [key, chunk] of unique) {
        const object = objects.get(key);
        if (!object || (!retained.has(key) && !(new Date(object.uploaded).getTime() >= cutoff))) missing.push(chunk.index);
    }
    return missing;
}

async function protectedTestBackups(bucket, currentManifest) {
    const { object, value: legacy } = await readR2JsonObject(bucket, TEST_ROOT_BACKUP_KEY);
    const backups = [];
    if (object) {
        const manifest = normalizeManifest(legacy);
        if (!manifest) throw new Error('迁移备份清单无效，暂缓清理。');
        backups.push(manifest);
    }
    const checksum = currentManifest.testBackup;
    if (checksum && checksum !== legacy?.checksum) {
        const manifest = normalizeManifest(await readR2Json(bucket, testBackupKey(checksum)));
        if (!manifest || manifest.checksum !== checksum) throw new Error('迁移备份清单缺失，暂缓清理。');
        backups.push(manifest);
    }
    return backups;
}

async function cleanupUnusedChunks(bucket, currentManifest, historyManifests) {
    const backups = await protectedTestBackups(bucket, currentManifest);
    const referencedKeys = collectReferencedChunkKeys(currentManifest, [...historyManifests, ...backups]);
    const storedObjects = await listR2Objects(bucket, `${CHUNK_PREFIX}/`);
    const cutoff = Date.now() - CHUNK_GC_GRACE_MS;
    const staleKeys = storedObjects
        .filter((object) => {
            const uploadedAt = object?.uploaded instanceof Date
                ? object.uploaded.getTime()
                : new Date(object?.uploaded || 0).getTime();
            return object?.key
                && !referencedKeys.has(object.key)
                && Number.isFinite(uploadedAt)
                && uploadedAt < cutoff;
        })
        .sort((left, right) => {
            const uploadedDifference = new Date(left.uploaded).getTime() - new Date(right.uploaded).getTime();
            return uploadedDifference || left.key.localeCompare(right.key);
        })
        .slice(0, CHUNK_GC_MAX_DELETE)
        .map((object) => object.key);
    if (!staleKeys.length) return;
    const marker = CHUNK_GC_PREFIX + crypto.randomUUID();
    const started = Date.now();
    await bucket.put(marker, '1');
    try {
        const latest = await getManifest(bucket);
        if (latest?.version !== currentManifest.version || latest?.checksum !== currentManifest.checksum) return;
        const objects = await readChunkInventory(bucket, new Set(staleKeys));
        const unused = staleKeys.filter(key => new Date(objects.get(key)?.uploaded).getTime() < cutoff);
        if (Date.now() - started < CHUNK_GC_WINDOW_MS / 2) await deleteR2Objects(bucket, unused);
    } finally {
        await bucket.delete(marker);
    }
}

async function maintainCommittedManifest(bucket, manifest) {
    await writeManifestHistory(bucket, manifest);
    const historyManifests = await readRecentManifestHistory(bucket);
    if (!hasContiguousRecentHistory(manifest, historyManifests)) {
        console.warn('[RP Sync] Manifest history is not contiguous yet; chunk GC deferred.');
        return;
    }
    await cleanupUnusedChunks(bucket, manifest, historyManifests);
}

function scheduleManifestMaintenance(ctx, bucket, manifest) {
    const maintenance = maintainCommittedManifest(bucket, manifest).catch((err) => {
        console.warn('[RP Sync] Failed to maintain manifest history or chunks:', err);
    });
    if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(maintenance);
    }
}

function buildRemoteInfo(manifest, includeChunkManifest = false) {
    const remote = {
        version: manifest.version,
        checksum: manifest.checksum,
        updatedAt: manifest.updatedAt,
        recordCount: manifest.recordCount,
        totalBytes: manifest.totalBytes,
        chunkCount: manifest.chunkCount,
        chunkSize: manifest.chunkSize,
        ...(manifest.snapshotFormat === undefined ? {} : { snapshotFormat: manifest.snapshotFormat }),
        ...(manifest.schemaVersion === undefined ? {} : { schemaVersion: manifest.schemaVersion }),
        ...(manifest.chunkerProfile === undefined ? {} : { chunkerProfile: manifest.chunkerProfile })
    };
    if (includeChunkManifest) {
        remote.chunkManifest = (manifest.chunkManifest || []).map((chunk) => ({
            index: chunk.index,
            checksum: chunk.checksum,
            length: getChunkLength(chunk)
        }));
    }
    return remote;
}

// 只认出格式和取分页要用的字段，完整校验由页面按根清单的校验码做。
function readForkRoot(value) {
    if (value?.format !== FORK_ROOT_FORMAT || !/^[a-f0-9]{64}$/.test(value.checksum) || !Number.isInteger(value.pageCount)) return null;
    const { version, checksum, updatedAt, totalBytes, packCount, entryCount, pageCount, pageRoot, bloomChecksum, snapshotFormat, schemaVersion } = value;
    return { version, checksum, updatedAt, totalBytes, packCount, entryCount, pageCount, pageRoot, bloomChecksum, snapshotFormat, schemaVersion };
}

async function handleStatus(bucket, includeChunkManifest = false, body = {}) {
    // 摘要与根清单在一次条件写入中发布。老清单、魔改版和同内容补传仍读取完整清单。
    if (!includeChunkManifest && typeof bucket.head === 'function') {
        const head = await bucket.head(MANIFEST_KEY);
        if (!head) return json({ ok: true, remote: null, rootEtag: '' });
        if (head.customMetadata?.summary && head.etag) {
            const summary = JSON.parse(head.customMetadata.summary);
            if (summary.checksum !== body.verifyChecksum) return json({ ok: true, remote: summary, rootEtag: head.etag });
        }
    }
    const { manifest, rawManifest, text, etag, object } = await getManifestState(bucket);
    const fork = manifest ? null : readForkRoot(rawManifest);
    const remote = manifest ? buildRemoteInfo(manifest, includeChunkManifest) : null;
    if (remote && includeChunkManifest && body.ranges && etag && object.customMetadata?.ranges === '1') {
        // 本版写入的数组由扁平对象组成，键、校验码和数字都是 ASCII。末尾偏移包含分隔符。
        const marker = '"chunkManifest":[';
        let offset = text.indexOf(marker) + marker.length;
        remote.offsets = rawManifest.chunkManifest.map(() => {
            const start = offset;
            offset = text.indexOf('}', start) + 2;
            return start;
        });
        remote.offsets.push(offset);
        remote.etag = etag;
    }
    const repair = manifest && body.verifyChecksum === manifest.checksum
        ? await missingChunkIndices(bucket, manifest.chunkManifest, manifest) : [];
    return json({ ok: true, remote, rootEtag: etag, ...(fork ? { fork } : {}), ...(repair.length ? { repair } : {}) });
}

async function handleForkPage(bucket, body) {
    const index = Number(body.index);
    if (!/^[a-f0-9]{64}$/.test(body.checksum) || !Number.isInteger(index) || index < 0 || index > 9999) return error('请求参数无效。');
    const object = await bucket.get(`${R2_PREFIX}/manifests/${body.checksum}/${String(index).padStart(4, '0')}.json`);
    let page = null;
    try { page = object ? JSON.parse(await object.text()) : null; } catch (_) { /* 当作不存在 */ }
    if (!Array.isArray(page?.packs)) return error('魔改版云端数据不完整。', 404);
    return json({ ok: true, packs: page.packs });
}

async function handleForkPacks(bucket, body) {
    const checksums = Array.isArray(body.checksums) ? body.checksums : [];
    if (!checksums.length || checksums.length > MAX_PULL_CHUNKS || checksums.some((checksum) => !/^[a-f0-9]{64}$/.test(checksum))) {
        return error('请求参数无效。');
    }
    const parts = await Promise.all(checksums.map(async (checksum) => {
        const object = await bucket.get(`${R2_PREFIX}/packs/${checksum}.bin`);
        return object ? object.arrayBuffer() : null;
    }));
    if (parts.some((bytes) => !bytes)) return error('魔改版云端数据不完整。', 404);
    return new Response(new Blob(parts), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}

// ---- 换成魔改版：页面把测试版的云端数据转成魔改版 schema 13 的数据包和清单，这里核对后落盘，再把程序换过去 ----
const FORK_PACK_MAX_BYTES = 1024 * 1024;
const FORK_BLOOM_BYTES = 32 * 1024;
const FORK_PAGE_PACKS = 32;
const FORK_EXPORT_MAX_PAGES = 1000;
const TEST_ROOT_BACKUP_KEY = `${R2_PREFIX}/test-root-backup.json`;
function testBackupKey(checksum) {
    if (!/^[a-f0-9]{64}$/.test(checksum)) throw new Error('迁移备份标识无效。');
    return `${R2_PREFIX}/test-backups/${checksum}.json`;
}

async function handleForkExportPack(request, bucket, url) {
    const checksum = url.searchParams.get('checksum') || '';
    if (!/^[a-f0-9]{64}$/.test(checksum)) return error('请求参数无效。');
    const bytes = await readLimitedBody(request.body, FORK_PACK_MAX_BYTES, '魔改版数据包');
    if (await sha256Bytes(bytes) !== checksum) return error('数据校验失败。', 409);
    // 魔改版下载时核对包里的条数（就是换行数），条数记在对象的元数据里。
    let entryCount = 0;
    for (let index = bytes.indexOf(10); index !== -1; index = bytes.indexOf(10, index + 1)) entryCount += 1;
    await bucket.put(`${R2_PREFIX}/packs/${checksum}.bin`, bytes, {
        httpMetadata: { contentType: 'application/octet-stream' },
        customMetadata: { entryCount: String(entryCount) }
    });
    return json({ ok: true });
}

// 分页哈希链、布隆过滤器和根清单校验码都重算一遍，对得上才换上根清单；测试版的清单另存一份。
async function handleForkExportCommit(bucket, body) {
    const state = await getManifestState(bucket);
    if (!state.manifest || state.manifest.checksum !== body.expectedChecksum
        || (body.expectedRoot !== undefined && body.expectedRoot !== state.etag)) return error('云端数据已更新，请重新转换。', 409);
    const pages = Array.isArray(body.pages) ? body.pages : [];
    if (pages.length > FORK_EXPORT_MAX_PAGES) return error('数据量超过上限，无法转换。');
    const packs = pages.flatMap((page) => (Array.isArray(page?.packs) ? page.packs : []));
    if (packs.some((pack) => !/^[a-f0-9]{64}$/.test(pack?.checksum) || !(pack.length > 0 && pack.length <= FORK_PACK_MAX_BYTES)
        || !Number.isInteger(pack.length) || !Number.isInteger(pack.entryCount) || !Number.isInteger(pack.part)
        || typeof pack.bucketKey !== 'string' || typeof pack.group !== 'string')) return error('数据格式不正确，请重新转换。');
    let pageRoot = '0'.repeat(64);
    for (const [index, page] of pages.entries()) {
        if (!page.packs?.length || page.packs.length > FORK_PAGE_PACKS || page.previousPageHash !== pageRoot) return error('数据格式不正确，请重新转换。');
        pageRoot = await sha256Text(JSON.stringify(['rp-sync-manifest-page-v1', index, pageRoot,
            page.packs.map((pack) => [pack.bucketKey, pack.group, pack.part, pack.checksum, pack.length, pack.entryCount])]));
        if (page.pageHash !== pageRoot) return error('数据校验失败，请重新转换。');
    }
    let bloom;
    try { bloom = Uint8Array.from(atob(String(body.bloom || '')), (char) => char.charCodeAt(0)); } catch (_) { bloom = new Uint8Array(); }
    if (bloom.byteLength !== FORK_BLOOM_BYTES) return error('数据格式不正确，请重新转换。');
    const bloomChecksum = await sha256Bytes(bloom);
    const totalBytes = packs.reduce((sum, pack) => sum + pack.length, 0);
    const entryCount = packs.reduce((sum, pack) => sum + pack.entryCount, 0);
    const checksum = await sha256Text(JSON.stringify(['rp-sync-paged-jsonl-v4', 13, totalBytes, packs.length, entryCount, pages.length, pageRoot, bloomChecksum]));
    if (checksum !== body.checksum) return error('数据校验失败，请重新转换。');

    const putJson = (key, value, options = {}) => bucket.put(key, JSON.stringify(value), { httpMetadata: { contentType: 'application/json; charset=utf-8' }, ...options });
    await Promise.all(pages.map((page, index) => putJson(`${R2_PREFIX}/manifests/${checksum}/${String(index).padStart(4, '0')}.json`, {
        format: 'rp-sync-manifest-page-v1', checksum, pageIndex: index, previousPageHash: page.previousPageHash, pageHash: page.pageHash, packs: page.packs
    })));
    await bucket.put(`${R2_PREFIX}/blooms/${bloomChecksum}.bin`, bloom, { httpMetadata: { contentType: 'application/octet-stream' } });
    // 魔改版第一次见到这个桶时，会把当时的根清单记成“旧数据”跳过；先替它写好迁移标记，它就直接读这份根清单。
    await putJson(`${R2_PREFIX}/migration-v13.done`, { format: 'rp-sync-migration-v13', legacyEtag: null, createdAt: Date.now() },
        { onlyIf: { etagDoesNotMatch: '*' } });
    const alias = await bucket.head(TEST_ROOT_BACKUP_KEY);
    const testBackup = state.manifest.checksum;
    await putJson(testBackupKey(testBackup), state.rawManifest, { onlyIf: { etagDoesNotMatch: '*' } });
    const previousFork = (await readR2JsonObject(bucket, FORK_ROOT_BACKUP_KEY)).value;
    const version = (Number(previousFork?.version) || 0) + 1;
    const written = await putJson(MANIFEST_KEY, {
        format: FORK_ROOT_FORMAT, version, checksum, testBackup, updatedAt: Date.now(), totalBytes, packCount: packs.length, entryCount,
        pageCount: pages.length, pageRoot, bloomChecksum, snapshotFormat: 'rp-sync-paged-jsonl-v4', schemaVersion: 13
    }, { onlyIf: { etagMatches: state.etag || state.httpEtag.replace(/^"|"$/g, '') } });
    if (!written) return error('云端数据已更新，请重新转换。', 409);
    // 只有成功切换的请求可以更新旧版读取的固定文件。真正的备份已在切换前按校验码保存。
    await putJson(TEST_ROOT_BACKUP_KEY, state.rawManifest, {
        onlyIf: alias ? { etagMatches: alias.etag } : { etagDoesNotMatch: '*' }
    }).catch(err => console.warn('[RP Sync] 未能刷新旧版迁移备份索引', err));
    return json({ ok: true, version });
}

async function handlePullJsonPart(bucket, body) {
    const version = Number(body.version);
    const start = Number(body.start);
    const count = Number(body.count);
    if (!Number.isInteger(start) || start < 0 || start >= MAX_CHUNK_COUNT || !Number.isInteger(count) || count <= 0 || count > MAX_PULL_CHUNKS) {
        return error('请求参数无效。');
    }
    let selectedChunks;
    if (body.range) {
        // 每批只读需要的清单字节。条件读取锁定同一次提交，不能用旧偏移读取新版本。
        const { etag, offset, length } = body.range;
        if (typeof etag !== 'string' || !etag || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_CHUNK_COUNT * 512
            || !Number.isInteger(length) || length <= 0 || length > 512 * count) return error('请求参数无效。');
        const object = await bucket.get(MANIFEST_KEY, { onlyIf: { etagMatches: etag }, range: { offset, length } });
        if (!object || object.etag !== etag || object.customMetadata?.ranges !== '1'
            || Number(object.customMetadata.version) !== version) return error('云端数据已更新，请重新下载。', 409);
        const text = await object.text();
        try {
            const items = JSON.parse('[' + text + ']');
            if (items.length !== count) throw new Error();
            selectedChunks = normalizeChunkManifest(items, items.reduce((sum, chunk) => sum + chunk.length, 0),
                chunkEncodingForSchema(Number(object.customMetadata.schema)), start);
        } catch {
            return error('分片范围无效，请重新下载。', 409);
        }
    } else {
        const manifest = await getManifest(bucket);
        if (!manifest) return error('云端暂无数据。', 404);
        if (version !== manifest.version) return error('云端数据已更新，请重新下载。', 409);
        if (start + count > manifest.chunkCount) return error('请求参数无效。');
        selectedChunks = manifest.chunkManifest.slice(start, start + count);
    }
    const byteLength = selectedChunks.reduce((sum, item) => sum + Number(item.byteLength || item.length || 0), 0);
    if (!Number.isFinite(byteLength) || byteLength <= 0) {
        return error('云端数据格式不正确。', 409);
    }

    const parts = await Promise.all(selectedChunks.map(async (chunk) => {
        const object = await bucket.get(chunk.key);
        return object ? new Uint8Array(await object.arrayBuffer()) : null;
    }));
    if (parts.some((bytes) => !bytes)) return error('云端数据不完整。', 404);
    const gzip = selectedChunks.some((chunk) => chunk.encoding === 'gzip');
    if (!gzip && parts.some((bytes, index) => bytes.byteLength !== getChunkLength(selectedChunks[index]))) {
        return error('云端数据校验失败。', 409);
    }
    const storedLength = parts.reduce((sum, bytes) => sum + bytes.byteLength, 0);
    const merged = new Uint8Array(storedLength);
    let offset = 0;
    for (const bytes of parts) {
        merged.set(bytes, offset);
        offset += bytes.byteLength;
    }

    return new Response(merged, {
        status: 200,
        headers: {
            'content-type': 'application/octet-stream',
            'cache-control': 'no-store',
            'x-rp-sync-start': String(start),
            'x-rp-sync-count': String(count),
            'x-rp-sync-byte-length': String(storedLength),
            ...(gzip ? { 'x-rp-sync-part-lengths': parts.map((bytes) => bytes.byteLength).join(',') } : {})
        }
    });
}

async function handleUploadCreate(bucket, body) {
    const checksum = typeof body.checksum === 'string' ? body.checksum.toLowerCase() : '';
    const recordCount = body.recordCount;
    const chunkSize = Number.isFinite(Number(body.chunkSize)) ? Number(body.chunkSize) : 0;
    const chunkCount = Number.isFinite(Number(body.chunkCount)) ? Number(body.chunkCount) : 0;
    const totalBytes = Number.isFinite(Number(body.totalBytes)) ? Number(body.totalBytes) : 0;
    const snapshotMetadata = normalizeSnapshotMetadata(body);

    if (!/^[a-f0-9]{64}$/i.test(checksum)) return error('数据格式不正确。');
    if (!snapshotMetadata) return error('数据格式不正确。');
    if (!Number.isInteger(recordCount) || recordCount < 0) return error('数据格式不正确。');
    if (chunkCount === 0 && totalBytes === 0) {
        return json({ ok: true, alreadyUpToDate: true, remote: buildEmptyRemoteInfo(checksum, recordCount, totalBytes, snapshotMetadata) });
    }
    if (!Number.isInteger(chunkCount) || chunkCount <= 0 || chunkCount > MAX_CHUNK_COUNT) return error(`数据块数量超出范围：${chunkCount}/${MAX_CHUNK_COUNT}。`);
    if (!Number.isInteger(totalBytes) || totalBytes <= 0) return error('数据格式不正确。');

    let chunkManifest;
    try {
        chunkManifest = normalizeChunkManifest(body.chunkManifest, totalBytes, chunkEncodingForSchema(snapshotMetadata.schemaVersion));
    } catch (err) {
        return error(err instanceof Error ? err.message : '数据格式不正确。');
    }
    if (!chunkManifest || chunkManifest.length !== chunkCount) return error('数据格式不正确。');
    if (snapshotMetadata.snapshotFormat === STREAM_SNAPSHOT_FORMAT
        && await sha256Text(JSON.stringify([
            STREAM_SNAPSHOT_FORMAT,
            snapshotMetadata.schemaVersion,
            Number(recordCount || 0),
            Number(totalBytes || 0),
            chunkManifest.map((chunk) => [String(chunk.checksum).toLowerCase(), getChunkLength(chunk)])
        ])) !== checksum) {
        return error('数据校验失败。');
    }

    const state = await getManifestState(bucket);
    const current = state.manifest;
    if (current?.checksum === checksum) {
        const repair = await missingChunkIndices(bucket, current.chunkManifest, current);
        if (!repair.length) return json({ ok: true, alreadyUpToDate: true, remote: buildRemoteInfo(current) });
        return json({ ok: true, previousVersion: current.version, missingIndices: repair, repair: true });
    }
    const conflict = checkUploadRoot(state, body);
    if (conflict) return conflict;

    const currentChunkLookup = buildChunkLookup(current);
    const missingIndices = [];
    const reusableIndices = [];
    const plannedUploadSignatures = new Set();
    for (const item of chunkManifest) {
        const signature = chunkSignature(item);
        if (isSameChunk(item, currentChunkLookup.get(signature)) || plannedUploadSignatures.has(signature)) {
            reusableIndices.push(item.index);
        } else {
            missingIndices.push(item.index);
            plannedUploadSignatures.add(signature);
        }
    }

    return json({
        ok: true,
        alreadyUpToDate: false,
        chunkSize,
        chunkCount,
        totalBytes,
        recordCount,
        ...snapshotMetadata,
        missingIndices,
        reusableIndices,
        previousVersion: current?.version || 0
    });
}

function syncConflict() {
    return error('云端数据已被其他设备更新，请先下载或确认覆盖。', 409, { code: 'RP_SYNC_CONFLICT' });
}

function checkUploadRoot(state, body) {
    // 旧页面会在 409 后自动改用最新版重试。覆盖已有数据必须带上确认过的根，首次创建和同内容重传除外。
    if (body.expectedRoot === undefined) {
        return state.object ? error('页面版本过旧，请刷新后再上传。', 428, { code: 'RP_SYNC_REFRESH' }) : null;
    }
    return body.expectedRoot === state.etag ? null : syncConflict();
}

async function handleUploadPart(request, bucket, url) {
    const partNumber = Number(url.searchParams.get('partNumber'));
    const index = Number(url.searchParams.get('index'));
    const expectedChecksum = (request.headers.get('x-rp-part-checksum') || '').toLowerCase();
    const expectedLength = Number(request.headers.get('x-rp-part-length') || 0);

    if (!Number.isInteger(partNumber) || partNumber <= 0 || partNumber > MAX_CHUNK_COUNT) return error('请求参数无效。');
    if (!Number.isInteger(index) || index < 0 || index + 1 !== partNumber) return error('请求参数无效。');
    if (!/^[a-f0-9]{64}$/i.test(expectedChecksum)) return error('请求参数无效。');
    if (!Number.isInteger(expectedLength) || expectedLength <= 0 || expectedLength > MAX_PART_BYTES) return error('请求参数无效。');

    const encoding = request.headers.get('x-rp-part-encoding') === 'gzip' ? 'gzip' : 'raw-bytes';
    const storedChecksum = encoding === 'gzip' ? (request.headers.get('x-rp-part-stored-checksum') || '').toLowerCase() : expectedChecksum;
    const storedLength = encoding === 'gzip' ? Number(request.headers.get('x-rp-part-stored-length') || 0) : expectedLength;
    if (!/^[a-f0-9]{64}$/i.test(storedChecksum)) return error('请求参数无效。');
    if (!Number.isInteger(storedLength) || storedLength <= 0 || storedLength > MAX_PART_BYTES) return error('请求参数无效。');

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength !== storedLength) return error('数据校验失败。', 409);
    if (await sha256Bytes(bytes) !== storedChecksum) return error('数据校验失败。', 409);

    const key = createChunkKey(expectedChecksum, encoding);
    try {
        await bucket.put(key, bytes, {
            httpMetadata: { contentType: 'application/octet-stream' },
            customMetadata: { dataset: DATASET_ID, checksum: expectedChecksum }
        });
    } catch (err) {
        return error(err instanceof Error ? err.message : '保存到云端失败。', 409);
    }
    return json({
        ok: true,
        partNumber,
        index,
        byteLength: bytes.byteLength,
        checksum: expectedChecksum,
        key
    });
}

async function handleUploadComplete(bucket, body, ctx) {
    const checksum = typeof body.checksum === 'string' ? body.checksum.toLowerCase() : '';
    const recordCount = body.recordCount;
    const chunkSize = Number.isFinite(Number(body.chunkSize)) ? Number(body.chunkSize) : 0;
    const chunkCount = Number.isFinite(Number(body.chunkCount)) ? Number(body.chunkCount) : 0;
    const totalBytes = Number.isFinite(Number(body.totalBytes)) ? Number(body.totalBytes) : 0;
    const expectedVersion = Number(body.expectedVersion);
    const snapshotMetadata = normalizeSnapshotMetadata(body);

    if (!/^[a-f0-9]{64}$/i.test(checksum)) return error('数据格式不正确。');
    if (!snapshotMetadata) return error('数据格式不正确。');
    if (!Number.isInteger(recordCount) || recordCount < 0) return error('数据格式不正确。');
    if (!Number.isInteger(chunkCount) || chunkCount <= 0 || chunkCount > MAX_CHUNK_COUNT) return error('数据格式不正确。');
    if (!Number.isInteger(totalBytes) || totalBytes <= 0) return error('数据格式不正确。');
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return error('上传已失效，请重新上传。', 409);

    let chunkManifest;
    try {
        chunkManifest = normalizeChunkManifest(body.chunkManifest, totalBytes, chunkEncodingForSchema(snapshotMetadata.schemaVersion));
    } catch (err) {
        return error(err instanceof Error ? err.message : '数据格式不正确。');
    }
    if (!chunkManifest || chunkManifest.length !== chunkCount) return error('数据格式不正确。');
    if (snapshotMetadata.snapshotFormat === STREAM_SNAPSHOT_FORMAT
        && await sha256Text(JSON.stringify([
            STREAM_SNAPSHOT_FORMAT,
            snapshotMetadata.schemaVersion,
            Number(recordCount || 0),
            Number(totalBytes || 0),
            chunkManifest.map((chunk) => [String(chunk.checksum).toLowerCase(), getChunkLength(chunk)])
        ])) !== checksum) {
        return error('数据校验失败。');
    }

    const manifestState = await getManifestState(bucket);
    const previous = manifestState.manifest;
    const actualVersion = Number(previous?.version || 0);
    if (previous?.checksum !== checksum) {
        const conflict = checkUploadRoot(manifestState, body);
        if (conflict) return conflict;
        if (actualVersion !== expectedVersion) return syncConflict();
    }
    if (await chunkCleanupPending(bucket)) return error('云端正在清理旧分片，请稍后重试。', 503);
    const missing = await missingChunkIndices(bucket, chunkManifest, previous);
    if (missing.length) return error('云端分片不完整，请补传。', 409, { code: 'RP_SYNC_MISSING', missingIndices: missing });
    if (previous?.checksum === checksum) {
        return json({
            ok: true,
            version: previous.version,
            checksum: previous.checksum,
            updatedAt: previous.updatedAt,
            reusedChunkCount: 0,
            alreadyCommitted: true,
            ...Object.fromEntries(Object.entries({
                snapshotFormat: previous.snapshotFormat,
                schemaVersion: previous.schemaVersion,
                chunkerProfile: previous.chunkerProfile
            }).filter(([, value]) => value !== undefined))
        });
    }

    const testBackup = manifestState.rawManifest?.testBackup;
    const committedManifest = {
        version: actualVersion + 1,
        checksum,
        updatedAt: Date.now(),
        recordCount,
        totalBytes,
        chunkSize,
        chunkCount,
        chunkManifest,
        mode: 'r2-chunk-manifest-v1',
        ...(/^[a-f0-9]{64}$/.test(testBackup) ? { testBackup } : {}),
        ...snapshotMetadata
    };

    let onlyIf;
    if (manifestState.object) {
        const etag = manifestState.etag || manifestState.httpEtag.replace(/^"|"$/g, '');
        if (!etag) throw new Error('云端数据异常，请稍后重试。');
        onlyIf = { etagMatches: etag };
    } else {
        onlyIf = { etagDoesNotMatch: '*' };
    }

    if (!previous && readForkRoot(manifestState.rawManifest)) {
        await bucket.put(FORK_ROOT_BACKUP_KEY, JSON.stringify(manifestState.rawManifest), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' }
        });
    }

    const summary = JSON.stringify(buildRemoteInfo(committedManifest));
    const committedObject = await bucket.put(MANIFEST_KEY, JSON.stringify(committedManifest), {
        onlyIf,
        customMetadata: {
            ranges: '1', version: String(committedManifest.version), schema: String(snapshotMetadata.schemaVersion || 3),
            ...(/^[\x20-\x7e]{1,800}$/.test(summary) ? { summary } : {})
        },
        httpMetadata: { contentType: 'application/json; charset=utf-8' }
    });
    if (!committedObject) {
        return syncConflict();
    }

    scheduleManifestMaintenance(ctx, bucket, committedManifest);

    return json({
        ok: true,
        version: committedManifest.version,
        checksum: committedManifest.checksum,
        updatedAt: committedManifest.updatedAt,
        reusedChunkCount: 0,
        ...snapshotMetadata
    });
}

function buildGitHubHeaders(env, accept = 'application/octet-stream') {
    return {
        accept,
        'user-agent': 'RP-Hub-R2-Updater'
    };
}

function createAppUpdateRequestBudget() {
    return {
        used: 0,
        consume() {
            if (this.used >= MAX_APP_UPDATE_EXTERNAL_REQUESTS) {
                const failure = new Error(`请求次数超过上限（${MAX_APP_UPDATE_EXTERNAL_REQUESTS} 次），已取消更新。`);
                failure.code = 'RP_HUB_APP_UPDATE_REQUEST_LIMIT';
                throw failure;
            }
            this.used += 1;
        }
    };
}

function isRedirectStatus(status) {
    return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchWithBudgetedRedirects(url, options = {}, requestBudget = null) {
    let currentUrl = new URL(String(url));
    for (let redirectCount = 0; ; redirectCount += 1) {
        requestBudget?.consume();
        const response = await fetch(currentUrl.toString(), {
            ...options,
            redirect: 'manual'
        });
        if (!isRedirectStatus(response.status)) return response;
        if (redirectCount >= MAX_APP_UPDATE_REDIRECTS) {
            await response.body?.cancel().catch(() => {});
            throw new Error('重定向次数过多。');
        }
        const location = response.headers.get('location');
        if (!location) {
            await response.body?.cancel().catch(() => {});
            throw new Error('服务器返回了无效的重定向。');
        }
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
            await response.body?.cancel().catch(() => {});
            throw new Error(`重定向地址无效：${nextUrl.protocol}`);
        }
        await response.body?.cancel().catch(() => {});
        currentUrl = nextUrl;
    }
}

async function fetchGitHubText(url, env, accept = 'text/plain; charset=utf-8', requestBudget = null) {
    const response = await fetchWithBudgetedRedirects(url, {
        headers: buildGitHubHeaders(env, accept)
    }, requestBudget);
    const text = await response.text();
    if (!response.ok) {
        throw new Error(text || `GitHub 请求失败：HTTP ${response.status}`);
    }
    return text;
}

async function fetchGitHubJson(url, env, requestBudget = null) {
    const text = await fetchGitHubText(
        url,
        env,
        'application/vnd.github+json, application/json',
        requestBudget
    );
    try {
        return JSON.parse(text);
    } catch (err) {
        throw new Error('GitHub 返回的数据格式不正确。');
    }
}

function decodeXmlText(value) {
    return String(value || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function sanitizeReleaseTag(value) {
    const tag = String(value || '').trim();
    return /^[A-Za-z0-9._/-]{1,120}$/.test(tag) && !tag.includes('..') ? tag : '';
}

function parseReleaseFeed(xml) {
    const versions = [];
    const entryPattern = /<entry\b[\s\S]*?<\/entry>/g;
    const entries = String(xml || '').match(entryPattern) || [];
    for (const entry of entries) {
        const link = entry.match(/<link\b[^>]*href="([^"]*\/releases\/tag\/([^"]+))"[^>]*>/i);
        if (!link) continue;
        const tag = sanitizeReleaseTag(decodeURIComponent(decodeXmlText(link[2])));
        if (!tag) continue;
        const title = decodeXmlText((entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || tag).trim();
        const updated = decodeXmlText((entry.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) || [])[1] || '').trim();
        versions.push({
            tag,
            sha: tag,
            shortSha: tag,
            name: title || tag,
            date: updated,
            message: title || tag,
            url: decodeXmlText(link[1]),
            zipUrl: `https://github.com/${UPSTREAM_REPO}/archive/refs/tags/${encodeURIComponent(tag)}.zip`
        });
    }
    return versions;
}

async function fetchReleaseVersions(env, requestBudget = null) {
    const xml = await fetchGitHubText(
        `https://github.com/${UPSTREAM_REPO}/releases.atom`,
        env,
        'application/atom+xml, text/xml, text/plain',
        requestBudget
    );
    const versions = parseReleaseFeed(xml);
    if (versions.length === 0) throw new Error('没有获取到 RP-Hub 官方版本。');
    return versions.slice(0, APP_RELEASE_VERSION_LIMIT);
}

function getAppUpdateMirrorBase(env) {
    const configured = typeof env?.[APP_UPDATE_MIRROR_ENV] === 'string'
        ? env[APP_UPDATE_MIRROR_ENV].trim()
        : '';
    if (configured === 'off') return '';
    const rawBase = configured || DEFAULT_APP_UPDATE_MIRROR_BASE;
    let url;
    try {
        url = new URL(rawBase);
    } catch {
        throw new Error(`分发站地址无效：${rawBase}`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new Error(`分发站地址必须以 http:// 或 https:// 开头：${rawBase}`);
    }
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/$/, '');
}

function normalizeMirrorFile(file) {
    const path = typeof file?.path === 'string' ? file.path : '';
    const sha256 = typeof file?.sha256 === 'string' ? file.sha256.toLowerCase() : '';
    const size = Number(file?.size);
    if (!isAllowedAppUpdatePath(path)) throw new Error(`分发站文件列表有误：路径无效（${path || '空'}）`);
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`分发站文件列表有误：SHA-256 无效（${path}）`);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_APP_UPDATE_FILE_BYTES) {
        throw new Error(`分发站文件列表有误：大小无效（${path}）`);
    }
    return { path, sha256, size };
}

function parseMirrorManifest(value, mirrorBase) {
    if (!value || typeof value !== 'object' || value.schema !== 1 || value.upstreamRepo !== UPSTREAM_REPO) {
        throw new Error(`分发站版本列表格式不正确：${mirrorBase}/manifest.json`);
    }
    if (!Array.isArray(value.versions) || value.versions.length === 0) {
        throw new Error(`分发站暂无可用版本：${mirrorBase}/manifest.json`);
    }
    const versions = value.versions.slice(0, APP_RELEASE_VERSION_LIMIT).map((version) => {
        const tag = sanitizeReleaseTag(version?.tag);
        const commit = typeof version?.commit === 'string' ? version.commit.toLowerCase() : '';
        if (!tag || !/^[a-f0-9]{40}$/.test(commit) || !Array.isArray(version?.files)) {
            throw new Error(`分发站版本信息有误：${tag || '未知版本'}`);
        }
        const files = version.files.map(normalizeMirrorFile);
        if (new Set(files.map((file) => file.path)).size !== files.length) {
            throw new Error(`分发站版本 ${tag} 有重复文件。`);
        }
        return {
            tag,
            sha: commit,
            shortSha: commit.slice(0, 16),
            name: typeof version.name === 'string' && version.name ? version.name : tag,
            date: typeof version.date === 'string' ? version.date : '',
            message: typeof version.name === 'string' && version.name ? version.name : tag,
            url: `https://github.com/${UPSTREAM_REPO}/releases/tag/${encodeURIComponent(tag)}`,
            zipUrl: `https://github.com/${UPSTREAM_REPO}/archive/refs/tags/${encodeURIComponent(tag)}.zip`,
            files
        };
    });
    return versions;
}

async function fetchMirrorReleaseVersions(mirrorBase, requestBudget = null) {
    let response;
    try {
        response = await fetchWithTimeout(`${mirrorBase}/manifest.json`, {
            headers: { accept: 'application/json' }
        }, requestBudget);
    } catch (err) {
        throw new Error(`无法连接分发站（${mirrorBase}）：${err?.name === 'AbortError' ? '请求超时' : err?.message || '请求失败'}`);
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`分发站请求失败（${mirrorBase}）：HTTP ${response.status}`);
    let manifest;
    try {
        manifest = JSON.parse(text);
    } catch {
        throw new Error(`分发站版本列表格式不正确：${mirrorBase}/manifest.json`);
    }
    return parseMirrorManifest(manifest, mirrorBase);
}

async function getMirrorReleaseVersions(bucket, env, mirrorBase, options = {}) {
    // Mirror manifests are intentionally checked live; force remains a compatible no-op.
    void options.force;
    const now = Date.now();
    const versions = await fetchMirrorReleaseVersions(mirrorBase, options.requestBudget || null);
    return { versions, cache: { hit: false, stale: false, cachedAt: now } };
}

async function getReleaseVersions(bucket, env, options = {}) {
    const force = Boolean(options.force);
    const cached = await readR2Json(bucket, APP_RELEASE_CACHE_KEY).catch(() => null);
    const now = Date.now();
    if (
        !force
        && Array.isArray(cached?.versions)
        && cached.versions.length > 0
        && now - Number(cached.cachedAt || 0) < APP_RELEASE_CACHE_TTL_MS
    ) {
        return { versions: cached.versions, cache: { hit: true, stale: false, cachedAt: cached.cachedAt } };
    }

    try {
        const versions = await fetchReleaseVersions(env, options.requestBudget || null);
        const nextCache = {
            upstreamRepo: UPSTREAM_REPO,
            cachedAt: now,
            ttlMs: APP_RELEASE_CACHE_TTL_MS,
            versions
        };
        await bucket.put(APP_RELEASE_CACHE_KEY, JSON.stringify(nextCache, null, 2), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' }
        });
        return { versions, cache: { hit: false, stale: false, cachedAt: now } };
    } catch (err) {
        if (Array.isArray(cached?.versions) && cached.versions.length > 0) {
            return {
                versions: cached.versions,
                cache: {
                    hit: true,
                    stale: true,
                    cachedAt: cached.cachedAt,
                    error: err instanceof Error ? err.message : '版本列表刷新失败。'
                }
            };
        }
        throw err;
    }
}

async function getConfiguredReleaseVersions(bucket, env, options = {}) {
    const mirrorBase = getAppUpdateMirrorBase(env);
    return mirrorBase
        ? getMirrorReleaseVersions(bucket, env, mirrorBase, options)
        : getReleaseVersions(bucket, env, options);
}

async function getAppliedAppUpdateManifest(bucket) {
    return readR2Json(bucket, APP_UPDATE_MANIFEST_KEY);
}

async function getAppliedAppUpdateManifestState(bucket) {
    const state = await readR2JsonObject(bucket, APP_UPDATE_MANIFEST_KEY);
    return { object: state.object, manifest: state.value };
}

function getManifestCurrent(manifest) {
    return manifest?.current && (typeof manifest.current.upstreamTag === 'string' || typeof manifest.current.upstreamSha === 'string') ? manifest.current : null;
}

function getManifestPrevious(manifest) {
    return manifest?.previous && (typeof manifest.previous.upstreamTag === 'string' || typeof manifest.previous.upstreamSha === 'string') ? manifest.previous : null;
}

function hasCurrentAppPatchRevision(version) {
    return version?.patchRevision === RP_HUB_APP_PATCH_REVISION;
}

function getActiveManifestCurrent(manifest) {
    const current = getManifestCurrent(manifest);
    return hasCurrentAppPatchRevision(current) ? current : null;
}

function getRollbackManifestPrevious(manifest) {
    const previous = getManifestPrevious(manifest);
    return hasCurrentAppPatchRevision(previous) ? previous : null;
}

// 官方 2.0.7 起聊天只存改动的小块，更早的版本读不全、再一保存就把聊天弄乱：用上 2.0.7 以后不能换回更早的版本。
const usesPagedChats = (tag) => compareReleaseVersions(normalizeVersionTag(tag), '2.0.7') >= 0;

// 站点正在用的官方版本：站内更新过就是那一版，否则是部署包自带的。
const getActiveAppTag = async (current, env) => (hasCurrentAppPatchRevision(current) ? current.upstreamTag : getBundledAppVersion(env));

function blockAppDowngrade(fromTag, toTag) {
    return usesPagedChats(fromTag) && !usesPagedChats(toTag)
        ? error(`官方 2.0.7 起换了聊天的存法，更早的版本读不全聊天，不能换回 ${normalizeVersionTag(toTag)}。`, 409, { code: 'RP_HUB_APP_DOWNGRADE_BLOCKED' })
        : null;
}

function getStoredVersionRef(version) {
    return typeof version?.upstreamTag === 'string' && version.upstreamTag
        ? version.upstreamTag
        : typeof version?.upstreamSha === 'string' ? version.upstreamSha : '';
}

function normalizeAppUpdateSlot(value) {
    const slot = typeof value === 'string' ? value.trim() : '';
    if (!slot || slot.startsWith('/') || slot.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(slot)) return '';
    return slot;
}

function getStoredAppUpdateSlot(version, legacySlot) {
    return normalizeAppUpdateSlot(version?.slot) || legacySlot;
}

function withStoredAppUpdateSlot(version, legacySlot) {
    if (!version) return null;
    return {
        ...version,
        slot: getStoredAppUpdateSlot(version, legacySlot)
    };
}

function createAppUpdateSlot(tag) {
    const safeTag = String(tag || 'release').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80) || 'release';
    return `versions/${safeTag}-${Date.now().toString(36)}-${crypto.randomUUID()}`;
}

function getStoredAppUpdateKey(slot, filePath) {
    return `${APP_UPDATE_PREFIX}/${slot}/${filePath}`;
}

function normalizeVersionTag(value) {
    return String(value || '').trim().replace(/^v/i, '');
}

function parseBundledVersionFromAppJs(text) {
    const match = String(text || '').match(/RP-Hub\s+v?(\d+(?:\.\d+){1,3})/i);
    return match ? match[1] : '';
}

async function getBundledAppVersion(env) {
    if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') return CURRENT_UPSTREAM_VERSION;
    try {
        const response = await env.ASSETS.fetch(new Request('https://rph.local/assets/js/app.js'));
        if (!response.ok) return CURRENT_UPSTREAM_VERSION;
        return parseBundledVersionFromAppJs(await response.text()) || CURRENT_UPSTREAM_VERSION;
    } catch (err) {
        return CURRENT_UPSTREAM_VERSION;
    }
}

function getStoredFilePath(file) {
    if (typeof file === 'string') return file;
    return typeof file?.path === 'string' ? file.path : '';
}

async function deleteStoredFiles(bucket, slot, files) {
    const normalizedSlot = normalizeAppUpdateSlot(slot);
    if (!normalizedSlot) return;
    const keys = [...new Set((Array.isArray(files) ? files : [])
        .map(getStoredFilePath)
        .filter(isAllowedAppUpdatePath)
        .map((filePath) => getStoredAppUpdateKey(normalizedSlot, filePath)))];
    if (keys.length > 0) await bucket.delete(keys);
}

// 新版本槽里实际存着的文件（一次 list 就够，不用逐个 head）。
async function listStagedAppUpdateFiles(bucket, slot) {
    const prefix = getStoredAppUpdateKey(slot, '');
    const files = [];
    for (let cursor; ;) {
        const page = await bucket.list({ prefix, cursor, include: ['customMetadata'] });
        for (const object of page.objects || []) {
            files.push({
                path: object.key.slice(prefix.length),
                checksum: String(object.customMetadata?.checksum || ''),
                byteLength: Number(object.size) || 0,
                source: String(object.customMetadata?.source || '')
            });
        }
        if (!page.truncated || !page.cursor) return files.sort((left, right) => left.path.localeCompare(right.path));
        cursor = page.cursor;
    }
}

function getReferencedAppUpdateSlots(manifest) {
    const slots = new Set();
    const current = getManifestCurrent(manifest);
    const previous = getManifestPrevious(manifest);
    if (current) slots.add(getStoredAppUpdateSlot(current, 'current'));
    if (previous) slots.add(getStoredAppUpdateSlot(previous, 'previous'));
    return slots;
}

async function deleteAppUpdateSlotIfUnreferenced(bucket, slot, files, warningLabel) {
    let latestManifest;
    try {
        latestManifest = await getAppliedAppUpdateManifest(bucket);
    } catch (err) {
        console.warn(`[RP App Update] ${warningLabel}; latest manifest could not be read, preserving slot ${slot}:`, err);
        return false;
    }
    if (getReferencedAppUpdateSlots(latestManifest).has(slot)) return false;
    await deleteStoredFiles(bucket, slot, files);
    return true;
}

async function cleanupUnreferencedAppUpdateVersions(bucket, candidates) {
    for (const candidate of candidates) {
        if (!candidate?.version) continue;
        const slot = getStoredAppUpdateSlot(candidate.version, candidate.legacySlot);
        await deleteAppUpdateSlotIfUnreferenced(
            bucket,
            slot,
            candidate.version.files,
            'Failed to verify an unreferenced version slot'
        );
    }
}

// 更新中途断掉（关掉页面、首个请求超时后页面重发了不带 slot 的请求）留下的半截槽没人引用也没人删，
// 每个最多 160MB：按槽名里的时间戳，隔天还没进清单的整槽删掉；正在写的新槽不到一天，不会误删。
async function cleanupStaleAppUpdateSlots(bucket) {
    const keysBySlot = new Map();
    let cursor;
    do {
        const page = await bucket.list({ prefix: `${APP_UPDATE_PREFIX}/versions/`, cursor, limit: 1000 });
        for (const object of page.objects || []) {
            const slot = object.key.slice(APP_UPDATE_PREFIX.length + 1).split('/').slice(0, 2).join('/');
            if (!keysBySlot.has(slot)) keysBySlot.set(slot, []);
            keysBySlot.get(slot).push(object.key);
        }
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    if (!keysBySlot.size) return;
    const referenced = getReferencedAppUpdateSlots(await getAppliedAppUpdateManifest(bucket));
    for (const [slot, keys] of keysBySlot) {
        const createdAt = parseInt(slot.match(/-([0-9a-z]+)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)?.[1] || '', 36);
        if (referenced.has(slot) || !Number.isFinite(createdAt) || Date.now() - createdAt < 24 * 60 * 60 * 1000) continue;
        for (let index = 0; index < keys.length; index += 1000) await bucket.delete(keys.slice(index, index + 1000));
    }
}

function scheduleAppUpdateCleanup(ctx, bucket, candidates) {
    const cleanup = cleanupUnreferencedAppUpdateVersions(bucket, candidates).then(() => cleanupStaleAppUpdateSlots(bucket)).catch((err) => {
        console.warn('[RP App Update] Failed to clean unreferenced version slot:', err);
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(cleanup);
    else void cleanup;
}

function getAppUpdateManifestPutOptions(object) {
    return {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
        onlyIf: object
            ? { etagMatches: object.etag }
            : { etagDoesNotMatch: '*' }
    };
}

async function handleAppUpdateCheck(bucket, env, body = {}) {
    // 回退只依赖本站的版本槽。确认前取一次清单，网络重试沿用同一对槽和同一个清单版本。
    if (body.localOnly === true) {
        const { manifest, object } = await getAppliedAppUpdateManifestState(bucket);
        const current = getManifestCurrent(manifest);
        const previous = getManifestPrevious(manifest);
        if (!previous) return error('没有可回退的上一版。', 409);
        if (!hasCurrentAppPatchRevision(previous)) {
            return error('上一版与当前程序不兼容，无法回退。', 409, { code: 'RP_HUB_APP_ROLLBACK_PATCH_MISMATCH' });
        }
        const downgrade = blockAppDowngrade(current?.upstreamTag, previous.upstreamTag);
        if (downgrade) return downgrade;
        return json({
            ok: true,
            expectedSlot: current ? getStoredAppUpdateSlot(current, 'current') : '',
            targetSlot: getStoredAppUpdateSlot(previous, 'previous'),
            targetTag: getStoredVersionRef(previous),
            expectedEtag: object.etag
        });
    }
    const [releaseResult, applied, bundledVersion] = await Promise.all([
        getConfiguredReleaseVersions(bucket, env),
        getAppliedAppUpdateManifest(bucket),
        getBundledAppVersion(env)
    ]);
    const latest = releaseResult.versions[0];
    const current = getActiveManifestCurrent(applied);
    const previous = getRollbackManifestPrevious(applied);
    const mirrorBase = getAppUpdateMirrorBase(env);
    const currentRef = mirrorBase
        ? (current?.upstreamSha || CURRENT_UPSTREAM_SHA)
        : (getStoredVersionRef(current) || bundledVersion || CURRENT_UPSTREAM_SHA);
    const latestRef = mirrorBase ? (latest?.sha || '') : (latest?.tag || latest?.sha || '');

    return json({
        ok: true,
        current: {
            tag: current?.upstreamTag || '',
            sha: currentRef,
            shortSha: currentRef.slice(0, 16),
            version: current?.upstreamTag || bundledVersion || '',
            label: current?.upstreamTag || (bundledVersion ? `内置 ${bundledVersion}` : ''),
            source: current ? 'r2' : 'bundle',
            appliedAt: Number(current?.appliedAt || 0),
            fileCount: Array.isArray(current?.files) ? current.files.length : 0
        },
        previous: previous ? {
            tag: previous.upstreamTag || getStoredVersionRef(previous),
            sha: getStoredVersionRef(previous),
            shortSha: getStoredVersionRef(previous).slice(0, 16),
            appliedAt: Number(previous.appliedAt || 0),
            fileCount: Array.isArray(previous.files) ? previous.files.length : 0
        } : null,
        latest,
        cache: releaseResult.cache,
        versions: releaseResult.versions,
        updateAvailable: normalizeVersionTag(currentRef) !== normalizeVersionTag(latestRef)
    });
}

function parseProxyList(value) {
    if (typeof value !== 'string') return [];
    return value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

function normalizeProxyPrefix(proxy) {
    const trimmed = String(proxy || '').trim();
    if (!trimmed) return '';
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function encodePathSegments(path) {
    return String(path || '').split('/').map((part) => encodeURIComponent(part)).join('/');
}

function buildRawFileUrl(path, ref) {
    return `https://raw.githubusercontent.com/${UPSTREAM_REPO}/${encodeURIComponent(ref)}/${encodePathSegments(path)}`;
}

function buildProxyUrl(proxy, upstreamUrl) {
    const prefix = normalizeProxyPrefix(proxy);
    if (!prefix) return upstreamUrl;
    return `${prefix}${upstreamUrl}`;
}

function getDownloadSources(path, ref, env) {
    const upstreamUrl = buildRawFileUrl(path, ref);
    const proxyList = parseProxyList(env?.[APP_UPDATE_DOWNLOAD_PROXY_ENV]);
    const proxies = proxyList.length ? proxyList : DEFAULT_APP_UPDATE_DOWNLOAD_PROXIES;
    const seen = new Set([upstreamUrl]);
    const sources = [{
        name: 'github',
        url: upstreamUrl,
        proxied: false
    }];
    for (const proxy of proxies) {
        const url = buildProxyUrl(proxy, upstreamUrl);
        if (seen.has(url)) continue;
        seen.add(url);
        sources.push({
            name: normalizeProxyPrefix(proxy).replace(/\/$/, ''),
            url,
            proxied: true
        });
    }
    return sources;
}

async function fetchWithTimeout(url, options = {}, requestBudget = null) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), APP_UPDATE_DOWNLOAD_TIMEOUT_MS);
    try {
        return await fetchWithBudgetedRedirects(url, {
            ...options,
            signal: controller.signal
        }, requestBudget);
    } finally {
        clearTimeout(timeout);
    }
}

async function fetchUpstreamFile(path, ref, env, requestBudget = null) {
    const failures = [];
    const sources = getDownloadSources(path, ref, env);
    for (const source of sources) {
        try {
            const response = await fetchWithTimeout(source.url, {
                headers: source.proxied
                    ? { accept: 'application/octet-stream' }
                    : buildGitHubHeaders(env, 'application/octet-stream')
            }, requestBudget);
            if (!response.ok) {
                failures.push(`${source.name}：HTTP ${response.status}`);
                continue;
            }
            return {
                bytes: await response.arrayBuffer(),
                source: source.name
            };
        } catch (err) {
            if (err?.code === 'RP_HUB_APP_UPDATE_REQUEST_LIMIT') throw err;
            failures.push(`${source.name}：${err?.name === 'AbortError' ? '请求超时' : err?.message || '请求失败'}`);
        }
    }
    throw new Error(`下载更新文件失败：${path}；${failures.join('；')}`);
}

async function fetchMirrorUpstreamFile(path, version, mirrorBase, requestBudget = null) {
    const tag = sanitizeReleaseTag(version?.tag);
    const commit = typeof version?.sha === 'string' ? version.sha.toLowerCase() : '';
    const descriptor = Array.isArray(version?.files)
        ? version.files.find((file) => file.path === path)
        : null;
    if (!tag || !/^[a-f0-9]{40}$/.test(commit) || !descriptor) {
        throw new Error(`分发站缺少文件：${path}`);
    }
    const url = `${mirrorBase}/snapshots/${encodePathSegments(tag)}/${commit}/${encodePathSegments(path)}`;
    let response;
    try {
        response = await fetchWithTimeout(url, {
            headers: { accept: 'application/octet-stream' }
        }, requestBudget);
    } catch (err) {
        if (err?.code === 'RP_HUB_APP_UPDATE_REQUEST_LIMIT') throw err;
        throw new Error(`从分发站下载文件失败（${mirrorBase}）：${path}；${err?.name === 'AbortError' ? '请求超时' : err?.message || '请求失败'}`);
    }
    if (!response.ok) throw new Error(`从分发站下载文件失败（${mirrorBase}）：${path}；HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const checksum = await sha256Bytes(bytes);
    if (checksum !== descriptor.sha256) {
        throw new Error(`文件校验失败，已取消更新：${path}`);
    }
    return { bytes, source: 'mirror' };
}

async function fetchConfiguredUpstreamFile(path, version, env, requestBudget = null) {
    const mirrorBase = getAppUpdateMirrorBase(env);
    return mirrorBase
        ? fetchMirrorUpstreamFile(path, version, mirrorBase, requestBudget)
        : fetchUpstreamFile(path, version.tag, env, requestBudget);
}

function patchUpstreamTextFile(path, text, version = 'unknown') {
    if (path === RP_HUB_CLOUD_BACKUP_PATH) return patchRpHubCloudBackupJs(text, { version }).code;
    if (path !== 'assets/js/app.js') return text;
    return patchRpHubAppJs(text, { version }).code;
}

function shouldPatchAsText(path) {
    return path === 'assets/js/app.js' || path === RP_HUB_CLOUD_BACKUP_PATH;
}

function encodeText(text) {
    return new TextEncoder().encode(text);
}

async function runConcurrent(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const workerCount = Math.min(Math.max(1, limit), items.length);

    async function runNext() {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            results[index] = await worker(items[index], index);
        }
    }

    if (workerCount === 0) return results;
    await Promise.all(Array.from({ length: workerCount }, () => runNext()));
    return results;
}

function isAllowedAppUpdatePath(path) {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('..')) return false;
    const rootName = path.split('/')[0];
    if (PRESERVED_APP_UPDATE_ROOTS.has(rootName)) return false;
    return true;
}

async function listUpstreamFilesFromContents(ref, env, requestBudget = null) {
    const files = [];
    const queue = [''];
    const seenDirs = new Set();
    while (queue.length > 0) {
        const directory = queue.shift();
        if (seenDirs.has(directory)) continue;
        seenDirs.add(directory);

        const encodedPath = directory
            ? directory.split('/').map((part) => encodeURIComponent(part)).join('/')
            : '';
        const url = `https://api.github.com/repos/${UPSTREAM_REPO}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
        const entries = await fetchGitHubJson(url, env, requestBudget);
        if (!Array.isArray(entries)) throw new Error('GitHub 返回的文件列表格式不正确。');

        for (const entry of entries) {
            const path = typeof entry?.path === 'string' ? entry.path : '';
            if (!isAllowedAppUpdatePath(path)) continue;
            if (entry.type === 'dir') {
                queue.push(path);
                continue;
            }
            if (entry.type !== 'file') continue;
            const size = Number(entry.size || 0);
            if (size > MAX_APP_UPDATE_FILE_BYTES) {
                throw new Error(`文件过大：${path}`);
            }
            files.push(path);
            if (files.length > MAX_APP_UPDATE_FILES) {
                throw new Error(`文件数量超过上限（${MAX_APP_UPDATE_FILES} 个）。`);
            }
        }
    }
    files.sort((a, b) => a.localeCompare(b));
    for (const required of REQUIRED_UPSTREAM_FILES) {
        if (!files.includes(required)) throw new Error(`缺少必要文件：${required}`);
    }
    return files;
}

async function getUpstreamFilesForUpdate(ref, env, requestBudget = null) {
    try {
        return {
            files: await listUpstreamFilesFromContents(ref, env, requestBudget),
            source: 'github-contents'
        };
    } catch (err) {
        const failure = new Error(`获取文件列表失败，已取消更新：${err instanceof Error ? err.message : '未知错误'}`);
        failure.code = 'RP_HUB_APP_FILE_LIST_FAILED';
        throw failure;
    }
}

async function getMirrorUpstreamFilesForUpdate(version) {
    try {
        const descriptors = Array.isArray(version?.files) ? version.files.map(normalizeMirrorFile) : [];
        if (descriptors.length > MAX_APP_UPDATE_FILES) {
            throw new Error(`文件数量超过上限（${MAX_APP_UPDATE_FILES} 个）。`);
        }
        const files = descriptors.map((file) => file.path).sort((a, b) => a.localeCompare(b));
        for (const required of REQUIRED_UPSTREAM_FILES) {
            if (!files.includes(required)) throw new Error(`缺少必要文件：${required}`);
        }
        return { files, source: 'mirror-manifest' };
    } catch (err) {
        const failure = new Error(`获取文件列表失败，已取消更新：${err instanceof Error ? err.message : '未知错误'}`);
        failure.code = 'RP_HUB_APP_FILE_LIST_FAILED';
        throw failure;
    }
}

async function getConfiguredUpstreamFilesForUpdate(version, env, requestBudget = null) {
    return getAppUpdateMirrorBase(env)
        ? getMirrorUpstreamFilesForUpdate(version)
        : getUpstreamFilesForUpdate(version.tag, env, requestBudget);
}

async function handleAppUpdateApply(bucket, body = {}, env, ctx) {
    const requestBudget = createAppUpdateRequestBudget();
    const releaseResult = await getConfiguredReleaseVersions(bucket, env, { requestBudget });
    const targetTag = sanitizeReleaseTag(body.target) || releaseResult.versions[0]?.tag || '';
    if (!targetTag) return error('暂无可更新的版本。', 409);
    const latest = releaseResult.versions.find((version) => version.tag === targetTag) || {
        tag: targetTag,
        sha: targetTag,
        shortSha: targetTag,
        name: targetTag,
        date: '',
        message: targetTag
    };
    const manifestState = await getAppliedAppUpdateManifestState(bucket);
    const applied = manifestState.manifest;
    const current = getManifestCurrent(applied);
    const previous = getManifestPrevious(applied);
    const currentPatchCompatible = hasCurrentAppPatchRevision(current);
    const downgrade = blockAppDowngrade(await getActiveAppTag(current, env), latest.tag);
    if (downgrade) return downgrade;
    const mirrorBase = getAppUpdateMirrorBase(env);
    const currentVersionRef = mirrorBase
        ? (typeof current?.upstreamSha === 'string' ? current.upstreamSha : '')
        : getStoredVersionRef(current);
    const latestVersionRef = mirrorBase ? latest.sha : latest.tag;
    if (currentVersionRef === latestVersionRef && currentPatchCompatible) {
        return json({ ok: true, alreadyUpToDate: true, latest });
    }

    let upstreamFileResult;
    try {
        upstreamFileResult = await getConfiguredUpstreamFilesForUpdate(latest, env, requestBudget);
    } catch (err) {
        if (err?.code === 'RP_HUB_APP_FILE_LIST_FAILED') {
            return error(err.message, 409, { code: err.code });
        }
        throw err;
    }
    const upstreamFiles = upstreamFileResult.files;
    // 分批：续传时页面带回上次的新版本槽和已处理的文件数。槽必须是 versions/ 下、还没启用的那个，免得写到正在用的版本上。
    const continuedSlot = typeof body.slot === 'string' && /^versions\/[A-Za-z0-9._-]+$/.test(body.slot)
        && !getReferencedAppUpdateSlots(applied).has(body.slot) ? body.slot : '';
    const offset = continuedSlot && Number.isInteger(body.offset) && body.offset > 0 && body.offset <= upstreamFiles.length ? body.offset : 0;
    const stagingSlot = offset > 0 ? continuedSlot : createAppUpdateSlot(latest.tag);
    const batch = upstreamFiles.slice(offset, offset + APP_UPDATE_FILES_PER_REQUEST);
    let files = [];
    let totalBytes = 0;
    let committed = false;
    let committedManifest = null;
    try {
        const outcomes = await runConcurrent(batch, APP_UPDATE_FILE_CONCURRENCY, async (path) => {
            try {
                const upstreamFile = await fetchConfiguredUpstreamFile(path, latest, env, requestBudget);
                let bytes = new Uint8Array(upstreamFile.bytes);
                if (shouldPatchAsText(path)) {
                    const text = new TextDecoder().decode(bytes);
                    bytes = encodeText(patchUpstreamTextFile(path, text, latest.tag));
                }
                if (bytes.byteLength > MAX_APP_UPDATE_FILE_BYTES) {
                    throw new Error(`文件过大，已取消更新：${path}`);
                }
                const checksum = await sha256Bytes(bytes);
                const stored = await bucket.put(getStoredAppUpdateKey(stagingSlot, path), bytes, {
                    httpMetadata: { contentType: getContentType(path) },
                    customMetadata: { upstreamTag: latest.tag, checksum, source: upstreamFile.source }
                });
                if (!stored) throw new Error(`保存文件失败：${path}`);
                return {
                    path,
                    checksum,
                    byteLength: bytes.byteLength,
                    source: upstreamFile.source
                };
            } catch (err) {
                return {
                    path,
                    error: err instanceof Error ? err.message : '下载更新文件失败。',
                    code: err?.code || '',
                    patchRejected: err instanceof RpHubAppPatchError || err?.code === 'RP_HUB_APP_PATCH_REJECTED'
                };
            }
        });

        const failed = outcomes.find((outcome) => outcome?.code === 'RP_HUB_APP_UPDATE_REQUEST_LIMIT')
            || outcomes.find((outcome) => outcome?.error);
        if (failed) {
            const failure = new Error(failed.error);
            if (failed.patchRejected) failure.code = 'RP_HUB_APP_PATCH_REJECTED';
            else if (failed.code) failure.code = failed.code;
            throw failure;
        }
        const staged = offset + batch.length;
        if (staged < upstreamFiles.length) {
            return json({ ok: true, alreadyUpToDate: false, done: false, latest, slot: stagingSlot, staged, total: upstreamFiles.length });
        }
        // 全部文件都进了新版本槽：按槽里实际存的文件记清单，少了就不启用。
        files = await listStagedAppUpdateFiles(bucket, stagingSlot);
        const missing = upstreamFiles.find((path) => !files.some((file) => file.path === path));
        if (missing) {
            const failure = new Error(`更新文件不完整（缺少 ${missing}），请重新更新。`);
            failure.code = 'RP_HUB_APP_RELEASE_INCOMPLETE';
            throw failure;
        }
        totalBytes = files.reduce((sum, file) => sum + file.byteLength, 0);
        if (totalBytes > MAX_APP_UPDATE_TOTAL_BYTES) {
            throw new Error(`更新文件总大小超过上限（${Math.round(MAX_APP_UPDATE_TOTAL_BYTES / 1024 / 1024)}MB），已取消更新。`);
        }
        for (const required of REQUIRED_UPSTREAM_FILES) {
            if (!files.some((file) => file.path === required)) {
                const failure = new Error(`该版本缺少必要文件：${required}`);
                failure.code = 'RP_HUB_APP_RELEASE_INCOMPLETE';
                throw failure;
            }
        }

        committedManifest = {
            upstreamRepo: UPSTREAM_REPO,
            upstreamBranch: UPSTREAM_BRANCH,
            updatedAt: Date.now(),
            current: {
                slot: stagingSlot,
                patchRevision: RP_HUB_APP_PATCH_REVISION,
                upstreamTag: latest.tag,
                upstreamSha: mirrorBase ? latest.sha : latest.tag,
                upstreamDate: latest.date,
                upstreamMessage: latest.message,
                appliedAt: Date.now(),
                files,
                fileListSource: upstreamFileResult.source,
                totalBytes
            },
            previous: currentPatchCompatible
                ? withStoredAppUpdateSlot(current, 'current')
                : null
        };

        let committedObject;
        try {
            committedObject = await bucket.put(
                APP_UPDATE_MANIFEST_KEY,
                JSON.stringify(committedManifest, null, 2),
                getAppUpdateManifestPutOptions(manifestState.object)
            );
        } catch (err) {
            const observed = await getAppliedAppUpdateManifest(bucket).catch(() => null);
            if (!getReferencedAppUpdateSlots(observed).has(stagingSlot)) throw err;
            committedObject = true;
        }
        if (!committedObject) {
            await deleteAppUpdateSlotIfUnreferenced(
                bucket,
                stagingSlot,
                upstreamFiles,
                'Failed to verify a conflicted version slot'
            ).catch((cleanupError) => {
                console.warn('[RP App Update] Failed to clean conflicted version slot:', cleanupError);
            });
            return error('程序版本已在其他页面切换，请重新检查更新。', 409, {
                code: 'RP_HUB_APP_UPDATE_CONFLICT'
            });
        }
        committed = true;
    } catch (err) {
        if (!committed) {
            await deleteAppUpdateSlotIfUnreferenced(
                bucket,
                stagingSlot,
                upstreamFiles,
                'Failed to verify a rejected version slot'
            ).catch((cleanupError) => {
                console.warn('[RP App Update] Failed to clean rejected version slot:', cleanupError);
            });
        }
        if (
            err?.code === 'RP_HUB_APP_PATCH_REJECTED'
            || err?.code === 'RP_HUB_APP_RELEASE_INCOMPLETE'
            || err?.code === 'RP_HUB_APP_UPDATE_REQUEST_LIMIT'
        ) {
            return error(err.message, 409, { code: err.code });
        }
        throw err;
    }

    scheduleAppUpdateCleanup(ctx, bucket, [
        { version: current, legacySlot: 'current' },
        { version: previous, legacySlot: 'previous' }
    ]);

    return json({
        ok: true,
        alreadyUpToDate: false,
        done: true,
        latest,
        fileCount: files.length,
        totalBytes,
        fileListSource: upstreamFileResult.source
    });
}

async function handleAppUpdateVersions(bucket, env, body = {}) {
    const result = await getConfiguredReleaseVersions(bucket, env, { force: Boolean(body.force) });
    return json({ ok: true, versions: result.versions, cache: result.cache });
}

function appRollbackResult(version) {
    const ref = getStoredVersionRef(version);
    return json({ ok: true, rolledBackTo: { tag: ref, sha: ref, shortSha: ref.slice(0, 16) } });
}

async function handleAppUpdateRollback(bucket, body = {}) {
    const manifestState = await getAppliedAppUpdateManifestState(bucket);
    const applied = manifestState.manifest;
    const current = getManifestCurrent(applied);
    const previous = getManifestPrevious(applied);
    const currentSlot = current ? getStoredAppUpdateSlot(current, 'current') : '';
    const previousSlot = previous ? getStoredAppUpdateSlot(previous, 'previous') : '';
    const conflict = () => error('程序版本已在其他页面切换，请重新检查更新。', 409, {
        code: 'RP_HUB_APP_UPDATE_CONFLICT'
    });
    // 已打开的旧页面不发槽号。首次照常回退，重复请求只读结果，刷新后的页面可指定反向回退。
    const legacy = !Object.hasOwn(body, 'expectedSlot') && !Object.hasOwn(body, 'targetSlot') && !Object.hasOwn(body, 'expectedEtag');
    if (hasCurrentAppPatchRevision(current) && (legacy ? applied.legacyRollback : body.targetSlot === currentSlot)) {
        return appRollbackResult(current);
    }
    if (!legacy && (body.expectedSlot !== currentSlot || !previousSlot || body.targetSlot !== previousSlot
        || (body.expectedEtag !== undefined && body.expectedEtag !== manifestState.object?.etag))) {
        return conflict();
    }
    if (!previous) return error('没有可回退的上一版。', 409);
    if (!hasCurrentAppPatchRevision(previous)) {
        return error('上一版与当前程序不兼容，无法回退。', 409, {
            code: 'RP_HUB_APP_ROLLBACK_PATCH_MISMATCH'
        });
    }
    const downgrade = blockAppDowngrade(current?.upstreamTag, previous.upstreamTag);
    if (downgrade) return downgrade;

    const manifest = {
        upstreamRepo: UPSTREAM_REPO,
        upstreamBranch: UPSTREAM_BRANCH,
        updatedAt: Date.now(),
        ...(legacy ? { legacyRollback: true } : {}),
        current: withStoredAppUpdateSlot(previous, 'previous'),
        previous: withStoredAppUpdateSlot(current, 'current')
    };
    let committedObject;
    try {
        committedObject = await bucket.put(
            APP_UPDATE_MANIFEST_KEY,
            JSON.stringify(manifest, null, 2),
            getAppUpdateManifestPutOptions(manifestState.object)
        );
    } catch (err) {
        const observed = getActiveManifestCurrent(await getAppliedAppUpdateManifest(bucket).catch(() => null));
        if (observed && getStoredAppUpdateSlot(observed, 'current') === previousSlot) return appRollbackResult(observed);
        throw err;
    }
    if (committedObject) return appRollbackResult(previous);
    // 两个相同请求同时读到旧清单，后提交的 CAS 失败时检查目标是否已生效。
    const observed = getActiveManifestCurrent(await getAppliedAppUpdateManifest(bucket));
    return observed && getStoredAppUpdateSlot(observed, 'current') === previousSlot ? appRollbackResult(observed) : conflict();
}

async function handleJsonApi(request, env, ctx) {
    if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { allow: 'POST, OPTIONS' } });
    }
    if (request.method !== 'POST') return error('Method not allowed.', 405);

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return error('Invalid JSON body.');
    if (body.action === 'auth-status') return handleAuthStatus(request, env);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401, { authRequired: true });

    const bucket = getBucket(env);
    const actions = {
        'pull-manifest': () => handleStatus(bucket, true, body),
        status: () => handleStatus(bucket, false, body),
        'pull-json-part': () => handlePullJsonPart(bucket, body),
        'fork-page': () => handleForkPage(bucket, body),
        'fork-packs': () => handleForkPacks(bucket, body),
        'fork-export-commit': () => handleForkExportCommit(bucket, body),
        'upload-create': () => handleUploadCreate(bucket, body),
        'upload-complete': () => handleUploadComplete(bucket, body, ctx),
        'app-update-versions': () => handleAppUpdateVersions(bucket, env, body),
        'app-update-check': () => handleAppUpdateCheck(bucket, env, body),
        'app-update-apply': () => handleAppUpdateApply(bucket, body, env, ctx),
        'app-update-rollback': () => handleAppUpdateRollback(bucket, body),
        'self-update-status': () => handleSelfUpdateStatus(env),
        'self-update-apply': () => handleSelfUpdateApply(request, env, body),
        'self-update-rollback': () => handleSelfUpdateRollback(request, env),
        'forum-cards': () => handleForumCards(body)
    };
    if (!Object.hasOwn(actions, body.action)) return error('Unsupported action.', 404);
    return actions[body.action]();
}

// ---- 测试版自更新：从分发端取发布包，用 CF_API_TOKEN 部署到本站所在的 Pages 项目 ----
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const TEST_RELEASE_MANIFEST_PATH = '/test-releases/manifest.json';
const TEST_RELEASE_TAG_PATTERN = /^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/;
const MAX_PAGES_PROJECT_LIST_PAGES = 10;

function compareReleaseVersions(left, right) {
    const a = String(left).split('.').map(Number);
    const b = String(right).split('.').map(Number);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
        const diff = (a[index] || 0) - (b[index] || 0);
        if (diff) return diff;
    }
    return 0;
}

async function cfApi(path, token, init = {}) {
    const response = await fetch(CF_API_BASE + path, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
    const data = await response.json().catch(() => null);
    if (!data?.success) {
        const detail = (data?.errors || []).map((item) => item?.message).filter(Boolean).join('；') || `HTTP ${response.status}`;
        throw Object.assign(createHttpError(`Cloudflare 接口调用失败（${path.split('?')[0]}）：${detail}`, 502), { cfStatus: response.status });
    }
    return data.result;
}

async function fetchTestReleaseManifest(env) {
    const base = getAppUpdateMirrorBase(env);
    if (!base) throw createHttpError('分发站已关闭（APP_UPDATE_MIRROR_BASE=off）。', 409);
    const response = await fetchWithTimeout(base + TEST_RELEASE_MANIFEST_PATH, { headers: { accept: 'application/json' } });
    if (!response.ok) throw createHttpError(`获取测试版列表失败：HTTP ${response.status}`, 502);
    const manifest = await response.json().catch(() => null);
    if (!Array.isArray(manifest?.versions)) throw createHttpError('分发站测试版列表格式不正确。', 502);
    const versions = manifest.versions.filter((version) => TEST_RELEASE_TAG_PATTERN.test(version?.tag)
        && /^\/test-releases\//.test(version.bundle?.path) && /^[a-f0-9]{64}$/.test(version.bundle?.sha256));
    return { base, versions };
}

// 用令牌找出本站所在的账户和 Pages 项目；只有 Pages 编辑权限的令牌列不出账户，此时要求设置 CF_ACCOUNT_ID。
async function resolvePagesTarget(env, host) {
    // 没有同步密码时接口对所有人开放，不能让任何人都能给站点部署或回退。
    if (!getSyncPassword(env)) throw createHttpError('请先设置同步密码 RP_SYNC_PASSWORD，再更新或回退。', 409);
    const token = String(env.CF_API_TOKEN || '').trim();
    if (!token) throw createHttpError('未设置 CF_API_TOKEN，无法在站内更新，请下载部署包手动上传。', 409);
    const configuredAccount = String(env.CF_ACCOUNT_ID || '').trim();
    const accounts = configuredAccount ? [configuredAccount] : (await cfApi('/accounts', token)).map((account) => account.id);
    if (!accounts.length) throw createHttpError('无法获取 Cloudflare 帐户：请给令牌添加“帐户设置：读取”权限，或在项目变量中设置 CF_ACCOUNT_ID。', 409);
    for (const account of accounts) {
        for (let page = 1; page <= MAX_PAGES_PROJECT_LIST_PAGES; page += 1) {
            const projects = await cfApi(`/accounts/${account}/pages/projects?page=${page}`, token);
            const project = projects.find((item) => host === item.subdomain || host.endsWith(`.${item.subdomain}`)
                || (item.domains || []).includes(host));
            if (project) {
                return { token, account, project: project.name, branch: project.production_branch,
                    currentDeployment: project.canonical_deployment?.id || '' };
            }
            if (!projects.length) break;
        }
    }
    throw createHttpError(`找不到 ${host} 对应的 Pages 项目，请确认令牌有该帐户的 Pages 编辑权限。`, 409);
}

function validateReleaseBundle(bundle, tag) {
    const validPath = (path) => typeof path === 'string' && path && !path.startsWith('/') && !path.includes('..') && path !== '_worker.js';
    if (bundle?.format !== 'rph-release-bundle-v1' || bundle.version !== tag || typeof bundle.worker !== 'string' || !bundle.worker
        || !Array.isArray(bundle.assets) || !bundle.assets.length
        || !bundle.assets.every((asset) => validPath(asset?.path) && typeof asset.base64 === 'string')) {
        throw createHttpError('更新包格式不正确，已取消更新。', 502);
    }
    return bundle;
}

function assetExtension(path) {
    const name = path.split('/').pop();
    return name.includes('.') ? name.split('.').pop() : '';
}

// 按 Cloudflare Pages 直传流程部署：取上传凭证 → 上传缺失文件 → 登记 → 带外壳代码创建生产部署。
// 资产键用 SHA-256(base64 + 扩展名) 前 32 位，已实测被 Cloudflare 接受。
async function deployReleaseBundle(target, bundle) {
    const projectPath = `/accounts/${target.account}/pages/projects/${target.project}`;
    const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const { jwt } = await cfApi(`${projectPath}/upload-token`, target.token);
    const assets = await Promise.all(bundle.assets.map(async (asset) => ({
        ...asset,
        hash: (await sha256Text(asset.base64 + assetExtension(asset.path))).slice(0, 32)
    })));
    const hashes = assets.map((asset) => asset.hash);
    const missing = await cfApi('/pages/assets/check-missing', jwt, post({ hashes }));
    const uploads = assets.filter((asset) => missing.includes(asset.hash)).map((asset) => ({
        key: asset.hash, value: asset.base64, metadata: { contentType: getContentType(asset.path) }, base64: true
    }));
    if (uploads.length) await cfApi('/pages/assets/upload', jwt, post(uploads));
    await cfApi('/pages/assets/upsert-hashes', jwt, post({ hashes }));

    const workerBundle = new FormData();
    workerBundle.set('metadata', JSON.stringify({ main_module: '_worker.js' }));
    workerBundle.set('_worker.js', new File([bundle.worker], '_worker.js', { type: 'application/javascript+module' }));
    const form = new FormData();
    form.set('manifest', JSON.stringify(Object.fromEntries(assets.map((asset) => [`/${asset.path}`, asset.hash]))));
    form.set('branch', target.branch || 'main');
    form.set('commit_message', `RP-Hub 测试版 ${bundle.version}（站内更新）`);
    form.set('_worker.bundle', new File([await new Response(workerBundle).blob()], '_worker.bundle'));
    const deployment = await cfApi(`${projectPath}/deployments`, target.token, { method: 'POST', body: form });
    return { id: deployment.id, url: deployment.url, uploaded: uploads.length };
}

// 后台生成服务：令牌带「Workers 脚本：编辑」权限时，建好（或更新）独立 Worker 并绑到本站；要在创建部署之前做，绑定才会生效。
async function ensureChatJobs(target, spec) {
    const findNamespace = async () => (await cfApi(`/accounts/${target.account}/workers/durable_objects/namespaces?per_page=1000`, target.token))
        .find((item) => item.script === spec.name && item.class === spec.className);
    const existing = await findNamespace();
    const form = new FormData();
    form.set('metadata', JSON.stringify({
        main_module: 'worker.js',
        compatibility_date: spec.compatibilityDate,
        compatibility_flags: spec.compatibilityFlags,
        bindings: [{ type: 'durable_object_namespace', name: spec.binding, class_name: spec.className }],
        // 类只能登记一次：已经有了就不再带迁移。
        ...(existing ? {} : { migrations: { new_tag: spec.tag, steps: [{ new_sqlite_classes: [spec.className] }] } })
    }));
    form.set('worker.js', new File([spec.script], 'worker.js', { type: 'application/javascript+module' }));
    await cfApi(`/accounts/${target.account}/workers/scripts/${spec.name}`, target.token, { method: 'PUT', body: form });
    const namespace = existing || await findNamespace();
    await cfApi(`/accounts/${target.account}/pages/projects/${target.project}`, target.token, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deployment_configs: { production: { durable_object_namespaces: { [spec.binding]: { namespace_id: namespace.id } } } } })
    });
}

async function handleSelfUpdateStatus(env) {
    const { base, versions } = await fetchTestReleaseManifest(env);
    const latest = versions[0]?.tag || '';
    return json({
        ok: true,
        current: RPH_RELEASE_VERSION,
        latest,
        updateAvailable: Boolean(latest) && (!TEST_RELEASE_TAG_PATTERN.test(RPH_RELEASE_VERSION) || compareReleaseVersions(latest, RPH_RELEASE_VERSION) > 0),
        selfDeploy: Boolean(String(env.CF_API_TOKEN || '').trim()),
        versions: versions.slice(0, 10).map((version) => ({
            tag: version.tag,
            name: String(version.name || version.tag),
            notes: String(version.notes || ''),
            publishedAt: Number(version.publishedAt || 0),
            zipUrl: /^\/test-releases\//.test(version.zip?.path) ? base + version.zip.path : ''
        }))
    });
}

// 2026.12.13 及更早的测试版读不全官方 2.0.7 的聊天和角色卡，站点用上 2.0.7 以后不能换回去；认不出是哪一版的部署也按旧的算。
async function blockReleaseBeforePagedChats(env, tag) {
    if (tag && compareReleaseVersions(tag, '2026.12.13') > 0) return null;
    const { manifest } = await getAppliedAppUpdateManifestState(getBucket(env));
    return usesPagedChats(await getActiveAppTag(getManifestCurrent(manifest), env))
        ? error('站点已经在用官方 2.0.7，2026.12.13 及更早的测试版读不全它存的聊天和角色卡，不能换回去。', 409, { code: 'RP_HUB_RELEASE_DOWNGRADE_BLOCKED' })
        : null;
}

async function handleSelfUpdateApply(request, env, body) {
    const target = await resolvePagesTarget(env, new URL(request.url).hostname);
    const { base, versions } = await fetchTestReleaseManifest(env);
    const tag = String(body.target || versions[0]?.tag || '');
    const version = versions.find((item) => item.tag === tag);
    if (!version) return error(`分发站没有测试版 ${tag || '（未指定）'}。`, 404);
    const blocked = await blockReleaseBeforePagedChats(env, version.tag);
    if (blocked) return blocked;
    const response = await fetchWithTimeout(base + version.bundle.path);
    if (!response.ok) return error(`下载更新包失败：HTTP ${response.status}`, 502);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (await sha256Bytes(bytes) !== version.bundle.sha256) return error('更新包校验失败，已取消更新。', 502);
    const bundle = validateReleaseBundle(JSON.parse(new TextDecoder().decode(bytes)), version.tag);
    // 后台生成服务安装失败（多半是旧令牌没有权限）只带回原因，不挡站点更新；完整报错记在日志里。
    const chatJobs = !bundle.chatJobs ? undefined : await ensureChatJobs(target, bundle.chatJobs).then(() => ({ ready: true }),
        (error) => (console.warn(error.message), { ready: false, error: [401, 403].includes(error.cfStatus) ? '令牌缺少权限，请新建令牌后到分发站「一键部署」重新部署' : error.message.replace(/（\/[^）]*）/, '').replace(/\.$/, '') }));
    const deployment = await deployReleaseBundle(target, bundle);
    return json({ ok: true, version: version.tag, deployment, chatJobs });
}

// 回退到当前生产部署之前的那一次部署。
async function handleSelfUpdateRollback(request, env) {
    const target = await resolvePagesTarget(env, new URL(request.url).hostname);
    const projectPath = `/accounts/${target.account}/pages/projects/${target.project}`;
    const deployments = await cfApi(`${projectPath}/deployments?env=production`, target.token);
    const currentIndex = deployments.findIndex((item) => item.id === target.currentDeployment);
    const previous = deployments[currentIndex + 1];
    if (currentIndex < 0 || !previous) return error('没有可回退的上一版。', 409);
    // 分发站部署和站内更新都把版本号写在部署说明里。
    const blocked = await blockReleaseBeforePagedChats(env, previous.deployment_trigger?.metadata?.commit_message?.match(/RP-Hub 测试版 ([\d.]+)/)?.[1]);
    if (blocked) return blocked;
    const result = await cfApi(`${projectPath}/deployments/${previous.id}/rollback`, target.token, { method: 'POST' });
    return json({ ok: true, deployment: { id: result.id, url: result.url } });
}

const FEEDBACK_PATH = '/api/rp-feedback';
const USAGE_STATE_KEY = '_feedback/usage.json';

async function forwardFeedback(env, path, payload) {
    const base = getAppUpdateMirrorBase(env);
    if (!base) throw createHttpError('分发站已关闭，请下载报告', 409);
    const response = await fetch(base + '/api/feedback/' + path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(8000), redirect: 'manual'
    });
    if (!response.ok) throw createHttpError('分发站暂时不可用，请稍后重试', 502);
    return response.json();
}

async function handleFeedback(request, env) {
    if (request.method !== 'POST') return error('Method not allowed.', 405);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401);
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > 128 * 1024) return error('报告过大', 413);
    let body;
    try { body = JSON.parse(text); } catch { return error('Invalid JSON body.'); }
    if (body?.action === 'report') {
        if (body.report?.schema !== 1) return error('报告格式无效');
        return json(await forwardFeedback(env, 'reports', body.report));
    }
    if (body?.action !== 'usage') return error('Unsupported action.', 404);
    if (!getAppUpdateMirrorBase(env)) return json({ ok: true, counted: false });
    const configuredAccount = String(env.CF_ACCOUNT_ID || '').trim();
    if (!configuredAccount && !String(env.CF_API_TOKEN || '').trim()) return json({ ok: true, counted: false });
    const bucket = getBucket(env), day = new Date().toISOString().slice(0, 10);
    const previous = await bucket.get(USAGE_STATE_KEY);
    if (previous && JSON.parse(await previous.text()).day === day) return json({ ok: true, counted: true });
    const account = configuredAccount || (await resolvePagesTarget(env, new URL(request.url).hostname)).account;
    const manifest = await getAppliedAppUpdateManifest(bucket);
    const current = getActiveManifestCurrent(manifest);
    await forwardFeedback(env, 'usage', { account: await sha256Text('rph-usage-v1:' + account),
        release: RPH_RELEASE_VERSION, upstream: current?.upstreamTag || CURRENT_UPSTREAM_VERSION });
    await bucket.put(USAGE_STATE_KEY, JSON.stringify({ day }));
    return json({ ok: true, counted: true });
}
// ---- 万相广场（官方卡片站）没开跨域，页面查不到它的卡片，由本站代查：按卡名搜公开的卡，只回同名卡的编号和时间 ----
// 官方 2.0.7 起广场换到新域名，2.0.6 还在旧域名：页面带上它用的那个，不在这里的一律查新域名。
const FORUM_ORIGINS = ['https://rphforum.sta1n.cn', 'https://rphforum.zeabur.app'];
const FORUM_ZONES = ['reviewed', 'unreviewed'];
const FORUM_MAX_CARDS = 5;

// 广场的时间有两种写法：ISO（带 Z）和 SQLite 默认的「2026-11-20 08:00:00」（UTC，不带时区）。
function parseForumTime(value) {
    const text = String(value || '');
    return Date.parse(/z$|[+-]\d\d:?\d\d$/i.test(text) ? text : text.replace(' ', 'T') + 'Z') || 0;
}

async function searchForumCards(forum, name, zone) {
    const params = new URLSearchParams({ q: name, zone, limit: '10' });
    const response = await fetch(`${forum}/api/cards?${params}`, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
    if (!response.ok) throw new Error('万相广场暂时不可用');
    const cards = await response.json();
    return Array.isArray(cards) ? cards.filter((card) => String(card?.name || '').trim() === name) : [];
}

// same：广场上这张卡的简介和作者备注和本机的一样，同名卡不止一张时靠它认出是哪张。
async function handleForumCards(body) {
    const cards = Array.isArray(body.cards) ? body.cards.slice(0, FORUM_MAX_CARDS) : [];
    const forum = FORUM_ORIGINS.includes(body.forum) ? body.forum : FORUM_ORIGINS[0];
    const results = await Promise.all(cards.map(async (card) => {
        const name = String(card?.name || '').trim();
        if (!name) return [];
        try {
            const found = (await Promise.all(FORUM_ZONES.map((zone) => searchForumCards(forum, name, zone)))).flat();
            return found.map((item) => ({
                id: String(item.id), createdAt: parseForumTime(item.created_at), updatedAt: parseForumTime(item.updated_at),
                same: item.description === card.description && item.creator_notes === card.creatorNotes
            }));
        } catch (_) {
            return null;
        }
    }));
    return json({ ok: true, results });
}
// ---- H3 视频：替页面去调视频服务（它不让网页直接调用），成片存进站点的 R2（rp-h3/jobs/<任务号>/）。页面那一半是工坊插件「H3 视频」。 ----
// 改编自 houssetkrier-collab/rp（CC BY-NC 4.0）page/_worker.js 里的 H3 一段，上游提交 8969028e。
// 这个目录里 head.js、tail.js 是我们写的；upstream.js 由 scripts/h3-video/port.mjs 从上游取出并打补丁（补丁在 patches.mjs 的 serverPatches），不要直接改。
const handleH3 = (() => {
    // 视频服务的任务号现在是一串字母数字（早先是整数），一律当字符串；它会拼进请求地址和 R2 的键，只认这些字符。
    const h3JobId = (value) => (Number.isSafeInteger(value) && value > 0 ? String(value)
        : typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : '');

    // 上游这段用到、定义在它别处的几个小工具。
    const encoder = new TextEncoder();
    const failure = (message, status = 400) => createHttpError(message, status);
    const hash = sha256Text;
    const background = (ctx, promise) => ctx.waitUntil(Promise.resolve(promise).catch(() => {}));
    const stateByEnv = new WeakMap();
    function state(env) {
        if (!stateByEnv.has(env)) stateByEnv.set(env, { h3Presets: new Map(), storage: null });
        return stateByEnv.get(env);
    }
    // 上游从 config.json 读默认接口地址，我们没有这个文件：默认地址只认环境变量 H3_BASE_URL，其余由用户在插件里自己填。
    const config = async () => null;
    async function read(message, limit, text = false) {
        const reader = message.body?.getReader();
        if (!reader) return text ? '' : new Uint8Array();
        const chunks = [];
        let size = 0;
        try {
            if (Number(message.headers?.get('content-length') ?? message.size) > limit) throw failure('正文超过大小上限。', 413);
            for (;;) {
                const item = await reader.read();
                if (item.done) break;
                size += item.value.byteLength;
                if (size > limit) throw failure('正文超过大小上限。', 413);
                chunks.push(item.value);
            }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const part of chunks) { bytes.set(part, offset); offset += part.byteLength; }
            return text ? new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '') : bytes;
        } catch (e) { void reader.cancel().catch(() => {}); throw e; }
        finally { reader.releaseLock(); }
    }
    async function readJson(message, limit = 1024 ** 2) {
        const text = await read(message, limit, true);
        try { return JSON.parse(text); } catch { throw failure('JSON 正文无效。'); }
    }
    async function pool(items, limit, fn) {
        let next = 0, error;
        const results = [];
        await Promise.all(Array.from({ length: Math.min(items.length, limit) }, async () => {
            while (next < items.length && !error) {
                const i = next++;
                try { results[i] = await fn(items[i]); } catch (e) { error ||= e; }
            }
        }));
        if (error) throw error;
        return results;
    }
    async function list(bucket, prefix, cursor, limit = 1000) {
        const page = await bucket.list({ prefix, cursor: cursor || undefined, limit, include: ['customMetadata'] });
        if (page.truncated && (!page.cursor || page.cursor === cursor)) throw failure('存储列表无法继续，请重试。', 503);
        return page;
    }
// H3 视频认证。媒体标签和下载链接依靠同源 HttpOnly Cookie。
const H3_ADDON_VERSION = '2.0.0';
const H3_AUTH_COOKIE = '__h3_auth';
const H3_COOKIE_AGE = 30 * 24 * 60 * 60;
const H3_PRESET_CACHE_MS = 60_000;
async function constantTimeEqual(a, b) {
    const [hashA, hashB] = await Promise.all([a, b].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
    return crypto.subtle.timingSafeEqual(hashA, hashB);
}
function toBase64Url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function importHmacKey(secret, usage) {
    return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}
async function signAuthSessionToken(secret, origin) {
    const payload = 'v1.' + (Math.floor(Date.now() / 1000) + H3_COOKIE_AGE);
    const key = await importHmacKey(secret, 'sign');
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(origin + '\n' + payload)));
    return payload + '.' + toBase64Url(sig);
}
async function verifyAuthSessionToken(token, secret, origin) {
    const match = /^(v1\.(\d{1,12}))\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!match) return false;
    const [, payload, expiration, encoded] = match;
    const now = Math.floor(Date.now() / 1000);
    if (Number(expiration) <= now || Number(expiration) > now + H3_COOKIE_AGE) return false;
    const signature = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
    if (toBase64Url(signature) !== encoded) return false;
    const key = await importHmacKey(secret, 'verify');
    return crypto.subtle.verify('HMAC', key, signature, encoder.encode(origin + '\n' + payload));
}
const H3_CARD_COOKIE = '__h3_card';
const H3_BASE_COOKIE = '__h3_base';
function h3Cookie(name, value, secure) {
    return name + '=' + value + '; Path=/__h3; HttpOnly; SameSite=Lax; Max-Age=' +
        (value ? H3_COOKIE_AGE : 0) + (secure ? '; Secure' : '');
}
function h3AuthCookie(token, secure) {
    return h3Cookie(H3_AUTH_COOKIE, token || '', secure);
}
function h3CardCookie(card, secure) {
    return h3Cookie(H3_CARD_COOKIE, card ? encodeURIComponent(card) : '', secure);
}
function h3BaseCookie(base, secure) {
    return h3Cookie(H3_BASE_COOKIE, base ? encodeURIComponent(base) : '', secure);
}
function readH3Cookie(request, name) {
    const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='));
    if (!cookie) return '';
    try { return decodeURIComponent(cookie.slice(name.length + 1)).trim(); } catch { return ''; }
}
async function h3Authorized(request, accessToken, origin) {
    if (!accessToken) return true;
    const header = request.headers.get('x-rp-sync-password');
    if (header && await constantTimeEqual(header, accessToken)) return true;
    const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(H3_AUTH_COOKIE + '='));
    return cookie ? verifyAuthSessionToken(cookie.slice(H3_AUTH_COOKIE.length + 1), accessToken, origin) : false;
}

async function* readChunks(stream) {
    const reader = stream.getReader();
    try {
        while(true){
            const result = await reader.read();
            if (result.done) return;
            yield result.value;
        }
    } finally{
        await reader.cancel().catch(()=>undefined);
        reader.releaseLock();
    }
}
async function collectBlob(chunks, limit, tooLarge, type) {
    const parts = [];
    let length = 0;
    for await (const chunk of chunks){
        length += chunk.byteLength;
        if (length > limit) throw tooLarge();
        parts.push(chunk);
    }
    return new Blob(parts, {
        type
    });
}

// H3 上游协议与素材上传（不内置第三方默认地址，由用户自填或环境变量配置）。
function isMediaType(kind, raw) {
    const type = raw?.split(";")[0].trim().toLowerCase() ?? "";
    return !type || type === "application/octet-stream" || (kind === "poster" ? /^image\/(?:avif|gif|jpeg|png|webp)$/.test(type) : /^video\/(?:mp4|webm|quicktime|ogg)$/.test(type));
}
function mediaContentType(kind, raw) {
    const type = raw?.split(";")[0].trim().toLowerCase() ?? "";
    if (kind === "poster") return /^image\/(?:avif|gif|jpeg|png|webp)$/.test(type) ? type : "image/webp";
    return /^video\/(?:mp4|webm|quicktime|ogg)$/.test(type) ? type : "video/mp4";
}
const H3_UPLOAD_MAX_BYTES = {
    image: 20 * 1024 * 1024,
    video: 64 * 1024 * 1024,
    audio: 40 * 1024 * 1024
};
const H3_DEFAULT_PRESETS = [
    {
        name: "standard_portrait",
        label: "15 秒竖屏（768×1344）",
        family: "recipe",
        inputKind: "text",
        maxImages: 7,
        maxRefVideos: 3,
        maxRefAudios: 3,
        defaultSeconds: 15,
        durations: [
            15
        ],
        width: 768,
        height: 1344,
        available: true,
        description: "768P 竖屏 15 秒，适合手机全屏观看，支持最多 7 张参考图。"
    },
    {
        name: "standard",
        label: "15 秒横屏（1344×768）",
        family: "recipe",
        inputKind: "text",
        maxImages: 7,
        maxRefVideos: 3,
        maxRefAudios: 3,
        defaultSeconds: 15,
        durations: [
            15
        ],
        width: 1344,
        height: 768,
        available: true,
        description: "768P 横屏 15 秒电影感画幅，支持最多 7 张参考图。"
    },
    {
        name: "plus_30_portrait",
        label: "30 秒竖屏（672×1184）",
        family: "recipe",
        inputKind: "text",
        maxImages: 9,
        maxRefVideos: 3,
        maxRefAudios: 3,
        defaultSeconds: 30,
        durations: [
            30
        ],
        width: 672,
        height: 1184,
        available: true,
        description: "30 秒竖屏多镜头完整短片，支持最多 9 张参考图。"
    },
    {
        name: "plus_30",
        label: "30 秒横屏（1184×672）",
        family: "recipe",
        inputKind: "text",
        maxImages: 9,
        maxRefVideos: 3,
        maxRefAudios: 3,
        defaultSeconds: 30,
        durations: [
            30
        ],
        width: 1184,
        height: 672,
        available: true,
        description: "30 秒横屏多镜头完整短片，支持最多 9 张参考图。"
    }
];
const PREFERRED_PRESET_META = {
    standard_portrait: {
        order: 0,
        label: "15 秒竖屏（768×1344）",
        description: "768P 竖屏 15 秒，适合手机全屏观看。"
    },
    easy_15_portrait: {
        order: 0,
        label: "15 秒竖屏（768×1344）",
        description: "768P 竖屏 15 秒，适合手机全屏观看。"
    },
    standard: {
        order: 1,
        label: "15 秒横屏（1344×768）",
        description: "768P 横屏 15 秒电影画幅。"
    },
    easy_15: {
        order: 1,
        label: "15 秒横屏（1344×768）",
        description: "768P 横屏 15 秒电影画幅。"
    },
    plus_30_portrait: {
        order: 2,
        label: "30 秒竖屏（672×1184）",
        description: "30 秒竖屏多镜头短片。"
    },
    dmad_30_portrait: {
        order: 2,
        label: "30 秒竖屏（672×1184）",
        description: "30 秒竖屏多镜头短片。"
    },
    plus_30: {
        order: 3,
        label: "30 秒横屏（1184×672）",
        description: "30 秒横屏多镜头短片。"
    },
    dmad_30: {
        order: 3,
        label: "30 秒横屏（1184×672）",
        description: "30 秒横屏多镜头短片。"
    }
};
class H3ApiError extends Error {
    status;
    code;
    constructor(status, code, message){
        super(message);
        this.name = "H3ApiError";
        this.status = status;
        this.code = code;
    }
}
function normalizeH3BaseUrl(raw) {
    const text = raw?.trim() || "";
    if (!text) throw new H3ApiError(503, "invalid_h3_config", "请先配置 H3 接口地址");
    let url;
    try {
        url = new URL(text);
    } catch {
        throw new H3ApiError(503, "invalid_h3_config", "H3 服务地址配置无效");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
        throw new H3ApiError(503, "invalid_h3_config", "H3 服务地址配置无效");
    }
    return url.origin + url.pathname.replace(/\/+$/, "").replace(/\/(?:api\/v1|v1)$/i, "");
}
function apiUrl(baseUrl, path) {
    return `${normalizeH3BaseUrl(baseUrl)}/api/v1${path.startsWith("/") ? path : `/${path}`}`;
}
function authHeaders(cardCode, extra) {
    return {
        Authorization: `Bearer ${cardCode}`,
        ...extra
    };
}
async function upstreamError(response) {
    await response.body?.cancel().catch(()=>undefined);
    if (response.status === 401 || response.status === 403) {
        return new H3ApiError(502, "h3_auth_failed", "H3 服务鉴权失败，请联系管理员");
    }
    const status = response.status >= 400 ? response.status : 502;
    return new H3ApiError(status, "h3_upstream_error", "H3 接口请求失败（HTTP " + response.status + "）");
}
async function readJsonOrThrow(response) {
    if (!response.ok) throw await upstreamError(response);
    if (!response.body) throw new H3ApiError(502, "h3_invalid_response", "H3 返回了空响应");
    const data = await collectBlob(readChunks(response.body), 1024 * 1024, ()=>new H3ApiError(502, "h3_invalid_response", "H3 响应超出大小限制"));
    return JSON.parse(await data.text());
}
function normalizeFamily(value) {
    if (value === "direct" || value === "recipe" || value === "upscale" || value === "motion" || value === "template") {
        return value;
    }
    return null;
}
function normalizeH3Presets(rawList) {
    const items = [];
    for (const raw of rawList){
        if (!raw || typeof raw !== "object") continue;
        const name = typeof raw.name === "string" ? raw.name.trim() : "";
        const family = normalizeFamily(raw.family);
        if (!name || !family) continue;
        const preferred = Object.hasOwn(PREFERRED_PRESET_META, name) ? PREFERRED_PRESET_META[name] : undefined;
        const fallback = H3_DEFAULT_PRESETS.find((item)=>item.name === name);
        const durations = Array.isArray(raw.durations) ? raw.durations.filter((d)=>typeof d === "number" && Number.isFinite(d)) : fallback?.durations ?? [];
        items.push({
            name,
            label: preferred?.label || (typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : name),
            family,
            inputKind: raw.input_kind === "video" || family === "upscale" ? "video" : "text",
            maxImages: typeof raw.max_images === "number" ? raw.max_images : fallback?.maxImages ?? 0,
            maxRefVideos: typeof raw.max_ref_videos === "number" ? raw.max_ref_videos : fallback?.maxRefVideos ?? 0,
            maxRefAudios: typeof raw.max_ref_audios === "number" ? raw.max_ref_audios : fallback?.maxRefAudios ?? 0,
            defaultSeconds: typeof raw.default_seconds === "number" ? raw.default_seconds : fallback?.defaultSeconds ?? durations[0] ?? 15,
            durations,
            width: typeof raw.width === "number" ? raw.width : typeof raw.canvas_width === "number" ? raw.canvas_width : fallback?.width,
            height: typeof raw.height === "number" ? raw.height : typeof raw.canvas_height === "number" ? raw.canvas_height : fallback?.height,
            available: typeof raw.available === "boolean" ? raw.available : true,
            description: preferred?.description ?? fallback?.description ?? (typeof raw.note === "string" ? raw.note.trim() : "")
        });
    }
    if (items.length === 0) return H3_DEFAULT_PRESETS;
    const seenSlots = new Set();
    const preferredList = [];
    const otherList = [];
    const extraList = [];
    for (const item of items){
        if (item.family === "motion" || item.family === "upscale") {
            if (item.available) extraList.push(item);
            continue;
        }
        const meta = Object.hasOwn(PREFERRED_PRESET_META, item.name) ? PREFERRED_PRESET_META[item.name] : undefined;
        if (meta) {
            const current = preferredList.find((entry)=>entry.order === meta.order);
            if (current && item.available && (!current.item.available || item.name === H3_DEFAULT_PRESETS[meta.order].name)) {
                current.item = item;
            } else if (!seenSlots.has(meta.order)) {
                seenSlots.add(meta.order);
                preferredList.push({
                    order: meta.order,
                    item
                });
            }
        } else if (item.available) {
            otherList.push(item);
        }
    }
    preferredList.sort((a, b)=>a.order - b.order);
    return [
        ...preferredList.map((entry)=>entry.item),
        ...otherList.filter(item => item.inputKind !== "video"),
        ...otherList.filter(item => item.inputKind === "video"),
        ...extraList
    ];
}
async function fetchH3Presets(baseUrl, cardCode, env, bypassCache = false, strict = false) {
    const normalizedBase = normalizeH3BaseUrl(baseUrl);
    const cacheMap = env ? state(env).h3Presets : null;
    const cacheKey = cacheMap ? normalizedBase + ':' + await hash(cardCode) : '';
    if (cacheMap && !bypassCache) {
        const hit = cacheMap.get(cacheKey);
        if (hit && hit.until > Date.now()) return hit.value;
    }
    const response = await fetch(apiUrl(normalizedBase, "/presets"), {
        headers: authHeaders(cardCode),
        redirect: "manual",
        signal: AbortSignal.timeout(20_000)
    });
    const data = await readJsonOrThrow(response);
    if (strict && (!data || typeof data !== "object" || !Array.isArray(data.presets))) {
        throw new H3ApiError(400, "invalid_base_url", "该地址未返回有效的 H3 预设列表，请核对接口地址");
    }
    const rawList = Array.isArray(data.presets) ? data.presets : [];
    const result = rawList.length === 0
        ? { presets: H3_DEFAULT_PRESETS, source: "fallback" }
        : { presets: normalizeH3Presets(rawList), source: "live" };
    if (cacheMap) {
        for (const [k, entry] of cacheMap) if (entry.until <= Date.now()) cacheMap.delete(k);
        if (cacheMap.size >= 8) cacheMap.delete(cacheMap.keys().next().value);
        cacheMap.set(cacheKey, { until: Date.now() + H3_PRESET_CACHE_MS, value: result });
    }
    return result;
}
async function uploadH3Asset(baseUrl, cardCode, input) {
    const maxBytes = H3_UPLOAD_MAX_BYTES[input.kind];
    if (input.file.size === 0) {
        throw new H3ApiError(400, "empty_upload", "上传文件为空");
    }
    if (input.file.size > maxBytes) {
        throw new H3ApiError(413, "file_too_large", `文件体积超出限制（最大 ${Math.round(maxBytes / 1024 / 1024)}MB）`);
    }
    const mime = input.file.type || "application/octet-stream";
    try {
        const presignRes = await fetch(apiUrl(baseUrl, "/uploads/presign"), {
            method: "POST",
            headers: authHeaders(cardCode, {
                "Content-Type": "application/json"
            }),
            redirect: "manual",
            body: JSON.stringify({
                name: input.filename,
                size: input.file.size,
                mime,
                kind: input.kind
            }),
            signal: AbortSignal.timeout(20_000)
        });
        if (presignRes.ok) {
            const presign = await readJsonOrThrow(presignRes);
            const putUrls = (Array.isArray(presign.urls) && presign.urls.length > 0 ? presign.urls : [
                presign.url
            ]).slice(0, 5).filter((u)=>typeof u === "string" && u.length > 0);
            if (presign.key && putUrls.length > 0) {
                let putOk = false;
                const putContentType = presign.contentType || mime;
                for (const targetUrl of putUrls){
                    try {
                        const target = assertSafeExternalImageUrl(targetUrl);
                        const putRes = await fetch(target, {
                            method: "PUT",
                            redirect: "manual",
                            headers: {
                                "Content-Type": putContentType
                            },
                            body: input.file,
                            signal: AbortSignal.timeout(90_000)
                        });
                        await putRes.body?.cancel();
                        if (putRes.ok) {
                            putOk = true;
                            break;
                        }
                    } catch  {}
                }
                if (putOk) {
                    const commitRes = await fetch(apiUrl(baseUrl, "/uploads/commit"), {
                        method: "POST",
                        headers: authHeaders(cardCode, {
                            "Content-Type": "application/json"
                        }),
                        redirect: "manual",
                        body: JSON.stringify({
                            key: presign.key,
                            name: input.filename,
                            kind: input.kind
                        }),
                        signal: AbortSignal.timeout(20_000)
                    });
                    const committed = await readJsonOrThrow(commitRes);
                    return uploadResult(committed.item, input.filename, ()=>input.file.size);
                }
            }
        } else {
            if ([
                400,
                401,
                403,
                413,
                415,
                422,
                429
            ].includes(presignRes.status)) {
                throw await upstreamError(presignRes);
            }
            await presignRes.body?.cancel();
        }
    } catch (error) {
        if (error instanceof H3ApiError && (error.code === "h3_auth_failed" || error.status < 500)) {
            throw error;
        }
    }
    const formData = new FormData();
    const blob = input.file;
    if (input.kind === "image") {
        formData.append("files", blob, input.filename);
    } else {
        formData.append("file", blob, input.filename);
    }
    return uploadH3Multipart(baseUrl, cardCode, input.kind, input.filename, ()=>blob.size, formData);
}
async function uploadH3Multipart(baseUrl, cardCode, kind, filename, size, body, boundary) {
    const endpointPath = kind === "image" ? "/uploads" : "/uploads/" + kind;
    const response = await fetch(apiUrl(baseUrl, endpointPath), {
        method: "POST",
        headers: authHeaders(cardCode, boundary ? {
            "Content-Type": "multipart/form-data; boundary=" + boundary
        } : undefined),
        redirect: "manual",
        body,
        ...(boundary ? { duplex: "half" } : {}),
        signal: AbortSignal.timeout(90_000)
    });
    const data = await readJsonOrThrow(response);
    return uploadResult(kind === "image" ? data.items?.[0] : data.item, filename, size);
}
function uploadResult(item, filename, size) {
    if (typeof item?.ref !== "string" || !item.ref) {
        throw new H3ApiError(502, "upload_invalid", "上传成功但未返回素材 ref");
    }
    return {
        ref: item.ref,
        name: typeof item.name === "string" && item.name ? item.name : filename,
        size: typeof item.size === "number" && item.size >= 0 ? item.size : size(),
        seconds: typeof item.seconds === "number" && item.seconds >= 0 ? item.seconds : null
    };
}
function assertSafeExternalImageUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch  {
        throw new H3ApiError(400, "invalid_url", "图片链接格式无效");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
        throw new H3ApiError(400, "unsafe_url", "仅支持抓取 HTTPS 图片链接");
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    // Pages uses the public fetch binding. Validate the destination again after each redirect.
    const local = /\.(?:localhost|local|internal|lan|home\.arpa|onion)$/i.test(host);
    const hostname = host.includes(".") && host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
    if (!hostname || local || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        throw new H3ApiError(400, "unsafe_host", "不允许抓取本地或 IP 直连地址");
    }
    return parsed;
}
async function createH3Job(baseUrl, cardCode, payload, idempotencyKey) {
    const response = await fetch(apiUrl(baseUrl, "/jobs"), {
        method: "POST",
        headers: authHeaders(cardCode, {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey
        }),
        redirect: "manual",
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000)
    });
    const data = await readJsonOrThrow(response);
    return {
        job: normalizeJob(data.job),
        replayed: data.replayed === true
    };
}
function normalizeJob(job, expectedId) {
    const id = h3JobId(job?.id);
    if (!id || expectedId !== undefined && id !== h3JobId(expectedId) || ![
        "pending",
        "running",
        "done",
        "failed",
        "cancelled"
    ].includes(job.status)) {
        throw new H3ApiError(502, "h3_invalid_job", "H3 返回的任务数据无效");
    }
    const string = (value)=>typeof value === "string" ? value : "";
    const number = (value)=>typeof value === "number" && Number.isFinite(value) ? value : null;
    return {
        id,
        status: job.status,
        preset: string(job.preset),
        workflow_id: string(job.workflow_id),
        prompt: string(job.prompt),
        width: number(job.width),
        height: number(job.height),
        seconds: number(job.seconds),
        sampler_steps: number(job.sampler_steps),
        interpolate: typeof job.interpolate === "boolean" ? job.interpolate : null,
        progress: string(job.progress),
        error: string(job.error),
        has_video: job.has_video === true,
        has_poster: job.has_poster === true,
        created_at: string(job.created_at),
        started_at: string(job.started_at),
        finished_at: string(job.finished_at),
        client_request_id: string(job.client_request_id)
    };
}
async function getH3Job(baseUrl, cardCode, h3JobId) {
    const response = await fetch(apiUrl(baseUrl, `/jobs/${h3JobId}`), {
        headers: authHeaders(cardCode),
        redirect: "manual",
        signal: AbortSignal.timeout(20_000)
    });
    const data = await readJsonOrThrow(response);
    return normalizeJob(data.job, h3JobId);
}
async function cancelH3Job(baseUrl, cardCode, h3JobId) {
    const response = await fetch(apiUrl(baseUrl, `/jobs/${h3JobId}/cancel`), {
        method: "POST",
        headers: authHeaders(cardCode),
        redirect: "manual",
        signal: AbortSignal.timeout(20_000)
    });
    const data = await readJsonOrThrow(response);
    return normalizeJob(data.job, h3JobId);
}
async function deleteH3Job(baseUrl, cardCode, h3JobId) {
    const response = await fetch(apiUrl(baseUrl, `/jobs/${h3JobId}`), {
        method: "DELETE",
        headers: authHeaders(cardCode),
        redirect: "manual",
        signal: AbortSignal.timeout(20_000)
    });
    if (response.status === 404) {
        await response.body?.cancel();
        return;
    }
    if (!response.ok) {
        throw await upstreamError(response);
    }
    await response.body?.cancel();
}
async function fetchH3Media(baseUrl, cardCode, h3JobId, kind, download = false, rangeHeader, method = "GET", ifRange) {
    const suffix = kind === "video" ? `/jobs/${h3JobId}/video${download ? "?download=1" : ""}` : `/jobs/${h3JobId}/poster`;
    const rangeHeaders = {};
    if (rangeHeader) rangeHeaders.Range = rangeHeader;
    if (rangeHeader && ifRange) rangeHeaders["If-Range"] = ifRange;
    const h3Url = apiUrl(baseUrl, suffix);
    const requestH3 = (verb)=>fetch(h3Url, {
            method: verb,
            headers: authHeaders(cardCode, rangeHeaders),
            redirect: "manual",
            signal: AbortSignal.timeout(30_000)
        });
    let response = await requestH3(method);
    if (method === "HEAD" && [
        404,
        405,
        501
    ].includes(response.status)) {
        await response.body?.cancel();
        response = await requestH3("GET");
    }
    let currentUrl = h3Url;
    const signal = AbortSignal.timeout(120_000);
    for(let hop = 0; [
        301,
        302,
        303,
        307,
        308
    ].includes(response.status); hop++){
        const location = response.headers.get("Location");
        await response.body?.cancel();
        if (!location || hop === 4) throw new H3ApiError(502, "invalid_redirect", "H3 返回的成片地址无效");
        try {
            currentUrl = assertSafeExternalImageUrl(new URL(location, currentUrl).href).href;
        } catch  {
            throw new H3ApiError(502, "invalid_redirect", "H3 返回的成片地址无效");
        }
        const options = {
            headers: rangeHeaders,
            redirect: "manual",
            signal
        };
        response = await fetch(currentUrl, {
            ...options,
            method
        });
        if (method === "HEAD" && [
            403,
            404,
            405,
            501
        ].includes(response.status)) {
            await response.body?.cancel();
            response = await fetch(currentUrl, {
                ...options,
                method: "GET"
            });
        }
    }
    if (!response.ok && response.status !== 416) {
        throw await upstreamError(response);
    }
    return response;
}

const decoder = new TextDecoder();
const invalidForm = ()=>new H3ApiError(400, "invalid_form", "上传表单格式无效，请提供 kind 和 file");
class MultipartReader {
    buffer = new Uint8Array(0);
    input;
    constructor(input){
        this.input = input;
    }
    async fill() {
        const next = await this.input.next();
        if (next.done) throw invalidForm();
        if (!this.buffer.length) {
            this.buffer = next.value;
            return;
        }
        const joined = new Uint8Array(this.buffer.length + next.value.length);
        joined.set(this.buffer);
        joined.set(next.value, this.buffer.length);
        this.buffer = joined;
    }
    async take(count) {
        while(this.buffer.length < count)await this.fill();
        const result = this.buffer.subarray(0, count);
        this.buffer = this.buffer.subarray(count);
        return result;
    }
    async *until(marker, partBoundary = false) {
        const width = marker.length + (partBoundary ? 2 : 0);
        while(true){
            const last = this.buffer.length - width;
            for(let offset = this.buffer.indexOf(marker[0]); offset >= 0 && offset <= last; offset = this.buffer.indexOf(marker[0], offset + 1)){
                if (!marker.every((byte, index)=>byte === this.buffer[offset + index])) continue;
                const end = offset + marker.length;
                if (partBoundary && !(this.buffer[end] === 45 && this.buffer[end + 1] === 45 || this.buffer[end] === 13 && this.buffer[end + 1] === 10)) continue;
                const content = this.buffer.subarray(0, offset);
                this.buffer = this.buffer.subarray(end);
                if (content.length) yield content;
                return;
            }
            if (last >= 0) yield await this.take(last + 1);
            await this.fill();
        }
    }
    async close() {
        await this.input.return(undefined);
    }
}
function parseKind(value) {
    if (value === "image" || value === "video" || value === "audio") return value;
    throw invalidForm();
}
function mediaKind(type, filename) {
    if (type.startsWith("image/")) return "image";
    if (type.startsWith("video/")) return "video";
    if (type.startsWith("audio/")) return "audio";
    if (/\.(?:mp4|mov|m4v|webm|mkv|avi)$/i.test(filename)) return "video";
    if (/\.(?:mp3|m4a|wav|aac|ogg|opus|flac)$/i.test(filename)) return "audio";
    return "image";
}
async function partHeaders(reader) {
    const header = await collectBlob(reader.until(encoder.encode("\r\n\r\n")), 8192, invalidForm);
    const lines = (await header.text()).split("\r\n");
    const disposition = lines.find((line)=>/^content-disposition:\s*form-data;/i.test(line)) ?? "";
    const name = /;\s*name="([^"]+)"/i.exec(disposition)?.[1];
    const filename = /;\s*filename="([^"]*)"/i.exec(disposition)?.[1];
    const type = lines.find((line)=>/^content-type:/i.test(line))?.slice(13).trim().toLowerCase();
    return {
        name,
        filename,
        type
    };
}
async function uploadMultipartToH3(request, baseUrl, cardCode) {
    const contentType = request.headers.get("Content-Type") ?? "";
    const boundary = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    const token = boundary?.[1] ?? boundary?.[2] ?? "";
    if (!request.body || !/^[0-9A-Za-z'()+_,./:=? -]{1,70}$/.test(token) || token.endsWith(" ")) {
        throw invalidForm();
    }
    const reader = new MultipartReader(readChunks(request.body));
    const marker = encoder.encode("\r\n--" + token);
    const readKind = async ()=>parseKind((await (await collectBlob(reader.until(marker, true), 16, invalidForm)).text()).trim());
    let declaredKind;
    try {
        const first = "--" + token + "\r\n";
        if (decoder.decode(await reader.take(first.length)) !== first) throw invalidForm();
        let part = await partHeaders(reader);
        if (part.name === "kind" && part.filename === undefined) {
            declaredKind = await readKind();
            if (decoder.decode(await reader.take(2)) !== "\r\n") throw invalidForm();
            part = await partHeaders(reader);
        }
        if (part.name !== "file" || !part.filename) throw invalidForm();
        const kind = declaredKind ?? mediaKind(part.type ?? "", part.filename);
        const finish = async ()=>{
            let suffix = decoder.decode(await reader.take(2));
            if (!declaredKind) {
                if (suffix !== "\r\n") throw invalidForm();
                const field = await partHeaders(reader);
                if (field.name !== "kind" || field.filename !== undefined || await readKind() !== kind) throw invalidForm();
                suffix = decoder.decode(await reader.take(2));
            }
            if (suffix !== "--") throw invalidForm();
        };
        const limit = H3_UPLOAD_MAX_BYTES[kind];
        const tooLarge = ()=>new H3ApiError(413, "file_too_large", "文件体积超出限制（最大 " + limit / 1048576 + " MB）");
        const file = reader.until(marker, true);
        if (kind === "image") {
            const blob = await collectBlob(file, limit, tooLarge, part.type);
            await finish();
            return await uploadH3Asset(baseUrl, cardCode, {
                file: blob,
                filename: part.filename,
                kind
            });
        }
        const upstreamBoundary = "rph-h3-" + crypto.randomUUID();
        const filename = part.filename.replace(/["\\\r\n]/g, "_");
        const mime = part.type && /^[\w.+-]+\/[\w.+-]+$/.test(part.type) ? part.type : "application/octet-stream";
        let length = 0, complete = false;
        async function* encodeFile() {
            yield encoder.encode('--' + upstreamBoundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + filename + '"\r\nContent-Type: ' + mime + '\r\n\r\n');
            for await (const chunk of file){
                length += chunk.length;
                if (length > limit) throw tooLarge();
                yield chunk;
            }
            if (!length) throw new H3ApiError(400, "empty_upload", "上传文件为空");
            await finish();
            complete = true;
            yield encoder.encode("\r\n--" + upstreamBoundary + "--\r\n");
        }
        const encoded = encodeFile();
        let inputError;
        const stream = new ReadableStream({
            async pull (controller) {
                try {
                    const next = await encoded.next();
                    if (next.done) controller.close();
                    else controller.enqueue(next.value);
                } catch (error) {
                    inputError = error;
                    controller.error(error);
                }
            },
            async cancel () {
                await encoded.return(undefined);
            }
        });
        try {
            const result = await uploadH3Multipart(baseUrl, cardCode, kind, filename, () => length, stream, upstreamBoundary);
            if (!complete) throw invalidForm();
            return result;
        } catch (error) {
            throw inputError ?? error;
        }
    } finally{
        await reader.close();
    }
}

// H3 视频只写入此命名空间。meta 在媒体写完后发布，墓碑在删除前写入。
const H3_JOBS = 'rp-h3/jobs/';
const H3_VIDEO_LIMIT = 256 * 1024 ** 2;
const H3_POSTER_LIMIT = 16 * 1024 ** 2;
const H3_R2_PART_SIZE = 12 * 1024 ** 2;
const h3Keys = id => {
    const prefix = H3_JOBS + id + '/';
    return { video: prefix + 'video.mp4', poster: prefix + 'poster.webp', meta: prefix + 'meta.json', ctx: prefix + 'ctx.json', deleted: prefix + 'deleted' };
};
const isH3Deleted = async (bucket, id) => Boolean(await bucket.head(h3Keys(id).deleted));
const h3Deleted = () => new H3ApiError(404, 'job_deleted', '任务已删除');
const cleanH3Character = value => typeof value === 'string' ? value.trim().slice(0, 96) : '';

async function putH3Multipart(bucket, key, stream, contentType, limit) {
    const buffer = new Uint8Array(H3_R2_PART_SIZE);
    let used = 0, size = 0, upload;
    const parts = [];
    const flush = async () => {
        upload ??= await bucket.createMultipartUpload(key, { httpMetadata: { contentType } });
        parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)));
        used = 0;
    };
    try {
        for await (const chunk of readChunks(stream)) {
            size += chunk.byteLength;
            if (size > limit) throw new H3ApiError(413, 'media_too_large', '媒体体积超出持久化上限');
            for (let offset = 0; offset < chunk.byteLength;) {
                const length = Math.min(chunk.byteLength - offset, buffer.byteLength - used);
                buffer.set(chunk.subarray(offset, offset + length), used);
                used += length;
                offset += length;
                if (used === buffer.byteLength) await flush();
            }
        }
        if (!size) throw new H3ApiError(502, 'empty_media', 'H3 返回的媒体为空');
        if (!upload) {
            await bucket.put(key, buffer.subarray(0, used), { httpMetadata: { contentType } });
        } else {
            if (used) await flush();
            await upload.complete(parts);
        }
    } catch (error) {
        await upload?.abort().catch(() => {});
        throw error;
    }
}

async function putH3Media(bucket, key, response, kind, limit) {
    const rawType = response.headers.get('content-type');
    const contentType = mediaContentType(kind, rawType);
    if (response.status !== 200 || !response.body || !isMediaType(kind, rawType)) {
        await response.body?.cancel();
        throw new H3ApiError(502, 'invalid_media', 'H3 返回的媒体格式无效');
    }
    const length = Number(response.headers.get('content-length'));
    if (!response.headers.has('content-encoding') && Number.isSafeInteger(length) && length > 0) {
        if (length > limit) {
            await response.body.cancel();
            throw new H3ApiError(413, 'media_too_large', '媒体体积超出持久化上限');
        }
        const fixed = new FixedLengthStream(length);
        const piping = response.body.pipeTo(fixed.writable);
        piping.catch(() => {});
        try {
            await bucket.put(key, fixed.readable, { httpMetadata: { contentType } });
            await piping;
        } catch (error) {
            void fixed.readable.cancel().catch(() => {});
            throw error;
        }
    } else {
        // R2 put 需要定长流。无长度的回源正文用固定大小的分片逐个写入。
        await putH3Multipart(bucket, key, response.body, contentType, limit);
    }
}

async function readH3Meta(bucket, id) {
    const obj = await bucket.get(h3Keys(id).meta);
    if (!obj) return null;
    try {
        const meta = await readJson(obj, 65536);
        return meta?.h3JobId === id ? meta : null;
    } catch {
        return null;
    }
}

async function readH3Context(bucket, id) {
    const obj = await bucket.get(h3Keys(id).ctx);
    if (!obj) return null;
    try { return await readJson(obj, 4096); } catch { return null; }
}

function serializeH3Meta(meta, maxBytes = 65536) {
    const full = meta.prompt;
    const prefix = end => {
        const last = full.charCodeAt(end - 1);
        return full.slice(0, last >= 0xD800 && last <= 0xDBFF ? end - 1 : end);
    };
    meta.prompt = prefix(full.length);
    const json = JSON.stringify(meta);
    if (encoder.encode(json).byteLength <= maxBytes) return json;
    let low = 0, high = full.length;
    while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2);
        meta.prompt = prefix(mid);
        if (encoder.encode(JSON.stringify(meta)).byteLength <= maxBytes) low = mid;
        else high = mid;
    }
    meta.prompt = prefix(low);
    return JSON.stringify(meta);
}

async function persistH3Job(env, baseUrl, cardCode, job, extraCharacter = '') {
    const bucket = env.RP_SYNC_R2;
    const { id } = job;
    const keys = h3Keys(id);
    if (await isH3Deleted(bucket, id)) throw h3Deleted();
    try {
        const saved = await readH3Meta(bucket, id);
        if (saved) return saved;
        if (!(await bucket.head(keys.video))?.size) {
            const video = await fetchH3Media(baseUrl, cardCode, id, 'video', true);
            await putH3Media(bucket, keys.video, video, 'video', H3_VIDEO_LIMIT);
            state(env).storage = null;
        }

        const storedCtx = extraCharacter ? null : await readH3Context(bucket, id);
        const characterName = cleanH3Character(extraCharacter || storedCtx?.characterName || '');
        const meta = {
            h3JobId: id,
            preset: (job.preset || job.workflow_id || 'standard').slice(0, 256),
            prompt: String(job.prompt || '').slice(0, 16000),
            characterName,
            width: job.width,
            height: job.height,
            seconds: job.seconds,
            hasPoster: false,
            ...(job.has_poster ? { posterPending: true } : {}),
            videoKey: keys.video,
            videoBytes: (await bucket.head(keys.video))?.size ?? null,
            posterKey: null,
            createdAt: job.created_at.slice(0, 128) || new Date().toISOString(),
            persistedAt: new Date().toISOString()
        };
        const written = await bucket.put(keys.meta, serializeH3Meta(meta), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
            onlyIf: { etagDoesNotMatch: '*' }
        });
        if (written) state(env).storage = null;
        return written ? meta : (await readH3Meta(bucket, id)) ?? meta;
    } finally {
        await checkH3DeleteAfterWrite(env, id);
    }
}

// 其他实例也可能在删除之后才写完。保留墓碑并回收迟到的写入。
async function checkH3DeleteAfterWrite(env, id) {
    const bucket = env.RP_SYNC_R2;
    if (await isH3Deleted(bucket, id)) {
        const keys = h3Keys(id);
        await bucket.delete([keys.video, keys.poster, keys.meta, keys.ctx]);
        state(env).storage = null;
        throw h3Deleted();
    }
}

async function persistH3Poster(env, base, card, saved) {
    if (!saved?.posterPending || !base || !card) return;
    const bucket = env.RP_SYNC_R2;
    const id = saved.h3JobId;
    const keys = h3Keys(id);
    const current = await bucket.get(keys.meta);
    if (!current) return;
    const meta = await readJson(current, 65536);
    if (meta.h3JobId !== id || !meta.posterPending || await isH3Deleted(bucket, id)) return;
    try {
        if (!(await bucket.head(keys.poster))?.size) {
            let poster;
            try {
                poster = await fetchH3Media(base, card, id, 'poster');
            } catch (error) {
                if (error instanceof H3ApiError && (error.code !== 'h3_upstream_error' || error.status < 500)) return;
                await new Promise(resolve => setTimeout(resolve, 1000));
                if (await isH3Deleted(bucket, id)) return;
                poster = await fetchH3Media(base, card, id, 'poster');
            }
            if (await isH3Deleted(bucket, id)) {
                await poster.body?.cancel();
                return;
            }
            await putH3Media(bucket, keys.poster, poster, 'poster', H3_POSTER_LIMIT);
            state(env).storage = null;
        }
        delete meta.posterPending;
        meta.hasPoster = true;
        meta.posterKey = keys.poster;
        await bucket.put(keys.meta, serializeH3Meta(meta), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
            customMetadata: { archivedAt: String(current.uploaded.getTime()) },
            onlyIf: { etagMatches: current.etag }
        });
    } finally {
        await checkH3DeleteAfterWrite(env, id);
    }
}

async function deleteH3JobFromR2(env, id) {
    const bucket = env.RP_SYNC_R2;
    const keys = h3Keys(id);
    await bucket.put(keys.deleted, '1');
    try { await bucket.delete([keys.video, keys.poster, keys.meta, keys.ctx]); }
    finally { state(env).storage = null; }
}

async function deleteH3JobEverywhere(env, base, card, id) {
    const bucket = env.RP_SYNC_R2;
    if (bucket) await deleteH3JobFromR2(env, id);
    if ((base && card) || !bucket) {
        try {
            await deleteH3Job(base, requireH3Card(card), id);
        } catch (error) {
            if (!(bucket && error instanceof H3ApiError && error.code === 'h3_auth_failed')) throw error;
        }
    }
}

async function listH3Library(bucket, options = {}) {
    const limit = Math.min(30, Math.max(1, Number.isSafeInteger(options.limit) ? options.limit : 20));
    const cursor = /^(\d{1,15})\.([A-Za-z0-9_-]{1,64})$/.exec(options.cursor || '');
    const newestFirst = (aTime, aId, bTime, bId) => bTime - aTime || (aId < bId ? 1 : aId > bId ? -1 : 0);
    const characterFilter = cleanH3Character(options.character || '');
    const q = String(options.q || '').trim().toLowerCase();
    const mask = typeof options.redact === 'function' ? options.redact : value => value;
    const metaIds = new Map();
    const deletedIds = new Set();
    const videoSizes = new Map();
    let listCursor, totalsTruncated = false;
    for (let page = 0; page < 10; page++) {
        const listed = await list(bucket, H3_JOBS, listCursor, 1000);
        for (const object of listed.objects) {
            const match = /^rp-h3\/jobs\/([A-Za-z0-9_-]{1,64})\/(meta\.json|deleted|video\.mp4)$/.exec(object.key);
            if (!match) continue;
            const id = match[1];
            if (match[2] === 'deleted') deletedIds.add(id);
            else if (match[2] === 'video.mp4') videoSizes.set(id, object.size);
            else if (object.size) metaIds.set(id, Number(object.customMetadata?.archivedAt) || new Date(object.uploaded || 0).getTime());
        }
        if (!listed.truncated || !listed.cursor) { listCursor = null; break; }
        listCursor = listed.cursor;
        if (page === 9) totalsTruncated = true;
    }
    const allIds = [...metaIds].filter(([id]) => !deletedIds.has(id)).sort((a, b) => newestFirst(a[1], a[0], b[1], b[0])).map(([id]) => id);
    const totalVideoBytes = allIds.reduce((sum, id) => sum + (videoSizes.get(id) || 0), 0);
    const eligible = cursor ? allIds.filter(id => newestFirst(Number(cursor[1]), cursor[2], metaIds.get(id), id) < 0) : allIds;
    let items, lastScannedId;
    if (!characterFilter && !q) {
        const pageIds = eligible.slice(0, limit);
        items = (await pool(pageIds, 6, id => readH3Meta(bucket, id))).filter(Boolean);
        lastScannedId = pageIds.at(-1);
    } else {
        // 筛选时单次最多读取 35 条元数据，并按扫描位返回游标。
        const maxReads = 35;
        items = [];
        for (let offset = 0; offset < eligible.length && items.length < limit && offset < maxReads;) {
            const batchSize = Math.min(6, limit - items.length + 2, maxReads - offset);
            const batch = eligible.slice(offset, offset + batchSize);
            offset += batch.length;
            const metas = await pool(batch, 6, id => readH3Meta(bucket, id));
            for (let i = 0; i < batch.length; i++) {
                lastScannedId = batch[i];
                const meta = metas[i];
                if (!meta || characterFilter && cleanH3Character(meta.characterName) !== characterFilter) continue;
                if (q && ![meta.prompt, meta.characterName].some(value => mask(String(value || '')).toLowerCase().includes(q))) continue;
                items.push(meta);
                if (items.length >= limit) break;
            }
        }
    }
    const hasMore = Boolean(lastScannedId && eligible.at(-1) !== lastScannedId);
    return {
        items: items.map(meta => ({ ...meta, videoBytes: videoSizes.get(meta.h3JobId) ?? meta.videoBytes ?? null })),
        totalCount: allIds.length,
        totalVideoBytes,
        totalsTruncated,
        characters: [...new Set(items.map(meta => cleanH3Character(meta.characterName)).filter(Boolean))].sort(),
        hasMore,
        nextCursor: hasMore ? metaIds.get(lastScannedId) + '.' + lastScannedId : null
    };
}

function h3ByteRanges(header, size) {
    if (!header || !/^bytes=/i.test(header)) return [];
    const specs = header.slice(6).split(',');
    if (specs.length > 4) return []; // RFC 7233 允许忽略过多分段。
    const ranges = [];
    for (const spec of specs) {
        const match = /^(\d*)-(\d*)$/.exec(spec.trim());
        if (!match || !match[1] && !match[2]) return null;
        const [, first, last] = match;
        const start = first ? Number(first) : Math.max(0, size - Number(last));
        const end = !first || !last ? size - 1 : Math.min(Number(last), size - 1);
        if (first && last && Number(last) < start) return null;
        if (start < size && end >= start) ranges.push({ start, end, length: end - start + 1 });
    }
    return ranges.length ? ranges : null;
}

function h3MediaHeaders(kind, id, rawType, download) {
    const type = mediaContentType(kind, rawType);
    const headers = new Headers({
        'content-type': type,
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff'
    });
    if (download) {
        const extension = kind === 'video' ? type.slice(6).replace('quicktime', 'mov') : type.slice(6).replace('jpeg', 'jpg');
        headers.set('content-disposition', 'attachment; filename="rph-h3-' + id + '.' + extension + '"');
    }
    return headers;
}

async function* h3MultipartRanges(boundary, type, size, ranges, objects) {
    try {
        for (let i = 0; i < ranges.length; i++) {
            const { start, end } = ranges[i];
            yield encoder.encode('--' + boundary + '\r\nContent-Type: ' + type +
                '\r\nContent-Range: bytes ' + start + '-' + end + '/' + size + '\r\n\r\n');
            yield* readChunks(objects[i].body);
            yield encoder.encode('\r\n');
        }
        yield encoder.encode('--' + boundary + '--\r\n');
    } finally {
        await Promise.all(objects.map(object => object.body.cancel().catch(() => {})));
    }
}

function streamH3Chunks(chunks, cancel = () => chunks.return()) {
    return new ReadableStream({
        async pull(controller) {
            const { value, done } = await chunks.next();
            if (done) controller.close();
            else controller.enqueue(value);
        },
        cancel
    });
}

async function serveH3R2Media(request, bucket, id, kind, download) {
    if (await isH3Deleted(bucket, id)) throw h3Deleted();
    const key = h3Keys(id)[kind];
    const range = request.method === 'GET' ? request.headers.get('range') : null;
    const ifRange = request.headers.get('if-range');
    for (let attempt = 0; attempt < 2; attempt++) {
        const head = await bucket.head(key);
        if (!head) return null;
        const modified = head.uploaded.toUTCString();
        const headers = h3MediaHeaders(kind, id, head.httpMetadata?.contentType, download);
        headers.set('accept-ranges', 'bytes');
        headers.set('etag', head.httpEtag);
        headers.set('last-modified', modified);
        const ranges = h3ByteRanges(ifRange === null || ifRange === head.httpEtag || ifRange === modified ? range : null, head.size);
        if (!ranges) {
            headers.set('content-range', 'bytes */' + head.size);
            return new Response(null, { status: 416, headers });
        }
        if (!ranges.length) headers.set('content-length', String(head.size));
        if (request.method === 'HEAD') return new Response(null, { headers });

        const objects = await Promise.all((ranges.length ? ranges : [null]).map(part =>
            bucket.get(key, {
                onlyIf: { etagMatches: head.etag },
                range: part ? { offset: part.start, length: part.length } : undefined
            })));
        if (objects.some(object => !object?.body)) {
            await Promise.all(objects.map(object => object?.body?.cancel()));
            // HEAD 与 GET 之间对象可能被替换或删除，先核对墓碑再重试。
            if (await isH3Deleted(bucket, id)) throw h3Deleted();
            continue;
        }
        if (!ranges.length) return new Response(objects[0].body, { headers });
        if (ranges.length === 1) {
            const { start, end, length } = ranges[0];
            headers.set('content-length', String(length));
            headers.set('content-range', 'bytes ' + start + '-' + end + '/' + head.size);
            return new Response(objects[0].body, { status: 206, headers });
        }
        const boundary = 'h3-' + crypto.randomUUID();
        const type = headers.get('content-type');
        headers.set('content-type', 'multipart/byteranges; boundary=' + boundary);
        const chunks = h3MultipartRanges(boundary, type, head.size, ranges, objects);
        const stream = streamH3Chunks(chunks, async () => {
            await chunks.return();
            await Promise.all(objects.map(object => object.body.cancel().catch(() => {})));
        });
        return new Response(stream, { status: 206, headers });
    }
    throw new H3ApiError(503, 'media_changed', '媒体正在更新，请稍后重试');
}

// H3 同源 API。
function h3Redactor(env, extra) {
    const variants = new Set();
    for (const value of [env.H3_CARD_CODE, env.RP_SYNC_PASSWORD, env.H3_ACCESS_TOKEN, extra]) {
        if (!value) continue;
        for (const secret of [String(value), String(value).trim()]) {
            if (!secret) continue;
            variants.add(secret.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&'));
            for (const encoded of [encodeURIComponent(secret), new URLSearchParams({ s: secret }).toString().slice(2)]) {
                variants.add(encoded.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&')
                    .replace(/%[0-9A-F]{2}/g, hex => hex.replace(/[A-F]/g, c => '[' + c + c.toLowerCase() + ']')));
            }
        }
    }
    if (!variants.size) return value => value;
    const pattern = new RegExp([...variants].sort((a, b) => b.length - a.length).join('|'), 'g');
    return value => value.replace(pattern, '[已隐藏]');
}

async function readH3Json(request, limit = 256 * 1024) {
    let data;
    try {
        data = await readJson(request, limit);
    } catch (error) {
        if (error.status === 413) throw new H3ApiError(413, 'request_too_large', 'JSON 请求超出大小限制');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new H3ApiError(400, 'invalid_json', '请求需要有效的 JSON 对象');
    }
    return data;
}

function buildH3JobPayload(body) {
    const payload = {};
    const invalid = field => new H3ApiError(400, 'invalid_job', '任务参数 ' + field + ' 无效');
    for (const field of ['preset', 'workflow_id', 'prompt', 'video']) {
        const value = body[field];
        if (value === undefined) continue;
        if (typeof value !== 'string') throw invalid(field);
        payload[field] = value.trim();
    }
    if (!payload.preset && !payload.workflow_id) throw invalid('preset / workflow_id');

    for (const field of ['width', 'height', 'seconds', 'sampler_steps']) {
        const value = body[field];
        if (value === undefined) continue;
        if (!Number.isFinite(value) || value <= 0 || field !== 'seconds' && !Number.isSafeInteger(value)) throw invalid(field);
        payload[field] = value;
    }
    for (const field of ['images', 'ref_videos', 'ref_audios']) {
        const value = body[field];
        if (value === undefined) continue;
        if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim())) throw invalid(field);
        payload[field] = value.map(item => item.trim());
    }
    if (body.interpolate !== undefined) {
        if (typeof body.interpolate !== 'boolean') throw invalid('interpolate');
        payload.interpolate = body.interpolate;
    }
    return payload;
}

const h3Redirect = status => [301, 302, 303, 307, 308].includes(status);

async function fetchH3ReferenceImage(rawUrl, siteOrigin) {
    const maxBytes = H3_UPLOAD_MAX_BYTES.image;
    const tooLarge = () => new H3ApiError(413, 'file_too_large', '参考图片最大为 20 MB');
    const unavailable = () => new H3ApiError(502, 'image_fetch_failed', '无法读取外部图片');
    const signal = AbortSignal.timeout(20_000);
    let url = assertSafeExternalImageUrl(rawUrl);
    for (let hop = 0; hop <= 4; hop++) {
        if (url.origin === siteOrigin) throw new H3ApiError(400, 'unsafe_host', '站内参考图请直接上传');
        const response = await fetch(url, { redirect: 'manual', signal }).catch(() => { throw unavailable(); });
        if (h3Redirect(response.status)) {
            await response.body?.cancel();
            const location = response.headers.get('location');
            if (!location || hop === 4) throw unavailable();
            let nextUrl;
            try { nextUrl = new URL(location, url); } catch { throw unavailable(); }
            url = assertSafeExternalImageUrl(nextUrl.href);
            continue;
        }

        const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
        if (!response.ok || !response.body || !type.startsWith('image/')) {
            await response.body?.cancel();
            if (response.ok && !type.startsWith('image/')) throw new H3ApiError(415, 'invalid_image', '链接需要直接指向图片');
            throw unavailable();
        }
        if (Number(response.headers.get('content-length')) > maxBytes) {
            await response.body.cancel();
            throw tooLarge();
        }
        let file;
        try {
            file = await collectBlob(readChunks(response.body), maxBytes, tooLarge, type);
        } catch (error) {
            if (error instanceof H3ApiError) throw error;
            throw unavailable();
        }
        const extension = type === 'image/jpeg' ? 'jpg' : type.slice(6).split('+')[0].replace(/[^a-z0-9]/g, '');
        return { file, filename: 'reference.' + (extension || 'img') };
    }
    throw unavailable();
}

async function uploadH3Reference(request, base, card, origin) {
    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (type === 'multipart/form-data') return uploadMultipartToH3(request, base, card);
    if (type === 'application/json') {
        const { kind, imageUrl } = await readH3Json(request);
        if (kind !== 'image' || typeof imageUrl !== 'string') {
            throw new H3ApiError(400, 'invalid_upload', '请提供 HTTPS 图片链接和 image 类型');
        }
        return uploadH3Asset(base, card, { ...await fetchH3ReferenceImage(imageUrl, origin), kind });
    }
    throw new H3ApiError(415, 'unsupported_content_type', '请使用 multipart/form-data 或 application/json');
}

function h3JobDetails(job, meta) {
    if (meta) {
        job = {
            ...job,
            id: meta.h3JobId,
            status: 'done',
            preset: meta.preset,
            prompt: meta.prompt,
            character_name: meta.characterName || '',
            width: meta.width,
            height: meta.height,
            seconds: meta.seconds,
            has_video: true,
            has_poster: meta.hasPoster,
            created_at: meta.createdAt
        };
    }
    const mediaUrl = '/__h3/media/' + job.id;
    return {
        job, storage: meta ? 'r2' : 'upstream', persisted: Boolean(meta),
        characterName: meta?.characterName || job.character_name || '',
        videoUrl: job.has_video ? mediaUrl + '?kind=video' : null,
        downloadUrl: job.has_video ? mediaUrl + '?kind=video&download=1' : null,
        posterUrl: job.has_poster ? mediaUrl + '?kind=poster' : null
    };
}

async function h3ReadJob(env, ctx, base, card, id) {
    const bucket = env.RP_SYNC_R2;
    if (bucket && await isH3Deleted(bucket, id)) throw h3Deleted();
    const meta = bucket ? await readH3Meta(bucket, id) : null;
    let job;
    try {
        job = await getH3Job(base, requireH3Card(card), id);
    } catch (error) {
        // H3 在三天后清理任务，R2 中已归档的成片仍可播放。
        if (meta && (!base || !card || error instanceof H3ApiError && error.status === 404)) {
            return h3JobDetails(normalizeJob({ id, status: 'done' }), meta);
        }
        throw error;
    }
    if (bucket && job.status === 'done' && job.has_video) {
        if (!meta) background(ctx, persistH3Job(env, base, card, job).then(saved => persistH3Poster(env, base, card, saved)));
        else if (meta.posterPending && job.has_poster) background(ctx, persistH3Poster(env, base, card, meta));
    }
    return h3JobDetails(job, meta);
}

async function h3ReadMedia(request, bucket, base, card, id, kind, download, redact) {
    if (bucket) {
        const stored = await serveH3R2Media(request, bucket, id, kind, download);
        if (stored) return stored;
    }
    const response = await fetchH3Media(base, requireH3Card(card), id, kind, download,
        request.method === 'GET' ? request.headers.get('range') : null, request.method, request.headers.get('if-range'));
    const rawType = response.headers.get('content-type');
    if (response.status !== 416 && (![200, 206].includes(response.status) || !isMediaType(kind, rawType))) {
        await response.body?.cancel();
        throw new H3ApiError(502, 'invalid_media', 'H3 返回的媒体格式无效');
    }
    const headers = h3MediaHeaders(kind, id, rawType, download);
    const allowed = {
        'content-range': /^bytes (?:\d+-\d+|\*)\/(?:\d+|\*)$/i,
        'accept-ranges': /^(?:bytes|none)$/i,
        'etag': /^(?:W\/)?"[!#-~]*"$/,
        'last-modified': /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/
    };
    for (const [name, format] of Object.entries(allowed)) {
        const value = response.headers.get(name);
        if (value && format.test(value) && redact(value) === value && !/(?:\/\/|%2f%2f|[?&].*=)/i.test(value)) {
            headers.set(name, value);
        }
    }
    if (response.status !== 416 && !response.headers.has('content-encoding')) {
        const length = response.headers.get('content-length');
        if (length && /^\d+$/.test(length)) headers.set('content-length', length);
    }
    const omitBody = request.method === 'HEAD' || response.status === 416;
    if (omitBody) await response.body?.cancel();
    return new Response(omitBody ? null : response.body, { status: response.status, headers });
}

function requireH3Card(card) {
    if (!card) throw new H3ApiError(503, 'card_not_configured', 'H3 服务尚未配置');
    return card;
}

function validateUserH3BaseUrl(raw, siteOrigin = '') {
    const text = String(raw || '').trim();
    if (!text) return '';
    let parsed;
    try {
        parsed = assertSafeExternalImageUrl(text);
        if (parsed.search || parsed.hash) throw new Error();
    } catch {
        throw new H3ApiError(400, 'invalid_base_url', 'H3 接口地址需为有效的公网 HTTPS 域名');
    }
    if (siteOrigin && parsed.origin === siteOrigin) {
        throw new H3ApiError(400, 'invalid_base_url', '不能将当前站点地址作为 H3 接口地址');
    }
    try {
        return normalizeH3BaseUrl(parsed.href);
    } catch {
        throw new H3ApiError(400, 'invalid_base_url', 'H3 接口地址需为有效的公网 HTTPS 域名');
    }
}

async function h3(request, env, ctx, url) {
    const { pathname: path, origin } = url;
    const { method } = request;
    const bucket = env.RP_SYNC_R2;
    const h3Pass = String(env.H3_ACCESS_TOKEN || env.RP_SYNC_PASSWORD || '').trim();
    const envCard = String(env.H3_CARD_CODE || '').trim();
    const cookieCard = readH3Cookie(request, H3_CARD_COOKIE);
    const rawCookieBase = readH3Cookie(request, H3_BASE_COOKIE);
    let cookieBase = '';
    if (rawCookieBase) {
        try { cookieBase = validateUserH3BaseUrl(rawCookieBase, origin); } catch { cookieBase = ''; }
    }
    let redact = h3Redactor(env, cookieCard || envCard);
    const reply = (value, status = 200, cookies) => {
        const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        for (const item of Array.isArray(cookies) ? cookies : cookies ? [cookies] : []) {
            if (item) headers.append('set-cookie', item);
        }
        const body = method === 'HEAD' ? null : JSON.stringify(value, (_, item) => typeof item === 'string' ? redact(item) : item);
        return new Response(body, { status, headers });
    };
    const errorReply = (status, code, message) => reply({ error: { code, message } }, status);
    try {
        const from = request.headers.get('origin');
        const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase() || '';
        if (method !== 'GET' && method !== 'HEAD' &&
            (fetchSite === 'cross-site' || (from !== null && from !== origin && fetchSite !== 'same-origin'))) {
            return errorReply(403, 'invalid_origin', '请从当前站点操作');
        }
        const secure = url.protocol === 'https:';
        const resolveDefaultBase = async () => {
            const raw = String(env.H3_BASE_URL || '').trim() ||
                String((await config(env, ctx).catch(() => null))?.video?.h3?.base || '').trim();
            return raw ? normalizeH3BaseUrl(raw) : '';
        };
        if (method === 'GET' && path === '/__h3/api/status') {
            const authed = await h3Authorized(request, h3Pass, origin);
            const serverBase = await resolveDefaultBase().catch(() => '');
            const activeBase = cookieBase || serverBase;
            const hasCustomBase = Boolean(cookieBase && cookieBase !== serverBase);
            const statusCard = hasCustomBase ? cookieCard : (cookieCard || envCard);
            const statusSource = cookieCard ? 'local' : (!hasCustomBase && serverBase && envCard) ? 'server' : 'none';
            return reply({
                authRequired: Boolean(h3Pass),
                authenticated: authed,
                cardConfigured: Boolean(activeBase && statusCard),
                cardSource: statusSource,
                baseUrl: authed ? activeBase : '',
                defaultBaseUrl: authed ? serverBase : '',
                serverCardConfigured: Boolean(serverBase && envCard),
                r2Enabled: Boolean(bucket),
                addonVersion: H3_ADDON_VERSION
            });
        }
        if (method === 'POST' && path === '/__h3/api/auth') {
            if (!h3Pass) return reply({ authenticated: true });
            const { passphrase } = await readH3Json(request);
            if (typeof passphrase !== 'string' || !await constantTimeEqual(passphrase.trim(), h3Pass)) {
                return errorReply(401, 'invalid_passphrase', '口令不正确');
            }
            const token = await signAuthSessionToken(h3Pass, origin);
            return reply({ authenticated: true }, 200, h3AuthCookie(token, secure));
        }
        if (method === 'POST' && path === '/__h3/api/logout') {
            return reply({ authenticated: !h3Pass }, 200, h3AuthCookie('', secure));
        }
        if (!await h3Authorized(request, h3Pass, origin)) return errorReply(401, 'unauthorized', '请先输入访问口令');

        if (method === 'POST' && path === '/__h3/api/chat-proxy') {
            if (!h3Pass) return errorReply(403, 'proxy_auth_required', '使用服务端分镜转发需先配置站点访问口令');
            const { endpoint, apiKey = '', payload } = await readH3Json(request, 4 * 1024 * 1024);
            if (typeof endpoint !== 'string' || !endpoint.trim()) return errorReply(400, 'invalid_endpoint', '请填写分镜接口地址');
            const parsed = assertSafeExternalImageUrl(endpoint);
            if (parsed.href.includes('#') || parsed.origin === origin) return errorReply(400, 'invalid_endpoint', '分镜接口不能包含片段或指向本站');
            if (typeof apiKey !== 'string' || apiKey.length > 512 || /[\r\n\0]/.test(apiKey)) {
                return errorReply(400, 'invalid_api_key', '分镜 API 密钥格式无效');
            }
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return errorReply(400, 'invalid_payload', '分镜请求需要 JSON 对象');
            const key = apiKey.trim();
            const res = await fetch(parsed.href, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
                body: JSON.stringify(payload),
                redirect: 'manual',
                signal: AbortSignal.timeout(150_000)
            });
            if (h3Redirect(res.status)) {
                await res.body?.cancel();
                return errorReply(502, 'proxy_redirect_blocked', '分镜转发不支持跨站重定向，请填写最终接口地址');
            }
            const type = res.headers.get('content-type') || 'application/json; charset=utf-8';
            const isJson = /^[^;]+[+/]json\b/i.test(type);
            let body = res.body;
            if (!res.ok && body && (isJson || /^text\/(?!event-stream\b)/i.test(type))) {
                const proxyRedact = h3Redactor(env, key || cookieCard || envCard);
                const errBlob = await collectBlob(readChunks(body), 256 * 1024, () =>
                    new H3ApiError(502, 'proxy_error_too_large', '上游错误响应过大')).catch(() => null);
                const detail = errBlob ? await errBlob.text() : '';
                if (isJson && detail) {
                    try { body = JSON.stringify(JSON.parse(detail), (_, value) => typeof value === 'string' ? proxyRedact(value) : value); }
                    catch { body = proxyRedact(detail); }
                } else body = proxyRedact(detail);
            }
            return new Response(body, { status: res.status, headers: { 'content-type': type, 'cache-control': 'no-store' } });
        }

        const defaultBaseUrl = await resolveDefaultBase();
        if ((path === '/__h3/api/config' || path === '/__h3/api/card') && (method === 'POST' || method === 'DELETE')) {
            const body = method === 'DELETE' ? { clear: true } : await readH3Json(request);
            const clearAll = method === 'DELETE' || body.clear === true ||
                (body.cardCode === '' && (body.baseUrl === undefined || body.baseUrl === ''));
            if (clearAll) {
                return reply({
                    ok: true,
                    cardConfigured: Boolean(defaultBaseUrl && envCard),
                    cardSource: (defaultBaseUrl && envCard) ? 'server' : 'none',
                    baseUrl: defaultBaseUrl,
                    defaultBaseUrl,
                    serverCardConfigured: Boolean(defaultBaseUrl && envCard)
                }, 200, [h3CardCookie('', secure), h3BaseCookie('', secure)]);
            }
            if (body.cardCode !== undefined && typeof body.cardCode !== 'string') {
                return errorReply(400, 'invalid_card', '卡密格式无效');
            }
            if (body.baseUrl !== undefined && typeof body.baseUrl !== 'string') {
                return errorReply(400, 'invalid_base_url', '接口地址格式无效');
            }
            const nextCard = body.cardCode !== undefined ? body.cardCode.trim() : '';
            if (nextCard && (nextCard.length > 512 || /[\r\n\0]/.test(nextCard))) {
                return errorReply(400, 'invalid_card', '卡密格式无效');
            }
            const validatedBase = body.baseUrl !== undefined ? validateUserH3BaseUrl(body.baseUrl, origin) : cookieBase;
            const effectiveBase = validatedBase || defaultBaseUrl;
            if (!effectiveBase) {
                return errorReply(400, 'invalid_base_url', '请填写 H3 接口地址');
            }
            const isCustomBase = effectiveBase !== defaultBaseUrl;
            // 严禁把服务端环境变量 H3_CARD_CODE 发往用户自定义域名。
            const effectiveCard = isCustomBase ? (nextCard || cookieCard) : (nextCard || cookieCard || envCard);
            if (!effectiveCard) {
                return errorReply(400, 'invalid_card', isCustomBase ? '使用自定义 H3 接口地址时请填写对应的 H3 卡密' : '请填写 H3 卡密');
            }
            redact = h3Redactor(env, effectiveCard);
            let verified;
            try {
                verified = await fetchH3Presets(effectiveBase, effectiveCard, env, true, true);
            } catch (error) {
                if (error instanceof H3ApiError && error.code === 'h3_auth_failed') {
                    return errorReply(400, 'invalid_card', 'H3 卡密无效或已过期，请核对后重试');
                }
                throw error;
            }
            const cookies = [];
            if (nextCard) cookies.push(h3CardCookie(nextCard, secure));
            cookies.push(h3BaseCookie(validatedBase && validatedBase !== defaultBaseUrl ? validatedBase : '', secure));
            return reply({
                ok: true,
                cardConfigured: true,
                cardSource: (nextCard || cookieCard) ? 'local' : 'server',
                baseUrl: effectiveBase,
                defaultBaseUrl,
                serverCardConfigured: Boolean(envCard),
                presets: verified.presets,
                source: verified.source
            }, 200, cookies);
        }
        if (method === 'GET' && path === '/__h3/api/library') {
            if (!bucket) return reply({ r2Enabled: false, items: [], nextCursor: null, hasMore: false, totalCount: 0, totalVideoBytes: 0, totalsTruncated: false, characters: [] });
            const rawLimit = Number(url.searchParams.get('limit') || 20);
            const rawCursor = url.searchParams.get('cursor') || '';
            const character = url.searchParams.get('character') || '';
            const page = await listH3Library(bucket, {
                limit: Number.isSafeInteger(rawLimit) && rawLimit > 0 ? rawLimit : 20,
                cursor: rawCursor,
                character,
                q: url.searchParams.get('q') || '',
                redact
            });
            return reply({ r2Enabled: true, ...page });
        }

        const base = cookieBase || defaultBaseUrl;
        const hasCustomBase = base !== defaultBaseUrl;
        const runtimeCard = hasCustomBase ? cookieCard : (cookieCard || envCard);
        redact = h3Redactor(env, runtimeCard);
        if (method === 'GET' && path === '/__h3/api/presets') {
            const fresh = url.searchParams.get('fresh') === '1';
            return reply(await fetchH3Presets(base, requireH3Card(runtimeCard), env, fresh));
        }
        if (method === 'POST' && path === '/__h3/api/uploads') {
            return reply(await uploadH3Reference(request, base, requireH3Card(runtimeCard), origin));
        }
        if (method === 'POST' && path === '/__h3/api/jobs') {
            const body = await readH3Json(request);
            const key = body.idempotencyKey;
            if (key !== undefined && (typeof key !== 'string' || key && !/^[\x21-\x7E]{1,255}$/.test(key))) {
                return errorReply(400, 'invalid_idempotency_key', '任务防重复标识无效');
            }
            const characterName = cleanH3Character(body.characterName || '');
            const created = await createH3Job(base, requireH3Card(runtimeCard), buildH3JobPayload(body), key || crypto.randomUUID());
            if (bucket && characterName) {
                background(ctx, bucket.put(h3Keys(created.job.id).ctx, JSON.stringify({ characterName }), {
                    httpMetadata: { contentType: 'application/json; charset=utf-8' }
                }).then(() => { state(env).storage = null; }));
            }
            return reply({ ...created, characterName });
        }

        if (method === 'POST' && path === '/__h3/api/jobs/batch-delete') {
            const body = await readH3Json(request);
            if (!Array.isArray(body.ids) || !body.ids.length || !body.ids.every(id => h3JobId(id))) {
                return errorReply(400, 'invalid_ids', '请选择有效的任务');
            }
            if (body.ids.length > 12) return errorReply(400, 'invalid_ids', '每次最多删除 12 条任务');
            const ids = [...new Set(body.ids.map(h3JobId))];
            const results = await pool(ids, 4, async id => {
                try {
                    await deleteH3JobEverywhere(env, base, runtimeCard, id);
                    return { id };
                } catch (error) {
                    return { id, error: error instanceof H3ApiError ? error.message : '删除失败，请稍后重试' };
                }
            });
            state(env).storage = null;
            return reply({ ok: true, deleted: results.filter(item => !item.error).map(item => item.id), failed: results.filter(item => item.error) });
        }

        const jobPath = /^\/__h3\/api\/jobs\/([A-Za-z0-9_-]{1,64})(?:\/(cancel|persist))?$/.exec(path);
        if (jobPath) {
            const id = jobPath[1];
            const action = jobPath[2];
            if (method === 'GET' && !action) return reply(await h3ReadJob(env, ctx, base, runtimeCard, id));
            if (method === 'POST' && action === 'cancel') {
                if (bucket && await isH3Deleted(bucket, id)) throw h3Deleted();
                return reply({ job: await cancelH3Job(base, requireH3Card(runtimeCard), id) });
            }
            if (method === 'POST' && action === 'persist') {
                if (!bucket) return errorReply(400, 'r2_disabled', '未绑定 R2 存储桶');
                if (await isH3Deleted(bucket, id)) throw h3Deleted();
                const saved = await readH3Meta(bucket, id);
                if (saved) {
                    if (saved.posterPending) background(ctx, persistH3Poster(env, base, runtimeCard, saved));
                    return reply(h3JobDetails(normalizeJob({ id, status: 'done' }), saved));
                }
                const job = await getH3Job(base, requireH3Card(runtimeCard), id);
                if (job.status !== 'done' || !job.has_video) return errorReply(400, 'job_not_ready', '任务尚未生成可保存的成片');
                const body = await readH3Json(request).catch(() => ({}));
                const meta = await persistH3Job(env, base, runtimeCard, job, cleanH3Character(body?.characterName || ''));
                if (meta.posterPending) background(ctx, persistH3Poster(env, base, runtimeCard, meta));
                return reply(h3JobDetails(job, meta));
            }
            if (method === 'DELETE' && !action) {
                await deleteH3JobEverywhere(env, base, runtimeCard, id);
                return reply({ deleted: true });
            }
        }

        const mediaPath = /^\/__h3\/media\/([A-Za-z0-9_-]{1,64})$/.exec(path);
        if (mediaPath && (method === 'GET' || method === 'HEAD')) {
            const kind = url.searchParams.get('kind') ?? 'video';
            if (kind !== 'video' && kind !== 'poster') return errorReply(400, 'invalid_media_kind', '媒体类型无效');
            return await h3ReadMedia(request, bucket, base, runtimeCard, mediaPath[1], kind, url.searchParams.get('download') === '1', redact);
        }
        return errorReply(404, 'not_found', '接口不存在');
    } catch (error) {
        if (error instanceof H3ApiError && error.status >= 400 && error.status <= 599) {
            return errorReply(error.status, error.code, error.message);
        }
        return errorReply(502, 'request_failed', '请求失败，请稍后重试');
    }
}

    h3.validateExternalUrl = assertSafeExternalImageUrl;
    h3.readProxyBody = read;
    return h3;
})();
// 油猴请求转发：复用视频服务的公网 HTTPS 检查和有上限的正文读取。
// 功能参考 MyRP v1.24.5（作者 chenyifeiai）。
async function handleUserscriptProxy(request, env, url) {
    if (request.method !== 'POST') return error('只接受 POST 请求', 405);
    if (!getSyncPassword(env)) return error('请先为站点配置同步密码', 403);
    if (!await isRequestAuthorized(request, env)) return error('请先登录站点同步', 401);
    if (isCrossSiteRequest(request, url)) return error('请从当前站点操作', 403);
    let options, headers;
    try {
        options = JSON.parse(decodeURIComponent(request.headers.get('x-rph-proxy-request') || ''));
        headers = new Headers(options.headers || []);
    } catch (_) { return error('转发请求格式无效', 400); }
    const targetUrl = value => {
        const target = handleH3.validateExternalUrl(value);
        if (target.origin === url.origin) throw createHttpError('不能转发到本站', 400);
        return target;
    };
    let target = targetUrl(options.url), method = String(options.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) return error('不支持这个请求方法', 400);
    for (const name of ['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'proxy-authorization']) headers.delete(name);
    if (!headers.has('content-type') && request.headers.has('content-type')) headers.set('content-type', request.headers.get('content-type'));
    let body = ['GET', 'HEAD'].includes(method) ? undefined : await handleH3.readProxyBody(request, 8 * 1024 * 1024);
    const signal = AbortSignal.timeout(30000);
    for (let redirects = 0; redirects <= 5; redirects++) {
        const upstream = await fetch(target.href, { method, headers, body, redirect: 'manual', signal });
        if ([301, 302, 303, 307, 308].includes(upstream.status) && upstream.headers.has('location')) {
            await upstream.body?.cancel();
            if (redirects === 5) throw createHttpError('转发地址重定向次数过多', 502);
            const next = targetUrl(new URL(upstream.headers.get('location'), target).href);
            if (next.origin !== target.origin) { headers.delete('authorization'); headers.delete('cookie'); }
            if ((upstream.status === 303 && method !== 'HEAD') || ([301, 302].includes(upstream.status) && method === 'POST')) {
                method = 'GET'; body = undefined; headers.delete('content-type');
            }
            target = next;
            continue;
        }
        const bytes = await handleH3.readProxyBody(upstream, 8 * 1024 * 1024);
        const details = { status: upstream.status, statusText: upstream.statusText, headers: [...upstream.headers], url: target.href };
        return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store',
            'x-rph-proxy-response': encodeURIComponent(JSON.stringify(details)) } });
    }
}
// 后台生成任务：站点只转交请求，模型凭据和正文不写入持久存储。
async function handleChatJobs(request, env, url) {
    const path = url.pathname.slice('/api/rp-chat-jobs'.length);
    if (!path || path === '/') {
        if (request.method !== 'GET') return error('只接受 GET 请求', 405);
        if (request.headers.has('x-rp-sync-password') && (!getSyncPassword(env) || !await isRequestAuthorized(request, env))) return error('同步密码错误', 401);
        return json({ ok: true, available: Boolean(env?.RP_CHAT_JOBS) });
    }
    if (!getSyncPassword(env)) return error('请先为站点配置同步密码', 403);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401);
    if (isCrossSiteRequest(request, url)) return error('请从当前站点操作', 403);
    const match = path.match(/^\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/stop)?$/i);
    if (!match) return error('任务地址无效', 404);
    const token = request.headers.get('x-rph-chat-token') || '';
    if (!/^[0-9a-f]{64}$/i.test(token)) return error('后台任务已失效，请重新发送', 401);
    if (!env?.RP_CHAT_JOBS) return error('站点未安装后台生成服务', 503);
    const method = request.method;
    if (match[2] ? method !== 'POST' : !['GET', 'POST'].includes(method)) return error('请求方法无效', 405);
    let body, metadata;
    if (method === 'POST' && !match[2]) {
        let options, headers;
        try {
            const raw = request.headers.get('x-rph-chat-request') || '';
            if (raw.length > 16384) return error('请求内容过长', 413);
            options = JSON.parse(decodeURIComponent(raw));
            headers = new Headers(options.headers);
        } catch (_) { return error('任务请求格式无效', 400); }
        if (Number(request.headers.get('content-length')) > 8 * 1024 * 1024) return error('请求内容超过 8 MB', 413);
        let target;
        try { target = handleH3.validateExternalUrl(options.url); } catch (_) { return error('API 地址必须是公网 HTTPS 地址', 400); }
        if (target.origin === url.origin) return error('不能请求本站', 400);
        const allowed = new Set(['authorization', 'content-type', 'accept', 'x-api-key', 'x-goog-api-key', 'api-key', 'anthropic-version', 'anthropic-beta', 'openai-organization', 'openai-project']);
        for (const name of [...headers.keys()]) if (!allowed.has(name)) headers.delete(name);
        metadata = encodeURIComponent(JSON.stringify({ url: target.href, headers: [...headers] }));
        body = request.body;
    }
    const id = env.RP_CHAT_JOBS.idFromName(`${url.origin}|${match[1].toLowerCase()}`);
    const target = new URL(match[2] ? '/stop' : '/', 'https://chat-job.internal');
    if (method === 'GET') target.search = url.search;
    return env.RP_CHAT_JOBS.get(id).fetch(target.href, { method, headers: { 'x-rph-chat-token': token, ...(metadata ? { 'x-rph-chat-request': metadata } : {}) }, body, duplex: 'half' });
}
async function handleApi(request, env, url, ctx) {
    const action = url.searchParams.get('action');
    if (action !== 'upload-part' && action !== 'fork-export-pack') return handleJsonApi(request, env, ctx);
    if (request.method !== 'POST') return error('Method not allowed.', 405);
    if (!await isRequestAuthorized(request, env)) return error('同步密码错误', 401, { authRequired: true });
    const handler = action === 'upload-part' ? handleUploadPart : handleForkExportPack;
    return handler(request, getBucket(env), url);
}

const APP_ASSET_PATH = /^assets\/(?:js\/[\w.-]+\.js|css\/[\w.-]+\.css)$/;
const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable';

async function appAssetVersion(path, checksum) {
    if (!/^[a-f0-9]{64}$/.test(checksum || '')) return '';
    // ui-components.js 在返回时才去掉倒计时。替换规则变了，即使 R2 原文件没变也要换地址。
    if (path === UPDATE_NOTICE_SCRIPT_PATH) {
        checksum = await sha256Text([checksum, UPDATE_NOTICE_COUNTDOWN_PATTERN, UPDATE_NOTICE_COUNTDOWN_REPLACEMENT].join('\n'));
    }
    return checksum.slice(0, 16);
}

async function matchesAppAsset(release, path, version) {
    if (!Array.isArray(release?.files)) return false;
    const file = release.files.find(file => file?.path === path);
    return file && version === await appAssetVersion(path, file.checksum);
}

async function versionAppHtml(html, current) {
    const files = current
        ? (Array.isArray(current.files) ? current.files : [])
        : Object.entries(BUNDLED_APP_ASSET_HASHES).map(([path, checksum]) => ({ path, checksum }));
    const versions = {};
    const scripts = {};
    for (const file of files) {
        if (!APP_ASSET_PATH.test(file?.path)) continue;
        const version = await appAssetVersion(file.path, file.checksum);
        if (!version) continue;
        versions[file.path] = version;
        if (file.path.startsWith('assets/js/')) scripts[file.path.slice('assets/js/'.length, -3)] = version;
    }
    // 1.9.8 逐个写入路径和时间戳，2.0.6 共用 stamp、按名字循环加载 JS。缺校验码时保留原地址。
    const direct = /((?:src|href)=")(assets\/(?:js|css)\/[\w.-]+\.(?:js|css))(?:\?v='\s*\+\s*(?:stamp|Date\.now\(\)|new Date\(\)\.getTime\(\))\s*\+\s*')?(?=")/g;
    html = html.replace(direct, (original, prefix, path) => versions[path] ? `${prefix}${path}?v=${versions[path]}` : original);
    if (!Object.keys(scripts).length) return html;
    return html.replace(/src="assets\/js\/'\s*\+\s*name\s*\+\s*'\.js\?v='\s*\+\s*stamp\s*\+\s*'"/g,
        () => `src="assets/js/' + name + '.js?v=' + (${JSON.stringify(scripts)}[name] || stamp) + '"`);
}

// 地址可能来自切换版本前打开的首页。只给实际内容与地址相符的完整响应长期缓存。
async function verifyAppAsset(request, response, path, version) {
    const bytes = await response.arrayBuffer();
    const actual = (await appAssetVersion(path, await sha256Bytes(bytes))).slice(0, version.length);
    const headers = new Headers(response.headers);
    headers.delete('etag');
    headers.delete('last-modified');
    headers.delete('content-length');
    headers.set('cache-control', version === actual ? IMMUTABLE_ASSET_CACHE : 'no-store');
    if (version === actual) {
        const etag = `"${version}"`;
        headers.set('etag', etag);
        if (request.headers.get('if-none-match') === etag) {
            return new Response(null, { status: 304, headers });
        }
    }
    return new Response(bytes, { headers });
}

async function serveStatic(request, env) {
    if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') {
        throw new Error('Missing ASSETS binding. Pages Advanced Mode requires env.ASSETS.fetch(request).');
    }
    const url = new URL(request.url);
    const pathname = url.pathname;
    const staticPath = normalizeStaticPath(pathname);
    const home = shouldInject(pathname);
    const version = url.searchParams.get('v') || '';
    // 覆盖层沿用打包脚本的 12 位哈希。切换部署时，旧地址也必须核对当前实际返回的内容。
    const overlay = pathname.startsWith('/DB/') && /^[a-f0-9]{12}$/.test(version);
    const versioned = request.method === 'GET' && (overlay || (APP_ASSET_PATH.test(staticPath) && /^[a-f0-9]{16}$/.test(version)));
    const bundled = versioned && (overlay || version === await appAssetVersion(staticPath, BUNDLED_APP_ASSET_HASHES[staticPath]));
    let response = null;
    let activeHome = null;

    // 内置文件地址已和内容绑定，在线更新也可以复用相同内容，不必再读 R2 清单。
    if (!bundled && staticPath && isAllowedAppUpdatePath(staticPath)) {
        try {
            const bucket = getBucket(env);
            const manifest = await getAppliedAppUpdateManifest(bucket).catch(() => null);
            const current = getActiveManifestCurrent(manifest);
            if (current) {
                // 首页加载途中刚切换版本时，旧地址仍可从保留的上一版取到相同内容。
                const previous = versioned && getRollbackManifestPrevious(manifest);
                const usePrevious = previous && !await matchesAppAsset(current, staticPath, version)
                    && await matchesAppAsset(previous, staticPath, version);
                const slot = usePrevious ? getStoredAppUpdateSlot(previous, 'previous') : getStoredAppUpdateSlot(current, 'current');
                const object = await bucket.get(getStoredAppUpdateKey(slot, staticPath));
                if (object) {
                    // 首页要注入覆盖层，不缓存；其他文件带 ETag，浏览器复查时内容没变就只回 304，不再重传。
                    const etag = home || versioned ? '' : object.httpEtag || '';
                    if (home) activeHome = current;
                    if (etag && request.headers.get('if-none-match') === etag) {
                        await object.body?.cancel?.();
                        response = new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-cache' } });
                    } else {
                        response = new Response(object.body, {
                            headers: {
                                'content-type': object.httpMetadata?.contentType || getContentType(staticPath),
                                'cache-control': etag ? 'no-cache' : 'no-store',
                                ...(etag ? { etag } : {})
                            }
                        });
                    }
                }
            }
        } catch (err) {
            console.warn('[RP App Update] Failed to read updated static file:', err);
        }
    }

    if (!response) {
        // 首页每次都要注入当前配置；带版本的资源要核对返回的原文。避免拿到旧缓存的 304。
        if (home || versioned) {
            const headers = new Headers(request.headers);
            for (const key of ['if-none-match', 'if-modified-since', 'range']) headers.delete(key);
            response = await env.ASSETS.fetch(new Request(request, { headers }));
        } else {
            response = await env.ASSETS.fetch(request);
        }
    }

    if (versioned && response.status === 200) response = await verifyAppAsset(request, response, staticPath, version);
    if (staticPath === UPDATE_NOTICE_SCRIPT_PATH && response.ok) return skipUpdateNoticeCountdown(response);
    const contentType = response.headers.get('content-type') || '';
    if (!home || !response.ok || !contentType.includes('text/html')) return response;
    const headers = new Headers(response.headers);
    for (const key of ['etag', 'last-modified', 'content-length']) headers.delete(key);
    headers.set('cache-control', 'no-store');
    const html = await versionAppHtml(await response.text(), activeHome);
    const appUpdateInfo = activeHome ? {
        tag: activeHome.upstreamTag || getStoredVersionRef(activeHome),
        appliedAt: Number(activeHome.appliedAt || 0)
    } : null;
    return new HTMLRewriter()
        .on('head', {
            element(element) {
                let mirrorBase = '';
                try { mirrorBase = getAppUpdateMirrorBase(env); } catch (_) { /* 地址配置无效时工坊不可用 */ }
                element.append(buildInjectedBootstrap(appUpdateInfo, mirrorBase, Boolean(mirrorBase && (env.CF_ACCOUNT_ID || env.CF_API_TOKEN))), { html: true });
            }
        })
        .on('button', updateNoticeButtonRewriter)
        .on('meta[name="rphub-presence-api"]', remotePingMetaRewriter)
        .on('meta[name="rphub-update-api"]', cloudBackupMetaRewriter)
        .transform(new Response(html, { headers }));
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        try {
            if (url.pathname === FEEDBACK_PATH) return await handleFeedback(request, env);
            if (url.pathname === IMAGE_API_PATH) return await handleImageRender(request, env);
            if (url.pathname === IMAGE_THUMB_API_PATH) return await handleImageThumbUpload(request, env);
            if (url.pathname === IMAGE_ADMIN_PATH || url.pathname.startsWith(IMAGE_ADMIN_PATH + '/')) {
                return await handleImageAdmin(request, env, url);
            }
            if (url.pathname === API_PATH) return await handleApi(request, env, url, ctx);
            if (url.pathname === '/api/rp-userscript-proxy') return await handleUserscriptProxy(request, env, url);
            if (url.pathname === '/api/rp-chat-jobs' || url.pathname.startsWith('/api/rp-chat-jobs/')) return await handleChatJobs(request, env, url);
            if (url.pathname === '/__h3' || url.pathname.startsWith('/__h3/')) return await handleH3(request, env, ctx, url);
        } catch (err) {
            return error(err instanceof Error ? err.message : 'Unexpected server error.', getErrorStatus(err));
        }
        return serveStatic(request, env);
    }
};
