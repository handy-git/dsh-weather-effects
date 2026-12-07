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
    lineTo() {}, arc() {}, ellipse() {}, fill() {}, stroke() {}, drawImage() {},
    createRadialGradient() { return gradient; }
  };
}

const ctx2d = makeContext2d();

function pad2(value) {
  return String(value).padStart(2, "0");
}

/** 取「今天还未过去」的整点，保证悬浮提示的下班一行稳定命中。 */
function nextHourSlot() {
  const now = new Date();
  const next = new Date(now.getTime() + 60 * 60 * 1000);
  next.setMinutes(0, 0, 0);
  const sameDay = next.getDate() === now.getDate();
  const hour = sameDay ? next.getHours() : 23;
  const minute = sameDay ? 0 : 59;
  const day = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const time = `${pad2(hour)}:${pad2(minute)}`;
  return { time, stamp: `${day} ${time}` };
}

const offWorkSlot = nextHourSlot();

let configStub = {
  version: 1, enabled: true, city: "", coords: { lat: 30.29, lon: 120.16, label: "杭州市", source: "city" },
  refreshMinutes: 60, layer: "wallpaper", opacity: 0.9, intensity: 1,
  manualEffect: "auto", weatherChannels: ["uapi", "openmeteo"],
  locateChannels: ["ipapi", "ipwho", "ipinfo"],
  extraWind: false, lightning: true, nightDim: true, rainClouds: true,
  seasonal: true, offWorkTime: offWorkSlot.time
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
    getBoundingClientRect() { return { width: 1440, height: 900, top: 0, left: 0, right: 1440, bottom: 40 }; },
    contains(other) { return other === node || node.children.includes(other); },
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
const configPosts = [];
const locateRegionCalls = [];
let weatherStub = {
  code: 61, isDay: true, temperature: 12.3, apparent: 10.1, humidity: 66,
  precipitation: 0.2, rain: 0.2, showers: 0, snow: 0, cloud: 88, pressure: 1012,
  windSpeed: 18.4, windGust: 32.5, windDirection: 210, visibility: 9000,
  place: "杭州 · 浙江省 · 中国", lat: 30.29, lon: 120.16, source: "uapi",
  hourly: [{ time: offWorkSlot.stamp, temperature: 9.4, summary: "小雨", pop: 35 }]
};
const regionsStub = [
  {
    name: "浙江省", code: "330000",
    children: [{
      name: "杭州市", code: "330100",
      children: [{ name: "西湖区", code: "330106" }, { name: "滨江区", code: "330108" }]
    }]
  },
  {
    name: "上海市", code: "310000",
    children: [{
      name: "市辖区", code: "310100",
      children: [{ name: "松江区", code: "310117" }]
    }]
  }
];

globalThis.fetch = async (url, init) => {
  fetchCalls.push(String(url));
  if (String(url).includes("/weather-effects/regions")) {
    return jsonResponse({ ok: true, regions: regionsStub });
  }
  if (String(url).includes("/weather-effects/locate/region")) {
    const body = JSON.parse((init && init.body) || "{}");
    locateRegionCalls.push(body);
    configStub = Object.assign({}, configStub, {
      coords: { lat: 30.26, lon: 120.13, label: body.label, source: "region", adcode: body.adcode }
    });
    weatherStub = Object.assign({}, weatherStub, { place: body.label });
    return jsonResponse({ ok: true, config: configStub });
  }
  if (String(url).includes("/weather-effects/locate/ip")) {
    configStub = Object.assign({}, configStub, {
      coords: { lat: 31.22, lon: 121.46, label: "上海市 · 上海城区 · 松江区", source: "ip" }
    });
    return jsonResponse({ ok: true, config: configStub });
  }
  if (String(url).includes("/weather-effects/config")) {
    if (init && init.method === "POST") {
      const patch = JSON.parse(init.body || "{}");
      configPosts.push(patch);
      configStub = Object.assign({}, configStub, patch);
    }
    return jsonResponse({ ok: true, config: configStub });
  }
  if (String(url).includes("/weather-effects/current")) {
    return jsonResponse({ ok: true, stale: false, weather: Object.assign({}, weatherStub, { fetchedAt: Date.now() }) });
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

// 轻量 hooks 实现：同一组件多次渲染时保留 state，effect 只执行一次。
const hookState = new Map();
const effectRan = new Set();
const effectDisposers = [];
let renderKey = "";
let hookIndex = 0;
let anonSeq = 0;

function withHooks(key, render) {
  const savedKey = renderKey;
  const savedIndex = hookIndex;
  renderKey = key;
  hookIndex = 0;
  try {
    return render();
  } finally {
    renderKey = savedKey;
    hookIndex = savedIndex;
  }
}

function componentKey(type) {
  if (type.__smokeId === undefined) {
    anonSeq += 1;
    Object.defineProperty(type, "__smokeId", { value: (type.name || "anon") + "#" + anonSeq });
  }
  return type.__smokeId;
}

const ReactStub = {
  createElement(type, props, ...children) {
    return { type, props: Object.assign({}, props, { children }) };
  },
  useState(value) {
    const key = renderKey + "/" + (hookIndex++);
    if (!hookState.has(key)) hookState.set(key, typeof value === "function" ? value() : value);
    const set = (next) => {
      hookState.set(key, typeof next === "function" ? next(hookState.get(key)) : next);
    };
    return [hookState.get(key), set];
  },
  useEffect(effect) {
    const key = renderKey + "/" + (hookIndex++);
    if (effectRan.has(key)) return;
    effectRan.add(key);
    const dispose = effect();
    if (typeof dispose === "function") effectDisposers.push(dispose);
  }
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
assert(root.children.length === 5, "mist/rainbow/canvas/night/flash 五层");
assert(documentStub.head.children.some((node) => node.dataset.dshWeatherEffects), "样式已注入 head");
assert(registrations["settings.section"] && registrations["settings.section"].id === "weather-effects", "设置页已注册");
assert(registrations["conversation.session.header.actions"], "顶栏入口已注册");
assert(fetchCalls.some((url) => url.includes("/current")), "已拉取天气");

// 渲染设置页与顶栏组件，覆盖组件函数体与提交路径
function deepRender(node) {
  if (Array.isArray(node)) return node.map(deepRender);
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (typeof node.type === "function") {
    return deepRender(withHooks(componentKey(node.type), () => node.type(node.props)));
  }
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
assert(JSON.stringify(settings.tree).includes("天气特效"), "设置页含标题与城市区");
assert(JSON.stringify(settings.tree).includes("数据渠道"), "设置页含数据渠道卡片");
assert(JSON.stringify(settings.tree).includes("UAPI 聚合") && JSON.stringify(settings.tree).includes("ip-api"), "渠道列表按顺序展示");
assert(JSON.stringify(settings.tree).includes("来源 UAPI 聚合"), "天气卡片显示数据来源");
const settingsText = JSON.stringify(settings.tree);
for (const removed of ["不能全部关闭", "仅用于本地渲染", "未选择城市时按 IP 自动定位", "壁纸层在界面内容之下", "含省市区"]) {
  assert(!settingsText.includes(removed), "已移除提示文案: " + removed);
}
assert(!settingsText.includes("dswf-channel-hint"), "渠道项不再带说明行");

// 设置页排版：位置卡三按钮 + 天气卡只保留天气指标
function findNodes(tree, predicate) {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    if (predicate(node)) found.push(node);
    const children = node.props && node.props.children;
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk(tree);
  return found;
}

const buttonLabels = findNodes(settings.tree, (node) => node.type === "button")
  .map((node) => String(node.props.children));
for (const label of ["使用我的位置", "自动获取位置", "手动输入位置"]) {
  assert(buttonLabels.includes(label), "位置卡含按钮: " + label);
}
const placeTexts = findNodes(settings.tree, (node) => node.props && node.props.className === "dswf-place")
  .map((node) => String(node.props.children));
assert(placeTexts.includes("杭州 · 浙江省 · 中国"), "位置卡显示完整地点");
const nowLabels = findNodes(settings.tree, (node) => node.props && node.props.className === "dswf-now-label")
  .map((node) => String(node.props.children));
assert(nowLabels.length === 1 && nowLabels[0] !== "尚未获取天气", "天气块显示天气名称");
const nowTemps = findNodes(settings.tree, (node) => node.props && node.props.className === "dswf-now-temp")
  .map((node) => String(node.props.children));
assert(nowTemps.includes("12°"), "天气块显示温度");
assert(!settingsText.includes("dswf-badge"), "状态改用状态点");
assert(settingsText.includes("壁纸层") && settingsText.includes("前景层"), "图层选项不再带括号解释");
assert(settingsText.includes("恢复默认"), "页脚为恢复默认");
const metricsText = findNodes(settings.tree, (node) => node.props && node.props.className === "dswf-metrics")
  .map((node) => String(node.props.children)).join(" ");
assert(metricsText.includes("体感 10°") && metricsText.includes("湿度 66%") && metricsText.includes("风速 18 km/h"),
  "天气卡展示体感、湿度与风速");

// 手动输入位置 → 省市区三级联动
function pickerSelects() {
  const tree = renderComponent("settings.section").tree;
  const picker = findNodes(tree, (node) => node.props && node.props.className === "dswf-picker")[0];
  return picker ? findNodes(picker, (node) => node.type === "select") : [];
}

const manualButton = findNodes(settings.tree, (node) => node.type === "button" && String(node.props.children) === "手动输入位置")[0];
manualButton.props.onClick();
renderComponent("settings.section");
await new Promise((resolve) => setTimeout(resolve, 20));
let selects = pickerSelects();
assert(selects.length === 3, "手动输入位置展开省市区三级联动");
assert(selects[1].props.disabled === true && selects[2].props.disabled === true, "未选省份时城市与区县不可选");
selects[0].props.onChange({ target: { value: "330000" } });
selects = pickerSelects();
assert(selects[1].props.disabled === false, "选择省份后城市可选");
const cityOptions = findNodes(selects[1], (node) => node.type === "option").map((node) => String(node.props.children));
assert(cityOptions.includes("杭州市"), "城市列表来自所选省份");
selects[1].props.onChange({ target: { value: "330100" } });
selects = pickerSelects();
const areaOptions = findNodes(selects[2], (node) => node.type === "option").map((node) => String(node.props.children));
assert(areaOptions.includes("西湖区"), "区县列表来自所选城市");
selects[2].props.onChange({ target: { value: "330106" } });
const confirmButton = findNodes(renderComponent("settings.section").tree,
  (node) => node.type === "button" && String(node.props.children) === "确定")[0];
assert(confirmButton && confirmButton.props.disabled === false, "选定区县后可确认");
confirmButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 30));
assert(locateRegionCalls.length === 1 && locateRegionCalls[0].adcode === "330106", "确认后按行政区定位");
assert(locateRegionCalls[0].label === "浙江省 · 杭州市 · 西湖区", "区划标签按省市区拼接");
const locatedTexts = findNodes(renderComponent("settings.section").tree,
  (node) => node.props && node.props.className === "dswf-place").map((node) => String(node.props.children));
assert(locatedTexts.includes("浙江省 · 杭州市 · 西湖区"), "定位后位置卡更新为新地点");

const offWorkSelects = findNodes(renderComponent("settings.section").tree,
  (node) => node.type === "select" && node.props && node.props.value === offWorkSlot.time);
assert(offWorkSelects.length === 1, "设置页提供下班时间下拉");
const offWorkOptions = findNodes(offWorkSelects[0], (node) => node.type === "option")
  .map((node) => String(node.props.children));
assert(offWorkOptions.includes("18:00") && offWorkOptions.includes("21:00"), "下班时间候选为 16:00–21:00");

const chip = renderComponent("conversation.session.header.actions");
assert(chip.tree && chip.tree.type === "button", "顶栏为简洁按钮");
assert(JSON.stringify(chip.tree).includes("当前位置："), "顶栏悬浮显示当前位置");
assert(JSON.stringify(chip.tree).includes("体感 10°"), "悬浮显示体感");
assert(JSON.stringify(chip.tree).includes("湿度 66%"), "悬浮显示湿度");
assert(JSON.stringify(chip.tree).includes("风速 18 km/h"), "悬浮显示风速");
assert(JSON.stringify(chip.tree).includes(`下班 ${offWorkSlot.time} · 小雨 9°`), "悬浮显示下班时刻天气");
assert(JSON.stringify(chip.tree).includes("降水 35%"), "悬浮显示下班时刻降水概率");
chip.element.props.toggle();
assert(root.style.opacity === "0", "点击顶栏关闭特效");
const offChip = renderComponent("conversation.session.header.actions");
assert(JSON.stringify(offChip.tree).includes("is-off"), "关闭态使用带斜杠图标");
offChip.element.props.toggle();
assert(root.style.opacity === "0.9", "再次点击恢复特效");

// 悬浮浮层：按当前天气调强度 / 不透明度
function walkElement(node, fn) {
  if (!node || typeof node !== "object") return;
  fn(node);
  const children = node.children || [];
  children.forEach((child) => walkElement(child, fn));
}

function findNodes2(rootNode, predicate) {
  const found = [];
  walkElement(rootNode, (node) => { if (predicate(node)) found.push(node); });
  return found;
}

function openTip() {
  const chipNode = renderComponent("conversation.session.header.actions");
  const anchor = makeElement("button");
  chipNode.tree.props.onMouseEnter({ currentTarget: anchor });
  return documentStub.body.children.find((node) => String(node.className).includes("dswf-tip")) || null;
}

let tip = openTip();
assert(Boolean(tip) && String(tip.className).includes("is-interactive"), "悬浮层可交互");
const tipRanges = findNodes2(tip, (node) => node.type === "range");
assert(tipRanges.length === 2, "浮层提供强度与不透明度滑条");
assert(tipRanges[0].value === "1" && tipRanges[1].value === "0.9", "浮层默认取全局参数");
assert(String(tip.children[0].textContent).includes("当前位置"), "浮层保留位置信息");

tipRanges[1].value = "0.5";
tipRanges[1].oninput();
assert(root.style.opacity === "0.5", "拖动不透明度即时预览");
tipRanges[1].onchange();
await new Promise((resolve) => setTimeout(resolve, 500));
assert(configPosts.some((patch) => patch.presetOptions && patch.presetOptions.rain
  && patch.presetOptions.rain.opacity === 0.5), "按当前天气（雨）落盘不透明度");

tip = openTip();
const tunedRanges = findNodes2(tip, (node) => node.type === "range");
assert(tunedRanges[1].value === "0.5", "再次打开浮层显示已保存值");
const resetButton = findNodes2(tip, (node) => node.type === "button")[0];
assert(resetButton && resetButton.textContent === "恢复默认", "浮层提供恢复默认");
resetButton.onclick({ preventDefault() {} });
await new Promise((resolve) => setTimeout(resolve, 500));
const lastPatch = configPosts[configPosts.length - 1];
assert(!lastPatch.presetOptions || Object.keys(lastPatch.presetOptions).length === 0, "恢复默认清除该天气覆盖");
assert(tunedRanges[1].value === "0.9", "恢复默认后滑条回到全局值");

// 渠道开关：至少保留一个；勾选变化后立即重新取数
function collectChannels(tree) {
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== "object") return;
    if (node.type === "label" && node.props && String(node.props.className).startsWith("dswf-channel")) {
      found.push(node.props.children[0]);
      return;
    }
    const children = node.props && node.props.children;
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk(tree);
  return found;
}

const settingsText2 = JSON.stringify(settings.tree);
assert(settingsText2.includes("按天气调整"), "设置页含按天气调整");
assert(settingsText2.includes("默认强度") && settingsText2.includes("默认不透明度"), "设置页区分默认参数");
for (const label of ["季节彩蛋与彩虹"]) {
  assert(settingsText2.includes(label), "设置页含开关: " + label);
}
assert(findNodes(settings.tree, (node) => node.type === "input" && node.props.type === "range").length === 4,
  "设置页有默认与按天气两组滑条");

const settingsProps = settings.element.props;
settingsProps.commit({ weatherChannels: ["uapi"] });
await new Promise((resolve) => setTimeout(resolve, 500));
assert(JSON.stringify(configStub.weatherChannels) === JSON.stringify(["uapi"]), "可关闭单个天气渠道");

const before = fetchCalls.filter((url) => url.includes("/current")).length;
const lastChannel = collectChannels(renderComponent("settings.section").tree);
assert(lastChannel.length === 5, "五条渠道各有一个开关");
assert(lastChannel[0].props.disabled === true, "仅剩一个渠道时置灰");
assert(lastChannel[1].props.disabled === false, "未勾选渠道保持可勾选");
assert(lastChannel[2].props.disabled === false, "定位渠道未受影响");
lastChannel[0].props.onChange();
await new Promise((resolve) => setTimeout(resolve, 500));
assert(JSON.stringify(configStub.weatherChannels) === JSON.stringify(["uapi"]), "最后一个天气渠道不能关闭");

lastChannel[1].props.onChange();
await new Promise((resolve) => setTimeout(resolve, 500));
assert(JSON.stringify(configStub.weatherChannels) === JSON.stringify(["uapi", "openmeteo"]), "重新勾选后按内置顺序恢复");
assert(fetchCalls.filter((url) => url.includes("/current")).length > before, "切换渠道后立即重新取数");
assert(collectChannels(renderComponent("settings.section").tree).every((input) => input.props.disabled === false), "恢复多选后取消置灰");

settingsProps.commit({ debug: true });
const debugChip = renderComponent("conversation.session.header.actions");
assert(JSON.stringify(debugChip.tree).includes("dswf-debug-select"), "调试模式显示预设下拉");
assert(JSON.stringify(debugChip.tree).includes("特效：无"), "调试模式显示特效下拉");
assert(typeof debugChip.element.props.onDebugExtraChange === "function", "特效下拉有切换处理");

// 特效下拉：彩虹可即时预览
debugChip.element.props.onDebugExtraChange("rainbow");
const rainbowLayer = root.children.find((node) => String(node.className).includes("dswf-rainbow"));
assert(rainbowLayer && rainbowLayer.style.opacity === "1", "调试特效可预览彩虹");
debugChip.element.props.onDebugExtraChange("auto");
assert(rainbowLayer && rainbowLayer.style.opacity === "0", "恢复特效：无后隐藏彩虹");

debugChip.element.props.onDebugChange("none");
assert(root.style.opacity === "0", "调试切换预设即时预览");
debugChip.element.props.onDebugChange("auto");
assert(root.style.opacity === "0.9", "调试恢复自动预览");
settingsProps.commit({ debug: false });
settingsProps.commit({ layer: "front" });
await new Promise((resolve) => setTimeout(resolve, 500));
assert(root.dataset.layer === "front", "切换前景层即时生效");

// 雨过天晴：显示彩虹层
weatherStub = Object.assign({}, weatherStub, {
  code: 0, precipitation: 0, rain: 0, showers: 0, snow: 0, isDay: true
});
await settingsProps.refresh(true);
await new Promise((resolve) => setTimeout(resolve, 40));
const rainbow = root.children.find((node) => String(node.className).includes("dswf-rainbow"));
assert(rainbow && rainbow.style.opacity === "1", "雨过天晴显示彩虹");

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