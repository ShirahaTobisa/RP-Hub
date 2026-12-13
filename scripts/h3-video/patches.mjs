// 上游 page/h3-video.js 要改的地方。patches：[原文或正则, 换成什么, 出现几处（默认 1）]，处数不对就停。
// texts：界面上的字照《界面文字规范》改成常见说法，[原文, 换成什么]，出现几处换几处。
// 发给模型的内容（提示词、检查提示、请求本身）不能动，port.mjs 会核对；所以「缺少六区块」这类会随「自动修复」发给模型的字保持上游原样。
export const patches = [
    // 抽屉建好后，把下拉框、勾选框换成和 RPH 一致的样子（Shadow DOM 里用不了 RPH 自己的组件）。
    ['  document.body.append(host);\n', '  document.body.append(host);\n  styleControls(ui);\n'],
    // 设置和记录不直接写 localStorage，换成插件自己的存储（随云同步走、卸载时清掉）；读同步密码那一处照旧。
    [/localStorage\./, 'store.', 20],
    ['return String(store.getItem(key) || "").trim();', 'return String(localStorage.getItem(key) || "").trim();'],
    // 读角色、聊天、世界书的接口由 head.js 提供，不挂在 window 上；导航入口和进行中的数量也交给 head.js。
    ['window.RPHubExternal', 'RPHubExternal', 5],
    ['  window.RPH_H3_OPEN = openDrawer;\n', '  h3.open = openDrawer;\n'],
    ['if (typeof window.RPH_H3_SET_BADGE === "function") window.RPH_H3_SET_BADGE(running);', 'if (typeof h3.setBadge === "function") h3.setBadge(running);'],
    // 聊天里的图：除了官方的图片卡片，也认测试版生图模块画的图片框。
    ['      card: ".generated-image-card"\n', '      card: ".generated-image-card, .rp-generated-image-frame"\n'],
    [', .magic-h3-inline-card, .generated-image-card, [data-rph-h3-btn]', ', .magic-h3-inline-card, .generated-image-card, .rp-generated-image-frame, [data-rph-h3-btn]', 2],
    ['const dialogueImageSelector = ".generated-image-card img, .has-user-images img";', 'const dialogueImageSelector = ".generated-image-card img, .rp-generated-image-frame img, .has-user-images img";'],
    ['image.closest(".generated-image-card") ? "构图插图" : "场景环境"', 'image.closest(".generated-image-card, .rp-generated-image-frame") ? "构图插图" : "场景环境"'],
    // 图片上的按钮不往正文里加文字（生图模块按正文文字认消息），字用样式画；图没加载完不显示。
    ['      button.innerHTML = FILM_ICON_SVG + "<span>动起来</span>";\n', '      button.innerHTML = FILM_ICON_SVG;\n'],
    ['    .magic-h3-img-btn svg{width:13px;height:13px;flex:none}\n', '    .magic-h3-img-btn svg{width:13px;height:13px;flex:none}\n    .magic-h3-img-btn::after{content:"生成视频"}\n'],
    // 划选后冒出来的按钮：上游的样式写了 display，盖过了 hidden，该藏的时候藏不住，补一条。
    ['    .magic-h3-selection-pill svg{width:13px;height:13px;flex:none}\n', '    .magic-h3-selection-pill svg{width:13px;height:13px;flex:none}\n    .magic-h3-selection-pill[hidden]{display:none}\n'],
    ['const hasSrc = Boolean(img && (img.currentSrc || img.getAttribute("src")));', 'const hasSrc = Boolean(img && (img.currentSrc || img.getAttribute("src")) && img.complete && img.naturalWidth > 0);'],
    // 图库的图要「图片管理」的登录 Cookie，先换一次；角色名两边都按同一个规则比。
    ['  async function prepareWorkspace() {\n    syncPresetToggleUi();\n', '  async function prepareWorkspace() {\n    syncPresetToggleUi();\n    void galleryAccess();\n'],
    ['      const response = await fetch("/image/api/library", { headers: { "x-rp-sync-password": readSitePassword() } });\n',
        '      await galleryAccess();\n      const response = await fetch("/image/api/library", { headers: { "x-rp-sync-password": readSitePassword() } });\n'],
    ['      if (!file && url) {\n        const image = await fetch(url.href, { redirect: "follow" });\n',
        '      if (!file && url) {\n        if (url.pathname.startsWith("/image/api/")) await galleryAccess();\n        const image = await fetch(url.href, { redirect: "follow" });\n'],
    ['galleryGroups.filter((group) => group.name === galleryCurrent)', 'galleryGroups.filter((group) => normalizeGalleryChar(group.name) === galleryCurrent)'],
    ['galleryGroups.some((group) => group.name === galleryCurrent && group.images.length)', 'galleryGroups.some((group) => normalizeGalleryChar(group.name) === galleryCurrent && group.images.length)', 2],
    // 不另开一个盯全页面的监听，用加载器节流过的「聊天行变了」事件。
    [/  scanDom\(document\.body\);\n  new MutationObserver\(\(records\) => \{[\s\S]*?\n  \}\)\.observe\(document\.body, \{ childList: true, subtree: true, attributes: true, attributeFilter: \["class", "src"\] \}\);\n/,
        '  scanDom(document.body);\n  ctx.events.on("chat-mutation", ({ dirtyRows }) => { for (const row of dirtyRows) scanDom(row); });\n'],
    // 打开页面时不主动连服务端，除非有还在生成的视频要接着查进度。
    ['  void refreshStatus();\n})();', '  if (Array.from(localJobs.values()).some(active)) void refreshStatus();\n})();'],
    // 确认框不用浏览器自带的。
    ['if (!ids.length || !confirm("删除选中的 " + ids.length + " 条任务及成片？")) return;', 'if (!ids.length || !await ask(ui, "删除视频", "将删除选中的 " + ids.length + " 个视频，删除后无法恢复。")) return;'],
    ['      if (!confirm(promptMsg)) return;\n', '      if (!await ask(ui, "删除视频", promptMsg)) return;\n'],
    // 模板：只改给人看的标题、标签、说明；思路、范例正文和参数是上游原样（port.mjs 会核对）。
    ...Object.entries({
        'official-ref2va-starter': ['官方范例（六段）', '可直接填入', '官方的六段式写法，带时间码、口型和声音分层，可以直接填进去看效果。'],
        'official-base-t2va-starter': ['官方范例（三段）', '可直接填入', '官方的三段式精简写法（约 1500 字），适合没有参考图、只有一张首帧图，或想快点出结果的时候。'],
        'intimate-asmr-lateral': ['亲密耳语', '亲密戏 · 无配乐', '侧面中近景，两个人的轮廓分得清；声音以呼吸和衣料摩擦为主，不加配乐。'],
        'sensual-high-pass': ['暖光氛围', '含蓄 · 容易过审', '用逆光剪影、指尖和眼神表现气氛，适合用会审核内容的 AI 接口时。'],
        'first-person-pov-whisper': ['第一人称', '第一人称 · 旁白', '镜头就是你的眼睛，对方贴近看着镜头；你说话或旁白时，画面里的人不张嘴。'],
        'rain-dialogue-srs': ['雨夜对话', '对白多', '对白多的戏：两人来回切镜头，台词短、说完就闭嘴，雨声分屋里屋外。'],
        'action-physics-chain': ['打戏', '动作', '把动作拆成起势、蓄力、出招、格挡、收势，衣摆和武器带惯性，有破空和碰撞声。'],
        'stylized-3d-arc': ['3D 奇幻一镜到底', '3D 动画 · 三段式', '3D 动画风格，镜头绕着人物一直拍，光和粒子照在脸和衣服上。']
    }).map(([id, [title, tag, desc]]) => [new RegExp(`id: "${id}",\\n      title: "[^"\\n]*",\\n      tag: "[^"\\n]*",\\n      desc: "[^"\\n]*",`),
        `id: "${id}",\n      title: "${title}",\n      tag: "${tag}",\n      desc: "${desc}",`])
];

