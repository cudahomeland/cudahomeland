// Bố cục trang chi tiết sản phẩm khi tin có nhiều ảnh: dải ảnh nhỏ (.thumbs) cuộn trong khung,
// không kéo giãn cột ảnh, không đẩy cột thông tin ra ngoài, trang không có thanh cuộn ngang.
import { expect, test, type Page } from '@playwright/test';
import { API_URL } from '../../env';
import { P, PNG_1x1, fixtures, login, ok, uniq } from '../../helpers';

const PHOTOS = 12;
let few: string; // 2 ảnh: đối chứng
let many: string; // 12 ảnh

async function createProperty(photos: number): Promise<string> {
  const f = fixtures();
  const admin = await login(f.users.admin.email, API_URL);
  const p = await ok(admin.post(`${P}/admin/projects/${f.projects.pub}/properties`, {
    data: { code: uniq('IMG-'), location: [105.831, 21.026], price: 3_200_000_000, areaM2: 80, description: 'Tin nhiều ảnh E2E' },
  }), 201);
  for (let i = 0; i < photos; i++) {
    await ok(admin.post(`${P}/admin/properties/${p.id}/media`, {
      multipart: {
        file: { name: `anh-${i}.png`, mimeType: 'image/png', buffer: PNG_1x1 },
        display: { name: 'display.png', mimeType: 'image/png', buffer: PNG_1x1 },
        thumb: { name: 'thumb.png', mimeType: 'image/png', buffer: PNG_1x1 },
        width: '1600', height: '1067',
      },
    }), 201);
  }
  await ok(admin.post(`${P}/admin/properties/${p.id}/publish`));
  await admin.dispose();
  return p.id;
}

test.beforeAll(async () => {
  few = await createProperty(2);
  many = await createProperty(PHOTOS);
});

async function layout(page: Page) {
  return page.evaluate(() => {
    const r = (sel: string) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width }; };
    const t = document.querySelector('.pd-gallery .thumbs') as HTMLElement | null;
    return {
      vw: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      section: r('.pd-grid > section'),
      aside: r('.pd-grid > aside'),
      gallery: r('.pd-gallery'),
      thumbs: t ? { client: t.clientWidth, scroll: t.scrollWidth, overflowX: getComputedStyle(t).overflowX, count: t.children.length } : null,
    };
  });
}

for (const vp of [{ name: 'desktop 1366', width: 1366, height: 800 }, { name: 'desktop 1024', width: 1024, height: 768 }, { name: 'mobile 375', width: 375, height: 812 }]) {
  test.describe(`Trang sản phẩm nhiều ảnh – ${vp.name}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('không có thanh cuộn ngang; dải ảnh nhỏ cuộn trong khung; cột thông tin nằm trong màn hình', async ({ page }) => {
      await page.goto(`/properties/${many}`);
      await expect(page.locator('.pd-gallery .thumbs button')).toHaveCount(PHOTOS);
      const l = await layout(page);
      expect(l.scrollWidth, 'trang bị thanh cuộn ngang').toBeLessThanOrEqual(l.vw);
      // Dải ảnh nhỏ dài hơn khung nhưng tự cuộn bên trong, không làm giãn cột
      expect(l.thumbs!.overflowX).toBe('auto');
      expect(l.thumbs!.scroll).toBeGreaterThan(l.thumbs!.client);
      expect(l.gallery!.right).toBeLessThanOrEqual(l.vw + 0.5);
      expect(l.section!.right).toBeLessThanOrEqual(l.vw + 0.5);
      // Cột thông tin: nằm trọn trong chiều ngang màn hình
      expect(l.aside!.left).toBeGreaterThanOrEqual(-0.5);
      expect(l.aside!.right).toBeLessThanOrEqual(l.vw + 0.5);
      await expect(page.locator('.pd-grid > aside .pd-info')).toBeInViewport({ ratio: vp.width < 900 ? 0 : 0.3 });
      if (vp.width >= 900) {
        // Hai cột: cột thông tin ở bên phải cột ảnh, không chồng lên nhau
        expect(l.aside!.left).toBeGreaterThanOrEqual(l.section!.right - 0.5);
        expect(Math.round(l.aside!.width)).toBe(380);
      } else {
        // Một cột: hai khối cùng rộng bằng màn hình (trừ lề)
        expect(Math.abs(l.aside!.width - l.section!.width)).toBeLessThan(1);
      }
    });

    test('bố cục giống tin ít ảnh (cột ảnh không giãn theo số ảnh)', async ({ page }) => {
      await page.goto(`/properties/${few}`);
      await expect(page.locator('.pd-gallery .thumbs button')).toHaveCount(2);
      const a = await layout(page);
      await page.goto(`/properties/${many}`);
      await expect(page.locator('.pd-gallery .thumbs button')).toHaveCount(PHOTOS);
      const b = await layout(page);
      expect(Math.abs(b.section!.width - a.section!.width)).toBeLessThan(1);
      expect(Math.abs(b.aside!.left - a.aside!.left)).toBeLessThan(1);
    });

    test('chọn ảnh cuối: dải ảnh nhỏ cuộn bên trong, trang không cuộn ngang', async ({ page }) => {
      await page.goto(`/properties/${many}`);
      await page.locator('.pd-gallery .thumbs button').last().click();
      await expect(page.locator('.pd-count')).toHaveText(`${PHOTOS} / ${PHOTOS}`);
      const thumbs = page.locator('.pd-gallery .thumbs');
      await expect.poll(() => thumbs.evaluate((t) => t.scrollLeft)).toBeGreaterThan(0);
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
      await expect(page.locator('.pd-gallery .thumbs button.active')).toBeInViewport();
    });
  });
}
