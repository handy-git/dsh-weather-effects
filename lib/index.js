/**
 * dsh-weather-effects — Node 半。
 *
 * 职责：
 * 1. 持久化插件配置到 $DSH_HOME/weather-effects.json；
 * 2. 按配置的渠道顺序获取当前天气：UAPI 聚合（含省市区）→ Open-Meteo，
 *    带内存缓存、单飞与过期兜底；
 * 3. 代理城市搜索（Open-Meteo Geocoding）、IP 定位（ip-api → ipwho.is → ipinfo.io）
 *    与反查地名。
 *
 * 浏览器半只与本路由通信，不直接请求第三方，避免 CORS 与定位差异。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const name = "weather-effects";
const inject = ["webServer", "connection"];

const ROUTE_PREFIX = "/plugins/weather-effects";
const REQUEST_TIMEOUT_MS = 8000;
const LOCATE_TIMEOUT_MS = 6000;
const BODY_LIMIT = 1024 * 1024;

/** 天气渠道，数组顺序即尝试顺序；至少要保留一个。 */
const WEATHER_CHANNELS = ["uapi", "openmeteo"];
/** 定位渠道，数组顺序即尝试顺序；至少要保留一个。 */
const LOCATE_CHANNELS = ["ipapi", "ipwho", "ipinfo"];

const UAPI_ENDPOINT = "https://uapis.cn/api/v1/misc/weather";
const UAPI_DISTRICT_ENDPOINT = "https://uapis.cn/api/v1/misc/district";
const REGIONS_PATH = new URL("./regions.json", import.meta.url);

/** 渠道显示名，仅用于错误提示。 */
const CHANNEL_LABELS = { uapi: "UAPI 聚合", openmeteo: "Open-Meteo" };

/** 客户端可选的预设；auto 由天气码 + 昼夜决定。 */
const EFFECTS = [
  "auto", "none", "sun", "night", "cloud", "fog", "drizzle",
  "rain", "shower", "thunder", "sleet", "snow", "blizzard", "hail"
];
const LAYERS = ["wallpaper", "front"];
const PRESET_KEYS = [
  "sun", "night", "cloud", "fog", "drizzle", "rain",
  "shower", "thunder", "sleet", "snow", "blizzard", "hail"
];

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
    weatherChannels: [...WEATHER_CHANNELS],
    locateChannels: [...LOCATE_CHANNELS],
    extraWind: true,
    lightning: true,
    nightDim: true,
    rainClouds: false,
    seasonal: true,
    presetOptions: {},
    offWorkTime: "18:00",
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
  // source 标记坐标来源：城市搜索 / 浏览器定位 / IP 定位（旧配置按地名格式推断）
  const source = ["city", "browser", "ip", "region"].includes(raw.source)
    ? raw.source
    : label.includes(" · ") ? "city" : "ip";
  const coords = { lat: Number(raw.lat), lon: Number(raw.lon), label: label || "当前位置", source };
  // 手动选择省市区时记录 adcode，UAPI 可按行政区精确查询。
  if (/^\d{6}$/.test(String(raw.adcode || ""))) coords.adcode = String(raw.adcode);
  return coords;
}

/**
 * 渠道列表收敛：丢弃未知项、去重，并按内置顺序排列。
 * 全部被关闭（或配置缺失）时回落到默认全集，保证至少保留一个渠道。
 */
function normalizeChannels(raw, allowed) {
  const picked = new Set(Array.isArray(raw) ? raw.filter((item) => allowed.includes(item)) : []);
  const ordered = allowed.filter((item) => picked.has(item));
  return ordered.length > 0 ? ordered : [...allowed];
}

