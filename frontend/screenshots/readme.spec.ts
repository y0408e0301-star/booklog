import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, request, test } from '@playwright/test'
import type { APIRequestContext, Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test'
import { bookAndCoffee, breadBySea, cover } from './scenes.ts'

// README のスクリーンショットと操作の動画（docs/images/）を、毎回同じサンプルのデータで撮る（npm run screenshots）。
// 1. 前回のサンプルのユーザー（ID が「demo_」で始まる）の写真を S3 から消し、ユーザー・本（ID が「demo-」で始まる）を DB から消す
// 2. 架空の本と、その本が出る検索の結果の使い回し（book_search_results）を DB に入れる。Google Books API は呼ばない
// 3. ユーザー・フォロー・レビュー（写真つき）・参考になった・コメント・本棚を API で作り、時刻を DB でずらす
// 4. 画面を開いて撮る。表紙の URL（架空のホスト）は、Playwright が SVG で描いた画像を返す。最後に操作を録画し、
//    ffmpeg で GIF（README）と MP4 にする

const BASE = 'http://localhost:5173'
const PASSWORD = 'demo-pass1'
const BUCKET = 'bl-photos-dev-467112307516'
const COVERS = 'https://covers.booklog-demo.invalid/'
const OUT = new URL('../../docs/images/', import.meta.url)

type Demo = { username: string, displayName: string, bio: string }
const haru: Demo = { username: 'demo_haru', displayName: '春野 はる', bio: '通勤の電車で小説を読んでいます。月に 4 冊が目標。' }
const sora: Demo = { username: 'demo_sora', displayName: '空井 そら', bio: '図書館に通うのが好き。静かな物語を集めています。' }
const umi: Demo = { username: 'demo_umi', displayName: '海野 うみ', bio: '食べ物が出てくる本が好きです。' }
const kai: Demo = { username: 'demo_kai', displayName: 'かい', bio: 'Web エンジニア。技術書と SF を読みます。' }
const DEMOS = [haru, sora, umi, kai]

// 架空の本。表紙は scenes.ts の cover で描く
type Book = { slug: string, title: string, lines: string[], author: string, publisher: string, date: string, description: string,
  colors: [string, string], motif: Parameters<typeof cover>[4] }
const BOOKS: Book[] = [
  { slug: 'dawn-library', title: '夜明けの図書館', lines: ['夜明けの', '図書館'], author: '早瀬 ゆき', publisher: '青葉書房', date: '2025-04-10',
    description: '町はずれの小さな図書館で、夜明け前だけ開く閲覧室。そこに通う人たちの、静かな 6 つの物語。', colors: ['#264653', '#e9c46a'], motif: 'sun' },
  { slug: 'library-cat', title: '図書館のねこ', lines: ['図書館の', 'ねこ'], author: '森 こはる', publisher: '若草社', date: '2024-11-02',
    description: '図書館に住みついた一匹のねこと、司書の 1 年。', colors: ['#6d597a', '#f4a261'], motif: 'cat' },
  { slug: 'small-library', title: '小さな図書館のつくりかた', lines: ['小さな図書館', 'のつくりかた'], author: '川口 みのる', publisher: '町と本出版', date: '2023-08-20',
    description: '空き家や駅の片隅に、本を置く場所をつくった人たちの記録。', colors: ['#2a9d8f', '#e9f5db'], motif: 'door' },
  { slug: 'seaside-bakery', title: '海辺のパン屋さん', lines: ['海辺の', 'パン屋さん'], author: '浜田 なぎ', publisher: '青葉書房', date: '2025-06-01',
    description: '朝 6 時に開く、海の見えるパン屋。焼きたてのパンと、そこに集まる人たち。', colors: ['#457b9d', '#f1e3c8'], motif: 'wave' },
  { slug: 'counting-stars', title: '星を数える旅', lines: ['星を数える', '旅'], author: '北村 そうた', publisher: '銀河文庫', date: '2022-12-15',
    description: '星の数を数えるために旅に出た少年の物語。', colors: ['#1d3557', '#ffd166'], motif: 'star' },
  { slug: 'spring-boot', title: 'はじめての Spring Boot', lines: ['はじめての', 'Spring Boot'], author: '技術 たろう', publisher: 'コード出版', date: '2025-09-30',
    description: 'Java で Web の API を作る入門書。', colors: ['#3a5a40', '#a3b18a'], motif: 'code' },
]
const SEARCH_WORD = '図書館'

type Review = { id: number }

// SQL を開発用の DB で実行し、結果の行を返す（e2e/cleanup.ts と同じつなぎ方）
function sql(...statements: string[]): string[] {
  return execFileSync('docker', [
    'compose', 'exec', '-T', 'db', 'psql', '-U', 'booklog', '-d', 'booklog', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A',
    ...statements.flatMap((s) => ['-c', s]),
  ], { cwd: new URL('../..', import.meta.url), encoding: 'utf8' }).split('\n').map((l) => l.trim()).filter(Boolean)
}

const text = (value: string) => `'${value.replaceAll("'", "''")}'`

// LIKE だと「_」が 1 文字の記号になるので、先頭の文字で比べる
const DEMO_USERS = "SELECT id FROM users WHERE left(username, 5) = 'demo_'"

// 前回のサンプルを消す。ユーザーを消すと、レビュー・写真の行・コメント・フォロー・本棚は ON DELETE CASCADE で一緒に消える
function removeDemos(): void {
  for (const key of sql(`SELECT p.storage_key FROM review_photos p JOIN reviews r ON r.id = p.review_id WHERE r.user_id IN (${DEMO_USERS})`)) {
    execFileSync('aws', ['s3', 'rm', `s3://${BUCKET}/${key}`, '--only-show-errors'], { stdio: 'inherit' })
  }
  sql(
    `DELETE FROM refresh_tokens WHERE user_id IN (${DEMO_USERS})`,
    `DELETE FROM users WHERE id IN (${DEMO_USERS})`,
    "DELETE FROM books WHERE left(google_books_id, 5) = 'demo-'",
    `DELETE FROM book_search_results WHERE result::text LIKE '%demo-%' OR query = ${text(`q:${SEARCH_WORD}`)}`,
  )
}

const thumbnail = (b: Book) => `${COVERS}${b.slug}.png`
const isbn = (b: Book) => `97840000000${String(BOOKS.indexOf(b)).padStart(2, '0')}`

// 架空の本と、「図書館」で探したときの結果を入れる。検索の結果は 24 時間使い回すので、Google Books API は呼ばない
function insertBooks(): Map<string, number> {
  sql(`INSERT INTO books (google_books_id, isbn13, title, authors, publisher, published_date, description, thumbnail_url) VALUES ` +
    BOOKS.map((b) => `(${text(`demo-${b.slug}`)}, '${isbn(b)}', ${text(b.title)}, ARRAY[${text(b.author)}], ` +
      `${text(b.publisher)}, ${text(b.date)}, ${text(b.description)}, ${text(thumbnail(b))})`).join(', '))
  const found = BOOKS.filter((b) => b.title.includes(SEARCH_WORD)).map((b) => ({
    googleBooksId: `demo-${b.slug}`, title: b.title, authors: [b.author], publisher: b.publisher, publishedDate: b.date,
    isbn13: isbn(b), thumbnailUrl: thumbnail(b),
  }))
  sql(`INSERT INTO book_search_results (query, page, result, fetched_at) VALUES (${text(`q:${SEARCH_WORD}`)}, 1, ` +
    `${text(JSON.stringify({ items: found, hasNext: false }))}::jsonb, now())`)
  return new Map(sql("SELECT google_books_id || '=' || id FROM books WHERE left(google_books_id, 5) = 'demo-'")
    .map((line) => { const [key, id] = line.split('='); return [key.slice('demo-'.length), Number(id)] }))
}

// そのユーザーを登録し、ログインした API の窓口を返す。GET 以外には CSRF のヘッダーを付ける
async function as(user: Demo) {
  const ctx: APIRequestContext = await request.newContext({ baseURL: BASE })
  // XSRF-TOKEN の Cookie は API の応答で届く。ログインの前でも、GET の応答で受け取れる（機能定義書 3.2）
  const xsrf = async () => {
    const token = (await ctx.storageState()).cookies.find((c) => c.name === 'XSRF-TOKEN')
    if (!token) throw new Error('XSRF-TOKEN の Cookie がありません')
    return { 'X-XSRF-TOKEN': decodeURIComponent(token.value) }
  }
  await ctx.get('/api/auth/username-availability?username=x')
  const res = await ctx.post('/api/auth/signup',
    { data: { username: user.username, displayName: user.displayName, password: PASSWORD }, headers: await xsrf() })
  expect(res.ok(), `${user.username} の登録 → ${res.status()} ${await res.text()}`).toBe(true)
  // ログインすると CSRF のトークンが入れ替わるので、受け取り直す
  await ctx.get('/api/auth/me')
  const headers = await xsrf()
  const call = async <T>(method: string, url: string, options: object = {}): Promise<T> => {
    const r = await ctx.fetch(url, { method, headers, ...options })
    expect(r.ok(), `${user.username} ${method} ${url} → ${r.status()} ${await r.text()}`).toBe(true)
    return (r.status() === 204 ? undefined : await r.json()) as T
  }
  const review = (bookId: number, rating: number, body: string, options: { spoiler?: boolean, photo?: Buffer } = {}) =>
    call<Review>('POST', `/api/books/${bookId}/reviews`, { multipart: {
      rating: String(rating), body, spoiler: String(options.spoiler ?? false),
      ...(options.photo ? { photos: { name: 'photo.png', mimeType: 'image/png', buffer: options.photo } } : {}),
    } })
  return { ctx, call, review }
}

// SVG をブラウザで PNG にする
async function png(browser: Browser, svg: string, width: number, height: number): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width, height } })
  await page.setContent(`<body style="margin:0">${svg}</body>`)
  const buffer = await page.screenshot({ type: 'png' })
  await page.close()
  return buffer
}

