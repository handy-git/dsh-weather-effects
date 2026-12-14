/**
 * 宿主半离线冒烟测试：用假 ctx/req/res 与 stub fetch 驱动路由。
 * 运行：node scripts/host-smoke.mjs
 */
import { Readable } from "node:stream";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url);
process.env.DSH_HOME = join(ROOT.pathname, ".tmp", "home");

/** 上游故障开关，用来验证渠道回退。 */
const flags = { uapiFail: false, openmeteoFail: false, uapiDelay: 0 };
const hits = { uapi: 0, uapiCities: [], uapiAdcodes: [], ipapi: 0, ipwho: 0, ipinfo: 0, openmeteo: 0 };

const UAPI_PAYLOAD = {
  province: "上海市",
  city: "上海城区",
  district: "松江区",
  adcode: "310117",
  weather: "晴",
  weather_icon: "100",
  temperature: 21,
  wind_direction: "东南风",
  wind_power: "4-5",
  humidity: 68,
  report_time: "2026-12-04 15:35:00",
  feels_like: 19,
  visibility: 6.9,
  pressure: 1016,
  precipitation: 0,
  cloud: 58,
  hourly_forecast: [
    { time: "2026-12-04 17:15:08", temperature: 21, weather: "晴", wind_speed: 14, humidity: 68, feels_like: 19, visibility: 13, pop: 0, uv_index: 0 },
    { time: "2026-12-04 18:00:00", temperature: 19, weather: "大部晴朗", wind_speed: 14, humidity: 77, feels_like: 19, visibility: 13, pop: 2, uv_index: 0 },
    { time: "2026-12-04 19:00:00", temperature: 18, weather: "晴", wind_speed: 12, humidity: 80, feels_like: 17, visibility: 12, pop: 0, uv_index: 0 }
  ]
};

globalThis.fetch = async (url) => {
  const u = String(url);
  const target = new URL(u);
  if (u.includes("uapis.cn/api/v1/misc/district")) {
    const adcode = target.searchParams.get("adcode");
    return json({
      total: 1,
      results: [{
        name: "松江区",
        level: "district",
        province: "上海市",
        city: "上海城区",
        district: "松江区",
        adcode,
        center: { lat: 31.03257, lng: 121.227676 }
      }]
    });
  }
  if (u.includes("uapis.cn")) {
    hits.uapi += 1;
    hits.uapiCities.push(target.searchParams.get("city"));
    hits.uapiAdcodes.push(target.searchParams.get("adcode"));
    if (flags.uapiDelay > 0) await new Promise((resolve) => setTimeout(resolve, flags.uapiDelay));
    if (flags.uapiFail) return { ok: false, status: 500, async json() { return {}; } };
    return json(UAPI_PAYLOAD);
  }
  if (u.includes("ip-api.com")) {
    hits.ipapi += 1;
    return json({ status: "success", country: "中国", regionName: "上海市", city: "上海", lat: 31.2304, lon: 121.474 });
  }
  if (u.includes("ipwho.is")) {
    hits.ipwho += 1;
    return json({ success: true, latitude: 23.13, longitude: 113.26, city: "Guangzhou" });
  }
  if (u.includes("ipinfo.io")) {
    hits.ipinfo += 1;
    return json({ city: "Shanghai", loc: "31.22,121.45" });
  }
  if (u.includes("bigdatacloud")) {
    const lat = Number(target.searchParams.get("latitude"));
    return json({ city: lat < 25 ? "广州" : "上海", principalSubdivision: "" });
  }
  if (u.includes("geocoding-api")) {
    return json({ results: [{ name: "杭州", admin1: "浙江省", country: "中国", latitude: 30.29, longitude: 120.16 }] });
  }
  if (u.includes("api.open-meteo.com/v1/forecast")) {
    hits.openmeteo += 1;
    if (flags.openmeteoFail) return { ok: false, status: 503, async json() { return {}; } };
    return json({
      timezone: "Asia/Shanghai",
      current: {
        time: "2026-12-04T11:00", temperature_2m: 12.3, relative_humidity_2m: 66,
        apparent_temperature: 10.1, is_day: 1, precipitation: 0.2, rain: 0.2, showers: 0,
        snowfall: 0, weather_code: 61, cloud_cover: 88, pressure_msl: 1012,
        wind_speed_10m: 18.4, wind_direction_10m: 210, wind_gusts_10m: 32.5, visibility: 9000
      },
      daily: { sunrise: ["2026-12-04T06:41"], sunset: ["2026-12-04T16:53"] },
      hourly: {
        time: ["2026-12-04T17:00", "2026-12-04T18:00", "2026-12-04T19:00"],
        temperature_2m: [12.4, 11.2, 10.1],
        precipitation_probability: [0, 8, 12],
        weather_code: [3, 61, 61]
      },
    });
  }
  return { ok: false, status: 404, async json() { return {}; } };
};