/** 行政区划拼接：按「省 · 市 · 区」展示，重复段只保留一次。 */
function joinPlaceParts(parts) {
  const kept = [];
  for (const part of parts) {
    const text = typeof part === "string" ? part.trim() : "";
    if (text === "") continue;
    if (kept.some((item) => item === text || item.includes(text))) continue;
    // 后到的更完整名称替换掉先前被包含的短名，避免「上海」与「上海市」并存
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      if (text.includes(kept[i])) kept.splice(i, 1);
    }
    kept.push(text);
  }
  return kept.join(" · ");
}

/**
 * 按预设单独覆盖特效参数：只保留已知预设与有限的数值，
 * 缺省字段表示沿用全局 intensity / opacity。
 */
function normalizePresetOptions(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of PRESET_KEYS) {
    const entry = raw[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = {};
    if (Number.isFinite(Number(entry.intensity))) {
      item.intensity = Math.round(clampNumber(entry.intensity, 0.5, 2, 1) * 10) / 10;
    }
    if (Number.isFinite(Number(entry.opacity))) {
      item.opacity = Math.round(clampNumber(entry.opacity, 0.2, 1, 0.9) * 100) / 100;
    }
    if (Object.keys(item).length > 0) out[key] = item;
  }
  return out;
}

/** 下班时间只接受 HH:mm 整点，非法值回落到 18:00。 */
function normalizeOffWorkTime(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : "18:00";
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
    weatherChannels: normalizeChannels(raw.weatherChannels, WEATHER_CHANNELS),
    locateChannels: normalizeChannels(raw.locateChannels, LOCATE_CHANNELS),
    extraWind: raw.extraWind !== false,
    lightning: raw.lightning !== false,
    nightDim: raw.nightDim !== false,
    rainClouds: raw.rainClouds === true,
    seasonal: raw.seasonal !== false,
    presetOptions: normalizePresetOptions(raw.presetOptions),
    offWorkTime: normalizeOffWorkTime(raw.offWorkTime),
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
const locateCache = { key: "", at: 0, coords: null };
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

/** 免密钥 IP 定位服务，实际顺序由配置里的 locateChannels 决定。 */
const IP_PROVIDERS = {
  ipapi: {
    // ip-api 免费版只提供明文 HTTP
    url: "http://ip-api.com/json/?lang=zh-CN&fields=status,city,regionName,country,lat,lon",
    parse: (p) => (p.status !== "success" ? null : {
      lat: p.lat,
      lon: p.lon,
      label: p.city || p.regionName || p.country
    })
  },
  ipwho: {
    url: "https://ipwho.is/",
    parse: (p) => (p.success === false ? null : { lat: p.latitude, lon: p.longitude, label: p.city || p.region || p.country })
  },
  ipinfo: {
    url: "https://ipinfo.io/json",
    parse: (p) => {
      if (typeof p.loc !== "string") return null;
      const [lat, lon] = p.loc.split(",");
      return { lat, lon, label: p.city || p.region || p.country };
    }
  }
};

async function locateByIp(config) {
  const channels = normalizeChannels(config && config.locateChannels, LOCATE_CHANNELS);
  const cacheKey = channels.join("+");
  if (locateCache.coords && locateCache.key === cacheKey && Date.now() - locateCache.at < 24 * 60 * 60 * 1000) {
    return locateCache.coords;
  }
  let lastError = null;
  for (const channel of channels) {
    const provider = IP_PROVIDERS[channel];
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
        label: named.label !== "当前位置" ? named.label : String(raw.label || "当前位置"),
        source: "ip"
      };
      locateCache.key = cacheKey;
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
    const next = { ...config, coords: { lat: hits[0].lat, lon: hits[0].lon, label: hits[0].label, source: "city" }, city: "" };
    await saveConfig(next);
    return next;
  }

  const coords = await locateByIp(config);
  const next = { ...config, coords };
  await saveConfig(next);
  return next;
}

function buildForecastUrl(coords) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(coords.lat));
  url.searchParams.set("longitude", String(coords.lon));
  url.searchParams.set("current", CURRENT_FIELDS.join(","));
  url.searchParams.set("hourly", "temperature_2m,precipitation_probability,weather_code");
  url.searchParams.set("daily", "sunrise,sunset");
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", "1");
  url.searchParams.set("wind_speed_unit", "kmh");
  return url;
}

