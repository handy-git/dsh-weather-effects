/**
 * dsh-weather-effects — Node 半。
 *
 * 职责：
 * 1. 持久化插件配置到 $DSH_HOME/weather-effects.json；
 * 2. 代理 Open-Meteo 当前天气（免密钥），带内存缓存、单飞与过期兜底；
 * 3. 代理城市搜索（Open-Meteo Geocoding）、IP 定位与反查地名。
 *
 * 浏览器半只与本路由通信，不直接请求第三方，避免 CORS 与定位差异。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const name = "weather-effects";
const inject = ["webServer"];

const ROUTE_PREFIX = "/plugins/weather-effects";
const REQUEST_TIMEOUT_MS = 8000;
const LOCATE_TIMEOUT_MS = 6000;
const BODY_LIMIT = 1024 * 1024;

/** 客户端可选的预设；auto 由天气码 + 昼夜决定。 */
const EFFECTS = [
  "auto", "none", "sun", "night", "cloud", "fog", "drizzle",
  "rain", "shower", "thunder", "sleet", "snow", "blizzard", "hail"
];
const LAYERS = ["wallpaper", "front"];

const CURRENT_FIELDS = [
  "temperature_2m", "relative_humidity_2m", "apparent_temperature", "is_day",
  "precipitation", "rain", "showers", "snowfall", "weather_code", "cloud_cover",
  "pressure_msl", "surface_pressure", "wind_speed_10m", "wind_direction_10m",
  "wind_gusts_10m", "visibility"
];

/** 配置目录：与 DSH 其它插件保持一致，允许 DSH_HOME 覆盖。 */
function dshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv.trim();
  return join(homedir(), ".dsh");
}

function configPath() {
  return join(dshHome(), "weather-effects.json");
}

function defaultConfig() {
  return {
    version: 1,
    enabled: true,
    city: "",
    coords: null,
    refreshMinutes: 60,
    layer: "wallpaper",
    opacity: 0.9,
    intensity: 1,
    manualEffect: "auto",
    extraWind: true,
    lightning: true,
    nightDim: true,
    rainClouds: true,
    debug: false
  };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function round1(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

function round0(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function isValidCoords(coords) {
  return Boolean(
    coords && typeof coords === "object"
      && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lon))
      && Math.abs(Number(coords.lat)) <= 90 && Math.abs(Number(coords.lon)) <= 180
  );
}

function normalizeCoords(raw) {
  if (!isValidCoords(raw)) return null;
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 80) : "";
  return { lat: Number(raw.lat), lon: Number(raw.lon), label: label || "当前位置" };
}

function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;

  const effect = typeof raw.manualEffect === "string" && EFFECTS.includes(raw.manualEffect)
    ? raw.manualEffect
    : base.manualEffect;
  const layer = typeof raw.layer === "string" && LAYERS.includes(raw.layer)
    ? raw.layer
    : base.layer;

  return {
    version: 1,
    enabled: raw.enabled !== false,
    city: typeof raw.city === "string" ? raw.city.trim().slice(0, 60) : "",
    coords: normalizeCoords(raw.coords),
    refreshMinutes: Math.round(clampNumber(raw.refreshMinutes, 5, 360, base.refreshMinutes)),
    layer,
    opacity: Math.round(clampNumber(raw.opacity, 0.2, 1, base.opacity) * 100) / 100,
    intensity: Math.round(clampNumber(raw.intensity, 0.5, 2, base.intensity) * 10) / 10,
    manualEffect: effect,
    extraWind: raw.extraWind !== false,
    lightning: raw.lightning !== false,
    nightDim: raw.nightDim !== false,
    rainClouds: raw.rainClouds !== false,
    debug: raw.debug === true
  };
}

async function readConfig() {
  try {
    const body = await readFile(configPath(), "utf8");
    return normalizeConfig(JSON.parse(body));
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.name === "SyntaxError")) return defaultConfig();
    throw error;
  }
}

