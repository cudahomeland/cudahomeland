// SEO/GEO của website Astro: SSR thật (đọc được khi tắt JS), meta, canonical, JSON-LD, sitemap, robots, llms.txt, 404.
import { expect, test } from '@playwright/test';
import { API_URL, password } from '../../env';
import { P, anon, fixtures, login, ok, uniq, type Fixtures } from '../../helpers';

let f: Fixtures;
let news: { id: string; slug: string; title: string };
let prop: { id: string; code: string };

test.beforeAll(async () => {
  f = fixtures();
  const admin = await login(f.users.admin.email, API_URL);
  // Tiêu đề cố ý chứa </script> để kiểm tra chống chèn mã qua JSON-LD
  const title = `Tin SEO ${uniq()} </script><script>window.__pwned=1</script>`;
  const n = await ok(admin.post(`${P}/admin/news`, { data: { title, summary: 'Tóm tắt tin SEO E2E', content: 'Nội dung **SSR** cho công cụ tìm kiếm.\nXem [bài cũ](https://cudahomeland.vn/tin-tuc/bai-cu?utm_source=chatgpt.com) và [nguồn](https://example.org/x).', projectIds: [f.projects.pub] } }), 201);
  await ok(admin.post(`${P}/admin/news/${n.id}/publish`));
  news = { id: n.id, slug: n.slug, title };
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, { data: { code: uniq('SEO-'), location: [105.83, 21.025], price: 5_500_000_000, areaM2: 120, description: 'Lô góc E2E' } }), 201);
  await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
  prop = { id: p.id, code: p.code };
});