/** 两个渠道的时间格式不同，统一成 "YYYY-MM-DD HH:mm" 便于客户端按小时匹配。 */
function normalizeHourStamp(raw) {
  const text = String(raw ?? "").trim().replace("T", " ");
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? text.slice(0, 16) : "";
}

/** UAPI hourly_forecast → 精简逐小时（中文天气描述 + 降水概率）。 */
function parseUapiHourly(list) {
  if (!Array.isArray(list)) return [];
  const hourly = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const time = normalizeHourStamp(item.time);
    const temperature = round1(item.temperature);
    if (!time || !Number.isFinite(temperature)) continue;
    hourly.push({
      time,
      temperature,
      summary: typeof item.weather === "string" ? item.weather : "",
      pop: round0(item.pop)
    });
  }
  return hourly;
}

/** Open-Meteo hourly → 精简逐小时（只有天气码，中文名由客户端映射）。 */
function parseOpenMeteoHourly(hourly) {
  if (!hourly || typeof hourly !== "object" || !Array.isArray(hourly.time)) return [];
  const temperatures = hourly.temperature_2m;
  const pops = hourly.precipitation_probability;
  const codes = hourly.weather_code;
  const list = [];
  for (let index = 0; index < hourly.time.length; index += 1) {
    const time = normalizeHourStamp(hourly.time[index]);
    const temperature = round1(Array.isArray(temperatures) ? temperatures[index] : null);
    if (!time || !Number.isFinite(temperature)) continue;
    list.push({
      time,
      temperature,
      summary: "",
      code: round0(Array.isArray(codes) ? codes[index] : null),
      pop: round0(Array.isArray(pops) ? pops[index] : null)
    });
  }
  return list;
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
    source: "openmeteo",
    hourly: parseOpenMeteoHourly(payload.hourly),
    fetchedAt
  };
}

// ---------------------------------------------------------------------------
// UAPI 聚合（首选渠道：直接给出省 / 市 / 区与体感、湿度、风级）
// ---------------------------------------------------------------------------

/** 和风天气图标码 → WMO 天气码，让两个渠道共用客户端的同一套特效映射。 */
function uapiWmoCode(icon) {
  const n = Number(icon);
  if (!Number.isFinite(n)) return 3;
  if (n === 100 || n === 150) return 0; // 晴（含夜间）
  if (n === 101 || n === 102 || n === 103 || n === 151 || n === 152 || n === 153) return 2; // 多云
  if (n === 104 || n === 154) return 3; // 阴
  if (n >= 200 && n <= 213) return 3; // 大风、沙尘、台风
  if (n >= 300 && n <= 399) {
    if (n === 302 || n === 303) return 95; // 雷阵雨
    if (n === 304) return 96; // 雷阵雨伴冰雹
    if (n === 309) return 51; // 毛毛雨
    if (n === 313) return 66; // 冻雨
    if (n === 300) return 80; // 阵雨
    if (n === 301) return 81; // 强阵雨
    if (n === 305 || n === 314 || n === 399) return 61; // 小雨
    if (n === 306 || n === 315) return 63; // 中雨
    return 65; // 大雨及以上
  }
  if (n >= 400 && n <= 499) {
    if (n === 404 || n === 405) return 66; // 雨夹雪 / 雨雪
    if (n === 406) return 68; // 阵雨夹雪
    if (n === 407) return 85; // 阵雪
    if (n === 400 || n === 408 || n === 499) return 71; // 小雪
    if (n === 401 || n === 409) return 73; // 中雪
    return 75; // 大雪及以上
  }
  if (n >= 500 && n <= 515) return 45; // 雾、霾、沙尘
  return 3;
}