async function saveConfig(config) {
  await mkdir(dshHome(), { recursive: true });
  const target = configPath();
  const tmp = target + ".tmp";
  await writeFile(tmp, JSON.stringify(config, null, 2) + "\n", "utf8");
  await rename(tmp, target);
}

class HttpError extends Error {
  constructor(status, message, code = "upstream_error") {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

function errorMessage(error) {
  return String((error && error.message) || error);
}

async function fetchJson(url, timeoutMs) {
  let response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json", "user-agent": "dsh-weather-effects/0.1" }
    });
  } catch (error) {
    if (error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new HttpError(504, "天气服务超时，请稍后重试", "timeout");
    }
    throw new HttpError(502, "无法连接天气服务：" + errorMessage(error), "network_error");
  }
  if (!response.ok) {
    throw new HttpError(502, `天气服务返回 ${response.status}`, "upstream_status");
  }
  try {
    return await response.json();
  } catch {
    throw new HttpError(502, "天气服务返回了无法解析的数据", "bad_payload");
  }
}

// ---------------------------------------------------------------------------
// 上游数据
// ---------------------------------------------------------------------------

const geocodeCache = new Map(); // q -> { at, results }
const locateCache = { at: 0, coords: null };
let weatherCache = { key: "", at: 0, weather: null };
let inflight = null;

function formatPlace(name, admin1, country) {
  return [name, admin1, country].filter((part) => typeof part === "string" && part.trim() !== "").join(" · ");
}

async function geocode(query, count) {
  const q = query.trim();
  if (q === "") return [];
  const cached = geocodeCache.get(q);
  if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.results;
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", q);
  url.searchParams.set("count", String(count));
  url.searchParams.set("language", "zh");
  url.searchParams.set("format", "json");
  const payload = await fetchJson(url, REQUEST_TIMEOUT_MS);
  const rows = Array.isArray(payload.results) ? payload.results : [];
  const results = rows.map((row) => ({
    name: String(row.name || ""),
    admin1: String(row.admin1 || ""),
    country: String(row.country || ""),
    lat: Number(row.latitude),
    lon: Number(row.longitude),
    label: formatPlace(row.name, row.admin1, row.country)
  })).filter((row) => Number.isFinite(row.lat) && Number.isFinite(row.lon));
  geocodeCache.set(q, { at: Date.now(), results });
  return results;
}

/** 依次尝试多个免密钥 IP 定位服务，任一可用即可。 */
const IP_PROVIDERS = [
  {
    url: "https://ipwho.is/",
    parse: (p) => (p.success === false ? null : { lat: p.latitude, lon: p.longitude, label: p.city || p.region || p.country })
  },
  {
    url: "https://ipinfo.io/json",
    parse: (p) => {
      if (typeof p.loc !== "string") return null;
      const [lat, lon] = p.loc.split(",");
      return { lat, lon, label: p.city || p.region || p.country };
    }
  }
];

async function locateByIp() {
  if (locateCache.coords && Date.now() - locateCache.at < 24 * 60 * 60 * 1000) {
    return locateCache.coords;
  }
  let lastError = null;
  for (const provider of IP_PROVIDERS) {
    try {
      const payload = await fetchJson(provider.url, LOCATE_TIMEOUT_MS);
      const raw = provider.parse(payload || {});
      const lat = Number(raw && raw.lat);
      const lon = Number(raw && raw.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        lastError = new HttpError(502, "未返回经纬度", "locate_failed");
        continue;
      }
      // IP 库的城市名常是英文，尽量用反查服务换成本地名。
      const named = await reverseGeocode(lat, lon);
      const coords = {
        lat,
        lon,
        label: named.label !== "当前位置" ? named.label : String(raw.label || "当前位置")
      };
      locateCache.at = Date.now();
      locateCache.coords = coords;
      return coords;
    } catch (error) {
      lastError = error;
    }
  }
  throw new HttpError(502, "IP 定位失败：" + errorMessage(lastError), "locate_failed");
}

