// Icon website (logo biểu tượng CUDA): favicon, icon iOS, manifest Android đều khai báo trong <head> và tải được
import { test, expect } from '@playwright/test';

test('trang khai báo favicon, apple-touch-icon, manifest; mọi icon tải được', async ({ page, request }) => {
  await page.goto('/');
  const hrefs = await page.$$eval('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]', (ls) => ls.map((l) => `${l.getAttribute('rel')} ${l.getAttribute('href')}`));
  expect(hrefs).toEqual(expect.arrayContaining(['icon /favicon.ico', 'icon /favicon.png', 'apple-touch-icon /apple-touch-icon.png', 'manifest /site.webmanifest']));
  const man = await (await request.get('/site.webmanifest')).json();
  const urls = ['/favicon.ico', '/favicon.png', '/apple-touch-icon.png', ...man.icons.map((i: { src: string }) => i.src)];
  for (const u of urls) {
    const r = await request.get(u);
    expect(r.status(), u).toBe(200);
    expect((await r.body()).length, u).toBeGreaterThan(500);
  }
  const ico = await (await request.get('/favicon.ico')).body();
  expect(ico.readUInt16LE(2)).toBe(1); // ICO
  expect(ico.readUInt16LE(4)).toBe(3); // 16/32/48
});
