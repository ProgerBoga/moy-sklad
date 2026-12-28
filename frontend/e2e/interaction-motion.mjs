import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const baseURL = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
let browser;
before(async () => {
  const options = { headless: true, timeout: 120000 };
  if (process.platform === "win32") options.args = ["--disable-gpu"];
  if (process.env.EDGE_PATH) options.executablePath = process.env.EDGE_PATH;
  else if (process.platform === "win32" && !process.env.PLAYWRIGHT_BROWSERS_PATH) options.channel = "msedge";
  browser = await chromium.launch(options);
});
after(async () => browser?.close());

async function overview(t, reducedMotion, mobile = false) {
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 };
  const page = await browser.newPage({ baseURL, viewport, reducedMotion, hasTouch: mobile });
  t.after(() => page.close());
  page.setDefaultTimeout(Number(process.env.E2E_TIMEOUT_MS || 15000));
  await page.goto("/");
  await page.locator("button.metric").first().waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document.getAnimations().filter(a => a.effect.getComputedTiming().endTime !== Infinity);
    await Promise.allSettled(finite.map(a => a.finished));
  });
  return page;
}

async function bounds(locator) {
  return locator.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(a => a.finished));
    const { y, width } = el.getBoundingClientRect();
    return { y, width };
  });
}

test("Отключение анимации при закрытии освобождает страницу и возвращает фокус", async t => {
  const page = await overview(t, "no-preference");
  const trigger = page.locator(".global-search");
  await trigger.press("Enter");
  await page.locator(".sheet input:focus").waitFor();
  // Hold the real exit until the media query changes, regardless of machine speed.
  await page.addStyleTag({ content: '.sheet[data-state="closed"], .overlay[data-state="closed"] { animation-play-state: paused }' });
  await page.locator(".overlay").click({ position: { x: 30, y: 120 } });
  await page.locator('.sheet[data-state="closed"]').waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".sheet, .overlay").first().waitFor({ state: "detached" });
  await trigger.and(page.locator(":focus")).waitFor();
  await trigger.click();
  await page.locator(".sheet input:focus").waitFor();
});

for (const motion of ["no-preference", "reduce"]) {
  const reduced = motion === "reduce";
  test(`Наведение на карточку и нажатие кнопки (${motion})`, async t => {
    const page = await overview(t, motion);
    const card = page.locator("button.metric").first();
    const normal = await bounds(card);
    await card.hover();
    const hover = await bounds(card);
    assert.ok(reduced ? hover.y === normal.y : hover.y < normal.y, "Положение карточки при наведении");
    const button = page.getByRole("button", { name: "Новый заказ", exact: true });
    await button.hover();
    assert.deepEqual(await bounds(card), normal);
    const before = await bounds(button);
    await page.mouse.down();
    const pressed = await bounds(button);
    assert.ok(reduced ? pressed.width === before.width : pressed.width < before.width, "Размер нажатой кнопки");
    await page.mouse.up();
    await page.getByRole("dialog", { name: "Новый заказ" }).waitFor();
  });

  for (const mobile of [false, true]) {
    const title = mobile ? "Разделы" : "Поиск";
    test(`${title} — направление, содержимое при закрытии и фокус (${motion})`, async t => {
      const page = await overview(t, motion, mobile);
      // Capture the closing frame before Radix unmounts the inert dialog.
      const frames = await page.evaluateHandle(() => {
        const log = [];
        document.addEventListener("animationstart", ({ target: el, pseudoElement }) => {
          if (pseudoElement || !el.matches(".sheet")) return;
          const direction = el.getAnimations().flatMap(a => a.effect.getKeyframes()).map(frame => {
            const x = parseFloat(frame.translate) || (frame.transform && frame.transform !== "none"
              ? new DOMMatrixReadOnly(frame.transform).m41 : 0);
            return Math.sign(x);
          }).find(Boolean);
          log.push({ state: el.dataset.state, direction, title: el.querySelector("h2")?.textContent,
            body: el.querySelector("input")?.value ?? el.querySelector('a[href="/stock"]')?.textContent });
        });
        return log;
      });
      const trigger = page.getByRole("button", { name: mobile ? "Открыть меню" : "Поиск", exact: true });
      if (mobile) await trigger.tap();
      else await trigger.click();
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      await dialog.waitFor();
      await bounds(dialog);
      if (!mobile) await dialog.getByRole("textbox").fill("BX-120");
      await page.keyboard.press("Escape");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await trigger.and(page.locator(":focus")).waitFor();
      const events = await frames.jsonValue();
      if (reduced) return assert.deepEqual(events, []);
      for (const state of ["open", "closed"]) {
        const frame = events.find(e => e.state === state && e.direction === (mobile ? -1 : 1));
        assert.equal(frame?.title, title, `Заголовок и направление при ${state}`);
        if (state === "closed") assert.equal(frame.body, mobile ? "Товары и склад" : "BX-120");
      }
    });
  }
}