async function reverseGeocode(lat, lon) {
  const url = new URL("https://api.bigdatacloud.net/data/reverse-geocode-client");
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lon));
  url.searchParams.set("localityLanguage", "zh");
  try {
    const payload = await fetchJson(url, LOCATE_TIMEOUT_MS);
    const name = payload.city || payload.locality || payload.principalSubdivision || payload.countryName;
    return {
      lat: Number(lat),
      lon: Number(lon),
      label: String(name || "当前位置")
    };
  } catch {
    // 反查只影响展示名，失败不阻断定位
    return { lat: Number(lat), lon: Number(lon), label: "当前位置" };
  }
}

/** 城市 / 坐标 / IP 三级解析，坐标缺失时落盘，后续请求直接复用。 */
let relabelTried = false;

/** 旧配置可能只存了「当前位置」占位名，首次需要天气时补一次反查并落盘。 */
async function relabelIfUnresolved(config) {
  if (relabelTried || !isValidCoords(config.coords) || config.coords.label !== "当前位置") return config;
  relabelTried = true;
  const named = await reverseGeocode(config.coords.lat, config.coords.lon);
  if (named.label === "当前位置") return config;
  const next = { ...config, coords: { ...config.coords, label: named.label } };
  await saveConfig(next);
  return next;
}

async function ensureLocation(config) {
  if (isValidCoords(config.coords)) return relabelIfUnresolved(config);

  if (config.city) {
    const hits = await geocode(config.city, 1);
    if (hits.length === 0) {
      throw new HttpError(400, `未找到城市「${config.city}」，换个写法试试`, "city_not_found");
    }
    const next = { ...config, coords: { lat: hits[0].lat, lon: hits[0].lon, label: hits[0].label }, city: "" };
    await saveConfig(next);
    return next;
  }

  const coords = await locateByIp();
  const next = { ...config, coords };
  await saveConfig(next);
  return next;
}

function buildForecastUrl(coords) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(coords.lat));
  url.searchParams.set("longitude", String(coords.lon));
  url.searchParams.set("current", CURRENT_FIELDS.join(","));
  url.searchParams.set("daily", "sunrise,sunset");
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", "1");
  url.searchParams.set("wind_speed_unit", "kmh");
  return url;
}

function mapWeather(payload, coords, fetchedAt) {
  const cur = payload.current && typeof payload.current === "object" ? payload.current : {};
  const daily = payload.daily && typeof payload.daily === "object" ? payload.daily : {};
  return {
    code: round0(cur.weather_code) ?? 0,
    isDay: cur.is_day === 1 || cur.is_day === true,
    temperature: round1(cur.temperature_2m),
    apparent: round1(cur.apparent_temperature),
    humidity: round0(cur.relative_humidity_2m),
    precipitation: round1(cur.precipitation) ?? 0,
    rain: round1(cur.rain) ?? 0,
    showers: round1(cur.showers) ?? 0,
    snow: round1(cur.snowfall) ?? 0,
    cloud: round0(cur.cloud_cover),
    pressure: round0(cur.pressure_msl),
    windSpeed: round1(cur.wind_speed_10m),
    windGust: round1(cur.wind_gusts_10m),
    windDirection: round0(cur.wind_direction_10m),
    visibility: round0(cur.visibility),
    sunrise: Array.isArray(daily.sunrise) ? daily.sunrise[0] ?? null : null,
    sunset: Array.isArray(daily.sunset) ? daily.sunset[0] ?? null : null,
    timezone: typeof payload.timezone === "string" ? payload.timezone : null,
    place: coords.label,
    lat: coords.lat,
    lon: coords.lon,
    fetchedAt
  };
}

async function fetchWeatherUpstream(coords) {
  const url = buildForecastUrl(coords);
  const payload = await fetchJson(url, REQUEST_TIMEOUT_MS);
  return mapWeather(payload, coords, Date.now());
}