type Seed = { books: Map<string, number>, soraReview: number }

async function seed(browser: Browser): Promise<Seed> {
  const books = insertBooks()
  const id = (slug: string) => books.get(slug)!
  const [h, s, u, k] = await Promise.all(DEMOS.map(as))
  for (const [i, user] of DEMOS.entries()) {
    await [h, s, u, k][i].call('PATCH', '/api/me/profile', { data: { displayName: user.displayName, bio: user.bio } })
  }

  // はるは 3 人を、ほかの人どうしも少しフォローする
  for (const target of [sora, umi, kai]) await h.call('PUT', `/api/users/${target.username}/follow`)
  await s.call('PUT', `/api/users/${haru.username}/follow`)
  await u.call('PUT', `/api/users/${sora.username}/follow`)
  await k.call('PUT', `/api/users/${sora.username}/follow`)

  // 古い順に作る（時刻はあとで DB でずらす）
  const r1 = await k.review(id('spring-boot'), 4, 'API を 1 つ作るところから始まるので、手を動かしながら読めました。\nテストの章が特に役に立ちました。')
  const r2 = await s.review(id('counting-stars'), 3, '終盤の展開は好みが分かれそう。旅の途中で出会う人たちの話はどれもよかったです。', { spoiler: true })
  const r3 = await u.review(id('seaside-bakery'), 4, '読み終えたら、どうしてもパンが食べたくなって海まで行きました。朝の場面の描写がとてもおいしそう。',
    { photo: await png(browser, breadBySea, 1200, 800) })
  const r4 = await s.review(id('dawn-library'), 5, '夜明け前の閲覧室に、毎朝少しずつ人が集まってくる。大きな事件は起きないのに、最後のページで泣いてしまいました。静かな朝に読みたい 1 冊です。',
    { photo: await png(browser, bookAndCoffee, 1200, 800) })
  const r5 = await k.review(id('dawn-library'), 4, '短い話が 6 つなので、通勤の行き帰りにちょうどいい長さでした。')

  for (const [api, review] of [[h, r4], [u, r4], [k, r4], [h, r3], [s, r3], [h, r1], [s, r5]] as const) {
    await api.call('PUT', `/api/reviews/${review.id}/helpful`)
  }
  await u.call('POST', `/api/reviews/${r4.id}/comments`, { data: { body: '写真の雰囲気もいいですね。読んでみます！' } })
  await s.call('POST', `/api/reviews/${r4.id}/comments`, { data: { body: 'ぜひ！ 3 話目が特におすすめです。' } })
  await s.call('POST', `/api/reviews/${r3.id}/comments`, { data: { body: 'パン屋さんのモデルになったお店があるらしいですよ。' } })

  // はるの本棚（レビューを書いた本は「読了」になる。動画で書く「図書館のねこ」は入れない）
  for (const [slug, status] of [['dawn-library', 'READ'], ['seaside-bakery', 'READ'], ['spring-boot', 'READ'], ['counting-stars', 'READING'],
    ['small-library', 'WANT']] as const) {
    await h.call('PUT', `/api/books/${id(slug)}/status`, { data: { status } })
  }

  // レビュー・コメントの時刻を、それらしい間隔にずらす
  const ago = [[r1, '2 days 3 hours'], [r2, '1 day 5 hours'], [r3, '9 hours'], [r4, '3 hours'], [r5, '50 minutes']] as const
  sql(ago.map(([r, t]) => `UPDATE reviews SET created_at = now() - interval '${t}' WHERE id = ${r.id};`).join(' ') +
    ` UPDATE comments SET created_at = now() - interval '2 hours' WHERE review_id = ${r4.id} AND body LIKE '写真%';` +
    ` UPDATE comments SET created_at = now() - interval '1 hour 30 minutes' WHERE review_id = ${r4.id} AND body LIKE 'ぜひ%';` +
    ` UPDATE comments SET created_at = now() - interval '7 hours' WHERE review_id = ${r3.id};`)

  await Promise.all([h, s, u, k].map((x) => x.ctx.dispose()))
  return { books, soraReview: r4.id }
}