/** 蒲福风级 → 风速 km/h（取每级中值），与 Open-Meteo 的 km/h 对齐。 */
const KPH_BY_WIND_LEVEL = [0.5, 3, 8.5, 15.5, 24.5, 34.5, 44.5, 55.5, 68, 81, 94, 108, 118];

function uapiWindKph(power) {
  const level = Number.parseInt(String(power ?? ""), 10);
  if (!Number.isFinite(level)) return null;
  const index = Math.min(KPH_BY_WIND_LEVEL.length - 1, Math.max(0, level));
  return KPH_BY_WIND_LEVEL[index];
}

/** 夜间图标码 150-154；其余按上报时间的小时粗判昼夜。 */
function uapiIsDay(icon, reportTime) {
  const n = Number(icon);
  if (n >= 150 && n <= 154) return false;
  if (n >= 100 && n <= 104) return true;
  const hour = Number.parseInt(String(reportTime || "").slice(11, 13), 10);
  if (!Number.isFinite(hour)) return true;
  return hour >= 6 && hour < 18;
}

/** 中文风向 → 度数（用于雨雪飘落方向）。 */
const UAPI_WIND_DEGREES = {
  "北风": 0, "东北风": 45, "东风": 90, "东南风": 135,
  "南风": 180, "西南风": 225, "西风": 270, "西北风": 315
};

function uapiWindDegrees(text) {
  if (typeof text !== "string") return null;
  const key = text.replace(/[微大强转\s]/g, "");
  return Object.prototype.hasOwnProperty.call(UAPI_WIND_DEGREES, key) ? UAPI_WIND_DEGREES[key] : null;
}

function mapUapiWeather(payload, fetchedAt) {
  const province = typeof payload.province === "string" ? payload.province : "";
  const city = typeof payload.city === "string" ? payload.city : "";
  const district = typeof payload.district === "string" ? payload.district : "";
  const place = joinPlaceParts([province, city, district]) || "当前位置";
  const visibilityKm = Number(payload.visibility);
  const precipitation = round1(payload.precipitation) ?? 0;
  return {
    code: uapiWmoCode(payload.weather_icon),
    isDay: uapiIsDay(payload.weather_icon, payload.report_time),
    temperature: round1(payload.temperature),
    apparent: round1(payload.feels_like),
    humidity: round0(payload.humidity),
    precipitation,
    rain: precipitation,
    showers: 0,
    snow: 0,
    cloud: round0(payload.cloud),
    pressure: round0(payload.pressure),
    windSpeed: uapiWindKph(payload.wind_power),
    windGust: null,
    windDirection: uapiWindDegrees(payload.wind_direction),
    visibility: Number.isFinite(visibilityKm) ? round0(visibilityKm * 1000) : null,
    sunrise: null,
    sunset: null,
    timezone: null,
    summary: typeof payload.weather === "string" ? payload.weather : "",
    place,
    province,
    city,
    district,
    lat: null,
    lon: null,
    source: "uapi",
    hourly: parseUapiHourly(payload.hourly_forecast),
    fetchedAt
  };
}

/**
 * UAPI 只按城市名或请求 IP 定位，不支持经纬度。
 * 已知城市（手动搜索 / 浏览器定位）时按城市名查；纯 IP 定位时不传 city，
 * 交给 UAPI 按请求 IP 解析，这样才能拿到区级（按城市名查只返回市级）。
 */
function uapiCityParam(config) {
  if (typeof config.city === "string" && config.city.trim() !== "") return config.city.trim();
  const coords = config.coords;
  if (!isValidCoords(coords)) return "";
  if (coords.source === "city" || coords.source === "browser") {
    return String(coords.label || "").split(" · ")[0].trim();
  }
  return "";
}

