import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const logoDir = path.join(root, 'public/images/logos');
const fontDir = path.join(root, 'public/fonts');
await fs.mkdir(logoDir, { recursive: true });
await fs.mkdir(fontDir, { recursive: true });

const slugs = {
  openai: 'openai', anthropic: 'anthropic', googlegemini: 'googlegemini', midjourney: 'midjourney',
  cursor: 'cursor', perplexity: 'perplexity', githubcopilot: 'githubcopilot', spotify: 'spotify',
  youtube: 'youtube', vk: 'vk', discord: 'discord', steam: 'steam', xbox: 'xbox', telegram: 'telegram',
  canva: 'canva', capcut: 'capcut', notion: 'notion', figma: 'figma'
};
const report = [];
for (const [key, slug] of Object.entries(slugs)) {
  try {
    const res = await fetch(`https://cdn.jsdelivr.net/npm/simple-icons@16/icons/${slug}.svg`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    let svg = await res.text();
    svg = svg.replace(/<svg /, '<svg fill="#ffffff" ');
    await fs.writeFile(path.join(logoDir, key + '.svg'), svg);
    report.push(key + ': ok');
  } catch (e) { report.push(key + ': FAIL ' + e.message); }
}
console.log(report.join('\n'));

const families = [
  ['Unbounded', [500, 600, 700, 800]],
  ['Manrope', [400, 500, 600, 700, 800]],
  ['JetBrains Mono', [500, 700]],
];
const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
let cssOut = '';
for (const [family, weights] of families) {
  const q = family.replace(/ /g, '+') + ':wght@' + weights.join(';');
  const res = await fetch(`https://fonts.googleapis.com/css2?family=${q}&display=swap`, { headers: { 'User-Agent': ua } });
  const css = await res.text();
  const blocks = css.split('/*').slice(1);
  for (const raw of blocks) {
    const subset = raw.slice(0, raw.indexOf('*/')).trim();
    if (!['cyrillic', 'latin'].includes(subset)) continue;
    const block = '/*' + raw;
    const urlMatch = block.match(/src:\s*url\((https:[^)]+\.woff2)\)/);
    const weight = block.match(/font-weight:\s*(\d+)/)?.[1];
    const style = block.match(/font-style:\s*(\w+)/)?.[1] || 'normal';
    if (!urlMatch || !weight) continue;
    const file = `${family.toLowerCase().replace(/ /g, '-')}-${weight}-${subset}.woff2`;
    const bin = await fetch(urlMatch[1]);
    await fs.writeFile(path.join(fontDir, file), Buffer.from(await bin.arrayBuffer()));
    cssOut += `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;src:url('/fonts/${file}') format('woff2');}\n`;
  }
}
await fs.writeFile(path.join(root, 'public/css/fonts.css'), cssOut);
console.log('fonts css lines:', cssOut.split('\n').length - 1, 'files:', (await fs.readdir(fontDir)).length);
