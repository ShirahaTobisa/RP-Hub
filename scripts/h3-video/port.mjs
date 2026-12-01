// 把上游（houssetkrier-collab/rp）的 H3 视频改编成测试版的工坊插件和外壳服务端。
// 用法：node scripts/h3-video/port.mjs <上游仓库的本地克隆目录> [page|server]
// 生成 src/DB/modules/h3-video/upstream.js 和 src/server/videos/upstream.js，之后运行 npm run build:modules。
// 末尾写 page 或 server 就只生成那一边：页面（插件）走工坊更新，服务端要发新的测试版才生效，两边可以不同步跟。
// 上游改了写法、某条补丁对不上时会停下来说是哪一条，照新写法改 patches.mjs 里那一条再跑。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patches, serverPatches, texts } from './patches.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const [upstream, part] = process.argv.slice(2);
if (!upstream) throw new Error('用法：node scripts/h3-video/port.mjs <上游克隆目录> [page|server]');
const read = (file) => fs.readFileSync(path.join(upstream, file), 'utf8').replace(/\r\n/g, '\n');
const write = (file, text) => fs.writeFileSync(path.join(root, file), text);

function slice(source, from, to, label) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    if (start < 0 || end < 0) throw new Error('上游结构变了，找不到：' + label);
    return source.slice(start, end);
}

function patch(source, list) {
    for (const [find, replace, times = 1] of list) {
        const pattern = typeof find === 'string' ? null : new RegExp(find.source, find.flags.replace('g', '') + 'g');
        const found = pattern ? [...source.matchAll(pattern)].length : source.split(find).length - 1;
        if (found !== times) throw new Error(`补丁对不上（找到 ${found} 处，应为 ${times} 处）：${String(find).slice(0, 90)}`);
        source = pattern ? source.replace(pattern, () => replace) : source.split(find).join(replace);
    }
    return source;
}

// 服务端：_worker.js 里从「// H3 视频认证」到 export default 之前。
if (part !== 'page') {
    const server = patch(slice(read('page/_worker.js'), '// H3 视频认证', '\nexport default {', '服务端的 H3 一段').trimEnd() + '\n', serverPatches);
    if (!server.includes('async function h3(request, env, ctx, url)')) throw new Error('上游结构变了：找不到 h3 入口');
    write('src/server/videos/upstream.js', server);
    console.log(`已生成服务端 ${server.split('\n').length} 行`);
}
if (part === 'server') process.exit();

// 页面：适配器里读角色、聊天、世界书、预设的几个函数和「H3 视频分镜」预设的开关（h3Preset），加上 h3-video.js 全文；只给后者打补丁。
const readers = slice(read('page/adapter/rp-hub-v2.js'), '    const H3_PRESET_NAME = ', '    const h3Context = {', '适配器里的读取函数和预设开关');
let page = patch(read('page/h3-video.js'), patches);
const missing = [];
for (const [find, replace] of texts) {
    if (!page.includes(find)) missing.push(find);
    page = page.split(find).join(replace);
}
if (missing.length) throw new Error('界面文字对不上：\n' + missing.join('\n'));

// 发给模型的内容要和上游一字不差：下面这些函数整段原样保留，带这些字样的行也不能变。哪条补丁碰到了就停下来。
const SAME_FUNCTIONS = ['resolvePlanDuration', 'mentionFor', 'hasSceneDescription', 'stripBalancedPanelDivs', 'stripRpNoise', 'rpPlainText',
    'extractStatusAnchors', 'cleanRpText', 'presetAspect', 'directorFidelityRule', 'buildDirectorSystemPrompt', 'buildCompilationInput',
    'cleanCompiledPrompt', 'sanitizeOutOfRangeMentions', 'splitSubParts', 'directorSection', 'parseDirectorPrompt', 'lintDirectorPrompt',
    'isDirectorPrompt', 'summarizeJobContinuity', 'prepareVisionImages', 'partInput', 'formatDialogue',
    'detectPromptRefusal', 'isH3BasePrompt', 'parseDirectorShots', 'parseShotTimestampSec'];
const SAME_LINES = /clinical visual continuity analyst|Extract an objective visual Subject Bible|\$\("#refine-(?:liveness|camera|audio)"\)|Seamlessly continue the truncated|Apply the requested local edit|从以下草稿的截断处|仅修复这些体检项|压缩重复描述至建议字数|仅润色已有中文台词|Distill this character card|写一份供导演核对|每部分 30 秒|承接上一幕画面|<Subject 1> \(@图片1\)|Use @图片1 as the opening|"参考图 " \+ mention|role: "system", content: system|temperature: \{ strict|body = \{ model: result\.model|body: JSON\.stringify\(useProxy/;
function functionSource(source, name) {
    const start = source.search(new RegExp('\\n  (?:async )?function ' + name + '\\('));
    if (start < 0) throw new Error('找不到函数：' + name);
    const firstLine = source.slice(start, source.indexOf('\n', start + 1));
    return firstLine.trimEnd().endsWith('}') ? firstLine : source.slice(start, source.indexOf('\n  }\n', start) + 5);
}
const original = read('page/h3-video.js').split('window.RPHubExternal').join('RPHubExternal');
for (const name of SAME_FUNCTIONS) {
    if (functionSource(original, name) !== functionSource(page, name)) throw new Error('发给模型的内容和上游不一样了：函数 ' + name);
}
for (const line of original.split('\n')) {
    if (SAME_LINES.test(line) && !page.includes('\n' + line + '\n')) throw new Error('发给模型的内容和上游不一样了：' + line.trim().slice(0, 90));
}
// 「H3 视频分镜」预设的正文开了以后每次聊天都带着，同样一字不改。
const presetText = (source) => slice(source, '  const DEFAULT_RPHUB_PRESET = [', '].join("\\n");', '预设正文');
if (presetText(original) !== presetText(page)) throw new Error('发给模型的内容和上游不一样了：H3 视频分镜预设的正文');
// 模板里给人看的只有标题、标签、说明三行，其余（思路、范例正文、参数）同样一字不改。
const recipes = (source) => slice(source, '  const H3_PROMPT_RECIPES = [', '\n  ];\n', '模板').replace(/\n      (?:title|tag|desc): "[^"\n]*",/g, '');
if (recipes(original) !== recipes(page)) throw new Error('发给模型的内容和上游不一样了：模板的思路或范例正文');
write('src/DB/modules/h3-video/upstream.js', readers + page);
console.log(`已生成页面 ${(readers + page).split('\n').length} 行。接着运行 npm run build:modules`);