async function fetchUapiWeather(config) {
  const url = new URL(UAPI_ENDPOINT);
  url.searchParams.set("extended", "true");
  url.searchParams.set("hourly", "true");
  const adcode = isValidCoords(config.coords) ? config.coords.adcode : "";
  if (adcode) {
    url.searchParams.set("adcode", adcode);
  } else {
    const city = uapiCityParam(config);
    if (city) url.searchParams.set("city", city);
  }
  const payload = await fetchJson(url, REQUEST_TIMEOUT_MS);
  if (payload && Number(payload.code) === 429) {
    throw new HttpError(429, "天气服务访问过于频繁", "rate_limited");
  }
  if (!Number.isFinite(Number(payload && payload.temperature))) {
    throw new HttpError(502, "天气服务返回了无法解析的数据", "bad_payload");
  }
  const weather = mapUapiWeather(payload, Date.now());
  if (isValidCoords(config.coords)) {
    weather.lat = config.coords.lat;
    weather.lon = config.coords.lon;
  }
  return weather;
}

async function fetchOpenMeteoWeather(config) {
  const located = await ensureLocation(config);
  const url = buildForecastUrl(located.coords);
  const payload = await fetchJson(url, REQUEST_TIMEOUT_MS);
  return { weather: mapWeather(payload, located.coords, Date.now()), config: located };
}

/** 按配置顺序逐个尝试天气渠道，前一个失败才用下一个。 */
async function fetchWeatherUpstream(config) {
  const channels = normalizeChannels(config.weatherChannels, WEATHER_CHANNELS);
  const errors = [];
  let lastError = null;
  for (const channel of channels) {
    try {
      if (channel === "uapi") {
        const weather = await fetchUapiWeather(config);
        return { weather, key: weatherKey(config) };
      }
      const result = await fetchOpenMeteoWeather(config);
      return { weather: result.weather, key: weatherKey(result.config) };
    } catch (error) {
      lastError = error;
      errors.push(`${CHANNEL_LABELS[channel] || channel}：${errorMessage(error)}`);
    }
  }
  // 城市不存在属于用户输入问题，直接透传 400，不折叠成渠道故障
  if (lastError instanceof HttpError && lastError.status === 400) throw lastError;
  throw new HttpError(502, `天气渠道均不可用（${errors.join("；")}）`, "all_channels_failed");
}

/** 缓存键：渠道组合 + 城市 + 坐标，任一变化都要重新取数。 */
function weatherKey(config) {
  const channels = normalizeChannels(config.weatherChannels, WEATHER_CHANNELS).join("+");
  const coords = isValidCoords(config.coords)
    ? `${config.coords.lat.toFixed(3)},${config.coords.lon.toFixed(3)},${config.coords.source},${config.coords.adcode || ""}`
    : "-";
  return `${channels}|${config.city}|${coords}`;
}

