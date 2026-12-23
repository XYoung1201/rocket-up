/**
 * 生成背景音乐曲库清单：扫描 music 目录下的 起飞前 / 飞行中 / 入轨后 子文件夹，写出 playlist.json。
 *   node scripts/music-playlist.mjs [目录，默认 apps/web/public/music]
 * 曲目可能受版权保护，music 目录已加入 .gitignore，不随仓库分发。
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'apps/web/public/music');
const ext = /\.(ogg|oga|mp3|m4a|aac|wav|flac|opus|webm)$/i;
if (!fs.existsSync(dir)) {
  console.error(`未找到 ${dir}，请先建立 起飞前 / 飞行中 / 入轨后 子文件夹并放入音频。`);
  process.exit(1);
}
const out = {};
for (const phase of ['起飞前', '飞行中', '入轨后']) {
  const sub = path.join(dir, phase);
  out[phase] = fs.existsSync(sub)
    ? fs.readdirSync(sub).filter((f) => ext.test(f)).sort((a, b) => a.localeCompare(b, 'zh')).map((f) => `${phase}/${f}`)
    : [];
}
fs.writeFileSync(path.join(dir, 'playlist.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`已写出 ${path.join(dir, 'playlist.json')}：` + Object.entries(out).map(([k, v]) => `${k} ${v.length} 首`).join('，'));