// 上游 page/_worker.js 里 H3 一段要改的地方，写法同上。任务号按字符串处理（h3JobId 在 src/server/videos/head.js）。
export const serverPatches = [
    ['    if (!job || !Number.isSafeInteger(job.id) || job.id <= 0 || expectedId !== undefined && job.id !== expectedId || ![',
        '    const id = h3JobId(job?.id);\n    if (!id || expectedId !== undefined && id !== h3JobId(expectedId) || !['],
    ['    return {\n        id: job.id,\n        status: job.status,', '    return {\n        id,\n        status: job.status,'],
    // 先登记已存好的视频。封面独立补存，失败后再次查看任务或点保存时，仅重试缺失的封面。
    [/        let hasPoster = false;\n        if \(job\.has_poster\) \{[\s\S]*?\n        \}\n\n        const storedCtx =/, '        const storedCtx ='],
    ['            hasPoster,\n            videoKey:', '            hasPoster: false,\n            ...(job.has_poster ? { posterPending: true } : {}),\n            videoKey:'],
    ['            posterKey: hasPoster ? keys.poster : null,', '            posterKey: null,'],
    [`        // 其他 isolate 也可能在删除之后才写完。保留墓碑并回收迟到的写入。
        if (await isH3Deleted(bucket, id)) {
            await bucket.delete([keys.video, keys.poster, keys.meta, keys.ctx]);
            state(env).storage = null;
            throw h3Deleted();
        }`, `        await checkH3DeleteAfterWrite(env, id);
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
        await checkH3DeleteAfterWrite(env, id);`],
    [`    if (bucket && !meta && job.status === 'done' && job.has_video) {
        background(ctx, persistH3Job(env, base, card, job));
    }`, `    if (bucket && job.status === 'done' && job.has_video) {
        if (!meta) background(ctx, persistH3Job(env, base, card, job).then(saved => persistH3Poster(env, base, card, saved)));
        else if (meta.posterPending && job.has_poster) background(ctx, persistH3Poster(env, base, card, meta));
    }`],
    [`                if (saved) return reply(h3JobDetails(normalizeJob({ id, status: 'done' }), saved));`, `                if (saved) {
                    if (saved.posterPending) background(ctx, persistH3Poster(env, base, runtimeCard, saved));
                    return reply(h3JobDetails(normalizeJob({ id, status: 'done' }), saved));
                }`],
    [`                return reply(h3JobDetails(job, await persistH3Job(env, base, runtimeCard, job, cleanH3Character(body?.characterName || ''))));`,
        `                const meta = await persistH3Job(env, base, runtimeCard, job, cleanH3Character(body?.characterName || ''));
                if (meta.posterPending) background(ctx, persistH3Poster(env, base, runtimeCard, meta));
                return reply(h3JobDetails(job, meta));`],
    // 片库：按归档时间从新到旧排，补封面不改变归档时间。翻页记住「时间.任务号」，页尾那条删掉后也能接着往后。
    ['    const afterCursor = Number.isSafeInteger(options.cursor) && options.cursor > 0 ? options.cursor : null;', String.raw`    const cursor = /^(\d{1,15})\.([A-Za-z0-9_-]{1,64})$/.exec(options.cursor || '');
    const newestFirst = (aTime, aId, bTime, bId) => bTime - aTime || (aId < bId ? 1 : aId > bId ? -1 : 0);`],
    ['    const metaIds = new Set();\n', '    const metaIds = new Map();\n'],
    [String.raw`            const match = /^rp-h3\/jobs\/([1-9]\d*)\/(meta\.json|deleted|video\.mp4)$/.exec(object.key);
            if (!match) continue;
            const id = Number(match[1]);
            if (!Number.isSafeInteger(id)) continue;
`, String.raw`            const match = /^rp-h3\/jobs\/([A-Za-z0-9_-]{1,64})\/(meta\.json|deleted|video\.mp4)$/.exec(object.key);
            if (!match) continue;
            const id = match[1];
`],
    ['            else if (object.size) metaIds.add(id);', '            else if (object.size) metaIds.set(id, Number(object.customMetadata?.archivedAt) || new Date(object.uploaded || 0).getTime());'],
    ['    const allIds = [...metaIds].filter(id => !deletedIds.has(id)).sort((a, b) => b - a);',
        '    const allIds = [...metaIds].filter(([id]) => !deletedIds.has(id)).sort((a, b) => newestFirst(a[1], a[0], b[1], b[0])).map(([id]) => id);'],
    ['    const eligible = afterCursor ? allIds.filter(id => id < afterCursor) : allIds;', '    const eligible = cursor ? allIds.filter(id => newestFirst(Number(cursor[1]), cursor[2], metaIds.get(id), id) < 0) : allIds;'],
    ['    const hasMore = Boolean(lastScannedId && eligible.some(id => id < lastScannedId));', '    const hasMore = Boolean(lastScannedId && eligible.at(-1) !== lastScannedId);'],
    ['        nextCursor: hasMore ? lastScannedId : null', "        nextCursor: hasMore ? metaIds.get(lastScannedId) + '.' + lastScannedId : null"],
    ["            const rawCursor = Number(url.searchParams.get('cursor') || 0);", "            const rawCursor = url.searchParams.get('cursor') || '';"],
    ['                cursor: Number.isSafeInteger(rawCursor) && rawCursor > 0 ? rawCursor : null,', '                cursor: rawCursor,'],
    ['!body.ids.every(id => Number.isSafeInteger(id) && id > 0)', '!body.ids.every(id => h3JobId(id))'],
    ['            const ids = [...new Set(body.ids)];', '            const ids = [...new Set(body.ids.map(h3JobId))];'],
    // 路由里的任务号同理。
    [String.raw`        const jobPath = /^\/__h3\/api\/jobs\/([1-9]\d*)(?:\/(cancel|persist))?$/.exec(path);
        if (jobPath && Number.isSafeInteger(Number(jobPath[1]))) {
            const id = Number(jobPath[1]);
`, String.raw`        const jobPath = /^\/__h3\/api\/jobs\/([A-Za-z0-9_-]{1,64})(?:\/(cancel|persist))?$/.exec(path);
        if (jobPath) {
            const id = jobPath[1];
`],
    [String.raw`        const mediaPath = /^\/__h3\/media\/([1-9]\d*)$/.exec(path);
        if (mediaPath && Number.isSafeInteger(Number(mediaPath[1])) && (method === 'GET' || method === 'HEAD')) {`,
        String.raw`        const mediaPath = /^\/__h3\/media\/([A-Za-z0-9_-]{1,64})$/.exec(path);
        if (mediaPath && (method === 'GET' || method === 'HEAD')) {`],
    ['h3ReadMedia(request, bucket, base, runtimeCard, Number(mediaPath[1]), kind,', 'h3ReadMedia(request, bucket, base, runtimeCard, mediaPath[1], kind,'],
    // 规格下面那行说明：没有现成说明的档位用视频服务自带的（note），不把内部名字显示给用户。
    ['description: preferred?.description ?? fallback?.description ?? `${name}（${family}）`', 'description: preferred?.description ?? fallback?.description ?? (typeof raw.note === "string" ? raw.note.trim() : "")'],
    ['满血 768P', '768P', 6]
];

