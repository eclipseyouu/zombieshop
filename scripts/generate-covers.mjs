import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { products, categories } from '../src/seed-data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'img', 'covers');
fs.mkdirSync(OUT_DIR, { recursive: true });

const BADGES = { hit: 'ХИТ ПРОДАЖ', new: 'НОВИНКА', sale: 'ВЫГОДА' };

function esc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wrap(text, maxChars) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

function initials(title) {
  return String(title)
    .split(/\s+/)
    .filter((w) => /[A-Za-zА-Яа-я0-9]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

function shade(hex, factor) {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = Math.min(255, Math.round(((n >> 16) & 255) * factor));
  const g = Math.min(255, Math.round(((n >> 8) & 255) * factor));
  const b = Math.min(255, Math.round((n & 255) * factor));
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function coverSvg(product, index) {
  const category = categories.find((c) => c.slug === product.category) || { name: product.category, accent: '#9bff3d' };
  const accent = category.accent;
  const dark = shade(accent, 0.16);
  const mid = shade(accent, 0.32);
  const lines = wrap(product.title, 15);
  const titleSize = lines.some((line) => line.length > 12) ? 54 : 64;
  const mark = initials(product.title);
  const badge = product.badge ? BADGES[product.badge] || product.badge : '';
  const tilt = ((index % 5) - 2) * 4;
  const blobX = 520 + ((index * 53) % 180);
  const blobY = 90 + ((index * 37) % 120);

  const titleTspans = lines
    .map((line, i) => `<tspan x="56" dy="${i === 0 ? 0 : Math.round(titleSize * 1.04)}">${esc(line)}</tspan>`)
    .join('');
  const titleY = 300 - (lines.length - 1) * Math.round(titleSize * 0.52);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="480" viewBox="0 0 800 480" role="img" aria-label="${esc(product.title)}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1008"/>
      <stop offset="0.55" stop-color="${dark}"/>
      <stop offset="1" stop-color="#0b1008"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="${accent}" stop-opacity="0.55"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M40 0H0V40" fill="none" stroke="${accent}" stroke-opacity="0.07" stroke-width="1"/>
    </pattern>
    <clipPath id="frame"><rect x="0" y="0" width="800" height="480" rx="0"/></clipPath>
  </defs>

  <g clip-path="url(#frame)">
    <rect width="800" height="480" fill="url(#bg)"/>
    <rect width="800" height="480" fill="url(#grid)"/>
    <circle cx="${blobX}" cy="${blobY}" r="260" fill="url(#glow)"/>
    <circle cx="120" cy="470" r="190" fill="${mid}" opacity="0.5"/>

    <g opacity="0.16" transform="rotate(${tilt} 590 250)">
      <text x="590" y="330" text-anchor="middle" font-family="'Arial Black', 'Segoe UI', Impact, sans-serif" font-weight="900" font-size="240" letter-spacing="-8" fill="${accent}">${esc(mark)}</text>
    </g>

    <rect x="0" y="0" width="800" height="10" fill="${accent}"/>
    <rect x="0" y="470" width="800" height="10" fill="${accent}" opacity="0.65"/>

    <g transform="translate(486 396)">
      <circle cx="26" cy="26" r="26" fill="${accent}"/>
      <circle cx="17" cy="23" r="5.5" fill="#0b1008"/>
      <circle cx="35" cy="23" r="5.5" fill="#0b1008"/>
      <path d="M13 35c4 6 9 8 13 8s9-2 13-8" fill="none" stroke="#0b1008" stroke-width="4.5" stroke-linecap="round"/>
      <text x="68" y="26" font-family="'Arial Black', 'Segoe UI', sans-serif" font-weight="900" font-size="26" fill="#eef4e6">Zombie<tspan fill="${accent}">Shop</tspan></text>
      <text x="68" y="46" font-family="'Consolas', 'Courier New', monospace" font-weight="700" font-size="13" letter-spacing="2.5" fill="#9aa895">ЦИФРОВЫЕ ПОДПИСКИ</text>
    </g>

    ${badge ? `<g transform="translate(${800 - 56 - badge.length * 12.5 - 36} 54)">
      <rect width="${badge.length * 12.5 + 36}" height="38" rx="19" fill="${accent}"/>
      <text x="${(badge.length * 12.5 + 36) / 2}" y="25" text-anchor="middle" font-family="'Consolas', 'Courier New', monospace" font-weight="700" font-size="15" letter-spacing="1" fill="#0b1008">${esc(badge)}</text>
    </g>` : ''}

    <text x="56" y="${titleY}" font-family="'Arial Black', 'Segoe UI', Impact, sans-serif" font-weight="900" font-size="${titleSize}" letter-spacing="-1" fill="#f4f8ee">${titleTspans}</text>

    <g transform="translate(56 408)">
      <rect width="${category.name.length * 11.5 + 40}" height="36" rx="18" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-opacity="0.6" stroke-width="1.5"/>
      <text x="${(category.name.length * 11.5 + 40) / 2}" y="24" text-anchor="middle" font-family="'Segoe UI', Arial, sans-serif" font-weight="700" font-size="15" fill="${accent}">${esc(category.name)}</text>
    </g>
  </g>
</svg>
`;
}

let written = 0;
products.forEach((product, index) => {
  const file = path.join(OUT_DIR, `${path.basename(product.cover, '.svg')}.svg`);
  fs.writeFileSync(file, coverSvg(product, index), 'utf8');
  written += 1;
});
console.log(`[covers] сгенерировано обложек: ${written} → ${path.relative(ROOT, OUT_DIR)}`);