const jsonLd = async (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test.describe('SSR (không cần JavaScript)', () => {
  test.use({ javaScriptEnabled: false });

  test('trang chủ có title, description, canonical, OG, Organization + WebSite', async ({ page }) => {
    const r = await page.goto('/');
    expect(r!.status()).toBe(200);
    await expect(page).toHaveTitle(/CUDA Home Land/);
    expect(await page.locator('meta[name="description"]').getAttribute('content')).toBeTruthy();
    expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toMatch(/\/$/);
    expect(await page.locator('meta[property="og:image"]').getAttribute('content')).toMatch(/^https?:\/\//);
    expect(await page.locator('html').getAttribute('lang')).toBe('vi');
    const ld = (await jsonLd(await page.content())).flat();
    const types = ld.flatMap((x) => x.map?.((y: { '@type': string }) => y['@type']) ?? x['@type']);
    expect(types).toEqual(expect.arrayContaining(['Organization', 'WebSite']));
  });

  test('bài tin render sẵn nội dung + NewsArticle; tiêu đề chứa </script> không chèn được mã', async ({ page }) => {
    const r = await page.goto(`/tin-tuc/${news.slug}`);
    expect(r!.status()).toBe(200);
    const html = await r!.text();
    await expect(page.locator('h1')).toContainText('Tin SEO');
    await expect(page.locator('article')).toContainText('cho công cụ tìm kiếm');
    // </script> trong dữ liệu không được đóng sớm khối JSON-LD: không có thẻ <script> nào do dữ liệu tạo ra
    // (chuỗi đó vẫn được phép xuất hiện trong giá trị thuộc tính có nháy, vd og:title – ở đó '<' không mở thẻ)
    const injected = await page.locator('script').evaluateAll((els) => els.filter((e) => (e.textContent ?? '').includes('__pwned') && e.getAttribute('type') !== 'application/ld+json').length);
    expect(injected, 'dữ liệu người dùng tạo ra thẻ <script> thực thi được').toBe(0);
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) expect(b, 'JSON-LD phải escape "<"').not.toContain('<');
    const ld = (await jsonLd(html)).flat(2);
    const article = ld.find((x: { '@type': string }) => x['@type'] === 'NewsArticle');
    // escape xong JSON vẫn đọc ra đúng tiêu đề gốc (kể cả "</script>")
    expect(article?.headline).toBe(news.title.slice(0, 110));
    expect(article?.datePublished).toBeTruthy();
    // link về chính website (tên miền cũ) thành link nội bộ: không nofollow, không mở tab mới, bỏ utm_*
    const own = page.locator('article a', { hasText: 'bài cũ' });
    expect(await own.getAttribute('href')).toBe('/tin-tuc/bai-cu');
    expect(await own.getAttribute('rel')).toBeNull();
    expect(await page.locator('article a', { hasText: 'nguồn' }).getAttribute('rel')).toContain('nofollow');
  });

  test('trang sản phẩm có RealEstateListing kèm toạ độ + giá', async ({ page }) => {
    const r = await page.goto(`/san-pham/${prop.id.slice(0, 8)}`);
    expect(r!.status()).toBe(200);
    await expect(page.locator('h1')).toContainText(prop.code);
    const ld = (await jsonLd(await r!.text())).flat(2);
    const listing = ld.find((x: { '@type': string }) => x['@type'] === 'RealEstateListing');
    expect(listing.about.geo).toMatchObject({ longitude: 105.83, latitude: 21.025 });
    expect(listing.offers).toMatchObject({ price: 5_500_000_000, priceCurrency: 'VND' });
  });

  test('sản phẩm / tin không tồn tại → 404 + noindex', async ({ page }) => {
    for (const path of ['/properties/00000000-0000-4000-8000-000000000000', '/san-pham/khong-co-san-pham-0000abcd', '/san-pham/abc', '/tin-tuc/khong-co-bai-nay', '/duong-dan-la']) {
      const r = await page.goto(path);
      expect(r!.status(), path).toBe(404);
      expect(await page.locator('meta[name="robots"]').getAttribute('content'), path).toContain('noindex');
    }
  });

  test('trang danh sách tin, tài liệu, liên hệ render được khi tắt JS', async ({ page }) => {
    for (const path of ['/tin-tuc', '/tai-lieu', '/lien-he']) {
      const r = await page.goto(path);
      expect(r!.status(), path).toBe(200);
      await expect(page.locator('h1').first(), path).toBeVisible();
    }
    await page.goto('/tin-tuc');
    await expect(page.locator(`a[href="/tin-tuc/${news.slug}"]`).first()).toBeVisible();
  });
});

test('bật JavaScript: tiêu đề chứa mã không được thực thi (XSS)', async ({ page }) => {
  await page.goto(`/tin-tuc/${news.slug}`);
  await page.waitForLoadState('load');
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  // React island hiển thị tiêu đề dạng chữ, không dịch thành HTML
  await expect(page.getByText('</script>', { exact: false }).first()).toBeVisible();
});

test.describe('Màn hình chờ che nội dung SSR khi có JavaScript', () => {
  // Chặn mã island để màn hình chờ đứng yên: kiểm tra được CSS che #ssr mà không phụ thuộc tốc độ mạng
  const blockIslands = (page: import('@playwright/test').Page) =>
    page.route(/\.(m?js|tsx?|jsx)(\?|$)/, (r) => r.abort());

  for (const path of ['/', '/tin-tuc', '/tai-lieu', '/lien-he']) {
    test(`${path}: chưa mount thì không lộ nội dung #ssr, quá 12 s thì hiện lại`, async ({ page }) => {
      await page.clock.install();
      await blockIslands(page);
      await page.goto(path);
      const ssr = page.locator('#ssr');
      await expect(ssr).toHaveCount(1);
      // Nội dung SEO vẫn nằm trong DOM…
      expect((await ssr.textContent())!.trim().length).toBeGreaterThan(20);
      // …nhưng không con nào của #ssr được hiện (kể cả luật CSS cụ thể hơn như `.ssr header.ssr-top`)
      const shown = await ssr.evaluate((s) => [...s.querySelectorAll('*')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
        .map((e) => `${e.tagName.toLowerCase()}.${e.className}`));
      expect(shown, 'phần tử SSR lộ ra dưới màn hình chờ').toEqual([]);
      // Hết 12 s mà island chưa thay #ssr → bỏ màn hình chờ, hiện lại nội dung tĩnh
      await page.clock.runFor(12_500);
      await expect(page.locator('html')).not.toHaveClass(/\bjs\b/);
      await expect(ssr.locator('h1').first()).toBeVisible();
    });
  }
});

test.describe('Tệp cho máy đọc', () => {
  test('sitemap.xml liệt kê tin + sản phẩm công khai, không có dự án nội bộ', async ({ request }) => {
    const r = await request.get('/sitemap.xml');
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toContain('xml');
    const xml = await r.text();
    expect(xml).toContain(`/tin-tuc/${news.slug}`);
    // link sản phẩm không đuôi mã: /san-pham/<slug đặt khi công bố>
    const slug = (await ok(request.get(`${API_URL}${P}/properties/${prop.id}`))).slug as string;
    expect(slug).not.toContain(prop.id.slice(0, 8));
    expect(xml).toContain(`/san-pham/${slug}</loc>`);
    expect(xml).not.toContain('/properties/');
    expect(xml).not.toContain(f.projects.internal);
    expect(xml).not.toContain(f.projects.draft);
  });

  test('robots.txt chặn /admin và /api, trỏ tới sitemap', async ({ request }) => {
    const txt = await (await request.get('/robots.txt')).text();
    expect(txt).toContain('Disallow: /admin');
    expect(txt).toContain('Disallow: /api/');
    expect(txt).toMatch(/Sitemap: https?:\/\/.+\/sitemap\.xml/);
  });

  test('llms.txt và rss.xml trả về nội dung', async ({ request }) => {
    const llms = await request.get('/llms.txt');
    expect(llms.status()).toBe(200);
    expect(await llms.text()).toContain('CUDA');
    const rss = await request.get('/rss.xml');
    expect(rss.status()).toBe(200);
    expect(await rss.text()).toContain('<rss');
  });
});

test.describe('Proxy /api/v1 của website', () => {
  test('GET qua proxy cùng origin', async ({ request }) => {
    const list = await ok(request.get(`${P}/projects`));
    expect(list.map((p: { id: string }) => p.id)).toContain(f.projects.pub);
  });

  test('ghi từ Origin lạ bị chặn tại proxy', async ({ request }) => {
    const r = await request.post(`${P}/contact`, { headers: { Origin: 'https://evil.example' }, data: { fullName: 'X', phone: '0983072038' } });
    expect(r.status()).toBe(403);
  });

  test('đăng nhập qua proxy đặt cookie first-party', async ({ request, baseURL }) => {
    const r = await request.post(`${P}/auth/login`, { headers: { Origin: baseURL! }, data: { email: f.users.admin.email, password: password() } });
    expect(r.status()).toBe(200);
    expect(r.headers()['set-cookie']).toContain('vreg_session=');
    const me = await ok(request.get(`${P}/auth/me`));
    expect(me.email).toBe(f.users.admin.email);
  });
});

test.describe('Tên miền chính cudahomeland.com', () => {
  test('cudahomeland.vn và www chuyển 301 về .com, giữ đường dẫn + tham số; POST → 308', async ({ request }) => {
    for (const [host, path, want] of [
      ['cudahomeland.vn', '/tin-tuc/abc?x=1', 'https://cudahomeland.com/tin-tuc/abc?x=1'],
      ['www.cudahomeland.vn', '/', 'https://cudahomeland.com/'],
      ['www.cudahomeland.com', '/lien-he', 'https://cudahomeland.com/lien-he'],
      ['cudahomeland.vn', '/sitemap.xml', 'https://cudahomeland.com/sitemap.xml'],
    ]) {
      const r = await request.get(path, { headers: { Host: host }, maxRedirects: 0 });
      expect(r.status(), host + path).toBe(301);
      expect(r.headers().location).toBe(want);
    }
    const p = await request.post('/api/v1/contact', { headers: { Host: 'cudahomeland.vn' }, data: {}, maxRedirects: 0 });
    expect(p.status()).toBe(308);
    expect(p.headers().location).toBe('https://cudahomeland.com/api/v1/contact');
  });

  test('canonical, sitemap, robots trỏ về https://cudahomeland.com', async ({ request }) => {
    const home = await (await request.get('/')).text();
    expect(home).toContain('<link rel="canonical" href="https://cudahomeland.com/"');
    expect(home).not.toContain('cudahomeland.vn');
    const xml = await (await request.get('/sitemap.xml')).text();
    expect(xml).toContain('<loc>https://cudahomeland.com/</loc>');
    expect(xml).not.toContain('cudahomeland.vn');
    expect(await (await request.get('/robots.txt')).text()).toContain('Sitemap: https://cudahomeland.com/sitemap.xml');
  });
});

test('header bảo mật trên trang HTML', async ({ request }) => {
  const r = await request.get('/');
  expect(r.headers()['x-frame-options']).toBe('DENY');
  expect(r.headers()['x-content-type-options']).toBe('nosniff');
  expect(r.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
  void anon;
});