function json(payload) {
  return { ok: true, status: 200, async json() { return payload; } };
}

let handler = null;
let registered = null;
const ctx = {
  webServer: {
    register(descriptor) {
      registered = descriptor;
      handler = descriptor.handler;
      return () => { handler = null; };
    }
  },
  effect(fn) { fn(); }
};

const mod = await import(join(ROOT.pathname, "lib/index.js"));
mod.apply(ctx);
if (!handler) throw new Error("route not registered");
if (registered.auth !== "required") throw new Error("route must require authentication");

async function request(method, path, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = path;
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const res = {
    status: 0,
    statusCode: 0,
    headers: {},
    headersSent: false,
    writeHead(status, headers) {
      this.status = status;
      this.statusCode = status;
      this.headers = headers || {};
      this.headersSent = true;
    },
    end(payload) { this.body = payload ? JSON.parse(payload) : null; finish(); }
  };
  await handler(req, res);
  await done;
  return res;
}

function assert(cond, label) {
  if (!cond) throw new Error("断言失败: " + label);
  console.log("✓", label);
}

await rm(process.env.DSH_HOME, { recursive: true, force: true });
await mkdir(process.env.DSH_HOME, { recursive: true });

let res = await request("GET", "/plugins/weather-effects/config");
assert(res.status === 200 && res.body.config.refreshMinutes === 60 && res.body.config.coords === null, "默认配置");
assert(res.body.config.offWorkTime === "18:00", "下班时间默认 18:00");
assert(
  JSON.stringify(res.body.config.weatherChannels) === JSON.stringify(["uapi", "openmeteo"])
  && JSON.stringify(res.body.config.locateChannels) === JSON.stringify(["ipapi", "ipwho", "ipinfo"]),
  "渠道默认全部开启且按内置顺序"
);

// UAPI 优先：直接给出省 / 市 / 区与体感、湿度、风级
res = await request("GET", "/plugins/weather-effects/current");
const first = res.body.weather;
assert(res.status === 200 && first.source === "uapi", "默认走 UAPI 聚合");
assert(first.place === "上海市 · 上海城区 · 松江区", "地点按省市区拼接");
assert(first.code === 0 && first.temperature === 21 && first.isDay === true, "天气码与温度映射");
assert(first.apparent === 19 && first.humidity === 68, "体感与湿度");
assert(first.windSpeed === 24.5, "风级换算为 km/h");
assert(first.visibility === 6900, "能见度 km 换算为 m");
assert(first.windDirection === 135, "中文风向换算为角度");
assert(hits.ipapi === 0, "UAPI 命中时不需要 IP 定位");
assert(hits.uapiCities[0] === null, "未选城市时不传 city，交给 UAPI 按 IP 定位到区");
assert(Array.isArray(first.hourly) && first.hourly.length === 3, "UAPI 逐小时预报被解析");
assert(first.hourly[1].time === "2026-12-04 18:00" && first.hourly[1].summary === "大部晴朗", "逐小时时间统一格式并带中文描述");
assert(first.hourly[1].temperature === 19 && first.hourly[1].pop === 2, "逐小时温度与降水概率");

res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(hits.uapi === 2 && res.body.weather.source === "uapi", "force 跳过缓存重新取数");