async function getWeather(config, force) {
  const located = await ensureLocation(config);
  const key = `${located.coords.lat.toFixed(3)},${located.coords.lon.toFixed(3)}`;
  const ttl = located.refreshMinutes * 60 * 1000;
  const hit = weatherCache.key === key && Date.now() - weatherCache.at < ttl;
  if (!force && hit) return { weather: weatherCache.weather, stale: false };

  if (inflight && inflight.key === key) {
    try {
      const weather = await inflight.promise;
      return { weather, stale: false };
    } catch (error) {
      if (weatherCache.weather) {
        return { weather: weatherCache.weather, stale: true, error: errorMessage(error) };
      }
      throw error;
    }
  }

  const promise = fetchWeatherUpstream(located.coords);
  inflight = { key, promise };
  try {
    const weather = await promise;
    weatherCache = { key, at: Date.now(), weather };
    return { weather, stale: false };
  } catch (error) {
    if (weatherCache.weather) {
      return { weather: weatherCache.weather, stale: true, error: errorMessage(error) };
    }
    throw error;
  } finally {
    if (inflight && inflight.promise === promise) inflight = null;
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new HttpError(413, "请求体过大", "payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function jsonBody(req) {
  const raw = await readBody(req);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("body must be a JSON object");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "请求体必须是 JSON 对象", "bad_request");
  }
}

async function handleConfigGet(req, res) {
  const config = await readConfig();
  sendJson(res, 200, { ok: true, config });
}

async function handleConfigPost(req, res) {
  const patch = await jsonBody(req);
  const current = await readConfig();
  const merged = { ...current, ...patch };
  delete merged.version;
  // 显式指定城市视为重新定位；显式给出坐标则清空待解析城市
  if (typeof patch.city === "string" && patch.city.trim() !== "" && !("coords" in patch)) merged.coords = null;
  if (patch.coords && !("city" in patch)) merged.city = "";
  const config = normalizeConfig(merged);
  await saveConfig(config);
  sendJson(res, 200, { ok: true, config });
}

async function handleCurrent(req, res, url) {
  const config = await readConfig();
  const force = url.searchParams.get("force") === "1";
  const { weather, stale, error } = await getWeather(config, force);
  sendJson(res, 200, { ok: true, weather, stale: Boolean(stale), error: error || null });
}

async function handleGeocode(req, res, url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (q === "") {
    sendJson(res, 400, { ok: false, error: { code: "bad_request", message: "缺少参数 q" } });
    return;
  }
  const results = await geocode(q, 6);
  sendJson(res, 200, { ok: true, results });
}

async function handleLocate(req, res) {
  const body = await jsonBody(req);
  if (!isValidCoords(body)) {
    sendJson(res, 400, { ok: false, error: { code: "bad_coords", message: "经纬度无效" } });
    return;
  }
  const coords = await reverseGeocode(Number(body.lat), Number(body.lon));
  const current = await readConfig();
  const config = normalizeConfig({ ...current, city: "", coords });
  await saveConfig(config);
  sendJson(res, 200, { ok: true, config });
}

async function route(req, res) {
  const url = new URL(req.url || "/", "http://dsh.local");
  const rest = url.pathname.split("/").filter(Boolean).slice(2);
  const head = rest[0] || "";
  const method = req.method || "GET";

  if (head === "config") {
    if (method === "GET" || method === "HEAD") return handleConfigGet(req, res);
    if (method === "POST") return handleConfigPost(req, res);
    return sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "仅支持 GET/POST" } });
  }
  if (head === "current") {
    if (method !== "GET" && method !== "HEAD") {
      return sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "仅支持 GET" } });
    }
    return handleCurrent(req, res, url);
  }
  if (head === "geocode") {
    if (method !== "GET" && method !== "HEAD") {
      return sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "仅支持 GET" } });
    }
    return handleGeocode(req, res, url);
  }
  if (head === "locate" && method === "POST") return handleLocate(req, res);

  return sendJson(res, 404, { ok: false, error: { code: "not_found", message: "未知接口" } });
}

async function safeRoute(req, res) {
  try {
    await route(req, res);
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    sendJson(res, status, {
      ok: false,
      error: {
        code: error && error.code ? String(error.code) : "internal_error",
        message: errorMessage(error)
      }
    });
  }
}

function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: "prefix",
    path: ROUTE_PREFIX,
    handler: (req, res) => { void safeRoute(req, res); }
  }), "weather-effects: routes");
}

export { apply, inject, name };