/**
 * 浏览器半的离线冒烟测试：最小 DOM/Canvas/React 桩，跑通加载 → 挂载 → 首帧。
 * 运行：node scripts/client-smoke.mjs
 */
const rafQueue = [];
let rafId = 0;

function makeContext2d() {
  const gradient = { addColorStop() {} };
  return {
    setTransform() {}, clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {},
    lineTo() {}, arc() {}, fill() {}, stroke() {}, drawImage() {},
    createRadialGradient() { return gradient; }
  };
}

const ctx2d = makeContext2d();

let configStub = {
  version: 1, enabled: true, city: "", coords: { lat: 30.29, lon: 120.16, label: "杭州" },
  refreshMinutes: 60, layer: "wallpaper", opacity: 0.9, intensity: 1,
  manualEffect: "auto", weatherChannels: ["uapi", "openmeteo"],
  locateChannels: ["ipapi", "ipwho", "ipinfo"],
  extraWind: false, lightning: true, nightDim: true
};

function makeElement(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    className: "",
    id: "",
    textContent: "",
    hidden: false,
    append(...kids) { for (const kid of kids) { kid.parentNode = node; node.children.push(kid); } },
    appendChild(kid) { kid.parentNode = node; node.children.push(kid); return kid; },
    replaceChildren(...kids) { node.children = []; node.append(...kids); },
    insertBefore(kid) { kid.parentNode = node; node.children.unshift(kid); },
    removeChild(kid) { node.children = node.children.filter((item) => item !== kid); kid.parentNode = null; },
    remove() { if (node.parentNode) node.parentNode.removeChild(node); },
    setAttribute(name, value) { node[name] = value; },
    addEventListener() {},
    removeEventListener() {},
    getContext() { return ctx2d; },
    getBoundingClientRect() { return { width: 1440, height: 900 }; },
    animate() { return { finished: Promise.resolve() }; }
  };
  Object.defineProperty(node, "width", { value: 0, writable: true });
  Object.defineProperty(node, "height", { value: 0, writable: true });
  return node;
}

const documentStub = {
  head: makeElement("head"),
  body: makeElement("body"),
  documentElement: makeElement("html"),
  hidden: false,
  createElement: (tag) => makeElement(tag),
  addEventListener() {},
  removeEventListener() {}
};

const fetchCalls = [];
globalThis.fetch = async (url, init) => {
  fetchCalls.push(String(url));
  if (String(url).includes("/weather-effects/config")) {
    if (init && init.method === "POST") {
      const patch = JSON.parse(init.body || "{}");
      configStub = Object.assign({}, configStub, patch);
    }
    return jsonResponse({ ok: true, config: configStub });
  }
  if (String(url).includes("/weather-effects/current")) {
    return jsonResponse({
      ok: true,
      stale: false,
      weather: {
        code: 61, isDay: true, temperature: 12.3, apparent: 10.1, humidity: 66,
        precipitation: 0.2, rain: 0.2, showers: 0, snow: 0, cloud: 88, pressure: 1012,
        windSpeed: 18.4, windGust: 32.5, windDirection: 210, visibility: 9000,
        place: "杭州", lat: 30.29, lon: 120.16, source: "uapi", fetchedAt: Date.now()
      }
    });
  }
  return jsonResponse({ ok: false, error: { message: "unexpected " + url } }, 500);
};

function jsonResponse(payload, status = 200) {
  return { ok: status < 400, status, async json() { return payload; } };
}

const windowStub = {
  innerWidth: 1440,
  innerHeight: 900,
  devicePixelRatio: 2,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  requestAnimationFrame(cb) { rafQueue.push(cb); rafId += 1; return rafId; },
  cancelAnimationFrame() {},
  addEventListener() {},
  removeEventListener() {},
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args)
};

let factory = null;
const moduleLoader = {
  load(definition) {
    if (definition.id !== "dsh-weather-effects") throw new Error("unexpected bundle id: " + definition.id);
    factory = definition.factory;
  }
};
windowStub.__ModuleLoader__ = moduleLoader;
globalThis.__ModuleLoader__ = moduleLoader;
globalThis.window = windowStub;
globalThis.document = documentStub;

const ReactStub = {
  createElement(type, props, ...children) {
    return { type, props: Object.assign({}, props, { children }) };
  },
  useState(value) { return [value, () => {}]; },
  useEffect() {}
};

await import("../lib/client.js");

const moduleExports = factory((id) => {
  if (id === "react") return ReactStub;
  throw new Error("unexpected require: " + id);
});

const registrations = {};
const components = {};
const intervals = [];
const disposers = [];
const ctx = {
  slots: {
    inject(slotName, callback) { return callback(); },
    register(options, component) {
      registrations[options.name] = options;
      components[options.name] = component;
      return () => {};
    }
  },
  theme: { getTheme: () => ({ active: { colorScheme: "dark" } }) },
  on() { return () => {}; },
  interval(callback) { intervals.push(callback); return () => {}; },
  effect(callback) { const dispose = callback(); if (typeof dispose === "function") disposers.push(dispose); return dispose; }
};

function assert(condition, label) {
  if (!condition) throw new Error("断言失败: " + label);
  console.log("✓", label);
}

await moduleExports.apply(ctx);
await new Promise((resolve) => setTimeout(resolve, 60));

