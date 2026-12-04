/**
 * 宿主半离线冒烟测试：用假 ctx/req/res 与 stub fetch 驱动路由。
 * 运行：node scripts/host-smoke.mjs
 */
import { Readable } from "node:stream";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url);
process.env.DSH_HOME = join(ROOT.pathname, ".tmp", "home");

let handler = null;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes("geocoding-api")) {
    return json({ results: [{ name: "杭州", admin1: "浙江省", country: "中国", latitude: 30.29, longitude: 120.16 }] });
  }
  if (u.includes("ipwho.is")) {
    return json({ success: true, latitude: 23.13, longitude: 113.26, city: "广州" });
  }
  if (u.includes("bigdatacloud")) {
    return json({ city: "上海", principalSubdivision: "上海市", countryName: "中国" });
  }
  if (u.includes("api.open-meteo.com/v1/forecast")) {
    return json({
      timezone: "Asia/Shanghai",
      current: {
        time: "2026-12-04T11:00", temperature_2m: 12.3, relative_humidity_2m: 66,
        apparent_temperature: 10.1, is_day: 1, precipitation: 0.2, rain: 0.2, showers: 0,
        snowfall: 0, weather_code: 61, cloud_cover: 88, pressure_msl: 1012,
        wind_speed_10m: 18.4, wind_direction_10m: 210, wind_gusts_10m: 32.5, visibility: 9000
      },
      daily: { sunrise: ["2026-12-04T06:41"], sunset: ["2026-12-04T16:53"] }
    });
  }
  return { ok: false, status: 404, async json() { return {}; } };
};

function json(payload) {
  return { ok: true, status: 200, async json() { return payload; } };
}

const ctx = {
  webServer: {
    register(descriptor) {
      handler = descriptor.handler;
      return () => { handler = null; };
    }
  },
  effect(fn) { fn(); }
};

const mod = await import(join(ROOT.pathname, "lib/index.js"));
mod.apply(ctx);
if (!handler) throw new Error("route not registered");

async function request(method, path, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = path;
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const res = {
    status: 0,
    headers: {},
    headersSent: false,
    writeHead(status, headers) { this.status = status; this.headers = headers || {}; this.headersSent = true; },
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

res = await request("GET", "/plugins/weather-effects/current");
assert(res.status === 200 && res.body.weather.place === "上海", "IP 定位走 ipwho.is 且地名反查");
assert(res.body.weather.code === 61 && res.body.weather.temperature === 12.3, "天气字段映射");

res = await request("GET", "/plugins/weather-effects/geocode?q=" + encodeURIComponent("杭州"));
assert(res.body.results.length === 1 && res.body.results[0].label === "杭州 · 浙江省 · 中国", "城市搜索");

res = await request("POST", "/plugins/weather-effects/config", { city: "杭州", refreshMinutes: 1, opacity: 5, intensity: 9, manualEffect: "bogus" });
assert(res.body.config.refreshMinutes === 5 && res.body.config.opacity === 1 && res.body.config.intensity === 2, "配置越界收敛");
assert(res.body.config.manualEffect === "auto", "非法预设回退 auto");

res = await request("GET", "/plugins/weather-effects/current?force=1");
assert(res.body.weather.place === "杭州 · 浙江省 · 中国" && res.body.weather.lat === 30.29, "city 解析为坐标并落盘");

res = await request("POST", "/plugins/weather-effects/locate", { lat: 31.23, lon: 121.47 });
assert(res.body.config.coords.label === "上海" && res.body.config.city === "", "浏览器定位反查地名");

res = await request("GET", "/plugins/weather-effects/nope");
assert(res.status === 404, "未知接口 404");

res = await request("POST", "/plugins/weather-effects/config", { coords: { lat: 999, lon: 0 } });
assert(res.body.config.coords === null, "非法坐标被丢弃");

console.log("\n宿主半冒烟测试全部通过");