// 表紙の URL（架空のホスト）に、SVG で描いた表紙を返す
async function serveCovers(context: BrowserContext, covers: Map<string, Buffer>): Promise<void> {
  await context.route(`${COVERS}**`, (route) => {
    const slug = new URL(route.request().url()).pathname.slice(1).replace(/\.png$/, '')
    const body = covers.get(slug)
    return body ? route.fulfill({ contentType: 'image/png', body }) : route.abort()
  })
}

const contextOptions = (mobile: boolean): BrowserContextOptions => ({
  baseURL: BASE, locale: 'ja-JP', timezoneId: 'Asia/Tokyo',
  viewport: mobile ? { width: 375, height: 812 } : { width: 1280, height: 860 },
  isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1,
})

// はるでログインした Cookie（録画の前に済ませておく）
async function loginState(browser: Browser) {
  const context = await browser.newContext(contextOptions(false))
  const page = await context.newPage()
  await page.goto('/login')
  await page.getByLabel('ユーザー ID').fill(haru.username)
  await page.getByLabel('パスワード').fill(PASSWORD)
  await page.getByRole('button', { name: 'ログイン' }).click()
  await expect(page.getByRole('link', { name: '自分のプロフィール' })).toBeVisible()
  const state = await context.storageState()
  await context.close()
  return state
}