// 关闭 UAPI 后回落到 Open-Meteo + ip-api
res = await request("POST", "/plugins/weather-effects/config", { weatherChannels: ["openmeteo"] });
assert(JSON.stringify(res.body.config.weatherChannels) === JSON.stringify(["openmeteo"]), "可单独关闭 UAPI");
res = await request("GET", "/plugins/weather-effects/current?force=1");
const second = res.body.weather;
assert(second.source === "openmeteo" && second.code === 61, "关闭 UAPI 后走 Open-Meteo");
assert(second.place === "上海" && hits.ipapi === 1, "IP 定位首选 ip-api");
assert(second.apparent === 10.1 && second.humidity === 66 && second.windSpeed === 18.4, "Open-Meteo 的体感/湿度/风速");
assert(second.hourly.length === 3 && second.hourly[1].code === 61 && second.hourly[1].pop === 8, "Open-Meteo 逐小时带天气码与降水概率");

// 渠道收敛：空数组回落全集，未知值被丢弃
res = await request("POST", "/plugins/weather-effects/config", { locateChannels: [], weatherChannels: ["bogus"] });
assert(JSON.stringify(res.body.config.locateChannels) === JSON.stringify(["ipapi", "ipwho", "ipinfo"]), "定位渠道全关时回落默认");
assert(JSON.stringify(res.body.config.weatherChannels) === JSON.stringify(["uapi", "openmeteo"]), "未知天气渠道被丢弃后回落默认");

// 只保留 ipwho：定位顺序按配置走
res = await request("POST", "/plugins/weather-effects/config", {
  weatherChannels: ["openmeteo"],
  locateChannels: ["ipwho"],
  coords: null
});
assert(JSON.stringify(res.body.config.locateChannels) === JSON.stringify(["ipwho"]), "定位渠道只保留 ipwho");
res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(hits.ipwho === 1 && res.body.weather.place === "广州", "关闭 ip-api 后走 ipwho.is");
assert(res.body.weather.lat === 23.13, "ipwho 坐标生效");

res = await request("POST", "/plugins/weather-effects/config", { city: "杭州", refreshMinutes: 1, opacity: 5, intensity: 9, manualEffect: "bogus" });
assert(res.body.config.refreshMinutes === 5 && res.body.config.opacity === 1 && res.body.config.intensity === 2, "配置越界收敛");
assert(res.body.config.manualEffect === "auto", "非法预设回退 auto");
res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(res.body.weather.place === "杭州 · 浙江省 · 中国" && res.body.weather.lat === 30.29, "city 解析为坐标并落盘");

// UAPI 故障时自动回落到下一个渠道
flags.uapiFail = true;
res = await request("POST", "/plugins/weather-effects/config", { weatherChannels: ["uapi", "openmeteo"] });
assert(JSON.stringify(res.body.config.weatherChannels) === JSON.stringify(["uapi", "openmeteo"]), "重新开启 UAPI");
res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(res.status === 200 && res.body.weather.source === "openmeteo", "UAPI 失败后回落到 Open-Meteo");
assert(hits.uapiCities[hits.uapiCities.length - 1] === "杭州", "手动选城市后按城市名查 UAPI");

// 全部渠道故障：返回旧缓存并说明原因
flags.openmeteoFail = true;
res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(res.status === 200 && res.body.stale === true, "全部渠道故障时回落到缓存");
assert(/渠道均不可用/.test(String(res.body.error)) && /UAPI 聚合/.test(String(res.body.error)), "错误信息列出各渠道原因");
flags.uapiFail = false;
flags.openmeteoFail = false;

res = await request("POST", "/plugins/weather-effects/locate", { lat: 31.23, lon: 121.47 });
assert(res.body.config.coords.label === "上海" && res.body.config.city === "", "浏览器定位反查地名");

// 并发请求单飞：两个请求只打一次上游，且都拿到完整的天气对象
res = await request("POST", "/plugins/weather-effects/config", { weatherChannels: ["uapi", "openmeteo"] });
const before = hits.uapi;
flags.uapiDelay = 40;
const [concurrentA, concurrentB] = await Promise.all([
  request("GET", "/plugins/weather-effects/current?force=1"),
  request("GET", "/plugins/weather-effects/current?force=1")
]);
assert(hits.uapi - before === 1, "并发请求只打一次上游");
assert(typeof concurrentA.body.weather.temperature === "number", "并发请求 A 返回天气");
assert(typeof concurrentB.body.weather.temperature === "number", "并发请求 B 返回天气");
flags.uapiDelay = 0;

