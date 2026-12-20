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