async function getWeather(config, force) {
  const key = weatherKey(config);
  const ttl = config.refreshMinutes * 60 * 1000;
  const hit = weatherCache.weather && weatherCache.key === key && Date.now() - weatherCache.at < ttl;
  if (!force && hit) return { weather: weatherCache.weather, stale: false };

  if (inflight && inflight.key === key) {
    try {
      const { weather } = await inflight.promise;
      return { weather, stale: false };
    } catch (error) {
      if (weatherCache.weather) {
        return { weather: weatherCache.weather, stale: true, error: errorMessage(error) };
      }
      throw error;
    }
  }

  const promise = fetchWeatherUpstream(config);
  inflight = { key, promise };
  try {
    const { weather, key: resolvedKey } = await promise;
    weatherCache = { key: resolvedKey, at: Date.now(), weather };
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

async function handleLocate(req, res) {
  const body = await jsonBody(req);
  if (!isValidCoords(body)) {
    sendJson(res, 400, { ok: false, error: { code: "bad_coords", message: "经纬度无效" } });
    return;
  }
  const located = await reverseGeocode(Number(body.lat), Number(body.lon));
  const coords = { ...located, source: "browser" };
  const current = await readConfig();
  const config = normalizeConfig({ ...current, city: "", coords });
  await saveConfig(config);
  sendJson(res, 200, { ok: true, config });
}

/** 省市区三级数据，首次读取后常驻内存。 */
let regionsCache = null;

async function readRegions() {
  if (!regionsCache) regionsCache = JSON.parse(await readFile(REGIONS_PATH, "utf8"));
  return regionsCache;
}

/** 行政区中心点缓存，避免重复请求 UAPI。 */
const regionCenterCache = new Map();

/** 按 adcode 取行政区中心点：UAPI 优先，失败时用区 / 市名走 Geocoding。 */
async function resolveRegionCoords(adcode, label) {
  if (regionCenterCache.has(adcode)) return regionCenterCache.get(adcode);
  try {
    const url = new URL(UAPI_DISTRICT_ENDPOINT);
    url.searchParams.set("adcode", adcode);
    const payload = await fetchJson(url, REQUEST_TIMEOUT_MS);
    const first = payload && Array.isArray(payload.results) ? payload.results[0] : null;
    const center = first && first.center;
    const lat = Number(center && center.lat);
    const lon = Number(center && center.lng);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const coords = { lat, lon };
      regionCenterCache.set(adcode, coords);
      return coords;
    }
  } catch {
    // 中心点查询失败时退回地名搜索，不阻断选择
  }
  const fallback = String(label || "").split(" · ").pop().trim();
  const hits = await geocode(fallback, 1);
  if (hits.length === 0) throw new HttpError(502, "无法解析所选地区的坐标", "region_failed");
  const coords = { lat: hits[0].lat, lon: hits[0].lon };
  regionCenterCache.set(adcode, coords);
  return coords;
}

async function handleRegions(res) {
  const regions = await readRegions();
  sendJson(res, 200, { ok: true, regions });
}

/** 按 IP 自动定位（无需浏览器授权），坐标落盘。 */
async function handleLocateIp(res) {
  const current = await readConfig();
  const coords = await locateByIp(current);
  const config = normalizeConfig({ ...current, city: "", coords });
  await saveConfig(config);
  sendJson(res, 200, { ok: true, config });
}

/** 手动选择省市区：按 adcode 解析中心点后落盘。 */
async function handleLocateRegion(req, res) {
  const body = await jsonBody(req);
  const adcode = String((body && body.adcode) || "").trim();
  const label = String((body && body.label) || "").trim().slice(0, 80);
  if (!/^\d{6}$/.test(adcode)) {
    sendJson(res, 400, { ok: false, error: { code: "bad_adcode", message: "行政区代码无效" } });
    return;
  }
  const center = await resolveRegionCoords(adcode, label);
  const current = await readConfig();
  const coords = {
    lat: center.lat,
    lon: center.lon,
    label: label || "当前位置",
    source: "region",
    adcode
  };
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
  if (head === "regions") {
    if (method !== "GET" && method !== "HEAD") {
      return sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "仅支持 GET" } });
    }
    return handleRegions(res);
  }
  if (head === "locate") {
    if (method !== "POST") {
      return sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: "仅支持 POST" } });
    }
    const sub = rest[1] || "";
    if (sub === "ip") return handleLocateIp(res);
    if (sub === "region") return handleLocateRegion(req, res);
    return handleLocate(req, res);
  }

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
  // DSH 0.2.x 靠 connection.requestRejection 守路由；0.3 移除该方法，改为路由声明 auth。
  const legacyAdmission = typeof ctx.connection?.requestRejection === "function";
  const route = {
    kind: "prefix",
    path: ROUTE_PREFIX,
    handler: (req, res) => {
      if (legacyAdmission) {
        const status = ctx.connection.requestRejection(req);
        if (status !== undefined) {
          res.statusCode = status;
          res.end();
          return;
        }
      }
      void safeRoute(req, res);
    }
  };
  if (!legacyAdmission) route.auth = "required";
  ctx.effect(() => ctx.webServer.register(route), "weather-effects: routes");
}

export { apply, inject, name };