res = await request("GET", "/plugins/weather-effects/nope");
assert(res.status === 404, "未知接口 404");

res = await request("POST", "/plugins/weather-effects/config", { coords: { lat: 999, lon: 0 } });
assert(res.body.config.coords === null, "非法坐标被丢弃");

// 省市区三级数据、IP 自动定位、按行政区选择
res = await request("GET", "/plugins/weather-effects/regions");
assert(res.status === 200 && res.body.regions.length === 31, "省市区数据包含 31 个省级行政区");
assert(res.body.regions[0].children.length > 0 && res.body.regions[0].children[0].children.length > 0, "省市区三级结构");

res = await request("POST", "/plugins/weather-effects/locate/ip", {});
assert(res.status === 200 && res.body.config.coords.source === "ip", "按 IP 自动定位");

res = await request("POST", "/plugins/weather-effects/locate/region", { adcode: "310117", label: "上海市 · 上海城区 · 松江区" });
assert(res.status === 200 && res.body.config.coords.adcode === "310117", "手动选择省市区记录 adcode");
assert(Math.abs(res.body.config.coords.lat - 31.03257) < 1e-6, "按行政区中心点解析坐标");
assert(res.body.config.coords.source === "region", "坐标来源标记为行政区");

res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(res.body.weather.source === "uapi", "行政区定位后仍走 UAPI");
assert(hits.uapiAdcodes[hits.uapiAdcodes.length - 1] === "310117", "UAPI 按 adcode 精确查询");

res = await request("POST", "/plugins/weather-effects/config", {
  presetOptions: {
    rain: { intensity: 1.4, opacity: 0.8 },
    snow: { intensity: 9 },
    bogus: { intensity: 1.5 },
    fog: "bad"
  }
});
assert(res.body.config.presetOptions.rain.intensity === 1.4 && res.body.config.presetOptions.rain.opacity === 0.8, "按天气覆盖参数持久化");
assert(res.body.config.presetOptions.snow.intensity === 2, "覆盖强度被 clamp 到上限");
assert(res.body.config.presetOptions.bogus === undefined, "未知预设键被丢弃");
assert(res.body.config.presetOptions.fog === undefined, "非法覆盖结构被丢弃");

res = await request("POST", "/plugins/weather-effects/config", { offWorkTime: "19:30" });
assert(res.body.config.offWorkTime === "19:30", "下班时间可配置");
res = await request("POST", "/plugins/weather-effects/config", { offWorkTime: "25:00" });
assert(res.body.config.offWorkTime === "18:00", "非法下班时间回落到 18:00");

res = await request("POST", "/plugins/weather-effects/locate/region", { adcode: "bad" });
assert(res.status === 400, "非法 adcode 被拒绝");

console.log("\n宿主半冒烟测试全部通过");

// 0.2.x 分支：connection.requestRejection 仍存在，路由不声明 auth，由插件手动准入。
let legacyHandler = null;
let legacyRegistered = null;
const legacyTrust = { reject: 0 };
const legacyCtx = {
  webServer: {
    register(descriptor) {
      legacyRegistered = descriptor;
      legacyHandler = descriptor.handler;
      return () => {};
    }
  },
  connection: {
    requestRejection() { return legacyTrust.reject === 0 ? undefined : legacyTrust.reject; }
  },
  effect(fn) { fn(); }
};
mod.apply(legacyCtx);
assert(legacyRegistered && legacyRegistered.auth === undefined, "0.2.x 路由不声明 auth");
handler = legacyHandler;
for (const status of [401, 403]) {
  legacyTrust.reject = status;
  res = await request("GET", "/plugins/weather-effects/config");
  assert(res.statusCode === status && res.body === null, `0.2.x 未准入请求被 ${status} 拒绝`);
}
legacyTrust.reject = 0;
res = await request("GET", "/plugins/weather-effects/config");
assert(res.status === 200 && res.body && res.body.config && res.body.config.version === 1, "0.2.x 放行后配置正常");
console.log("\n宿主导航双版本冒烟测试全部通过");