// 画面に見えている画像の読み込みが終わるまで待つ（写真は署名付き URL で S3 から読む）
async function imagesLoaded(page: Page): Promise<void> {
  await page.waitForFunction(() => [...document.images]
    .filter((img) => img.getBoundingClientRect().top < innerHeight)
    .every((img) => img.complete && img.naturalWidth > 0), undefined, { timeout: 30_000 })
  await page.waitForTimeout(500)
}

const shot = (page: Page, name: string) => page.screenshot({ path: fileURLToPath(new URL(name, OUT)) })
const reviewCard = (page: Page, who: Demo) => page.getByRole('article', { name: `${who.displayName}のレビュー` })

// 録画した WebM を、README の GIF（幅 800px・8 コマ/秒）とポートフォリオのサイト用の MP4 にする。始めの白い画面は切る
function convert(webm: string, skipSeconds: number): void {
  const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', skipSeconds.toFixed(2), '-i', webm, ...args])
  ffmpeg('-vf', 'fps=8,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5',
    fileURLToPath(new URL('demo.gif', OUT)))
  ffmpeg('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-movflags', '+faststart', '-an', fileURLToPath(new URL('demo.mp4', OUT)))
}

test('README のスクリーンショットと動画', async ({ browser }) => {
  removeDemos()
  const { books, soraReview } = await seed(browser)
  const covers = new Map<string, Buffer>()
  for (const b of BOOKS) covers.set(b.slug, await png(browser, cover(b.colors[0], b.colors[1], b.lines, b.author, b.motif), 400, 600))
  const state = await loginState(browser)
  const open = async (mobile: boolean, extra: BrowserContextOptions = {}) => {
    const context = await browser.newContext({ ...contextOptions(mobile), storageState: state, ...extra })
    await serveCovers(context, covers)
    return context
  }

  // パソコン：タイムライン（フォロー中）、本の詳細、本棚
  const pc = await (await open(false)).newPage()
  await pc.goto('/?tab=following')
  await expect(reviewCard(pc, kai).first()).toBeVisible()
  await imagesLoaded(pc)
  await shot(pc, 'timeline.png')

  await pc.goto(`/books/${books.get('dawn-library')}`)
  await expect(reviewCard(pc, sora)).toBeVisible()
  await imagesLoaded(pc)
  await shot(pc, 'book.png')

  await pc.goto(`/users/${haru.username}?tab=bookshelf&shelf=read`)
  await expect(pc.getByRole('img', { name: '夜明けの図書館の表紙' })).toBeVisible()
  await imagesLoaded(pc)
  await shot(pc, 'bookshelf.png')
  await pc.context().close()

  // スマートフォン：タイムライン
  const mobile = await (await open(true)).newPage()
  await mobile.goto('/?tab=following')
  await expect(reviewCard(mobile, kai).first()).toBeVisible()
  await imagesLoaded(mobile)
  await shot(mobile, 'timeline-mobile.png')
  await mobile.context().close()

  // 操作の動画：タイムライン → 本を探す → 本の詳細で「読書中」→ レビューを書く → タイムラインで参考になった → コメント
  const dir = mkdtempSync(join(tmpdir(), 'bl-video-'))
  const video = await open(false, { viewport: { width: 1280, height: 800 },
    recordVideo: { dir, size: { width: 1280, height: 800 }, showActions: { duration: 600, style: { title: 'display: none' } } } })
  const started = Date.now()
  const page = await video.newPage()
  await page.goto('/?tab=following')
  await expect(reviewCard(page, kai).first()).toBeVisible()
  await imagesLoaded(page)
  const ready = Date.now()
  await page.waitForTimeout(1200)

  const search = page.getByRole('searchbox', { name: '本を探す文字' })
  await search.click()
  await search.pressSequentially(SEARCH_WORD, { delay: 150 })
  await search.press('Enter')
  const results = page.getByRole('list', { name: '検索結果' })
  await expect(results.getByRole('listitem')).toHaveCount(3)
  await imagesLoaded(page)
  await page.waitForTimeout(1000)
  await results.getByRole('button', { name: '図書館のねこ' }).click()
  await expect(page.getByRole('heading', { name: '図書館のねこ' })).toBeVisible()
  await imagesLoaded(page)
  await page.waitForTimeout(800)

  await page.getByRole('link', { name: 'レビューを書く' }).click()
  await page.locator('label').filter({ has: page.getByRole('radio', { name: '星 5' }) }).click()
  await page.waitForTimeout(300)
  const body = page.getByLabel('感想（必須）')
  await body.click()
  await body.pressSequentially('ねこの目線で書かれた章がかわいくて、一気に読みました。図書館に行きたくなる本です。', { delay: 60 })
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: '投稿する' }).click()
  await expect(reviewCard(page, haru)).toBeVisible()
  await page.waitForTimeout(1800)

  await page.getByRole('link', { name: 'BookLog', exact: true }).click()
  const soraCard = reviewCard(page, sora).filter({ hasText: '夜明け前の閲覧室' })
  await expect(soraCard).toBeVisible()
  await imagesLoaded(page)
  await page.waitForTimeout(800)
  // 参考になったは、はるがもう付けているので、コメントだけ足す
  await soraCard.getByRole('link', { name: /コメント 2 件/ }).click()
  await expect(page).toHaveURL(new RegExp(`/reviews/${soraReview}$`))
  const comment = page.getByRole('textbox', { name: 'コメントの本文' })
  await comment.click()
  await comment.pressSequentially('私も朝に読んでみます！', { delay: 90 })
  await page.getByRole('button', { name: 'コメントする' }).click()
  await expect(page.getByRole('listitem', { name: `${haru.displayName}のコメント` })).toBeVisible()
  await page.waitForTimeout(1800)

  const webm = await page.video()!.path()
  await video.close()
  convert(webm, (ready - started) / 1000)
  rmSync(dir, { recursive: true, force: true })
})