export const texts = [
    // 连接、口令
    ['role="status">正在连接 H3 服务…</p>', 'role="status">连接中…</p>'],
    ['hidden>重试连接</button>', 'hidden>重试</button>'],
    ['<label for="passphrase">站点访问口令</label>', '<label for="passphrase">访问密码</label>'],
    ['placeholder="请输入访问口令"', 'placeholder="请输入访问密码"'],
    ['type="submit">解锁</button>', 'type="submit">确定</button>'],
    ['<label for="h3-base-url">H3 接口地址</label>', '<label for="h3-base-url">接口地址</label>'],
    ['<label for="h3-card-code">H3 密钥 / 卡密</label>', '<label for="h3-card-code">卡密</label>'],
    ['placeholder="粘贴你的 H3 卡密（仅存当前浏览器）"', 'placeholder="请输入卡密"'],
    ['测试并保存', '保存'],
    ['"本地配置" : "服务端默认"', '"本机设置" : "站点默认"'],
    ['"未配置"', '"未设置"'],
    ['"请先填写 H3 接口地址。"', '"请输入接口地址。"'],
    ['"使用自定义 H3 接口地址时请填写对应的 H3 卡密。" : "请先粘贴 H3 卡密。"', '"请输入这个接口地址的卡密。" : "请输入卡密。"'],
    ['"连接验证通过，已保存至当前浏览器。"', '"已保存"'],
    ['"已清除本地配置，当前使用服务端默认配置。" : "已清除本地接口与卡密配置。"', '"已清除，改用站点默认的接口。" : "已清除"'],
    ['"请先配置 H3 接口与卡密"', '"请先填写接口地址和卡密"'],
    // 规格、提示词
    ['aria-label="H3 视频工作台"', 'aria-label="H3 视频"'],
    ['tabindex="-1">成片 <span', 'tabindex="-1">视频 <span'],
    ['<label for="preset">视频预设</label>', '<label for="preset">视频规格</label>'],
    ['"正在加载预设…"', '"加载中…"'],
    ['"当前没有可用的视频预设。"', '"暂无可用的视频规格"'],
    ['"当前预设支持的参考素材数量较少，请移除多余的参考图或音视频。"', '"参考素材超出这个规格的上限，请移除多余的。"'],
    ['"当前预设不支持 " + mismatch + " 秒，请切预设或拆 15 秒"', '"这个规格不支持 " + mismatch + " 秒，请换规格"'],
    ['"正在提交任务…"', '"提交中…"'],
    ['placeholder="描述画面、动作、运镜与声音，或点下方「AI 生成分镜」忠实转译当前剧情"', 'placeholder="描述画面、动作和声音，或点下方「AI 生成提示词」"'],
    ['✨ AI 生成分镜', 'AI 生成提示词'],
    ['AI 生成分镜', 'AI 生成提示词'],
    ['aria-label="AI 分镜模型"', 'aria-label="使用的模型"'],
    ['hidden>继续补全</button>', 'hidden>继续生成</button>'],
    ['hidden>按体检项自动修复</button>', 'hidden>自动修复</button>'],
    ['type="button">压缩字数</button>', 'type="button">缩短</button>'],
    ['aria-label="局部微调指令" placeholder="局部微调指令，如：把 Shot 3 改近景特写、雨下大一点"', 'aria-label="修改要求" placeholder="修改要求，如：第 3 个镜头改成近景特写"'],
    ['id="refine-apply" type="button">微调</button>', 'id="refine-apply" type="button">修改</button>'],
    ['<label>还原策略', '<label>还原程度'],
    ['<option value="strict">严格还原</option>', '<option value="strict">严格按原文</option>'],
    ['<option value="expand">电影扩写</option>', '<option value="expand">适度扩写</option>'],
    ['<option value="improvise">设定推演</option>', '<option value="improvise">自由发挥</option>'],
    ['<option value="auto">自动判断</option>', '<option value="auto">自动</option>'],
    ['<option value="pov">第一人称 POV</option>', '<option value="pov">第一人称</option>'],
    ['<option value="third">第三人称同框</option>', '<option value="third">第三人称</option>'],
    ['<label>对白策略', '<label>对白'],
    ['<option value="silent">纯氛围无对白</option>', '<option value="silent">无对白</option>'],
    ['<option value="short_drama">短剧近景</option>', '<option value="short_drama">短剧</option>'],
    ['<option value="intimate">氛围特写</option>', '<option value="intimate">特写</option>'],
    ['<label>目标总时长', '<label>总时长'],
    ['<option value="preset">跟随预设</option>', '<option value="preset">跟随规格</option>'],
    ['<option value="30">30 秒 · 1 部分</option>', '<option value="30">30 秒</option>'],
    ['<option value="60">60 秒 · 2 部分</option>', '<option value="60">60 秒（2 段）</option>'],
    ['<option value="90">90 秒 · 3 部分</option>', '<option value="90">90 秒（3 段）</option>'],
    ['<option value="120">120 秒 · 4 部分</option>', '<option value="120">120 秒（4 段）</option>'],
    ['<span>让分镜模型看图（需视觉模型，同次请求最多附带前 4 张参考图）</span>', '<span>把参考图发给 AI（需要能看图的模型，最多 4 张）</span>'],
    ['placeholder="聚焦哪一幕（可选，如：只拍她推门回头说最后一句话）"', 'placeholder="只拍哪一幕（可选），如：她推门回头说最后一句话"'],
    // 选消息
    ['hidden>恢复整条</button>', 'hidden>使用整条消息</button>'],
    ['"剧情来源：未选对话（可展开选取或直接设定推演）"', '"未选择消息"'],
    ['选对话', '选择消息'],
    ['type="button">+ 前 1 条</button>', 'type="button">加上一条</button>'],
    ['<span>带入角色外貌设定</span>', '<span>附带角色设定</span>'],
    ['<span>带入世界书</span>', '<span>附带世界书</span>'],
    ['<span>带入 RP-Hub 预设</span>', '<span>附带预设</span>'],
    ['"当前未能读取到 RP-Hub 预设列表"', '"读取预设失败"'],
    ['"已锁定划选片段（"', '"已选中文字（"'],
    ['"剧情来源：已选 "', '"已选 "'],
    ['" 条对话（#"', '" 条消息（#"'],
    ['"+ 加入选中对话插图 ("', '"添加所选消息里的图片 ("'],
    ['"含图"', '"有图"'],
    ['"请先选取对话、输入画面描述、划选剧情片段或添加参考图。"', '"请先选择消息、输入画面描述或添加参考图。"'],
    ['"已锁定划选剧情片段，可直接点「AI 生成提示词」精准拍这一幕。"', '"已选中这段文字，点「AI 生成提示词」继续。"'],
    // 角色形象
    ['角色视觉档案与三视图（可选，跨视频锁脸锁衣）', '角色形象（可选）'],
    ['"角色视觉档案与三视图（已锁定"', '"角色形象（已设置"'],
    ['aria-label="角色视觉档案" placeholder="英文视觉外貌、身高体格、默认服装与声线锚点，保存后跨视频自动复用"', 'aria-label="角色形象" placeholder="用英文写外貌、身材、常穿的衣服和声音特点，每次生成都会带上"'],
    ['type="button">从角色卡提炼</button>', 'type="button">从角色卡生成</button>'],
    ['aria-label="角色形态"', 'aria-label="造型"'],
    ['aria-label="新形态名" placeholder="新形态名（如：战损/礼服）"', 'aria-label="造型名称" placeholder="新造型名称，如：礼服"'],
    ['type="button">+ 形态</button>', 'type="button">添加造型</button>'],
    ['type="button">删形态</button>', 'type="button">删除造型</button>'],
    ['<span>进入角色自动载入三视图</span>', '<span>自动加入这套造型的图</span>'],
    ['type="button">载入本形态三视图</button>', 'type="button">加入参考图</button>'],
    ['"默认形态"', '"默认造型"'],
    ['"请点击一张图片绑定到「"', '"请选择一张图片作为「"'],
    ['"三视图超出当前预设图片上限，已优先载入前 "', '"参考图已达上限，只加入了前 "'],
    ['"已载入 " + ', '"已加入 " + '],
    [' + " 张三视图。"', ' + " 张图。"'],
    ['"本形态的三视图已在参考图中。"', '"这套造型的图已经在参考图里了。"'],
    ['"图库不可用，已绑定当前第一张公网参考图。"', '"图库不可用，已使用第一张参考图。"'],
    ['"图库不可用，请先添加公网参考图再绑定三视图。"', '"图库不可用，请先添加参考图。"'],
    ['"请先启用 R2 图库或添加公网参考图。"', '"图库不可用，请先添加参考图。"'],
    ['"当前角色没有可提炼的角色卡内容。"', '"这个角色的角色卡是空的。"'],
    ['"正在提炼角色视觉档案"', '"正在生成角色形象"'],
    ['"角色视觉档案已锁定。"', '"角色形象已保存。"'],
    // 分段
    ['type="button">✨ 先出中文分部大纲</button>', 'type="button">先生成中文大纲</button>'],
    ['aria-label="中文分部大纲" placeholder="可选：先生成中文分部大纲核对节奏与伏笔，再按大纲逐部展开英文导演协议"', 'aria-label="中文大纲" placeholder="可选：先看中文大纲，确认后再逐段生成提示词"'],
    ['"正在生成中文分部大纲"', '"正在生成中文大纲"'],
    ['"中文分部大纲已生成，可编辑后逐部展开。"', '"中文大纲已生成，可以修改后再生成提示词。"'],
    ['type="button">清空剧本</button>', 'type="button">清空</button>'],
    ['"分部剧本（共 " + count + " 部分）"', '"分段提示词（共 " + count + " 段）"'],
    ['"Part " + (index + 1) + " / " + count)', '"第 " + (index + 1) + " / " + count + " 段")'],
    ['"· " + lint.issues.length + " 项"', '"· " + lint.issues.length + " 个问题"'],
    ['add("载入整段 30s"', 'add("使用整段（30 秒）"'],
    ['add("载入前半 0–15s"', 'add("使用前半（0–15 秒）"'],
    ['add("载入后半 15–30s"', 'add("使用后半（15–30 秒）"'],
    ['add("重生成"', 'add("重新生成"'],
    ['"当前浏览器无法访问剪贴板。"', '"复制失败：浏览器不允许访问剪贴板"'],
    ['showNotice("已复制 Part " + (index + 1) + "。");', 'showNotice("已复制");'],
    ['"Part " + (partIndex + 1) + " 后半 15–30s"', '"第 " + (partIndex + 1) + " 段后半"'],
    ['"Part " + (partIndex + 2) + " 前半 0–15s"', '"第 " + (partIndex + 2) + " 段前半"'],
    ['"Part " + (partIndex + 2) + " 整段 30s"', '"第 " + (partIndex + 2) + " 段"'],
    ['"正在生成 Part " + (index + 1) + " / " + plan.partsCount', '"正在生成第 " + (index + 1) + " / " + plan.partsCount + " 段"'],
    ['"正在生成分镜"', '"正在生成提示词"'],
    ['"正在重生成 Part " + (index + 1)', '"正在重新生成第 " + (index + 1) + " 段"'],
    ['showNotice("Part " + (index + 1) + " 已重生成。")', 'showNotice("第 " + (index + 1) + " 段已重新生成。")'],
    ['"已生成 " + plan.partsCount + " 部分剧本" : "分镜已生成"', '"已生成 " + plan.partsCount + " 段提示词" : "提示词已生成"'],
    ['"（已自动清理 " + stripped + " 个未添加的参考标签，请核对后生成）。"', '"（已去掉 " + stripped + " 个没有对应素材的 @ 标记，请核对）。"'],
    ['"，确认无误即可点「生成视频」。"', '"，确认后点「生成视频」。"'],
    ['" 已完成的分部可在剧本中查看。"', '" 已完成的几段可以在分段提示词里查看。"'],
    ['"已停止生成分镜。"', '"已停止"'],
    ['"正在补全分镜" : "正在微调分镜"', '"正在继续生成" : "正在修改"'],
    ['"模型未返回可用的导演协议，请重试。"', '"AI 没有返回可用的提示词，请重试。"'],
    ['"已补全并生成全部 "', '"已生成全部 "'],
    [' + " 部分剧本。"', ' + " 段提示词。"'],
    ['"分镜已补全。" : "分镜已微调。"', '"已补全。" : "已修改。"'],
    ['"模型输出达到长度上限被截断（finish_reason: "', '"AI 的输出被截断了（"'],
    ['"），已保留草稿，可点「继续补全」或调大最大输出 Token。"', '"），草稿已保留，可以点「继续生成」。"'],
    ['"模型未返回可用的内容，请重试。"', '"AI 没有返回内容，请重试。"'],
    ['"超时（150 秒），请重试或切换独立快速模型。"', '"请求超时（150 秒），请重试或换一个更快的模型。"'],
    ['"第 5 张起仅传文字映射"', '"第 5 张起只发文字说明"'],
    ['"声景 · "', '"声音 · "'],
    // 附加要求、单独的 AI 接口
    ['<summary>自定义追加导演指令（可选）</summary>', '<summary>附加要求（可选）</summary>'],
    ['aria-label="自定义追加导演指令" placeholder="可选：补充画风偏好、镜头禁忌或固定口吻，自动追加到导演协议末尾"', 'aria-label="附加要求" placeholder="如：画风偏好、不想出现的镜头"'],
    ['独立分镜 API 设置（可选，默认复用 RP-Hub）', '单独的 AI 接口（可选）'],
    ['"独立分镜 API：已启用（"', '"单独的 AI 接口（"'],
    ['<span>启用独立分镜 API（绕过主聊天模型或跨域限制）</span>', '<span>使用单独的 AI 接口</span>'],
    ['<label for="custom-ai-url">API 基础地址</label>', '<label for="custom-ai-url">API 地址</label>'],
    ['<span>不发送 temperature（兼容推理模型）</span>', '<span>不发送 temperature</span>'],
    ['最大输出 Token（可选，留空由接口默认）', '最大输出 Token（可选）'],
    ['<span>经由站点服务端转发分镜请求（解决浏览器跨域 CORS）</span>', '<span>由站点转发请求</span>'],
    ['type="button">清空并复用 RP-Hub</button>', 'type="button">恢复默认</button>'],
    ['"已恢复复用 RP-Hub 聊天 API。"', '"已恢复默认"'],
    ['"已启用独立分镜 API，请填写 API 基础地址。"', '"请填写单独 AI 接口的 API 地址。"'],
    ['"已启用独立分镜 API，请填写模型名称。"', '"请填写单独 AI 接口的模型名称。"'],
    ['"请先在 RP-Hub 设置中填写聊天 API 地址，或在上方启用独立分镜 API。"', '"请先在设置里填写 API 地址，或使用单独的 AI 接口。"'],
    ['"聊天 API 基础地址无效，请检查设置。"', '"API 地址无效，请检查设置。"'],
    ['"请先在 RP-Hub 设置中选择聊天模型，或填写独立分镜模型。"', '"请先在设置里选择模型，或填写单独 AI 接口的模型。"'],
    ['"无法连接站点分镜转发接口，请稍后重试。"', '"站点转发失败，请稍后重试。"'],
    ['"无法直连聊天 API（常见原因为目标接口未开启浏览器跨域 CORS），可在「独立分镜 API 设置」启用站点转发或改填支持 CORS 的接口。"', '"连接 AI 接口失败。这个接口可能不允许网页直接调用，可以在「单独的 AI 接口」里打开「由站点转发请求」。"'],
    ['"（若当前模型不支持看图分镜，请取消勾选「让分镜模型看图」或切换支持视觉的模型。）"', '"（这个模型可能不支持看图，请关闭「把参考图发给 AI」或换模型。）"'],
    ['"分镜转发失败（HTTP "', '"站点转发失败（HTTP "'],
    ['"聊天 API 拒绝访问，请检查 API 密钥和模型权限。" : "聊天 API 需要授权，请填写 API 密钥。"', '"AI 接口拒绝访问，请检查 API 密钥和模型权限。" : "请填写 API 密钥。"'],
    ['"聊天 API 请求失败（HTTP "', '"AI 接口请求失败（HTTP "'],
    ['"聊天 API 返回错误："', '"AI 接口返回错误："'],
    ['<summary>最近一次分镜请求调试</summary>', '<summary>最近一次请求</summary>'],
    ['type="button">复制脱敏请求</button>', 'type="button">复制</button>'],
    ['"已复制脱敏请求。"', '"已复制"'],
    ['"proxy（站点转发）" : "direct（直连）"', '"站点转发" : "直连"'],
    ['"RP-Hub 启用预设不可用"', '"预设读取失败"'],
    // 参考素材
    ['<span class="field-label">参考图（点图下标签可切用途）</span>', '<span class="field-label">参考图</span>'],
    ['"点击切换参考图用途"', '"点击切换用途"'],
    ['hidden>+ 角色头像</button>', 'hidden>角色头像</button>'],
    ['hidden>+ 我的头像</button>', 'hidden>我的头像</button>'],
    ['aria-expanded="false">+ 图库选图</button>', 'aria-expanded="false">从图库选择</button>'],
    ['id="photo-label">从相册选图<input id="photos" type="file" accept="image/*" multiple aria-label="从相册选图">', 'id="photo-label">上传图片<input id="photos" type="file" accept="image/*" multiple aria-label="上传图片">'],
    ['"已达到当前预设的参考图上限（"', '"参考图已达上限（"'],
    ['"已添加至当前预设的图片上限。"', '"参考图已达上限，多出的没有添加。"'],
    ['"暂无可选图片。"', '"暂无图片"'],
    ['"点图可连续多选或取消，选完点「完成」"', '"可多选，选完点「完成」"'],
    ['" 张（点图可连续多选或取消）"', '" 张，可多选"'],
    ['"当前站点未启用 R2 图库"', '"图库不可用"'],
    ['"正在加载图库…"', '"加载中…"'],
    ['"H3 未返回参考素材。"', '"上传参考素材失败。"'],
    ['<summary>高级参数与参考音视频</summary>', '<summary>更多设置</summary>'],
    ['<label for="opt-seconds">视频时长（秒）</label>', '<label for="opt-seconds">时长</label>'],
    ['<option value="">预设默认</option>', '<option value="">默认</option>'],
    ['<option value="true">开启补帧</option>', '<option value="true">开启</option>'],
    ['<option value="false">关闭补帧</option>', '<option value="false">关闭</option>'],
    ['<label for="opt-steps">采样步数</label>', '<label for="opt-steps">步数</label>'],
    ['placeholder="预设默认">', 'placeholder="默认">'],
    ['"采样步数需为 1–100 的整数。"', '"步数要填 1–100 的整数。"'],
    ['参考视频（≤ 64 MB）', '参考视频（最大 64 MB）'],
    ['id="ref-video-label">添加参考视频<input id="ref-video-input" type="file" accept="video/*" aria-label="添加参考视频">', 'id="ref-video-label">上传视频<input id="ref-video-input" type="file" accept="video/*" aria-label="上传视频">'],
    ['参考音频 / 声线（≤ 40 MB）', '参考音频（最大 40 MB）'],
    ['id="ref-audio-label">添加参考音频<input id="ref-audio-input" type="file" accept="audio/*" aria-label="添加参考音频">', 'id="ref-audio-label">上传音频<input id="ref-audio-input" type="file" accept="audio/*" aria-label="上传音频">'],
    // 提交、视频列表
    ['"正在提交 H3 视频任务…"', '"提交中…"'],
    ['"任务已提交，正在后台生成。"', '"已提交，正在生成。"'],
    ['"超分任务已提交，正在后台生成。"', '"已提交，正在生成。"'],
    ['"已恢复提示词与已知规格（旧归档不含原始参考素材或步数，可按需补充）。"', '"已填入提示词和规格，参考素材需要重新添加。"'],
    ['"已用尾帧作为 @图片1 载入 " + nextSeg.label + "。"', '"已把最后一帧设为 @图片1，接着拍" + nextSeg.label + "。"'],
    ['"已截取视频画面作为 @图片1，可继续编写下一幕剧情。"', '"已把当前画面设为 @图片1，可以接着写下一段。"'],
    ['"视频已生成 · 点击观看"', '"视频已生成，点击查看"'],
    ['type="button">全部成片</button>', 'type="button">全部</button>'],
    ['type="button">全选当前</button>', 'type="button">全选</button>'],
    ['type="button">删除选中</button>', 'type="button">删除</button>'],
    ['这里会显示进行中的任务和已保存的成片。', '暂无视频'],
    ['加载更多成片', '加载更多'],
    ['"已归档 " + lower + data.totalCount + " 条成片 · 视频占用 "', '"共 " + lower + data.totalCount + " 个视频，占用 "'],
    ['"最近一批归档中暂无「" + libraryFilterChar + "」的成片，可点下方继续扫描更早记录。"', '"最近的视频里没有「" + libraryFilterChar + "」的，可以点下方继续找。"'],
    ['"暂无匹配结果，可点下方继续扫描更早记录。" : "未找到匹配的任务或成片。"', '"暂无匹配结果，可以点下方继续找。" : "暂无匹配结果"'],
    ['"继续查找该角色更早成片" : libraryQuery ? "继续搜索更早成片"', '"继续查找" : libraryQuery ? "继续查找"'],
    ['"正在删除选中的任务…"', '"删除中…"'],
    ['res?.warning || "已删除。"', 'res?.warning || "已删除"'],
    ['"当前没有可用的超分预设。"', '"暂无可用的高清放大规格"'],
    ['"正在上传成片以进行超分…"', '"正在上传视频…"'],
    ['"无法读取成片（HTTP "', '"读取视频失败（HTTP "'],
    ['"超分视频最大为 64 MB。"', '"要放大的视频最大 64 MB。"'],
    ['"已保存到 R2。" : "已取消该任务。"', '"已保存" : "已取消"'],
    ['|| "视频任务";', '|| "视频";'],
    ['"已存 R2"', '"已保存"'],
    ['展开全文', '展开'],
    ['actionButton("存到 R2"', 'actionButton("保存"'],
    ['actionButton("截帧续拍"', 'actionButton("从这一帧接着拍"'],
    ['actionButton("尾帧接拍下一段"', 'actionButton("接着拍下一段"'],
    ['actionButton("超分"', 'actionButton("高清放大"'],
    ['actionButton("再来一条"', 'actionButton("再做一个"'],
    // 聊天里的入口
    ['"用这条剧情生成 H3 视频"', '"用这条消息生成视频"'],
    ['"用这条消息生成 H3 视频"', '"用这条消息生成视频"'],
    ['"用这张插图生成 H3 视频"', '"用这张图生成视频"'],
    ['"用这张图生成 H3 视频"', '"用这张图生成视频"'],
    ['"<span>拍选中片段</span>"', '"<span>生成视频</span>"'],
    // 回复里附带视频提示词（「H3 视频分镜」预设，默认关着；预设的名字和正文是上游原样，不能改）
    ['<span class="preset-toggle-title">随文高光分镜（RP-Hub 预设）</span>', '<span class="preset-toggle-title">回复里附带视频提示词</span>'],
    ['<span class="hint">默认关闭；开启后仅在动作/情感高光时附带分镜卡</span>', '<span class="hint">剧情有画面感时，回复末尾多一张卡片，点开就能生成视频</span>'],
    ['aria-label="随文高光分镜开关"', 'aria-label="回复里附带视频提示词"'],
    ['"已开启「H3 视频分镜」预设：高光剧情末尾会自动附带分镜卡。" : "已关闭「H3 视频分镜」预设。"', '"已开启，预设里多了一条「H3 视频分镜」。" : "已关闭"'],
    ['"<span>本幕高光分镜</span>"', '"<span>视频提示词</span>"'],
    ['"打开工作台确认"', '"生成视频"'],
    ['"已带入本幕高光分镜与参考图，确认无误即可点「生成视频」。"', '"已填入提示词和参考图，确认后点「生成视频」。"'],
    // 提示词格式、亲密戏、一键修改、模板
    ['type="button">防呆滞/闭嘴</button>', 'type="button">人物更生动</button>'],
    ['type="button">强运镜</button>', 'type="button">加强运镜</button>'],
    ['type="button">升声景</button>', 'type="button">加强声音</button>'],
    ['<option value="3d_stylized">3D 风格化</option>', '<option value="3d_stylized">3D 动画</option>'],
    ['<label>输出协议', '<label>提示词格式'],
    ['<option value="six">六区块导演（默认）</option>', '<option value="six">六段详细版（默认）</option>'],
    ['<option value="base">H3 官方精简三段</option>', '<option value="base">三段精简版</option>'],
    ['<option value="cn">中文直出分镜</option>', '<option value="cn">中文版</option>'],
    ['<label>亲密尺度', '<label>亲密戏'],
    ['<option value="auto">随正文忠实保留</option>', '<option value="auto">跟随原文</option>'],
    ['<option value="artistic">唯美张力（高过审）</option>', '<option value="artistic">含蓄（更容易过审）</option>'],
    ['<option value="explicit">直白写实（NSFW 锁）</option>', '<option value="explicit">直白</option>'],
    ['type="button">从参考图提取档案</button>', 'type="button">从参考图生成</button>'],
    ['<summary>精选 H3 镜头配方（官方/社区实测 · 8 套）</summary>', '<summary>模板（8 套）</summary>'],
    ['"」官方范例（支持直接体检、修改或撤销）。"', '"」。"'],
    ['"」参数与导演思路，点「AI 生成提示词」即可套用。"', '"」，点「AI 生成提示词」继续。"'],
    ['"套用思路"', '"套用"'],
    ['"请先添加至少 1 张参考图或载入三视图后再提取视觉档案。"', '"请先添加参考图。"'],
    ['"正在从参考图提取视觉档案"', '"正在生成角色形象"'],
    ['"已从参考图锁定视觉档案（后续可关闭看图，直接用纯文本无审查模型写分镜）。"', '"角色形象已保存，之后可以不用把参考图发给 AI 了。"'],
    ['"当前参考图已达预设上限（" + limit + " 张），已优先保留已有参考图（未载入三视图）。"', '"参考图已达上限（" + limit + " 张），这套造型的图没有加入。"'],
    ['"已优先保留已有参考图，并补入 " + loaded.length + " 张三视图（已达预设 " + limit + " 张上限）。"', '"已加入 " + loaded.length + " 张图，参考图已达上限（" + limit + " 张）。"'],
    ['"请重新选择参考素材（切换账号或旧记录缺少源文件）。"', '"请重新添加参考素材。"'],
    ['"参考素材超出大小限制（最大 "', '"参考素材太大（最大 "'],
    // AI 回复不完整、被拒绝
    ['"分镜流式响应异常中断（数据片段不完整），已拒绝不完整结果，请重试。"', '"AI 的回复中途断了，内容不完整，请重试。"'],
    ['"分镜流式响应异常中断（未收到结束标记），已拒绝不完整结果，请重试。"', '"AI 的回复中途断了，内容不完整，请重试。"'],
    ['"上游流式接口返回错误"', '"AI 接口返回错误"'],
    ['"分镜生成异常结束（finish_reason: " + finishReason + "），已拒绝不完整结果，请重试。"', '"AI 的回复异常结束（" + finishReason + "），内容不完整，请重试。"'],
    ['"当前模型拒绝了此次请求（已保留原提示词未覆盖）。可切至「唯美张力（高过审）」、改用独立无审查分镜 API，或先用「从参考图提取档案」后改纯文本模型生成。"',
        '"AI 拒绝了这次请求，原来的提示词没有改动。可以把「亲密戏」改成「含蓄」，换一个不审核内容的 AI 接口，或者先点「从参考图生成」存好角色形象，再换成不看图的模型。"'],
    // 提交没确认时不重复扣次数
    ['"上次页面刷新或中断时下单结果未返回，已保留原幂等键防重复扣费"', '"上次提交时页面刷新或中断了，结果还没确认；再提交不会重复扣次数"'],
    ['"上次提交结果未确认，已保留原幂等键防重复扣费"', '"上次提交的结果还没确认；再提交不会重复扣次数"'],
    ['"读取待确认付费提交记录失败（"', '"读取待确认的提交记录失败（"'],
    ['"付费任务幂等键持久化失败（" + detail + "）：刷新或关闭页面后无法自动防重复扣费，请清理浏览器存储空间。"', '"提交记录保存失败（" + detail + "）：刷新或关闭页面后再提交可能重复扣次数，请清理浏览器存储空间。"'],
    ['"已自动找回 " + recovered + " 条未确认的付费任务（未重复扣费）。"', '"已找回 " + recovered + " 个之前没确认的视频，没有重复扣次数。"'],
    ['"该待确认提交属于其他 H3 接口或卡密，请切回原配置后再恢复。"', '"这次提交用的是另一个接口或卡密，请换回去再恢复。"'],
    ['"正在使用原幂等键查询并恢复任务…"', '"正在查询上次的提交…"'],
    ['"该任务此前已被删除，已清理待确认记录。"', '"这个视频之前已经删除，记录已清掉。"'],
    ['"已通过原幂等键恢复此前提交的任务（未重复扣费）。"', '"已找回上次提交的视频，没有重复扣次数。"'],
    ['"已通过原幂等键恢复超分任务（未重复扣费）。"', '"已找回上次提交的高清放大，没有重复扣次数。"'],
    ['"超分任务（待确认）"', '"高清放大（待确认）"'],
    ['"视频任务") + "（待确认）"', '"视频") + "（待确认）"'],
    ['"其他配置"', '"其他卡密"'],
    ['"防重扣待确认"', '"待确认"'],
    ['"该待确认提交属于其他 H3 接口/卡密"', '"这次提交用的是另一个接口或卡密"'],
    ['"，请切回原配置后恢复，避免重复扣费。"', '"，请换回去再恢复，以免重复扣次数。"'],
    ['"提交结果未确认，已持久化原幂等键，点击恢复不会重复扣费。"', '"提交结果还没确认，点「恢复」不会重复扣次数。"'],
    ['"正在恢复…" : "查询/续交（同幂等键）"', '"恢复中…" : "恢复"'],
    ['"放弃记录"', '"放弃"'],
    ['"检测到同参数未确认提交，沿用原幂等键防止重复扣费…"', '"上次同样的提交还没确认，这次不会重复扣次数…"'],
    ['"正在使用原幂等键恢复/提交 H3 视频任务…"', '"正在恢复上次的提交…"'],
    ['"（已持久化幂等键防重复扣费，刷新或重试将自动沿用原单号。）"', '"（再点一次或刷新后重试，不会重复扣次数。）"'],
    // 本机记录、保存到云端、换了卡密
    ['"读取本地任务历史失败（" + hadError + "），部分旧记录未能恢复。"', '"读取视频记录失败（" + hadError + "），部分旧记录没有恢复。"'],
    ['"浏览器本地存储空间不足，已精简已归档旧任务缓存以优先保住进行中与未归档任务。"', '"浏览器存储空间不足，已清掉一部分已保存视频的本机记录，正在生成和还没保存的不受影响。"'],
    ['"本地任务历史写入失败（" + detail + "）：当前会话仍会追踪进度，但刷新页面可能丢失未归档记录，请及时清理存储空间或归档到 R2。"',
        '"视频记录保存失败（" + detail + "）：现在还能看到进度，但刷新页面后还没保存的视频可能找不到，请清理浏览器存储空间，或先把视频保存好。"'],
    ['"上游视频已过期，无法归档到 R2"', '"视频服务那边的视频已过期，无法保存"'],
    ['"归档失败"', '"保存失败"'],
    ['"R2 归档失败："', '"保存失败："'],
    ['archiveFailed ? "重试归档 R2" : "存到 R2"', 'archiveFailed ? "重新保存" : "保存"'],
    ['"任务 " + id + " 属于其他 H3 配置，仅从本地记录移除"', '"视频 " + id + " 用的是另一个接口或卡密，只删了本机记录"'],
    ['"R2 归档已删除，上游删除失败"', '"已删除保存的视频，视频服务那边没删掉"'],
    ['"R2 归档已删除，但上游任务删除失败"', '"已删除保存的视频，视频服务那边没删掉"'],
    ['"R2 归档已删除，但上游任务删除失败（" + error.message + "），可重试删除上游。"', '"已删除保存的视频，但视频服务那边没删掉（" + error.message + "），可以再点一次删除。"'],
    ['" 条删除失败："', '" 个删除失败："'],
    ['"已删除 " + deletedCount + " 条。"', '"已删除 " + deletedCount + " 个。"'],
    ['"该任务属于其他 H3 接口或卡密，请切回原配置后再" + (action === "cancel" ? "取消。" : "归档。")', '"这个视频用的是另一个接口或卡密，请换回去再" + (action === "cancel" ? "取消。" : "保存。")'],
    ['"该任务属于其他 H3 接口/卡密，仅从本地记录移除（不会删除原账号的上游任务），确认移除？"', '"这个视频用的是另一个接口或卡密，只会删除本机记录。"'],
    ['"删除这条任务及已保存的成片？"', '"删除后无法恢复。"'],
    ['"已从本地移除该条记录（原账号的上游任务未改动）。"', '"已删除本机记录。"'],
    ['"该任务属于其他 H3 接口/卡密"', '"这个视频用的是另一个接口或卡密"'],
    ['"，请切回原配置后查询、取消或归档。"', '"，请换回去再查看、取消或保存。"']
];
