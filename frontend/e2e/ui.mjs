// Read-only checks on a disposable HTTPS instance populated by live.mjs write.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";

const { EDGE_PATH, E2E_BASE_URL = "https://localhost:8444", E2E_LOGIN, E2E_PASSWORD,
  E2E_SCREENSHOTS, TEST_SELF_SIGNED } = process.env;
const target = new URL(E2E_BASE_URL);
assert.ok(E2E_LOGIN && E2E_PASSWORD, "Set E2E_LOGIN and E2E_PASSWORD");
assert.equal(target.protocol, "https:");
assert.ok(["localhost", "127.0.0.1"].includes(target.hostname) && target.port !== "8443",
  "Use the local test instance, not the owner workspace");

const browser = await chromium.launch({ executablePath: EDGE_PATH, headless: true });
try {
  const page = await browser.newPage({
    baseURL: target.origin, locale: "ru-RU", reducedMotion: "reduce",
    ignoreHTTPSErrors: TEST_SELF_SIGNED === "1",
  });
  page.setDefaultTimeout(10000);
  const failures = [];
  page.on("pageerror", e => failures.push(e.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    // The signed-out probe is expected to receive HTTP 401 before login.
    if (message.location().url === target.origin + "/api/v1/session" &&
        /Failed to load resource.*401/.test(message.text())) return;
    failures.push(message.text());
  });
  await page.route("**/*", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (["GET", "HEAD"].includes(request.method()) ||
        (request.method() === "POST" && ["/api/v1/session", "/api/v1/session/logout"].includes(path))) {
      return route.continue();
    }
    failures.push("Unexpected write: " + path);
    return route.abort();
  });

  async function checkLayout(name) {
    await page.mouse.move(1,1);
    const metrics = await page.evaluate(async () => {
      await document.fonts.ready;
      const root = document.documentElement;
      const moving = Array.from(document.querySelectorAll("body *")).filter(el => {
        const style = getComputedStyle(el);
        const nonzero = durations => durations.split(",").some(s => parseFloat(s) > 0);
        return (style.animationName !== "none" && nonzero(style.animationDuration)) ||
          (style.transitionProperty !== "none" && nonzero(style.transitionDuration));
      });
      return { overflow: root.scrollWidth - root.clientWidth,
        motion: moving.slice(0, 3).map(el => el.tagName + "." + el.getAttribute("class")) };
    });
    const label = name + "-" + page.viewportSize().width;
    if (metrics.overflow || metrics.motion.length) failures.push({ label, ...metrics });
    if (E2E_SCREENSHOTS) await page.screenshot({
      path: join(E2E_SCREENSHOTS, "ui-" + label + ".png"), fullPage: true,
    });
  }

  const widths = [1440, 900, 390, 320];
  const resize = width => page.setViewportSize({ width, height: width >= 900 ? 900 : 844 });
  const button = name => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await page.getByLabel("Логин", { exact: true }).waitFor();
  for (const width of widths) {
    await resize(width);
    await checkLayout("login");
  }
  await page.getByLabel("Логин", { exact: true }).fill(E2E_LOGIN);
  await page.getByLabel("Пароль", { exact: true }).fill(E2E_PASSWORD);
  await button("Войти").click();
  await button("Мой профиль").waitFor();

  for (const path of ["", "stock", "orders", "money", "deliveries", "purchases", "partners", "tasks", "reports", "documents"]) {
    if (path) assert.equal((await page.goto("/" + path)).status(), 200);
    await page.locator("main h1").waitFor();
    for (const width of widths) {
      await resize(width);
      await checkLayout(path || "today");
      if (path !== "orders") continue;
      const order = page.locator(".order-link").first();
      const dialog = page.getByRole("dialog");
      await order.press("Enter");
      await dialog.locator(":focus").waitFor();
      await checkLayout("order-dialog");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await order.and(page.locator(":focus")).waitFor();
    }
    console.log("Inspected", "/" + path, widths);
  }
  await resize(1440);
  for (const [label,slug] of [["Сотрудники","team"],["История операций","history"],["Как пользоваться","help"],["Поручения","assign"]]) {
    await button(label).click();
    const modal = page.getByRole("dialog");
    if (slug==="help") {
      await button("Знакомство за 3 шага").click();
      for (let i=1;i<=3;i++) {
        await modal.getByText("Шаг "+i+" из 3").waitFor();
        await button(i===3?"Завершить":"Дальше").click();
      }
    }
    if (slug==="assign") await modal.getByRole("combobox").waitFor();
    if (slug==="history") await modal.locator(".event-line").first().waitFor();
    if (slug==="team") await modal.getByRole("button",{name:"Добавить сотрудника"}).waitFor();
    for (const width of widths) {
      await resize(width);
      await checkLayout(slug);
      assert.equal(await modal.evaluate(el=>el.scrollWidth>el.clientWidth),false,slug+" overflows at "+width);
    }
    await page.keyboard.press("Escape");
    await modal.waitFor({state:"hidden"});
    await resize(1440);
  }
  await button("Мой профиль").click();
  await button("Выйти").click();
  await page.getByLabel("Логин", { exact: true }).waitFor();
  assert.deepEqual(failures, []);
  console.log("Responsive layout, reduced motion and keyboard checks passed");
} finally {
  await browser.close();
}
