// サンプルの本の表紙とレビューの写真。本物の表紙や写真の代わりに SVG で描き、ブラウザで PNG にする（readme.spec.ts）。
// 外部の画像を使わないので、権利を気にせずに README に載せられる

const svg = (body: string, w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`

const FONT = `font-family="'Yu Mincho','MS Mincho',serif"`

// 表紙（縦 3：横 2）。背景の色・飾り・書名（2 行まで）・著者名
export const cover = (background: string, accent: string, lines: string[], author: string, motif: 'sun' | 'cat' | 'wave' | 'star' | 'code' | 'door') => {
  const art = {
    sun: `<circle cx="200" cy="330" r="70" fill="${accent}"/><path d="M0 360 H400 V600 H0 Z" fill="${background}" opacity="0.6"/>`,
    cat: `<path d="M150 380 l20 -60 30 40 h40 l30 -40 20 60 a80 70 0 1 1 -140 0 z" fill="${accent}"/>`,
    wave: `<path d="M0 360 q50 -30 100 0 t100 0 t100 0 t100 0 V600 H0 Z" fill="${accent}"/><circle cx="300" cy="280" r="40" fill="#fff6c9"/>`,
    star: [[90, 260], [300, 230], [200, 330], [120, 400], [320, 380]].map(([x, y]) =>
      `<path d="M${x} ${y - 18} l5 13 14 1 -11 9 4 14 -12 -8 -12 8 4 -14 -11 -9 14 -1 z" fill="${accent}"/>`).join(''),
    code: `<text x="200" y="370" text-anchor="middle" font-size="96" font-family="Consolas,monospace" fill="${accent}">{ }</text>`,
    door: `<rect x="150" y="250" width="100" height="170" rx="50" fill="${accent}"/><circle cx="230" cy="340" r="6" fill="${background}"/>`,
  }[motif]
  return svg(`
  <rect width="400" height="600" fill="${background}"/>
  <rect x="18" y="18" width="364" height="564" fill="none" stroke="${accent}" stroke-width="3" opacity="0.7"/>
  ${lines.map((line, i) => `<text x="200" y="${110 + i * 56}" text-anchor="middle" font-size="44" font-weight="700" fill="#fff" ${FONT}>${line}</text>`).join('')}
  ${art}
  <text x="200" y="540" text-anchor="middle" font-size="26" fill="#fff" ${FONT}>${author}</text>`, 400, 600)
}

// 写真：机の上の本とコーヒー
export const bookAndCoffee = svg(`
  <rect width="1200" height="800" fill="#c8a27a"/>
  <g opacity="0.15" stroke="#5c3d2e" stroke-width="6">${[120, 260, 400, 540, 680].map((y) => `<path d="M0 ${y} H1200"/>`).join('')}</g>
  <g transform="rotate(-8 520 420)">
    <rect x="260" y="200" width="560" height="400" rx="10" fill="#f8f4ea"/>
    <path d="M540 200 V600" stroke="#d8cfbd" stroke-width="6"/>
    <g stroke="#b9ae98" stroke-width="8" stroke-linecap="round">
      ${[260, 300, 340, 380, 420, 460, 500].map((y) => `<path d="M300 ${y} H500"/><path d="M580 ${y} H780"/>`).join('')}
    </g>
  </g>
  <circle cx="960" cy="250" r="120" fill="#fff"/><circle cx="960" cy="250" r="92" fill="#6f4e37"/>
  <path d="M1075 230 a40 40 0 1 1 0 60" fill="none" stroke="#fff" stroke-width="22"/>`, 1200, 800)

// 写真：海辺のパン
export const breadBySea = svg(`
  <rect width="1200" height="800" fill="#a8dadc"/>
  <rect y="260" width="1200" height="180" fill="#457b9d"/>
  <rect y="440" width="1200" height="360" fill="#f1e3c8"/>
  <ellipse cx="600" cy="560" rx="300" ry="110" fill="#d4a373"/>
  <ellipse cx="600" cy="540" rx="270" ry="85" fill="#e9c08f"/>
  <g stroke="#b5835a" stroke-width="14" stroke-linecap="round"><path d="M440 520 l50 40"/><path d="M560 505 l50 40"/><path d="M680 505 l50 40"/></g>
  <circle cx="1000" cy="130" r="60" fill="#fff6c9"/>`, 1200, 800)
