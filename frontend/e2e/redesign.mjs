// Read-only visual and keyboard regression checks after ledger-audit.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";

const { EDGE_PATH, E2E_BASE_URL = "https://localhost:8444", E2E_LOGIN, E2E_PASSWORD,
  E2E_SCREENSHOTS, TEST_SELF_SIGNED } = process.env;
assert.equal(E2E_BASE_URL, "https://localhost:8444", "Use the disposable local instance only");
assert.ok(E2E_LOGIN && E2E_PASSWORD, "Set E2E_LOGIN and E2E_PASSWORD");

const desktop = { width: 1440, height: 960 };
const mobile = { width: 390, height: 844 };
const failures = [];
const browser = await chromium.launch({ executablePath: EDGE_PATH, headless: true });
try {
  const page = await browser.newPage({
    baseURL: E2E_BASE_URL, locale: "ru-RU", viewport: desktop, reducedMotion: "no-preference",
    ignoreHTTPSErrors: TEST_SELF_SIGNED === "1", serviceWorkers: "block",
  });
  page.setDefaultTimeout(10000);
  await page.route("**/*", route => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    const session = request.method() === "POST" && ["/api/v1/session", "/api/v1/session/logout"].includes(pathname);
    if (origin === E2E_BASE_URL && (session || ["GET", "HEAD"].includes(request.method()))) {
      return route.continue();
    }
    failures.push("Blocked unexpected " + request.method() + " " + pathname);
    return route.abort();
  });
  page.on("pageerror", error => failures.push(error.message));
  page.on("console", msg => {
    if (msg.type() !== "error") return;
    if (msg.location().url === E2E_BASE_URL + "/api/v1/session" && /Failed to load resource.*401/.test(msg.text())) return;
    failures.push(msg.text());
  });
  page.on("response", response => {
    if (response.request().resourceType() === "image" && response.status() >= 400) {
      failures.push("Image HTTP " + response.status() + " " + new URL(response.url()).pathname);
    }
  });

  const button = name => page.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true, level: 1 });
  const dialog = page.getByRole("dialog");
  const focused = locator => locator.and(page.locator(":focus")).waitFor();
  const search = button("Поиск");
  const query = dialog.getByRole("textbox", { name: "Поиск по складу" });
  const login = page.getByLabel("Логин", { exact: true });
  const password = page.getByLabel("Пароль", { exact: true });
  const version = () => page.evaluate(async () => {
    const response = await fetch("/api/v1/warehouse/version", { cache: "no-store", redirect: "error" });
    if (!response.ok) throw new Error("Warehouse HTTP " + response.status);
    return (await response.json()).version;
  });

  async function inspect(name, capture = false) {
    await page.mouse.move(1, 1);
    const label = name + "-" + page.viewportSize().width;
    const issues = await page.evaluate(async () => {
      const problems = [];
      await document.fonts.ready;
      await Promise.all([...document.images].map(async img => {
        const source = img.currentSrc || img.src;
        // Lazy images hidden at this breakpoint may not be requested by the browser.
        const image = !img.complete && img.loading === "lazy" ? new Image() : img;
        if (image !== img) image.src = source;
        try {
          await image.decode();
          if (!image.naturalWidth || !image.naturalHeight) throw new Error();
        } catch {
          problems.push("Undecodable image " + source);
        }
      }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Observe real transitions before measuring. Never turn animations off for screenshots.
      const animations = document.getAnimations().filter(a => a.playState === "running");
      for (const animation of animations) {
        if (animation.effect.getTiming().iterations === Infinity) problems.push("Infinite animation");
      }
      await Promise.allSettled(animations.filter(a => a.effect.getComputedTiming().endTime < 1000)
        .map(a => a.finished));
      for (const element of [document.documentElement, ...document.querySelectorAll('[role="dialog"]')]) {
        const overflow = element.scrollWidth - element.clientWidth;
        if (overflow > 0) problems.push(element.tagName + " overflows by " + overflow + "px");
      }
      return problems;
    });
    failures.push(...issues.map(issue => label + " " + issue));
    if (capture && E2E_SCREENSHOTS) {
      const path = join(E2E_SCREENSHOTS, "redesign-" + label);
      await page.screenshot({ path: path + ".png" });
      if (name === "today") await page.screenshot({ path: path + "-full.png", fullPage: true });
    }
  }

  async function escapeTo(opener) {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await focused(opener);
  }

  async function checkSearch() {
    await search.focus();
    await page.keyboard.press("Control+k");
    await focused(query);
    await query.fill("Несуществующее наименование товара для проверки поиска");
    await dialog.getByText("Ничего не найдено", { exact: true }).waitFor();
    await inspect("no-results");
    await escapeTo(search);

    await search.click();
    await focused(query);
    await query.fill("папка");
    await dialog.getByRole("button", { name: /Папка.*P-137/ }).click();
    await dialog.waitFor({ state: "hidden" });
    await heading("Товары и склад").waitFor();
    assert.equal(new URL(page.url()).pathname, "/stock");
    assert.equal(await page.getByRole("textbox", { name: "Поиск товаров" }).inputValue(), "P-137");
    const products = page.locator(".ledger-product");
    assert.equal(await products.count(), 1);
    await products.getByText("Папка", { exact: true }).waitFor();
    await inspect("filtered-stock");

    await search.focus();
    await page.keyboard.press("Control+k");
    await focused(query);
    await query.fill("0001");
    const result = dialog.getByRole("button", { name: /№\s*0001.*Альфа/ });
    await result.waitFor();
    await page.keyboard.press("Tab");
    await focused(result);
    await page.keyboard.press("Enter");
    assert.equal(await dialog.locator(".order-customer h2").innerText(), "Альфа");
    // Radix may move focus to the dialog itself when the search result is removed.
    await dialog.and(page.locator(":focus-within")).waitFor();
    await escapeTo(search);
  }

  async function navigateToOrders(narrow) {
    const toggle = button("Свернуть или развернуть меню");
    const rail = page.locator(".rail");
    if (narrow) {
      const menu = button("Открыть меню");
      await menu.click();
      await dialog.getByRole("navigation", { name: "Разделы" }).waitFor();
      await dialog.locator(":focus").waitFor();
      await inspect("menu", true);
      await escapeTo(menu);
      await menu.press("Enter");
      await dialog.getByRole("link", { name: "Продажи", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
    } else {
      const expanded = (await rail.boundingBox()).width;
      await toggle.press("Enter");
      await inspect("compact");
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.ok((await rail.boundingBox()).width < expanded, "Rail did not collapse");
      const sales = rail.getByRole("link", { name: "Продажи", exact: true });
      await sales.press("Enter");
      await heading("Продажи").waitFor();
      assert.equal(await sales.getAttribute("aria-current"), "page");
      await toggle.press("Enter");
      await inspect("expanded");
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      assert.equal((await rail.boundingBox()).width, expanded);
    }
    await heading("Продажи").waitFor();
    assert.equal(new URL(page.url()).pathname, "/orders");
  }

  async function checkOrderPanel() {
    const order = page.locator(".order-link").and(button("Открыть заказ № 0001"));
    await order.focus();
    await page.keyboard.press("Enter");
    await dialog.locator(":focus").waitFor();
    await dialog.getByText("5 из 9 шт.", { exact: true }).waitFor();
    await dialog.getByText("360 ₽", { exact: true }).and(dialog.locator("dd")).waitFor();
    await dialog.getByText("360 ₽", { exact: true }).and(dialog.locator("strong")).waitFor();
    await inspect("panel", true);
    const close = dialog.getByRole("button", { name: "Закрыть", exact: true });
    await close.focus();
    await page.keyboard.press("Shift+Tab");
    await dialog.locator(":focus").waitFor();
    assert.equal(await close.evaluate(el => el.matches(":focus")), false);
    await page.keyboard.press("Tab");
    await focused(close);
    await page.keyboard.press("Control+k");
    await dialog.locator(".order-customer h2").waitFor();
    assert.equal(await query.count(), 0, "Shortcut replaced an open order");
    await escapeTo(order);
    assert.ok(await order.evaluate(el => {
      const style = getComputedStyle(el);
      return el.matches(":focus-visible") && ((style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0)
        || style.boxShadow !== "none");
    }), "Missing visible keyboard focus after closing the order");
  }

  await page.goto("/");
  await login.waitFor();
  for (const viewport of [mobile, desktop]) {
    await page.setViewportSize(viewport);
    assert.equal(await login.inputValue(), "");
    assert.equal(await password.inputValue(), "");
    await inspect("login", true);
  }
  await login.fill(E2E_LOGIN);
  await password.fill(E2E_PASSWORD).catch(() => { throw new Error("Could not fill password"); });
  await button("Войти").click();
  await button("Мой профиль").waitFor();
  const initial = await version();
  assert.ok(Number.isInteger(initial));
  await heading("Сегодня").waitFor();
  for (const width of [320,375,410,735,756,901,1024,1181,1251,1280,1366,1536,1920]) {
    await page.setViewportSize({width,height:768});
    await inspect("overview",width===1366);
    const fit = await page.evaluate(()=>{
      const actions = document.querySelector(".day-shortcuts");
      const image = document.querySelector("main .warehouse-art");
      const box = image.getBoundingClientRect();
      const artLeft = box.x + Math.max(0,box.width - box.height * image.naturalWidth/image.naturalHeight)/2;
      const overlaps = [...actions.children].some(el => {
        const rect=el.getBoundingClientRect();
        return rect.right > artLeft && rect.top < box.bottom;
      });
      return !overlaps && actions.scrollWidth <= actions.clientWidth+1;
    });
    if (!fit) failures.push("Action layout at "+width);
  }
  for (const viewport of [desktop, mobile]) {
    await page.setViewportSize(viewport);
    if (viewport === mobile) await page.goto("/");
    await heading("Сегодня").waitFor();
    assert.equal(await page.locator(".order-link").count(), 5, "Run ledger-audit.mjs first");
    if (viewport === desktop) await page.locator("main .warehouse-art").waitFor();
    await inspect("today", true);
    await checkSearch();
    await navigateToOrders(viewport === mobile);
    await checkOrderPanel();
    console.log("Search, navigation and keyboard", viewport.width);
  }
  for (const path of ["", "stock", "orders", "money", "deliveries", "purchases", "partners", "tasks", "reports", "documents"]) {
    assert.equal((await page.goto("/" + path)).status(), 200);
    await page.locator("main h1").waitFor();
    if (path === "tasks") await page.locator(".line-task").first().waitFor();
    for (const viewport of [desktop, { width: 900, height: 900 }, mobile, { width: 320, height: 844 }]) {
      await page.setViewportSize(viewport);
      await inspect(path || "today");
    }
  }
  assert.equal(await version(), initial, "Warehouse changed during the read-only UI test");
  await page.setViewportSize(desktop);
  await button("Мой профиль").click();
  await dialog.getByRole("button", { name: "Выйти", exact: true }).click();
  await login.waitFor();
  assert.deepEqual(failures, []);
  console.log("Redesign checks passed with normal motion");
} finally {
  await browser.close();
}