const root = documentStub.body.children.find((node) => node.id === "dsh-weather-fx");
assert(Boolean(root), "特效层已挂到 body");
assert(root.style.opacity === "0.9", "不透明度生效");
assert(root.dataset.layer === "wallpaper", "默认壁纸层");
assert(root.dataset.scheme === "dark", "跟随深色主题");
assert(root.children.length === 4, "mist/canvas/night/flash 四层");
assert(documentStub.head.children.some((node) => node.dataset.dshWeatherEffects), "样式已注入 head");
assert(registrations["settings.section"] && registrations["settings.section"].id === "weather-effects", "设置页已注册");
assert(registrations["conversation.session.header.actions"], "顶栏入口已注册");
assert(fetchCalls.some((url) => url.includes("/current")), "已拉取天气");

// 渲染设置页与顶栏组件，覆盖组件函数体与提交路径
function deepRender(node) {
  if (Array.isArray(node)) return node.map(deepRender);
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (typeof node.type === "function") return deepRender(node.type(node.props));
  const props = Object.assign({}, node.props);
  const children = props.children;
  if (children) {
    props.children = (Array.isArray(children) ? children : [children]).map(deepRender);
  }
  return { type: node.type, props };
}

function renderComponent(name) {
  const factoryFn = components[name];
  if (!factoryFn) throw new Error("缺少组件: " + name);
  const element = factoryFn();
  return { element, tree: deepRender(element) };
}

const settings = renderComponent("settings.section");
assert(JSON.stringify(settings.tree).includes("当前位置"), "设置页可渲染且含城市区");
assert(JSON.stringify(settings.tree).includes("数据渠道"), "设置页含数据渠道卡片");
assert(JSON.stringify(settings.tree).includes("UAPI 聚合") && JSON.stringify(settings.tree).includes("ip-api"), "渠道列表按顺序展示");
assert(JSON.stringify(settings.tree).includes("来源 UAPI 聚合"), "天气卡片显示数据来源");

const chip = renderComponent("conversation.session.header.actions");
assert(chip.tree && chip.tree.type === "button", "顶栏为简洁按钮");
assert(JSON.stringify(chip.tree).includes("当前位置："), "顶栏悬浮显示当前位置");
assert(JSON.stringify(chip.tree).includes("体感 10°"), "悬浮显示体感");
assert(JSON.stringify(chip.tree).includes("湿度 66%"), "悬浮显示湿度");
assert(JSON.stringify(chip.tree).includes("风速 18 km/h"), "悬浮显示风速");
chip.element.props.toggle();
assert(root.style.opacity === "0", "点击顶栏关闭特效");
const offChip = renderComponent("conversation.session.header.actions");
assert(JSON.stringify(offChip.tree).includes("is-off"), "关闭态使用带斜杠图标");
offChip.element.props.toggle();
assert(root.style.opacity === "0.9", "再次点击恢复特效");

// 渠道开关：至少保留一个；勾选变化后立即重新取数
function collectChannels(tree) {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    if (node.type === "label" && node.props && node.props.className === "dswf-channel") {
      found.push(node.props.children[0]);
      return;
    }
    const children = node.props && node.props.children;
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk(tree);
  return found;
}

const settingsProps = settings.element.props;
settingsProps.commit({ weatherChannels: ["uapi"] });
await new Promise((resolve) => setTimeout(resolve, 500));
assert(JSON.stringify(configStub.weatherChannels) === JSON.stringify(["uapi"]), "可关闭单个天气渠道");

const before = fetchCalls.filter((url) => url.includes("/current")).length;
const lastChannel = collectChannels(renderComponent("settings.section").tree);
assert(lastChannel.length === 5, "五条渠道各有一个开关");
lastChannel[0].props.onChange();
await new Promise((resolve) => setTimeout(resolve, 500));
assert(JSON.stringify(configStub.weatherChannels) === JSON.stringify(["uapi"]), "最后一个天气渠道不能关闭");

lastChannel[1].props.onChange();
await new Promise((resolve) => setTimeout(resolve, 500));
assert(JSON.stringify(configStub.weatherChannels) === JSON.stringify(["uapi", "openmeteo"]), "重新勾选后按内置顺序恢复");
assert(fetchCalls.filter((url) => url.includes("/current")).length > before, "切换渠道后立即重新取数");

settingsProps.commit({ debug: true });
const debugChip = renderComponent("conversation.session.header.actions");
assert(JSON.stringify(debugChip.tree).includes("dswf-debug-select"), "调试模式显示预设下拉");
debugChip.element.props.onDebugChange("none");
assert(root.style.opacity === "0", "调试切换预设即时预览");
debugChip.element.props.onDebugChange("auto");
assert(root.style.opacity === "0.9", "调试恢复自动预览");
settingsProps.commit({ debug: false });
settingsProps.commit({ layer: "front" });
await new Promise((resolve) => setTimeout(resolve, 500));
assert(root.dataset.layer === "front", "切换前景层即时生效");

settingsProps.commit({ manualEffect: "none" });
await new Promise((resolve) => setTimeout(resolve, 500));
assert(root.style.opacity === "0", "手动关闭特效后隐藏");

settingsProps.commit({ manualEffect: "auto" });
await new Promise((resolve) => setTimeout(resolve, 500));
assert(root.style.opacity === "0.9", "恢复自动后重新显示");

// 手动推进两帧，覆盖 update/render 主路径
for (let i = 0; i < 3; i += 1) {
  const callback = rafQueue.shift();
  if (callback) callback(1000 + i * 40);
}
assert(true, "帧循环无异常");

await new Promise((resolve) => setTimeout(resolve, 20));
for (const dispose of disposers) dispose();

console.log("\n浏览器半冒烟测试全部通过");