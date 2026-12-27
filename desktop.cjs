// Windows client. Each window has its own temporary browser profile and a
// private pipe to the same FastAPI application used by the HTTPS version.
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { once } = require("node:events");
const { homedir } = require("node:os");

const origin = "https://localhost:18641"; // virtual origin, never bound to a port
const runtime = join(homedir(), ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies");

function installation() {
  const local = join(__dirname, ".local");
  if (existsSync(join(local, "roles.json"))) return local;
  // A copy of the release zip may be run from another directory on this PC.
  const link = join(process.env.LOCALAPPDATA, "MoySklad", "installation.txt");
  if (existsSync(link)) return join(readFileSync(link, "utf8").trim(), ".local");
  throw new Error("Сначала установите локальную базу «Мой склад».");
}

function findBrowser() {
  const candidates = [
    ["ProgramFiles","Google","Chrome","Application","chrome.exe"],
    ["ProgramFiles","Yandex","YandexBrowser","Application","browser.exe"],
    ["LOCALAPPDATA","Yandex","YandexBrowser","Application","browser.exe"],
    ["ProgramFiles(x86)","Microsoft","Edge","Application","msedge.exe"],
  ];
  return candidates.map(([key,...path]) => join(process.env[key] || "", ...path)).find(existsSync);
}

async function startBackend(storage, test) {
  const child = spawn(join(runtime,"python","python.exe"),
    ["-m","app.desktop",storage,...(test ? ["--test-db"] : [])], {
      cwd:join(__dirname,"backend"), windowsHide:true, stdio:["pipe","pipe","ignore"],
      env:{...process.env,PYTHONPATH:join(storage,"libs"),PYTHONDONTWRITEBYTECODE:"1",PYTHONUTF8:"1"},
    });
  const reader = createInterface({input:child.stdout,crlfDelay:Infinity});
  const pending = new Map();
  let sequence = 0;
  let closed = false;
  function failed() {
    closed = true;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  }
  child.once("error",failed);
  child.stdin.on("error",failed);
  reader.once("close",failed);
  const ready = new Promise(resolve=>pending.set(0,resolve));
  reader.on("line",line=>{
    try {
      const result = JSON.parse(line);
      const id = result.ready ? 0 : result.id;
      pending.get(id)?.(result);
      pending.delete(id);
    } catch { failed(); child.stdin.end(); }
  });
  const timer = setTimeout(()=>{failed();child.stdin.end();},80000);
  const startup = await ready;
  clearTimeout(timer);
  if (!startup?.ready) throw new Error("Не удалось открыть базу.");
  return {
    async request(request) {
      if (closed) return null;
      const url = new URL(request.url());
      const id=++sequence;
      const headers = request.headers();
      const packet = {
        id, path:url.pathname+url.search, method:request.method(),
        headers:Object.fromEntries(["content-type","origin","idempotency-key","x-csrf-token"]
          .filter(k=>headers[k]).map(k=>[k,headers[k]])),
        body:request.postDataBuffer()?.toString("base64")??"",
      };
      return new Promise(resolve=>{
        pending.set(id,resolve);
        child.stdin.write(JSON.stringify(packet)+"\n");
      });
    },
    async close() {
      if (closed) return;
      const finished=once(child,"exit");
      child.stdin.end();
      await finished;
    },
  };
}

async function openWindow({storage=installation(),test=false,headless=false,executablePath=findBrowser()}={}) {
  const { chromium } = require(join(runtime,"node","node_modules","playwright"));
  if (typeof test!=="boolean") throw new Error("Проверьте режим запуска.");
  const backend = await startBackend(storage,test);
  let context;
  try {
    if (!executablePath) throw new Error("Браузер не найден");
    const env={...process.env};
    for (const key of Object.keys(env)) {
      if (/^(POSTGRES_|E2E_|SKLAD_|PGPASSWORD)/.test(key)) delete env[key];
    }
    context = await chromium.launchPersistentContext("",{
      executablePath, headless, env, chromiumSandbox:true, serviceWorkers:"block",
      offline:true, locale:"ru-RU", viewport:null, acceptDownloads:false,
      args:headless?[]:["--app=about:blank","--window-size=1280,860"],
    });
    await context.route("**/*",async route=>{
      const req=route.request();
      if (new URL(req.url()).origin!==origin || !["GET","POST"].includes(req.method())) {
        return route.abort("blockedbyclient");
      }
      const result=await backend.request(req);
      if (!result) return route.abort("connectionfailed");
      await route.fulfill({status:result.status,headers:result.headers,body:Buffer.from(result.body,"base64")});
    });
    const page=context.pages()[0]??await context.newPage();
    for (const extra of context.pages().slice(1)) await extra.close();
    context.on("page",extra=>{if(extra!==page) void extra.close().catch(()=>{});});
    const closed=new Promise(resolve=>{
      context.once("close",()=>backend.close().finally(resolve));
    });
    page.on("close",()=>context.close().catch(()=>{}));
    await page.goto(origin+"/",{waitUntil:"domcontentloaded",timeout:30000});
    await page.getByLabel("Логин",{exact:true}).waitFor({timeout:15000});
    return {page,context,closed};
  } catch(e) {
    await context?.close().catch(()=>{});
    await backend.close();
    throw e;
  }
}

module.exports={openWindow,findBrowser,origin};
if (require.main===module) {
  openWindow().then(({closed})=>closed).catch(()=>{
    console.error("Не удалось запустить «Мой склад». Проверьте установку приложения, базы и браузера.");
    process.exitCode=1;
  });
}
