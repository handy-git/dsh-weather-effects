/**
 * dsh-weather-effects — 浏览器半。
 *
 * 1. 在壁纸层（z-index -1）挂一块全屏 Canvas，按天气码渲染粒子特效；
 * 2. 注册设置页「天气特效」，管理位置、刷新间隔、预设与强度；
 * 3. 注册顶栏简洁天气入口（图标 + 文字 + 温度），点击立即刷新。
 *
 * 渲染契约：30fps 门控、DPR ≤ 2、页面隐藏停表、reduced-motion 只画静态帧、
 * 粒子数组预分配原地复活，避免每帧分配。
 */
window.__ModuleLoader__.load({
  id: "dsh-weather-effects",
  factory: (require) => {
    "use strict";

    var module = { exports: {} };
    var exports = module.exports;

    const React = require("react");
    const h = React.createElement;

    const name = "weather-effects";
    const inject = ["slots", "theme", "timer"];
    const API = "/plugins/weather-effects";
    const TAU = Math.PI * 2;
    const FADE_MS = 800;

    const PRESET_LABELS = {
      sun: "晴",
      night: "晴夜",
      cloud: "多云",
      fog: "雾",
      drizzle: "毛毛雨",
      rain: "雨",
      shower: "阵雨",
      thunder: "雷暴",
      sleet: "雨夹雪",
      snow: "雪",
      blizzard: "暴雪",
      hail: "冰雹"
    };

    const PRESET_ORDER = Object.keys(PRESET_LABELS);

    /** 按预设覆盖参数：缺省字段回落到全局 intensity / opacity。 */
    function resolvePresetOptions(config, preset) {
      const map = config && config.presetOptions;
      const entry = map && preset && typeof map[preset] === "object" ? map[preset] : null;
      const baseIntensity = typeof config.intensity === "number" ? config.intensity : 1;
      const baseOpacity = typeof config.opacity === "number" ? config.opacity : 0.9;
      const intensity = entry && Number.isFinite(entry.intensity) ? entry.intensity : baseIntensity;
      const opacity = entry && Number.isFinite(entry.opacity) ? entry.opacity : baseOpacity;
      return {
        intensity,
        opacity,
        overridden: Boolean(entry && (Number.isFinite(entry.intensity) || Number.isFinite(entry.opacity)))
      };
    }

    /** 写入某个预设的覆盖值；传 null 表示删除该字段，全部删除后整个键移除。 */
    function withPresetOverride(config, preset, patch) {
      const map = Object.assign({}, (config && config.presetOptions) || {});
      const entry = Object.assign({}, map[preset] || {});
      for (const key of ["intensity", "opacity"]) {
        if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
        if (patch[key] === null) {
          delete entry[key];
        } else if (Number.isFinite(Number(patch[key]))) {
          entry[key] = key === "intensity"
            ? Math.round(Number(patch[key]) * 10) / 10
            : Math.round(Number(patch[key]) * 100) / 100;
        }
      }
      if (Object.keys(entry).length > 0) map[preset] = entry;
      else delete map[preset];
      return map;
    }

    const MANUAL_EFFECTS = [
      ["auto", "自动（按天气）"],
      ["none", "不显示特效"],
      ["sun", "晴天"],
      ["night", "晴夜"],
      ["cloud", "多云"],
      ["fog", "雾"],
      ["drizzle", "毛毛雨"],
      ["rain", "雨"],
      ["shower", "阵雨"],
      ["thunder", "雷暴"],
      ["sleet", "雨夹雪"],
      ["snow", "雪"],
      ["blizzard", "暴雪"],
      ["hail", "冰雹"]
    ];

    /** 调试模式「特效」下拉：预览本次新增的彩虹与季节彩蛋。 */
    const DEBUG_EXTRAS = [
      ["auto", "无"],
      ["rainbow", "彩虹"],
      ["petal", "春花"],
      ["firefly", "夏萤"],
      ["leaf", "秋叶"],
      ["meteor", "冬流星"],
    ];

    /** 调试预设对应的风向与昼夜，供调试模式预览风斜/夜间压暗。 */
    const DEBUG_PRESET_METRICS = {
      sun: { windSpeed: 8, windGust: 12, windDirection: 180, isDay: true },
      night: { windSpeed: 6, windGust: 10, windDirection: 200, isDay: false },
      cloud: { windSpeed: 20, windGust: 30, windDirection: 220, isDay: true },
      fog: { windSpeed: 6, windGust: 10, windDirection: 90, isDay: true },
      drizzle: { windSpeed: 14, windGust: 22, windDirection: 200, isDay: true },
      rain: { windSpeed: 24, windGust: 38, windDirection: 200, isDay: true },
      shower: { windSpeed: 32, windGust: 50, windDirection: 240, isDay: true },
      thunder: { windSpeed: 40, windGust: 70, windDirection: 260, isDay: true },
      sleet: { windSpeed: 22, windGust: 34, windDirection: 210, isDay: true },
      snow: { windSpeed: 18, windGust: 28, windDirection: 200, isDay: true },
      blizzard: { windSpeed: 45, windGust: 75, windDirection: 250, isDay: true },
      hail: { windSpeed: 30, windGust: 55, windDirection: 230, isDay: true }
    };

    const INTERVAL_OPTIONS = [5, 10, 15, 30, 60, 120, 180, 360];

    /** 渠道元数据：数组顺序即尝试顺序，与宿主半保持一致。 */
    const WEATHER_CHANNEL_OPTIONS = [
      ["uapi", "UAPI 聚合"],
      ["openmeteo", "Open-Meteo"]
    ];
    const LOCATE_CHANNEL_OPTIONS = [
      ["ipapi", "ip-api"],
      ["ipwho", "ipwho.is"],
      ["ipinfo", "ipinfo.io"]
    ];
    const CHANNEL_LABELS = { uapi: "UAPI 聚合", openmeteo: "Open-Meteo" };

    /** 与宿主半默认值保持一致；仅在配置接口不可用时兜底。 */
    const DEFAULT_CONFIG = {
      version: 1,
      enabled: true,
      city: "",
      coords: null,
      refreshMinutes: 60,
      layer: "wallpaper",
      opacity: 0.9,
      intensity: 1,
      manualEffect: "auto",
      weatherChannels: ["uapi", "openmeteo"],
      locateChannels: ["ipapi", "ipwho", "ipinfo"],
      extraWind: true,
      lightning: true,
      nightDim: true,
      rainClouds: false,
      seasonal: true,
      presetOptions: {},
      offWorkTime: "18:00",
      debug: false
    };

    /** WMO 天气码 → 预设。 */
    const WMO_STATE = new Map([
      [0, "sun"], [1, "cloud"], [2, "cloud"], [3, "cloud"],
      [45, "fog"], [48, "fog"],
      [51, "drizzle"], [53, "drizzle"], [55, "rain"],
      [56, "sleet"], [57, "sleet"],
      [61, "rain"], [63, "rain"], [65, "shower"],
      [66, "sleet"], [67, "sleet"],
      [71, "snow"], [73, "snow"], [75, "blizzard"], [77, "snow"],
      [80, "shower"], [81, "shower"], [82, "shower"],
      [85, "snow"], [86, "blizzard"],
      [95, "thunder"], [96, "hail"], [99, "hail"]
    ]);

    function weatherState(weather) {
      if (!weather) return null;
      const code = Number(weather.code);
      let state = WMO_STATE.get(code);
      if (state === "sun" && !weather.isDay) state = "night";
      if (!state) {
        if (Number(weather.snow) > 0.3) state = "snow";
        else if (Number(weather.showers) > 0.3) state = "shower";
        else if (Number(weather.precipitation) > 0.2) state = "rain";
        else state = "cloud";
      }
      return state;
    }

    const RAIN_STATES = new Set(["drizzle", "rain", "shower", "sleet", "snow", "blizzard", "hail", "thunder"]);

    /** 雨过天晴：上一段是降水、现在是白天晴/多云且基本无降水时放彩虹。 */
    function shouldShowRainbow(previous, next, config) {
      if (!previous || !next || (config && config.seasonal === false)) return false;
      const before = weatherState(previous);
      const after = weatherState(next);
      const settled = after === "sun" || after === "cloud" || after === "night";
      return RAIN_STATES.has(before) && settled && Boolean(next.isDay) && !(Number(next.precipitation) > 0.05);
    }

    function resolvePreset(config, weather, debugEffect) {
      if (config && config.debug === true && debugEffect) {
        return debugEffect === "none" ? null : debugEffect;
      }
      const manual = config && config.manualEffect ? config.manualEffect : "auto";
      if (manual !== "auto") return manual === "none" ? null : manual;
      return weatherState(weather);
    }

    /** 下班时间下拉的候选值：16:00–21:00 整点。 */
    const OFF_WORK_OPTIONS = ["16:00", "17:00", "18:00", "19:00", "20:00", "21:00"];

    function pad2(value) {
      return String(value).padStart(2, "0");
    }

    /** 取今天下班时刻的逐小时预报；该时刻已过或渠道没给数据时返回 null。 */
    function offWorkHour(weather, offWorkTime) {
      if (!weather || !Array.isArray(weather.hourly) || typeof offWorkTime !== "string") return null;
      const now = new Date();
      const day = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
      const nowStamp = `${day} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
      const target = `${day} ${offWorkTime}`;
      if (target < nowStamp) return null;
      return weather.hourly.find((item) => item && item.time === target) || null;
    }

    /** 逐小时条目 → 「大部晴朗 19°」这样的可读文本。 */
    function offWorkText(hour, offWorkTime) {
      const hourValue = Number.parseInt(offWorkTime.slice(0, 2), 10);
      const state = Number.isFinite(Number(hour.code))
        ? PRESET_LABELS[weatherState({ code: hour.code, isDay: hourValue >= 6 && hourValue < 18 })]
        : "";
      const label = hour.summary || state || "";
      const temperature = typeof hour.temperature === "number" ? `${Math.round(hour.temperature)}°` : "";
      return [label, temperature].filter(Boolean).join(" ");
    }

    function readScheme(ctx) {
      try {
        const scheme = ctx.theme.getTheme().active.colorScheme;
        return scheme === "light" ? "light" : "dark";
      } catch {
        return "dark";
      }
    }

    function isReducedMotion() {
      try {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch {
        return false;
      }
    }

    // -----------------------------------------------------------------------
    // 状态
    // -----------------------------------------------------------------------

    const store = (() => {
      let state = {
        config: null,
        weather: null,
        fetchedAt: 0,
        stale: false,
        error: "",
        loading: false,
        nextAt: 0,
        debugEffect: null,
        debugExtra: null
      };
      const listeners = new Set();
      return {
        get: () => state,
        set(patch) {
          state = Object.assign({}, state, patch);
          for (const listener of Array.from(listeners)) listener(state);
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }
      };
    })();

    function useStore() {
      const [snap, setSnap] = React.useState(store.get());
      React.useEffect(() => store.subscribe(setSnap), []);
      return snap;
    }

    function fmtClock(ts) {
      if (!ts) return "—";
      try {
        return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      } catch {
        return "—";
      }
    }

    function fmtRemain(nextAt) {
      if (!nextAt) return "—";
      const minutes = Math.max(0, Math.round((nextAt - Date.now()) / 60000));
      return minutes <= 1 ? "不到 1 分钟" : `${minutes} 分钟`;
    }

    // -----------------------------------------------------------------------
    // 引擎
    // -----------------------------------------------------------------------

    const COLORS = {
      dark: {
        rain: "198,224,255",
        snow: "238,246,255",
        cloud: "205,214,228",
        warm: "255,214,150",
        cool: "180,205,245"
      },
      light: {
        rain: "64,96,128",
        snow: "120,150,185",
        cloud: "118,130,150",
        warm: "225,150,70",
        cool: "110,140,180"
      }
    };

    const PRESETS = {
      sun: {
        mist: { alpha: 0.1, color: "warm" },
        layers: [
          { kind: "mote", count: 26, alpha: 0.32, size: [1, 2.6], speed: [0.008, 0.02], color: "warm" }
        ]
      },
      night: {
        mist: { alpha: 0.05, color: "cool" },
        layers: [
          { kind: "star", count: 70, alpha: 0.75, size: [0.7, 1.9] },
          { kind: "mote", count: 8, alpha: 0.1, size: [1, 2], speed: [0.004, 0.012], color: "cool" }
        ]
      },
      cloud: {
        mist: { alpha: 0.02, color: "haze" },
        layers: [
          { kind: "cloud", count: 8, alpha: 0.34, speed: [3, 5.5], size: [0.16, 0.34] }
        ]
      },
      fog: {
        mist: { alpha: 0.44, color: "haze" },
        layers: [
          { kind: "cloud", count: 2, alpha: 0.06, speed: [1, 2], size: [0.95, 1.4] }
        ]
      },
      drizzle: {
        layers: [
          { kind: "cloud", count: 2, alpha: 0.26, speed: [4, 8], size: [0.2, 0.4] },
          { kind: "rain", count: 90, alpha: 0.18, speed: [0.55, 0.8], len: [0.005, 0.011], color: "rain", splash: true }
        ]
      },
      rain: {
        layers: [
          { kind: "cloud", count: 4, alpha: 0.3, speed: [5, 10], size: [0.22, 0.42] },
          { kind: "rain", count: 220, alpha: 0.32, speed: [0.85, 1.15], len: [0.008, 0.016], color: "rain", splash: true }
        ]
      },
      shower: {
        layers: [
          { kind: "cloud", count: 7, alpha: 0.3, speed: [6, 12], size: [0.24, 0.46] },
          { kind: "rain", count: 300, alpha: 0.38, speed: [0.95, 1.3], len: [0.01, 0.02], color: "rain", splash: true }
        ]
      },
      thunder: {
        layers: [
          { kind: "cloud", count: 8, alpha: 0.32, speed: [6, 12], size: [0.24, 0.48] },
          { kind: "rain", count: 320, alpha: 0.4, speed: [1, 1.4], len: [0.01, 0.022], color: "rain", splash: true }
        ]
      },
      sleet: {
        layers: [
          { kind: "cloud", count: 3, alpha: 0.28, speed: [4, 8], size: [0.2, 0.4] },
          { kind: "rain", count: 130, alpha: 0.22, speed: [0.6, 0.9], len: [0.005, 0.011], color: "rain", splash: true },
          { kind: "snow", count: 70, alpha: 0.5, size: [1.5, 3], speed: [0.05, 0.1], drift: [6, 16] }
        ]
      },
      snow: {
        layers: [
          { kind: "cloud", count: 4, alpha: 0.26, speed: [3, 6], size: [0.2, 0.4] },
          { kind: "snow", count: 190, alpha: 0.62, size: [1.4, 3.4], speed: [0.05, 0.11], drift: [8, 22] }
        ]
      },
      blizzard: {
        layers: [
          { kind: "cloud", count: 10, alpha: 0.34, speed: [7, 13], size: [0.22, 0.46] },
          { kind: "snow", count: 320, alpha: 0.68, size: [1.2, 3], speed: [0.13, 0.24], drift: [26, 60] },
          { kind: "streak", count: 60, alpha: 0.16, speed: [0.2, 0.45], len: [0.01, 0.03] }
        ]
      },
      hail: {
        layers: [
          { kind: "cloud", count: 5, alpha: 0.3, speed: [5, 10], size: [0.22, 0.44] },
          { kind: "rain", count: 190, alpha: 0.32, speed: [0.95, 1.3], len: [0.008, 0.018], color: "rain", splash: true },
          { kind: "pellet", count: 34, alpha: 0.55, size: [1.6, 3], speed: [0.9, 1.2] }
        ]
      }
    };

    function rand(min, max) {
      return min + Math.random() * (max - min);
    }

    function pickRange(range, fallback) {
      return Array.isArray(range) && range.length === 2 ? rand(range[0], range[1]) : fallback;
    }

    function makeCloudSprite(rgb) {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 128;
      const g = canvas.getContext("2d");
      const blobs = [[78, 72, 54], [130, 58, 62], [182, 72, 48], [108, 90, 56], [158, 92, 52]];
      for (const [x, y, r] of blobs) {
        const grad = g.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, `rgba(${rgb},0.86)`);
        grad.addColorStop(0.55, `rgba(${rgb},0.52)`);
        grad.addColorStop(0.82, `rgba(${rgb},0.18)`);
        grad.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = grad;
        g.fillRect(0, 0, 256, 128);
      }
      return canvas;
    }

    function createEngine() {
      let mounted = false;
      let root = null;
      let canvas = null;
      let gfx = null;
      let mist = null;
      let nightEl = null;
      let flashEl = null;
      let styleEl = null;

      let running = false;
      let rafId = 0;
      let lastTs = 0;
      let acc = 0;
      let W = 1;
      let H = 1;
      let dpr = 1;

      let presetKey = null;
      let layers = [];
      let splashes = [];
      let reduced = false;

      let boltPts = null;
      let boltUntil = 0;
      let nextBoltAt = 0;

      let cloudSprite = null;
      let cloudSpriteKey = "";

      let opts = {
        enabled: false,
        opacity: 0.9,
        intensity: 1,
        layer: "wallpaper",
        scheme: "dark",
        lightning: true,
        nightDim: true,
        extraWind: false,
        rainClouds: false,
        seasonal: true,
        windDirection: null,
        month: new Date().getMonth(),
        lat: 30,
        wind: 0.2,
        isDay: true
      };
      let windSign = 1;

      let rainbowEl = null;
      let rainbowTimer = 0;
      let ambient = [];
      let ambientKey = "";
      let forcedSeason = null;
      let meteor = null;
      let meteorNextAt = 0;

      function colorOf(key) {
        const palette = COLORS[opts.scheme] || COLORS.dark;
        return palette[key] || palette.snow;
      }

      const HIDE_CLOUD_KEYS = new Set(["drizzle", "rain", "shower", "thunder", "sleet", "snow", "blizzard", "hail"]);

      function buildPreset(key) {
        presetKey = key;
        layers = [];
        splashes = [];
        boltPts = null;
        boltUntil = 0;
        const def = PRESETS[key];
        if (!def) return;

        const areaScale = Math.min(1.4, Math.max(0.65, Math.sqrt((W * H) / (1600 * 900))));
        const countScale = areaScale * Math.min(2, Math.max(0.5, opts.intensity));

        for (const spec of def.layers) {
          if (opts.rainClouds === false && HIDE_CLOUD_KEYS.has(key) && spec.kind === "cloud") continue;
          const count = Math.max(0, Math.round(spec.count * countScale));
          const alpha = spec.alpha;
          const layer = {
            spec,
            particles: [],
            alpha,
            color: `rgba(${colorOf(spec.color || "snow")},${alpha})`
          };
          for (let i = 0; i < count; i += 1) layer.particles.push(spawn(spec, true));
          layers.push(layer);
        }
      }

      /** 月份 + 纬度 → 季节彩蛋类型；南半球月份偏移半年。 */
      function seasonOf(month, lat) {
        const shifted = ((Number(month) || 0) + (Number(lat) < 0 ? 6 : 0)) % 12;
        if (shifted >= 2 && shifted <= 4) return "petal";
        if (shifted >= 5 && shifted <= 7) return "firefly";
        if (shifted >= 8 && shifted <= 10) return "leaf";
        return "none";
      }

      /** 季节彩蛋：春花瓣、夏萤火虫、秋落叶；雨天与关闭开关时不生成。 */
      function buildAmbient() {
        ambient = [];
        ambientKey = "";
        meteor = null;
        meteorNextAt = 0;
        if (!opts.enabled) return;
        const season = forcedSeason || seasonOf(opts.month, opts.lat);
        if (forcedSeason === "meteor") {
          ambientKey = "";
          return;
        }
        if (!forcedSeason) {
          if (!opts.seasonal) return;
          if (season === "none" || (season === "firefly" && opts.isDay)) return;
          if (presetKey && HIDE_CLOUD_KEYS.has(presetKey)) return;
        }
        const areaScale = Math.min(1.5, Math.max(0.7, Math.sqrt((W * H) / (1600 * 900))));
        const count = Math.round((season === "firefly" ? 16 : 30) * areaScale);
        ambientKey = season;
        for (let i = 0; i < count; i += 1) {
          if (season === "firefly") {
            ambient.push({
              x: rand(0, W), y: rand(0, H),
              vx: rand(-8, 8), vy: rand(-5, 5),
              size: rand(1.1, 1.9), phase: rand(0, TAU), freq: rand(2.1, 3.5)
            });
          } else {
            ambient.push({
              x: rand(0, W), y: rand(0, H),
              vx: rand(-9, 9), vy: rand(14, 34) * (season === "leaf" ? 1.3 : 1),
              size: rand(1.8, season === "leaf" ? 3.4 : 2.6),
              rot: rand(0, TAU), rotV: rand(-1.6, 1.6), phase: rand(0, TAU), freq: rand(0.5, 1.6)
            });
          }
        }
      }

      function updateAmbient(dt, now) {
        if (!opts.seasonal && !forcedSeason) { if (ambient.length || meteor) { ambient = []; meteor = null; } return; }
        const windPx = (18 + opts.wind * 110) * windSign;
        if (ambientKey === "firefly") {
          for (const p of ambient) {
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            if (p.x < -8) p.x = W + 8; else if (p.x > W + 8) p.x = -8;
            if (p.y < -8) p.y = H + 8; else if (p.y > H + 8) p.y = -8;
          }
        } else if (ambientKey === "petal" || ambientKey === "leaf") {
          for (const p of ambient) {
            p.y += p.vy * dt;
            p.x += (p.vx + windPx * 0.25 + Math.sin(now * p.freq + p.phase) * 10) * dt;
            p.rot += p.rotV * dt;
            if (p.y > H + 8) {
              p.y = -8;
              p.x = rand(0, W);
            }
            if (p.x > W + 8) p.x = -8; else if (p.x < -8) p.x = W + 8;
          }
        }
        if (meteor) {
          meteor.x += meteor.vx * dt;
          meteor.y += meteor.vy * dt;
          meteor.life -= dt;
          if (meteor.life <= 0) meteor = null;
        } else if ((forcedSeason === "meteor" || (opts.seasonal && !opts.isDay && presetKey === "night")) && now >= meteorNextAt) {
          meteorNextAt = now + rand(forcedSeason === "meteor" ? 1600 : 6000, forcedSeason === "meteor" ? 3200 : 13000);
          meteor = {
            x: rand(W * 0.12, W * 0.78),
            y: rand(0, H * 0.28),
            vx: rand(380, 680),
            vy: rand(120, 230),
            life: rand(0.7, 1.1)
          };
        }
      }

      function drawAmbient(now) {
        if (ambientKey === "petal" || ambientKey === "leaf") {
          const color = ambientKey === "petal" ? "255,188,205" : "228,150,72";
          for (const p of ambient) {
            gfx.fillStyle = `rgba(${color},0.26)`;
            gfx.globalAlpha = 1;
            gfx.beginPath();
            gfx.ellipse(p.x, p.y, p.size, p.size * 0.5, p.rot, 0, TAU);
            gfx.fill();
          }
        } else if (ambientKey === "firefly") {
          for (const p of ambient) {
            const pulse = 0.45 + 0.55 * Math.sin((now / 1000) * p.freq + p.phase);
            gfx.fillStyle = `rgba(255,232,150,${0.05 * pulse})`;
            gfx.beginPath();
            gfx.arc(p.x, p.y, p.size * 2.6, 0, TAU);
            gfx.fill();
            gfx.fillStyle = `rgba(255,246,196,${0.275 * pulse})`;
            gfx.beginPath();
            gfx.arc(p.x, p.y, p.size, 0, TAU);
            gfx.fill();
          }
        }
        if (meteor) {
          gfx.strokeStyle = `rgba(235,242,255,${0.75 * Math.min(1, meteor.life)})`;
          gfx.lineWidth = 1.4;
          gfx.beginPath();
          gfx.moveTo(meteor.x, meteor.y);
          gfx.lineTo(meteor.x - meteor.vx * 0.075, meteor.y - meteor.vy * 0.075);
          gfx.stroke();
        }
      }

      function spawn(spec, seed) {
        const y = seed ? Math.random() * H : 0;
        switch (spec.kind) {
          case "rain": {
            const len = Math.max(3, pickRange(spec.len, 0.01) * H);
            return {
              x: rand(-40, W + 40),
              y,
              v: pickRange(spec.speed, 0.9) * H,
              len,
              dx: len * 0.32 * windSign
            };
          }
          case "snow":
            return {
              x: rand(0, W),
              y,
              v: pickRange(spec.speed, 0.08) * H,
              size: pickRange(spec.size, 2),
              sway: pickRange(spec.drift, 12),
              phase: rand(0, TAU),
              freq: rand(0.6, 1.8)
            };
          case "star":
            return {
              x: rand(0, W),
              y: rand(0, H * 0.85),
              size: pickRange(spec.size, 1.2),
              phase: rand(0, TAU),
              freq: rand(0.6, 2.2)
            };
          case "mote":
            return {
              x: rand(0, W),
              y: rand(0, H),
              v: pickRange(spec.speed, 0.01) * H,
              size: pickRange(spec.size, 1.6),
              phase: rand(0, TAU),
              a: rand(0.4, 1)
            };
          case "pellet":
            return {
              x: rand(0, W),
              y,
              v: pickRange(spec.speed, 1) * H,
              size: pickRange(spec.size, 2)
            };
          case "streak":
            return {
              x: rand(-40, W),
              y: rand(0, H),
              v: pickRange(spec.speed, 0.3) * H,
              len: Math.max(6, pickRange(spec.len, 0.02) * H)
            };
          case "cloud": {
            const w = H * pickRange(spec.size, 0.6);
            const hgh = w * 0.5;
            return {
              x: rand(-w * 0.3, W + w * 0.3),
              y: rand(-H * 0.08, H * 0.4),
              w,
              h: hgh,
              v: pickRange(spec.speed, 5),
              a: rand(0.55, 1)
            };
          }
          default:
            return { x: 0, y: 0 };
        }
      }

      function spawnSplash(x, y) {
        if (splashes.length > 120) return;
        splashes.push({
          x,
          y,
          vx: rand(-55, 55),
          vy: rand(-90, -35),
          life: rand(0.18, 0.36),
          max: 0.36
        });
      }

      function update(dt, now) {
        const windPx = (18 + opts.wind * 110) * windSign;
        for (const layer of layers) {
          const spec = layer.spec;
          for (const p of layer.particles) {
            switch (spec.kind) {
              case "rain":
                p.y += p.v * dt;
                p.x += windPx * dt;
                if (p.y > H + p.len) {
                  if (spec.splash && Math.random() < 0.5) spawnSplash(p.x, H - 1);
                  p.y = -p.len - rand(0, H * 0.12);
                  p.x = rand(-40, W + 40);
                }
                if (p.x > W + 44) p.x = -44;
                break;
              case "snow":
                p.y += p.v * dt;
                p.x += Math.sin(now * p.freq + p.phase) * p.sway * dt + windPx * 0.5 * dt;
                if (p.y > H + 6) {
                  p.y = -6 - rand(0, H * 0.08);
                  p.x = rand(0, W);
                }
                if (p.x > W + 12) p.x = -12;
                else if (p.x < -12) p.x = W + 12;
                break;
              case "mote":
                p.y -= p.v * dt;
                p.x += Math.sin(now * 0.4 + p.phase) * 5 * dt;
                if (p.y < -8) {
                  p.y = H + 8;
                  p.x = rand(0, W);
                }
                break;
              case "pellet":
                p.y += p.v * dt;
                p.x += windPx * 0.4 * dt;
                if (p.y > H + 6) {
                  p.y = -6;
                  p.x = rand(0, W);
                }
                break;
              case "streak":
                p.x += p.v * dt * 2.2;
                p.y += p.v * dt * 0.22;
                if (p.x > W + 60) {
                  p.x = -60;
                  p.y = rand(0, H);
                }
                break;
              case "cloud":
                p.x += p.v * dt * windSign;
                if (p.x - p.w / 2 > W) p.x = -p.w / 2;
                else if (p.x + p.w / 2 < 0) p.x = W + p.w / 2;
                break;
              default:
                break;
            }
          }
        }

        for (let i = splashes.length - 1; i >= 0; i -= 1) {
          const s = splashes[i];
          s.vy += 620 * dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          s.life -= dt;
          if (s.life <= 0 || s.y > H + 2) splashes.splice(i, 1);
        }

        if (opts.lightning && presetKey === "thunder" && now >= nextBoltAt) {
          triggerLightning(now);
        }
        updateAmbient(dt, now);
      }

      function triggerLightning(now) {
        nextBoltAt = now + rand(5000, 12000);
        if (reduced) return;
        boltPts = makeBolt();
        boltUntil = now + 380;
        flash(flashEl);
      }

      function makeBolt() {
        const points = [];
        let x = W * rand(0.2, 0.8);
        let y = -10;
        const endY = H * rand(0.45, 0.7);
        const steps = 9;
        for (let i = 0; i <= steps; i += 1) {
          points.push([x, y]);
          y += endY / steps;
          x += rand(-0.07, 0.07) * W;
          if (i === steps - 1) x = Math.max(20, Math.min(W - 20, x));
        }
        return points;
      }

      function flash(element) {
        if (!element) return;
        try {
          element.animate(
            [
              { opacity: 0 },
              { opacity: 0.9, offset: 0.12 },
              { opacity: 0.15, offset: 0.3 },
              { opacity: 0.7, offset: 0.42 },
              { opacity: 0 }
            ],
            { duration: 460, easing: "ease-out" }
          );
        } catch {
          element.style.opacity = "0.75";
          window.setTimeout(() => { element.style.opacity = "0"; }, 140);
        }
      }

      function drawLayer(layer, now) {
        const spec = layer.spec;
        switch (spec.kind) {
          case "rain":
          case "streak": {
            gfx.strokeStyle = layer.color;
            gfx.lineWidth = spec.kind === "streak" ? 1 : 1.1;
            gfx.beginPath();
            for (const p of layer.particles) {
              if (spec.kind === "streak") {
                gfx.moveTo(p.x, p.y);
                gfx.lineTo(p.x - p.len * 1.7, p.y - p.len * 0.28);
              } else {
                gfx.moveTo(p.x - p.dx, p.y - p.len);
                gfx.lineTo(p.x, p.y);
              }
            }
            gfx.stroke();
            break;
          }
          case "snow":
          case "pellet": {
            gfx.fillStyle = layer.color;
            gfx.beginPath();
            for (const p of layer.particles) {
              gfx.moveTo(p.x + p.size, p.y);
              gfx.arc(p.x, p.y, p.size, 0, TAU);
            }
            gfx.fill();
            break;
          }
          case "star": {
            gfx.fillStyle = layer.color;
            for (const p of layer.particles) {
              const tw = 0.5 + 0.5 * Math.sin(now * p.freq + p.phase);
              gfx.globalAlpha = layer.alpha * (0.35 + 0.65 * tw);
              gfx.fillRect(p.x, p.y, p.size, p.size);
            }
            gfx.globalAlpha = 1;
            break;
          }
          case "mote": {
            gfx.fillStyle = layer.color;
            for (const p of layer.particles) {
              gfx.globalAlpha = layer.alpha * p.a;
              gfx.beginPath();
              gfx.arc(p.x, p.y, p.size, 0, TAU);
              gfx.fill();
            }
            gfx.globalAlpha = 1;
            break;
          }
          case "cloud": {
            if (!cloudSprite || cloudSpriteKey !== opts.scheme) {
              cloudSprite = makeCloudSprite(opts.scheme === "light" ? "110,120,138" : "208,217,232");
              cloudSpriteKey = opts.scheme;
            }
            for (const p of layer.particles) {
              gfx.globalAlpha = layer.alpha * p.a;
              gfx.drawImage(cloudSprite, p.x - p.w / 2, p.y - p.h / 2, p.w, p.h);
            }
            gfx.globalAlpha = 1;
            break;
          }
          default:
            break;
        }
      }

      function drawSplashes() {
        if (splashes.length === 0) return;
        gfx.strokeStyle = `rgba(${colorOf("rain")},0.5)`;
        gfx.lineWidth = 1;
        gfx.beginPath();
        for (const s of splashes) {
          gfx.moveTo(s.x, s.y);
          gfx.lineTo(s.x + s.vx * 0.03, s.y + s.vy * 0.03);
        }
        gfx.stroke();
      }

      function drawBolt(now) {
        if (!boltPts || now >= boltUntil) return;
        gfx.strokeStyle = "rgba(215,232,255,0.95)";
        gfx.lineWidth = 1.8;
        gfx.shadowColor = "rgba(190,215,255,0.9)";
        gfx.shadowBlur = 18;
        gfx.beginPath();
        gfx.moveTo(boltPts[0][0], boltPts[0][1]);
        for (let i = 1; i < boltPts.length; i += 1) gfx.lineTo(boltPts[i][0], boltPts[i][1]);
        gfx.stroke();
        gfx.shadowBlur = 0;
      }

      function render(now) {
        if (!gfx) return;
        gfx.clearRect(0, 0, W, H);
        for (const layer of layers) drawLayer(layer, now);
        drawAmbient(now);
        drawSplashes();
        if (presetKey === "thunder" && opts.lightning) drawBolt(now);
      }

      function loop(ts) {
        if (!running) return;
        rafId = window.requestAnimationFrame(loop);
        if (document.hidden) {
          lastTs = 0;
          return;
        }
        if (!lastTs) {
          lastTs = ts;
          return;
        }
        const delta = ts - lastTs;
        lastTs = ts;
        acc += Math.min(delta, 100);
        if (acc < 32) return;
        const dt = Math.min(acc / 1000, 0.08);
        acc = 0;
        update(dt, ts);
        render(ts);
      }

      function start() {
        if (running || !mounted) return;
        if (reduced) {
          render(performance.now());
          return;
        }
        running = true;
        lastTs = 0;
        acc = 0;
        rafId = window.requestAnimationFrame(loop);
      }

      function stop() {
        running = false;
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = 0;
        lastTs = 0;
      }

      function resize() {
        if (!mounted) return;
        W = Math.max(1, window.innerWidth);
        H = Math.max(1, window.innerHeight);
        dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        canvas.style.width = W + "px";
        canvas.style.height = H + "px";
        gfx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (presetKey) {
          buildPreset(presetKey);
          applyMist(presetKey);
          buildAmbient();
          if (!running) render(performance.now());
        }
      }

      function applyMist(key) {
        if (!mist) return;
        const def = PRESETS[key];
        if (!def || !def.mist) {
          mist.style.opacity = "0";
          return;
        }
        const palette = {
          warm: "255,220,170",
          snow: "225,238,255",
          rain: "160,190,225",
          haze: "185,200,220",
          cool: "180,205,245"
        };
        const rgb = palette[def.mist.color] || palette.haze;
        mist.style.background =
          `radial-gradient(58% 42% at 22% 6%, rgba(${rgb},0.9), rgba(${rgb},0) 70%),` +
          `radial-gradient(52% 38% at 78% 10%, rgba(${rgb},0.8), rgba(${rgb},0) 72%)`;
        mist.style.opacity = String(def.mist.alpha);
      }

      function hideRainbow() {
        window.clearTimeout(rainbowTimer);
        if (rainbowEl) rainbowEl.style.opacity = "0";
      }

      /** 调试：强制预览某类季节彩蛋；传 null 恢复按月份自动。 */
      function showSeasonal(kind) {
        forcedSeason = kind || null;
        buildAmbient();
        if (opts.enabled) start();
        else if (reduced) render(performance.now());
      }

      /** 雨过天晴时短暂显示一道彩虹，duration 后自动淡出。 */
      function showRainbow(duration) {
        if (!rainbowEl) return;
        rainbowEl.style.opacity = "1";
        window.clearTimeout(rainbowTimer);
        rainbowTimer = window.setTimeout(() => {
          if (rainbowEl) rainbowEl.style.opacity = "0";
        }, Math.max(1000, Number(duration) || 90000));
      }

      function ensureMounted() {
        if (mounted) return;
        styleEl = document.createElement("style");
        styleEl.dataset.dshWeatherEffects = "true";
        styleEl.textContent = STYLE;
        document.head.appendChild(styleEl);

        root = document.createElement("div");
        root.id = "dsh-weather-fx";
        root.dataset.layer = opts.layer;
        root.dataset.scheme = opts.scheme;
        root.setAttribute("aria-hidden", "true");

        mist = document.createElement("div");
        mist.className = "dswf-mist";
        rainbowEl = document.createElement("div");
        rainbowEl.className = "dswf-rainbow";
        canvas = document.createElement("canvas");
        canvas.className = "dswf-canvas";
        nightEl = document.createElement("div");
        nightEl.className = "dswf-night";
        flashEl = document.createElement("div");
        flashEl.className = "dswf-flash";

        root.append(mist, rainbowEl, canvas, nightEl, flashEl);
        document.body.appendChild(root);
        gfx = canvas.getContext("2d");

        reduced = isReducedMotion();
        mounted = true;
        resize();

        window.addEventListener("resize", resize, { passive: true });
        document.addEventListener("visibilitychange", onVisibility);
      }

      function onVisibility() {
        if (!mounted) return;
        if (document.hidden) {
          stop();
        } else if (opts.enabled && presetKey) {
          start();
        }
      }

      const METRIC_KEYS = ["seasonal", "windDirection", "month", "lat"];

      function setOptions(next) {
        const prev = opts;
        opts = Object.assign({}, opts, next);
        ensureMounted();
        root.dataset.layer = opts.layer;
        root.dataset.scheme = opts.scheme;
        root.style.opacity = opts.enabled ? String(opts.opacity) : "0";
        nightEl.style.opacity = opts.nightDim && !opts.isDay ? "0.45" : "0";
        windSign = Number.isFinite(Number(opts.windDirection))
          ? (Math.sin((Number(opts.windDirection) * Math.PI) / 180) >= 0 ? 1 : -1)
          : 1;
        let metricChanged = METRIC_KEYS.some((key) => prev[key] !== opts[key]);
        if (prev.enabled !== opts.enabled) metricChanged = true;
        if (prev.scheme !== opts.scheme) {
          cloudSprite = null;
          if (presetKey) buildPreset(presetKey);
          buildAmbient();
        } else if (prev.intensity !== opts.intensity || prev.rainClouds !== opts.rainClouds || metricChanged) {
          if (presetKey) buildPreset(presetKey);
          buildAmbient();
        }
        if (!opts.enabled) stop();
        else if (presetKey) start();
      }

      /** 拖动滑条时临时关掉根节点的淡入过渡，避免不透明度跟手延迟。 */
      function setTransient(on) {
        if (!root) return;
        root.style.transition = on ? "none" : "";
      }

      function setPreset(key) {
        ensureMounted();
        if (presetKey === key && layers.length > 0) return;
        buildPreset(key);
        applyMist(key);
        buildAmbient();
        if (key === "thunder") {
          nextBoltAt = performance.now() + rand(2500, 6000);
        }
        if (opts.enabled) start();
        else if (reduced) render(performance.now());
      }

      function destroy() {
        stop();
        window.clearTimeout(rainbowTimer);
        ambient = [];
        meteor = null;
        window.removeEventListener("resize", resize);
        document.removeEventListener("visibilitychange", onVisibility);
        if (root && root.parentNode) root.parentNode.removeChild(root);
        if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
        root = null;
        canvas = null;
        gfx = null;
        mounted = false;
        presetKey = null;
        layers = [];
      }

      return {
        setOptions,
        setPreset,
        setTransient,
        showRainbow,
        hideRainbow,
        showSeasonal,
        resize,
        destroy
      };
    }

    const STYLE = `
#dsh-weather-fx{position:fixed;inset:0;overflow:hidden;pointer-events:none;opacity:0;transition:opacity ${FADE_MS}ms ease;contain:layout paint;z-index:-1}
#dsh-weather-fx[data-layer="front"]{z-index:2147481000}
#dsh-weather-fx .dswf-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
#dsh-weather-fx .dswf-mist{position:absolute;inset:-12%;opacity:0;transition:opacity 1200ms ease;filter:blur(26px)}
#dsh-weather-fx .dswf-night{position:absolute;inset:0;background:linear-gradient(180deg,rgba(9,14,28,.55),rgba(9,14,28,.72));opacity:0;transition:opacity 1200ms ease}
#dsh-weather-fx .dswf-flash{position:absolute;inset:0;background:radial-gradient(120% 90% at 50% 0%,rgba(255,255,255,.95),rgba(200,220,255,0) 62%);opacity:0;mix-blend-mode:screen}
#dsh-weather-fx .dswf-rainbow{position:absolute;inset:0;opacity:0;transition:opacity 2000ms ease;filter:blur(10px);mix-blend-mode:screen;background:radial-gradient(ellipse 72% 155% at 50% 152%,rgba(255,255,255,0) 0 87.5%,rgba(152,96,224,.19) 89%,rgba(82,132,236,.21) 90.5%,rgba(74,204,142,.21) 92%,rgba(236,226,86,.22) 93.5%,rgba(246,162,62,.22) 95%,rgba(234,82,74,.21) 96.5%,rgba(255,255,255,0) 98.5%);-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 10%,#000 90%,transparent 100%);mask-image:linear-gradient(90deg,transparent 0,#000 10%,#000 90%,transparent 100%)}

.dswf-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;transition:color .15s ease,background .15s ease}
.dswf-chip:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}
.dswf-chip.is-off{color:var(--dsw-alias-label-tertiary)}
.dswf-chip.is-off:hover{color:var(--dsw-alias-label-secondary)}
.dswf-chip svg{flex:none;opacity:.9}
.dswf-chip.is-busy svg{opacity:.5}
.dswf-chip-temp{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.dswf-chip.is-off .dswf-chip-temp{color:inherit}
.dswf-chip-wrap{display:inline-flex;align-items:center;gap:6px}
.dswf-debug-select{height:24px;max-width:110px;padding:0 6px;border-radius:var(--dsw-radius-xs,4px);border:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
.dswf-tip{position:fixed;z-index:2147482000;display:flex;flex-direction:column;gap:4px;padding:6px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-tooltip-bg,#2b2f36);color:var(--dsw-alias-tooltip-label,#fff);font-size:12px;line-height:1.4;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,.18);pointer-events:none}
.dswf-tip.is-interactive{pointer-events:auto;gap:5px;min-width:240px;padding:8px 12px 9px}
.dswf-tip>div:first-child{font-weight:500}
.dswf-tip-detail{opacity:.8;font-variant-numeric:tabular-nums}
.dswf-tip-sep{height:1px;margin:2px 0 1px;background:currentColor;opacity:.16}
.dswf-tip-ctl{display:flex;align-items:center;gap:8px}
.dswf-tip-ctl-label{min-width:52px;opacity:.85}
.dswf-tip-ctl input[type=range]{flex:1;min-width:96px;margin:0;accent-color:var(--dsw-alias-brand-primary,#4d6bfe);cursor:pointer}
.dswf-tip-ctl-value{min-width:40px;text-align:right;font-variant-numeric:tabular-nums}
.dswf-tip-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:1px}
.dswf-tip-note{opacity:.65}
.dswf-tip-reset{border:0;background:none;padding:0;font:inherit;font-size:12px;color:inherit;opacity:.72;cursor:pointer;text-decoration:underline}
.dswf-tip-reset:hover{opacity:1}
.dswf-chip:focus-visible,.dswf-debug-select:focus-visible,.dswf-btn:focus-visible,.dswf-select:focus-visible,.dswf-link:focus-visible,.dswf-switch input:focus-visible+.dswf-switch-track{outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)) 40%,transparent)}

.dswf-page{display:flex;flex-direction:column;gap:28px;padding:8px 0 48px;max-width:800px;width:100%;margin:0 auto;box-sizing:border-box}
.dswf-head{display:flex;flex-direction:column;gap:4px;margin:0 0 -4px;padding:0}
.dswf-title{margin:0;font-size:18px;font-weight:500;line-height:28px;color:var(--dsw-alias-label-primary)}
.dswf-intro{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dswf-card{display:flex;flex-direction:column;gap:12px;min-width:0;padding:20px;border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2))}
.dswf-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:20px;font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dswf-now-main{display:flex;align-items:center;gap:12px}
.dswf-now-icon{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;flex:none;color:var(--dsw-alias-label-primary)}
.dswf-now-temp{font-size:32px;font-weight:500;line-height:1.1;letter-spacing:-.01em;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.dswf-now-side{margin-left:auto;display:flex;flex-direction:column;align-items:flex-end;gap:4px}
.dswf-now-label{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dswf-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dswf-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-state-success-primary,#2f9e63)}
.dswf-dot.is-stale{background:var(--dsw-alias-state-warn-primary,#c98a00)}
.dswf-dot.is-busy{background:var(--dsw-alias-state-business-primary,#4f7cff)}
.dswf-place{margin:0;font-size:14px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dswf-metrics{margin:0;font-size:12px;line-height:1.6;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dswf-now-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dswf-sep{height:1px;background:var(--dsw-alias-separator-primary,var(--dsw-alias-border-l2))}
.dswf-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dswf-field{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.dswf-row-end{justify-content:space-between}
.dswf-field{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dswf-select{height:32px;padding:0 10px;border-radius:var(--dsw-radius-sm,8px);border:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dswf-btn{height:32px;padding:0 12px;border-radius:var(--dsw-radius-sm,8px);border:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.dswf-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}
.dswf-btn:disabled{opacity:.45;cursor:default}
.dswf-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-on-color,#fff)}
.dswf-btn-primary:hover{background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}
.dswf-btn-primary:disabled{opacity:.6}
.dswf-btn.is-active{border-color:var(--dsw-alias-border-selected,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}
.dswf-link{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;cursor:pointer;padding:0}
.dswf-link:hover{color:var(--dsw-alias-label-primary)}
.dswf-hint{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.dswf-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dswf-picker-wrap{display:flex;flex-direction:column;gap:12px}
.dswf-picker{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dswf-picker .dswf-select{flex:1;min-width:120px}
.dswf-error{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary,#d3453f)}
.dswf-slider{display:flex;align-items:center;gap:12px}
.dswf-slider input{flex:1;margin:0;accent-color:var(--dsw-alias-brand-primary)}
.dswf-slider-value{min-width:44px;text-align:right;font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dswf-switch{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none}
.dswf-switch input{position:absolute;opacity:0;width:0;height:0}
.dswf-switch-track{position:relative;width:36px;height:20px;border-radius:999px;background:var(--dsw-alias-fill-l2,rgba(127,127,127,.3));transition:background .15s ease;flex:none}
.dswf-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);transition:transform .15s ease;box-shadow:0 1px 2px rgba(0,0,0,.2)}
.dswf-switch input:checked+.dswf-switch-track{background:var(--dsw-alias-brand-primary)}
.dswf-switch input:checked+.dswf-switch-track .dswf-switch-thumb{transform:translateX(16px)}
.dswf-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
.dswf-subhead{margin:0;font-size:12px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.dswf-channels{display:flex;flex-wrap:wrap;gap:8px 16px}
.dswf-channel{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-primary);cursor:pointer;user-select:none}
.dswf-channel input{margin:0;accent-color:var(--dsw-alias-brand-primary);flex:none}
.dswf-channel.is-disabled{opacity:.45;cursor:not-allowed}
`;

    // -----------------------------------------------------------------------
    // 图标
    // -----------------------------------------------------------------------

    const ICONS = {
      sun: [
        h("circle", { key: "c", cx: 12, cy: 12, r: 4 }),
        h("path", { key: "p", d: "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" })
      ],
      night: [
        h("path", { key: "p", d: "M20 14.5A8 8 0 1 1 9.5 4a7 7 0 1 0 10.5 10.5Z" })
      ],
      cloud: [
        h("path", { key: "p", d: "M7 18h10a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 9.5 3.5 3.5 0 0 0 7 18Z" })
      ],
      fog: [
        h("path", { key: "p", d: "M5 9h14M4 13h16M6 17h12" })
      ],
      drizzle: [
        h("path", { key: "p", d: "M7 15h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 7.2 3 3 0 0 0 7 15Z" }),
        h("path", { key: "p2", d: "M9 19v.1M12 20v.1M15 19v.1" })
      ],
      rain: [
        h("path", { key: "p", d: "M7 15h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 7.2 3 3 0 0 0 7 15Z" }),
        h("path", { key: "p2", d: "M9 18l-1 2.5M12.5 18l-1 2.5M16 18l-1 2.5" })
      ],
      shower: [
        h("path", { key: "p", d: "M7 15h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 7.2 3 3 0 0 0 7 15Z" }),
        h("path", { key: "p2", d: "M9 18l-2 3M13 18l-2 3M17 18l-2 3" })
      ],
      thunder: [
        h("path", { key: "p", d: "M7 15h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 7.2 3 3 0 0 0 7 15Z" }),
        h("path", { key: "p2", d: "M13 15l-2.5 4H13l-2 3.5" })
      ],
      sleet: [
        h("path", { key: "p", d: "M7 15h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 7.2 3 3 0 0 0 7 15Z" }),
        h("path", { key: "p2", d: "M9 19v.1M15 19v.1M12 18l-1 3" })
      ],
      snow: [
        h("path", { key: "p", d: "M7 15h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 7.2 3 3 0 0 0 7 15Z" }),
        h("path", { key: "p2", d: "M12 18v3M10.4 18.8l3.2 2.4M13.6 18.8l-3.2 2.4" })
      ],
      blizzard: [
        h("path", { key: "p", d: "M12 17v4M9.5 18.2l5 3.6M14.5 18.2l-5 3.6" }),
        h("path", { key: "p2", d: "M3 7h8a2 2 0 1 0-2-2M3 11h6" })
      ],
      hail: [
        h("path", { key: "p", d: "M7 14h10a3.5 3.5 0 0 0 .6-7A5 5 0 0 0 8 6.2 3 3 0 0 0 7 14Z" }),
        h("circle", { key: "c1", cx: 9, cy: 18, r: 0.9, fill: "currentColor", stroke: "none" }),
        h("circle", { key: "c2", cx: 13, cy: 20, r: 0.9, fill: "currentColor", stroke: "none" }),
        h("circle", { key: "c3", cx: 16, cy: 18.5, r: 0.9, fill: "currentColor", stroke: "none" })
      ]
    };

    function WeatherIcon({ state, size, off }) {
      const base = ICONS[state] || ICONS.cloud;
      const children = off
        ? base.concat([h("line", { key: "off", x1: 4.5, y1: 4.5, x2: 19.5, y2: 19.5 })])
        : base;
      return h("svg", {
        width: size || 16,
        height: size || 16,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true"
      }, children);
    }

    // -----------------------------------------------------------------------
    // 顶栏天气入口
    // -----------------------------------------------------------------------

    let locationTip = null;
    let tipHideTimer = null;
    let tipAdjust = null;

    function clearTipTimer() {
      if (tipHideTimer) {
        window.clearTimeout(tipHideTimer);
        tipHideTimer = null;
      }
    }

    function hideLocationTip() {
      clearTipTimer();
      if (locationTip && locationTip.parentNode) locationTip.parentNode.removeChild(locationTip);
      locationTip = null;
      const dispose = tipAdjust && tipAdjust.onClose;
      tipAdjust = null;
      if (typeof dispose === "function") dispose();
      document.removeEventListener("keydown", onTipKeydown);
      document.removeEventListener("pointerdown", onTipPointerDown);
    }

    function onTipKeydown(event) {
      if (event && event.key === "Escape") hideLocationTip();
    }

    function onTipPointerDown(event) {
      if (!locationTip) return;
      const target = event && event.target;
      if (locationTip.contains(target)) return;
      if (tipAdjust && tipAdjust.anchor && tipAdjust.anchor.contains(target)) return;
      hideLocationTip();
    }

    /** 离开 chip 后延迟关闭，留出鼠标移进浮层的时间。 */
    function scheduleHideTip() {
      clearTipTimer();
      tipHideTimer = window.setTimeout(() => {
        const active = document.activeElement;
        if (locationTip && active && typeof locationTip.contains === "function" && locationTip.contains(active)) {
          return;
        }
        hideLocationTip();
      }, 180);
    }

    function formatPercent(value) {
      return `${Math.round(Number(value) * 100)}%`;
    }

    /** 浮层里的两个滑条：拖动即时预览，松手落盘；恢复默认 = 删除该预设的覆盖。 */
    function appendAdjustRows(node, adjust) {
      const sep = document.createElement("div");
      sep.className = "dswf-tip-sep";
      node.appendChild(sep);

      const inputs = {};
      const valueEls = {};
      const fields = [
        { key: "intensity", label: "强度", min: 0.5, max: 2, step: 0.1 },
        { key: "opacity", label: "不透明度", min: 0.2, max: 1, step: 0.05 }
      ];
      let lastIntensityAt = 0;

      fields.forEach((field) => {
        const row = document.createElement("div");
        row.className = "dswf-tip-ctl";
        const name = document.createElement("span");
        name.className = "dswf-tip-ctl-label";
        name.textContent = field.label;
        const input = document.createElement("input");
        input.type = "range";
        input.min = String(field.min);
        input.max = String(field.max);
        input.step = String(field.step);
        input.value = String(adjust.values[field.key]);
        input.setAttribute("aria-label", `${adjust.label} ${field.label}`);
        const value = document.createElement("span");
        value.className = "dswf-tip-ctl-value";
        value.textContent = formatPercent(adjust.values[field.key]);
        input.oninput = () => {
          const num = Number(input.value);
          value.textContent = formatPercent(num);
          // 强度会触发粒子重建，拖动时限流；不透明度直接跟手
          if (field.key === "intensity") {
            const now = Date.now();
            if (now - lastIntensityAt < 120) return;
            lastIntensityAt = now;
          }
          adjust.onInput({ [field.key]: num });
        };
        input.onchange = () => {
          adjust.onCommit({ [field.key]: Number(input.value) });
        };
        row.appendChild(name);
        row.appendChild(input);
        row.appendChild(value);
        node.appendChild(row);
        inputs[field.key] = input;
        valueEls[field.key] = value;
      });

      const foot = document.createElement("div");
      foot.className = "dswf-tip-head";
      const note = document.createElement("span");
      note.className = "dswf-tip-note";
      note.textContent = `仅影响${adjust.label}`;
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "dswf-tip-reset";
      reset.textContent = "恢复默认";
      reset.style.display = adjust.overridden ? "" : "none";
      reset.onclick = (event) => {
        if (event && event.preventDefault) event.preventDefault();
        adjust.onReset();
        const values = adjust.resolve();
        inputs.intensity.value = String(values.intensity);
        inputs.opacity.value = String(values.opacity);
        valueEls.intensity.textContent = formatPercent(values.intensity);
        valueEls.opacity.textContent = formatPercent(values.opacity);
        reset.style.display = "none";
      };
      foot.appendChild(note);
      foot.appendChild(reset);
      node.appendChild(foot);
    }

    function showLocationTip(anchor, lines, options) {
      if (!anchor || !document.body) return;
      hideLocationTip();
      const adjust = options && options.adjust ? options.adjust : null;
      const node = document.createElement("div");
      node.className = "dswf-tip" + (adjust ? " is-interactive" : "");
      node.setAttribute("role", "tooltip");
      node.__preset = adjust ? adjust.preset : null;
      const rows = (Array.isArray(lines) ? lines : [lines]).filter((line) => typeof line === "string" && line !== "");
      rows.forEach((line, index) => {
        const row = document.createElement("div");
        if (index > 0) row.className = "dswf-tip-detail";
        row.textContent = line;
        node.appendChild(row);
      });
      if (adjust) appendAdjustRows(node, adjust);
      node.onmouseenter = clearTipTimer;
      node.onmouseleave = scheduleHideTip;
      document.body.appendChild(node);

      const rect = anchor.getBoundingClientRect();
      const viewportW = window.innerWidth || 1440;
      const viewportH = window.innerHeight || 900;
      const tipWidth = node.offsetWidth || 260;
      const tipHeight = node.offsetHeight || 200;
      let top = Math.round(rect.bottom + 8);
      if (top + tipHeight > viewportH - 8) top = Math.max(8, Math.round(rect.top - tipHeight - 8));
      node.style.top = `${top}px`;
      node.style.right = `${Math.max(8, Math.round(viewportW - rect.right))}px`;
      node.style.maxWidth = `${Math.max(200, viewportW - 16)}px`;

      locationTip = node;
      tipAdjust = adjust;
      if (adjust) {
        tipAdjust.anchor = anchor;
        document.addEventListener("keydown", onTipKeydown);
        document.addEventListener("pointerdown", onTipPointerDown);
      }
    }

    function WeatherChip({ toggle, onDebugChange, onDebugExtraChange, previewPreset, commitPreset, onTipClose }) {
      const snap = useStore();
      const config = snap.config;
      const weather = snap.weather;
      if (!config || !weather) return null;

      const debugEffect = config.debug === true ? snap.debugEffect : null;
      const enabled = config.enabled !== false;
      const label = PRESET_LABELS[weatherState(weather)] || "天气";
      const preset = weatherState(weather) || "cloud";
      const temp = typeof weather.temperature === "number" ? `${Math.round(weather.temperature)}°` : "";
      const place = weather.place || "当前位置";
      const stale = snap.stale ? "（缓存）" : "";
      const action = enabled ? "点击关闭特效" : "点击开启特效";

      // 悬浮显示：位置 + 体感 / 湿度 / 风速（渠道没给就省略）
      const detail = [];
      if (typeof weather.apparent === "number") detail.push(`体感 ${Math.round(weather.apparent)}°`);
      if (typeof weather.humidity === "number") detail.push(`湿度 ${Math.round(weather.humidity)}%`);
      if (typeof weather.windSpeed === "number") detail.push(`风速 ${Math.round(weather.windSpeed)} km/h`);
      const tipLines = [`当前位置：${place}`];
      if (detail.length > 0) tipLines.push(detail.join(" · "));
      // 悬浮多看一行：今天下班时刻的天气（已过该时刻就不显示）
      const offWork = offWorkHour(weather, config.offWorkTime);
      if (offWork) {
        const text = offWorkText(offWork, config.offWorkTime);
        const pop = typeof offWork.pop === "number" && offWork.pop > 0 ? ` · 降水 ${offWork.pop}%` : "";
        tipLines.push(`下班 ${config.offWorkTime} · ${text}${pop}`);
      }
      const ariaTip = `${tipLines.join("，")}，${action}`;

      // 当前生效预设（手动锁定优先，否则跟随天气），悬浮滑条改的就是它
      const effectivePreset = resolvePreset(config, weather, debugEffect);
      const presetValues = effectivePreset ? resolvePresetOptions(config, effectivePreset) : null;
      const adjust = effectivePreset && config.enabled !== false ? {
        preset: effectivePreset,
        label: PRESET_LABELS[effectivePreset] || effectivePreset,
        values: presetValues,
        overridden: presetValues.overridden,
        resolve: () => resolvePresetOptions(store.get().config, effectivePreset),
        onInput: (patch) => previewPreset(effectivePreset, patch),
        onCommit: (patch) => commitPreset(effectivePreset, patch),
        onReset: () => commitPreset(effectivePreset, { intensity: null, opacity: null }),
        onClose: () => onTipClose()
      } : null;

      const chip = h("button", {
        type: "button",
        className: "dswf-chip" + (snap.loading ? " is-busy" : "") + (enabled ? "" : " is-off"),
        "data-loc": `当前位置：${place}`,
        "aria-label": `天气：${label} ${temp}，${ariaTip}`,
        "aria-pressed": enabled,
        onClick: toggle,
        onMouseEnter: (event) => showLocationTip(event.currentTarget, tipLines, adjust ? { adjust } : undefined),
        onMouseLeave: scheduleHideTip,
        onFocus: (event) => showLocationTip(event.currentTarget, tipLines, adjust ? { adjust } : undefined),
        onBlur: scheduleHideTip
      },
      h(WeatherIcon, { state: preset, size: 16, off: !enabled }),
      h("span", null, label),
      temp ? h("span", { className: "dswf-chip-temp" }, temp) : null);

      if (config.debug !== true) return chip;
      return h("span", { className: "dswf-chip-wrap" },
        chip,
        h("select", {
          className: "dswf-debug-select",
          value: snap.debugEffect || "auto",
          title: "调试：切换预设实时预览（不保存）",
          "aria-label": "调试预设",
          onChange: (event) => onDebugChange(event.target.value)
        },
        MANUAL_EFFECTS.map(([value, text]) => h("option", { key: value, value }, value === "auto" ? "自动" : text))),
        h("select", {
          className: "dswf-debug-select",
          value: snap.debugExtra || "auto",
          title: "调试：预览本次新增特效（不保存）",
          "aria-label": "调试特效",
          onChange: (event) => onDebugExtraChange(event.target.value)
        },
        h("option", { value: "auto" }, "特效：无"),
        DEBUG_EXTRAS.filter(([value]) => value !== "auto").map(([value, text]) => h("option", { key: value, value }, text)))
      );
    }

    // -----------------------------------------------------------------------
    // 设置页
    // -----------------------------------------------------------------------

    function Toggle({ checked, onChange, label }) {
      return h("label", { className: "dswf-switch" },
        h("input", {
          type: "checkbox",
          checked: Boolean(checked),
          onChange: (event) => onChange(event.target.checked)
        }),
        h("span", { className: "dswf-switch-track" }, h("span", { className: "dswf-switch-thumb" })),
        label ? h("span", null, label) : null
      );
    }

    function Slider({ label, value, min, max, step, format, onChange }) {
      return h("div", { className: "dswf-field" },
        h("span", { style: { minWidth: 72 } }, label),
        h("div", { className: "dswf-slider", style: { flex: 1 } },
          h("input", {
            type: "range",
            min,
            max,
            step,
            value,
            onChange: (event) => onChange(Number(event.target.value))
          }),
          h("span", { className: "dswf-slider-value" }, format(value))
        )
      );
    }

    function ChannelRow({ checked, title, disabled, onToggle }) {
      return h("label", { className: "dswf-channel" + (disabled ? " is-disabled" : "") },
        h("input", {
          type: "checkbox",
          checked: Boolean(checked),
          disabled: Boolean(disabled),
          onChange: () => onToggle()
        }),
        h("span", null, title)
      );
    }

    /** 省市区三级联动，数据来自宿主内置的行政区划表。 */
    function RegionPicker({ onPick, onCancel }) {
      const [regions, setRegions] = React.useState(null);
      const [provinceCode, setProvinceCode] = React.useState("");
      const [cityCode, setCityCode] = React.useState("");
      const [areaCode, setAreaCode] = React.useState("");
      const [error, setError] = React.useState("");
      const [busy, setBusy] = React.useState(false);

      React.useEffect(() => {
        let alive = true;
        fetch(`${API}/regions`)
          .then((response) => response.json())
          .then((data) => {
            if (!alive) return;
            if (!data.ok || !Array.isArray(data.regions)) throw new Error("行政区划数据读取失败");
            setRegions(data.regions);
          })
          .catch((err) => { if (alive) setError(String((err && err.message) || err)); });
        return () => { alive = false; };
      }, []);

      const province = regions ? regions.find((item) => item.code === provinceCode) : null;
      const city = province && province.children ? province.children.find((item) => item.code === cityCode) : null;
      const area = city && city.children ? city.children.find((item) => item.code === areaCode) : null;
      const cityName = city && city.name !== "市辖区" ? city.name : "";
      const label = [province ? province.name : "", cityName, area ? area.name : ""].filter(Boolean).join(" · ");

      async function submit() {
        if (!area) return;
        setBusy(true);
        setError("");
        try {
          await onPick(area.code, label);
        } catch (err) {
          setError(String((err && err.message) || err));
        } finally {
          setBusy(false);
        }
      }

      return h("div", { className: "dswf-picker-wrap" },
        h("div", { className: "dswf-picker" },
          h("select", {
            className: "dswf-select",
            value: provinceCode,
            onChange: (event) => { setProvinceCode(event.target.value); setCityCode(""); setAreaCode(""); }
          },
          h("option", { value: "" }, "选择省份"),
          (regions || []).map((item) => h("option", { key: item.code, value: item.code }, item.name))),
          h("select", {
            className: "dswf-select",
            value: cityCode,
            disabled: !province,
            onChange: (event) => { setCityCode(event.target.value); setAreaCode(""); }
          },
          h("option", { value: "" }, "选择城市"),
          (province && province.children ? province.children : []).map((item) => h("option", { key: item.code, value: item.code }, item.name))),
          h("select", {
            className: "dswf-select",
            value: areaCode,
            disabled: !city,
            onChange: (event) => setAreaCode(event.target.value)
          },
          h("option", { value: "" }, "选择区县"),
          (city && city.children ? city.children : []).map((item) => h("option", { key: item.code, value: item.code }, item.name)))
        ),
        h("div", { className: "dswf-actions" },
          h("button", { className: "dswf-btn dswf-btn-primary", disabled: !area || busy, onClick: submit }, busy ? "定位中…" : "确定"),
          h("button", { className: "dswf-btn", onClick: onCancel }, "取消"),
          label ? h("span", { className: "dswf-hint" }, label) : null
        ),
        error ? h("p", { className: "dswf-error" }, error) : null
      );
    }

    function SettingsPage({ commit, refresh, locate, locateIp, locateRegion }) {
      const snap = useStore();
      const config = snap.config;
      const [locating, setLocating] = React.useState(false);
      const [pickerOpen, setPickerOpen] = React.useState(false);
      const [notice, setNotice] = React.useState("");
      const [tunedPreset, setTunedPreset] = React.useState(null);

      if (!config) {
        return h("div", { className: "dswf-page" }, h("p", { className: "dswf-hint" }, "正在读取天气配置…"));
      }

      const preset = resolvePreset(config, snap.weather);
      const tunedKey = tunedPreset || preset || "cloud";
      const tunedValues = resolvePresetOptions(config, tunedKey);
      const weather = snap.weather;
      const weatherLabel = weather ? PRESET_LABELS[preset] || "天气" : "尚未获取天气";
      const tempText = weather && typeof weather.temperature === "number" ? `${Math.round(weather.temperature)}°` : "";
      const metrics = [];
      if (weather) {
        if (typeof weather.apparent === "number") metrics.push(`体感 ${Math.round(weather.apparent)}°`);
        if (typeof weather.humidity === "number") metrics.push(`湿度 ${weather.humidity}%`);
        if (typeof weather.windSpeed === "number") metrics.push(`风速 ${Math.round(weather.windSpeed)} km/h`);
      }
      const coordsLabel = config.coords && config.coords.label ? config.coords.label : "";
      const browserLocated = Boolean(config.coords && config.coords.source === "browser");
      const placeText = browserLocated
        ? coordsLabel
        : (weather && weather.place) || coordsLabel || "未选择位置，按 IP 自动定位";
      const weatherChannels = Array.isArray(config.weatherChannels)
        ? config.weatherChannels
        : WEATHER_CHANNEL_OPTIONS.map(([id]) => id);
      const locateChannels = Array.isArray(config.locateChannels)
        ? config.locateChannels
        : LOCATE_CHANNEL_OPTIONS.map(([id]) => id);
      const sourceLabel = snap.weather && snap.weather.source ? CHANNEL_LABELS[snap.weather.source] || "" : "";

      /** 渠道开关：至少保留一个，勾选顺序不影响尝试顺序。 */
      function toggleChannel(kind, value) {
        const field = kind === "weather" ? "weatherChannels" : "locateChannels";
        const allowed = (kind === "weather" ? WEATHER_CHANNEL_OPTIONS : LOCATE_CHANNEL_OPTIONS).map(([id]) => id);
        const current = Array.isArray(config[field]) ? config[field] : allowed;
        const next = current.includes(value)
          ? current.filter((item) => item !== value)
          : current.concat(value);
        if (next.length === 0) return;
        commit({ [field]: allowed.filter((item) => next.includes(item)) });
      }

      /** 只剩一个渠道时置灰，禁止取消勾选。 */
      function isLastChannel(list, value) {
        return list.length === 1 && list[0] === value;
      }

      /** 按 IP 自动定位，不需要浏览器授权。 */
      async function autoLocate() {
        setLocating(true);
        setNotice("");
        try {
          await locateIp();
        } catch (error) {
          setNotice(String((error && error.message) || error));
        } finally {
          setLocating(false);
        }
      }

      async function pickRegion(adcode, label) {
        await locateRegion(adcode, label);
        setPickerOpen(false);
        setNotice("");
      }

      function useMyLocation() {
        if (!navigator.geolocation) {
          setNotice("当前环境不支持浏览器定位");
          return;
        }
        setLocating(true);
        setNotice("");
        navigator.geolocation.getCurrentPosition(async (position) => {
          try {
            await locate(position.coords.latitude, position.coords.longitude);
          } catch (error) {
            setNotice(String((error && error.message) || error));
          } finally {
            setLocating(false);
          }
        }, (error) => {
          setLocating(false);
          setNotice("定位失败：" + (error.message || "未授权"));
        }, { timeout: 10000, maximumAge: 60000, enableHighAccuracy: false });
      }

      const intervals = Array.from(new Set([...INTERVAL_OPTIONS, config.refreshMinutes])).sort((a, b) => a - b);

      return h("div", { className: "dswf-page" },
        h("header", { className: "dswf-head" },
          h("h2", { className: "dswf-title" }, "天气特效"),
          h("p", { className: "dswf-intro" }, "按当前位置的天气，在壁纸上叠加雨雪雷电")
        ),

        h("section", { className: "dswf-card" },
          h("div", { className: "dswf-now-main" },
            h("span", { className: "dswf-now-icon" }, h(WeatherIcon, { state: preset, size: 28 })),
            h("span", { className: "dswf-now-temp" }, tempText || "—"),
            h("div", { className: "dswf-now-side" },
              h("span", { className: "dswf-now-label" }, weatherLabel),
              h("span", { className: "dswf-status" },
                h("i", { className: "dswf-dot" + (snap.loading ? " is-busy" : snap.stale ? " is-stale" : "") }),
                snap.loading ? "刷新中" : snap.stale ? "缓存" : "已连接"
              )
            )
          ),
          h("p", { className: "dswf-place" }, placeText),
          metrics.length > 0 ? h("p", { className: "dswf-metrics" }, metrics.join(" · ")) : null,
          h("div", { className: "dswf-now-foot" },
            h("p", { className: "dswf-hint" }, `更新于 ${fmtClock(snap.fetchedAt)}${sourceLabel ? " · 来源 " + sourceLabel : ""} · 约 ${fmtRemain(snap.nextAt)}后刷新`),
            h("div", { className: "dswf-row" },
              h("select", {
                className: "dswf-select",
                value: config.refreshMinutes,
                "aria-label": "刷新间隔",
                onChange: (event) => commit({ refreshMinutes: Number(event.target.value) })
              }, intervals.map((minutes) => h("option", { key: minutes, value: minutes }, `${minutes} 分钟`))),
              h("button", { className: "dswf-btn", disabled: snap.loading, onClick: () => refresh(true) }, snap.loading ? "刷新中…" : "立即刷新")
            )
          ),
          h("div", { className: "dswf-sep" }),
          h("div", { className: "dswf-actions" },
            h("button", { className: "dswf-btn", disabled: locating, onClick: useMyLocation }, locating ? "定位中…" : "使用我的位置"),
            h("button", { className: "dswf-btn", disabled: locating, onClick: autoLocate }, "自动获取位置"),
            h("button", {
              className: "dswf-btn" + (pickerOpen ? " is-active" : ""),
              onClick: () => { setPickerOpen(!pickerOpen); setNotice(""); }
            }, "手动输入位置")
          ),
          pickerOpen
            ? h(RegionPicker, { onPick: pickRegion, onCancel: () => setPickerOpen(false) })
            : null,
          notice ? h("p", { className: "dswf-error" }, notice) : null,
          snap.error ? h("p", { className: "dswf-error" }, snap.error) : null
        ),

        h("section", { className: "dswf-card" },
          h("div", { className: "dswf-card-head" },
            h("span", null, "特效"),
            h(Toggle, { checked: config.enabled, onChange: (value) => commit({ enabled: value }) })
          ),
          h("div", { className: "dswf-row dswf-row-end" },
            h("label", { className: "dswf-field" },
              h("span", { style: { minWidth: 40 } }, "预设"),
              h("select", {
                className: "dswf-select",
                value: config.manualEffect,
                onChange: (event) => commit({ manualEffect: event.target.value })
              }, MANUAL_EFFECTS.map(([value, label]) => h("option", { key: value, value }, label)))
            ),
            config.manualEffect === "auto" && weather
              ? h("span", { className: "dswf-hint" }, `当前 ${PRESET_LABELS[preset] || "无"}`)
              : null
          ),
          h(Slider, {
            label: "默认强度",
            value: config.intensity,
            min: 0.5,
            max: 2,
            step: 0.1,
            format: (value) => `${Math.round(value * 100)}%`,
            onChange: (value) => commit({ intensity: value })
          }),
          h(Slider, {
            label: "默认不透明度",
            value: config.opacity,
            min: 0.2,
            max: 1,
            step: 0.05,
            format: (value) => `${Math.round(value * 100)}%`,
            onChange: (value) => commit({ opacity: value })
          }),
          h("p", { className: "dswf-hint" }, "未单独调整的天气使用这组默认值。"),
          h("div", { className: "dswf-sep" }),
          h("p", { className: "dswf-subhead" }, "按天气调整"),
          h("div", { className: "dswf-row dswf-row-end" },
            h("label", { className: "dswf-field" },
              h("span", { style: { minWidth: 40 } }, "天气"),
              h("select", {
                className: "dswf-select",
                value: tunedKey,
                onChange: (event) => setTunedPreset(event.target.value)
              }, PRESET_ORDER.map((key) => h("option", { key, value: key }, PRESET_LABELS[key])))
            ),
            h("span", { className: "dswf-hint" }, tunedValues.overridden ? "已单独调整" : "使用默认值")
          ),
          h(Slider, {
            label: "强度",
            value: tunedValues.intensity,
            min: 0.5,
            max: 2,
            step: 0.1,
            format: (value) => `${Math.round(value * 100)}%`,
            onChange: (value) => commit({ presetOptions: withPresetOverride(config, tunedKey, { intensity: value }) })
          }),
          h(Slider, {
            label: "不透明度",
            value: tunedValues.opacity,
            min: 0.2,
            max: 1,
            step: 0.05,
            format: (value) => `${Math.round(value * 100)}%`,
            onChange: (value) => commit({ presetOptions: withPresetOverride(config, tunedKey, { opacity: value }) })
          }),
          h("div", { className: "dswf-row dswf-row-end" },
            h("button", {
              className: "dswf-link",
              onClick: () => commit({ presetOptions: withPresetOverride(config, tunedKey, { intensity: null, opacity: null }) })
            }, "恢复默认")
          ),
          h("div", { className: "dswf-row dswf-row-end" },
            h("label", { className: "dswf-field" },
              h("span", { style: { minWidth: 40 } }, "图层"),
              h("select", {
                className: "dswf-select",
                value: config.layer,
                onChange: (event) => commit({ layer: event.target.value })
              },
              h("option", { value: "wallpaper" }, "壁纸层"),
              h("option", { value: "front" }, "前景层"))
            ),
            h("span", { className: "dswf-hint" }, config.layer === "front" ? "覆盖在界面之上" : "贴在壁纸之下")
          )
        ),

        h("section", { className: "dswf-card" },
          h("div", { className: "dswf-card-head" }, h("span", null, "数据渠道")),
          h("p", { className: "dswf-subhead" }, "天气数据"),
          h("div", { className: "dswf-channels" },
            WEATHER_CHANNEL_OPTIONS.map(([value, title]) => h(ChannelRow, {
              key: value,
              checked: weatherChannels.includes(value),
              title,
              disabled: isLastChannel(weatherChannels, value),
              onToggle: () => toggleChannel("weather", value)
            }))
          ),
          h("p", { className: "dswf-subhead" }, "IP 定位"),
          h("div", { className: "dswf-channels" },
            LOCATE_CHANNEL_OPTIONS.map(([value, title]) => h(ChannelRow, {
              key: value,
              checked: locateChannels.includes(value),
              title,
              disabled: isLastChannel(locateChannels, value),
              onToggle: () => toggleChannel("locate", value)
            }))
          )
        ),

        h("section", { className: "dswf-card" },
          h("div", { className: "dswf-card-head" }, h("span", null, "附加")),
          h("div", { className: "dswf-grid" },
            h(Toggle, { checked: config.extraWind, onChange: (value) => commit({ extraWind: value }), label: "大风飘动" }),
            h(Toggle, { checked: config.lightning, onChange: (value) => commit({ lightning: value }), label: "雷暴闪电" }),
            h(Toggle, { checked: config.nightDim, onChange: (value) => commit({ nightDim: value }), label: "夜间压暗壁纸" }),
            h(Toggle, { checked: config.rainClouds === true, onChange: (value) => commit({ rainClouds: value }), label: "雨雪天气显示云" }),
            h(Toggle, { checked: config.seasonal !== false, onChange: (value) => commit({ seasonal: value }), label: "季节彩蛋与彩虹" }),
            h(Toggle, {
              checked: config.debug,
              onChange: (value) => {
                if (!value) store.set({ debugEffect: null, debugExtra: null });
                commit({ debug: value });
              },
              label: "调试模式"
            }),
            h("label", { className: "dswf-field" },
              h("span", null, "下班时间"),
              h("select", {
                className: "dswf-select",
                value: config.offWorkTime || "18:00",
                onChange: (event) => commit({ offWorkTime: event.target.value })
              },
              OFF_WORK_OPTIONS.map((value) => h("option", { key: value, value }, value)))
            )
          ),
          config.debug
            ? h("p", { className: "dswf-hint" }, "顶栏天气后会出现预设与特效下拉，切换后立即预览，不保存。")
            : null
        ),

        h("div", { className: "dswf-row", style: { justifyContent: "flex-end" } },
          h("button", {
            className: "dswf-link",
            onClick: () => commit({ manualEffect: "auto", intensity: 1, opacity: 0.9, layer: "wallpaper", extraWind: true, lightning: true, nightDim: true, rainClouds: false, seasonal: true, presetOptions: {} })
          }, "恢复默认")
        )
      );
    }

    // -----------------------------------------------------------------------
    // apply
    // -----------------------------------------------------------------------

    function apply(ctx) {
      let scheme = readScheme(ctx);
      const engine = createEngine();
      engine.setOptions({ scheme });

      let configReady = false;
      let refreshBusy = false;
      let pendingRefresh = false;
      let saveTimer = 0;

      function api(path, init) {
        return fetch(API + path, init).then(async (response) => {
          const data = await response.json().catch(() => null);
          if (!response.ok) {
            throw new Error((data && data.error && data.error.message) || `请求失败（${response.status}）`);
          }
          return data;
        });
      }

      function windStrength(weather) {
        if (!weather) return 0.2;
        const gust = Number(weather.windGust) || 0;
        const speed = Number(weather.windSpeed) || 0;
        return Math.min(1, Math.max(0, Math.max(gust / 90, speed / 60)));
      }

      function applyEffect() {
        const config = store.get().config;
        const weather = store.get().weather;
        if (!config) return;
        if (config.debug !== true && store.get().debugExtra) {
          store.set({ debugExtra: null });
          engine.showSeasonal(null);
          engine.hideRainbow();
        }
        const debugEffect = config.debug === true ? store.get().debugEffect : null;
        const preset = resolvePreset(config, weather, debugEffect);
        const dbg = debugEffect ? DEBUG_PRESET_METRICS[debugEffect] || null : null;
        const enabled = Boolean(config.enabled && preset);
        const values = resolvePresetOptions(config, preset);
        const metric = (key) => {
          if (dbg && Number.isFinite(Number(dbg[key]))) return Number(dbg[key]);
          return weather && Number.isFinite(Number(weather[key])) ? Number(weather[key]) : null;
        };
        const wind = dbg && Number.isFinite(Number(dbg.windSpeed))
          ? Math.min(1, Math.max(0, Math.max((Number(dbg.windGust) || 0) / 90, Number(dbg.windSpeed) / 60)))
          : windStrength(weather);
        if (locationTip && locationTip.__preset !== preset) hideLocationTip();
        engine.setPreset(preset || "none");
        engine.setOptions({
          enabled,
          opacity: values.opacity,
          intensity: values.intensity,
          layer: config.layer === "front" ? "front" : "wallpaper",
          scheme,
          lightning: config.lightning !== false,
          nightDim: config.nightDim !== false,
          extraWind: config.extraWind === true,
          rainClouds: config.rainClouds === true,
          seasonal: config.seasonal !== false,
          windDirection: metric("windDirection"),
          month: new Date().getMonth(),
          lat: metric("lat") || 30,
          wind,
          isDay: dbg ? Boolean(dbg.isDay) : (weather ? Boolean(weather.isDay) : true)
        });
      }

      function applyLocalConfig(config) {
        store.set({ config });
        applyEffect();
      }

      function scheduleSave(config) {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(async () => {
          try {
            const data = await api("/config", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(config)
            });
            if (data.ok && data.config) {
              applyLocalConfig(data.config);
            }
            if (pendingRefresh) {
              pendingRefresh = false;
              void refresh(true);
            }
          } catch (error) {
            store.set({ error: "配置保存失败：" + String((error && error.message) || error) });
          }
        }, 350);
      }

      const REFRESH_KEYS = ["coords", "city", "refreshMinutes", "weatherChannels", "locateChannels"];

      function commit(patch) {
        const current = store.get().config;
        if (!current) return;
        const next = Object.assign({}, current, patch);
        applyLocalConfig(next);
        if (REFRESH_KEYS.some((key) => Object.prototype.hasOwnProperty.call(patch, key))) {
          pendingRefresh = true;
        }
        scheduleSave(next);
      }

      /** 拖动滑条时直接推给引擎预览，不落盘（不透明度瞬态、强度限流由浮层控制）。 */
      function previewPreset(preset, patch) {
        const config = store.get().config;
        if (!config) return;
        const nextConfig = Object.assign({}, config, { presetOptions: withPresetOverride(config, preset, patch) });
        const values = resolvePresetOptions(nextConfig, preset);
        engine.setTransient(true);
        engine.setOptions({ opacity: values.opacity, intensity: values.intensity });
      }

      /** 松手后落盘并走正常 applyEffect。 */
      function commitPreset(preset, patch) {
        const config = store.get().config;
        if (!config) return;
        engine.setTransient(false);
        commit({ presetOptions: withPresetOverride(config, preset, patch) });
      }

      async function refresh(force) {
        if (refreshBusy) return;
        const config = store.get().config;
        if (!config) return;
        refreshBusy = true;
        store.set({ loading: true });
        try {
          const data = await api("/current" + (force ? "?force=1" : ""));
          if (data.weather) {
            const previousWeather = store.get().weather;
            const fetchedAt = Number(data.weather.fetchedAt) || Date.now();
            store.set({
              weather: data.weather,
              fetchedAt,
              stale: Boolean(data.stale),
              error: data.stale && data.error ? `使用缓存数据：${data.error}` : "",
              loading: false,
              nextAt: data.stale
                ? Date.now() + 5 * 60000
                : fetchedAt + config.refreshMinutes * 60000
            });
            applyEffect();
            if (shouldShowRainbow(previousWeather, data.weather, config)) engine.showRainbow(90000);
          } else {
            throw new Error((data.error && data.error.message) || "暂无天气数据");
          }
        } catch (error) {
          store.set({
            loading: false,
            error: String((error && error.message) || error),
            nextAt: Date.now() + 5 * 60000
          });
        } finally {
          refreshBusy = false;
        }
      }

      /** 定位结果统一落盘并立即刷新天气。 */
      function applyLocated(data) {
        if (data && data.ok && data.config) {
          applyLocalConfig(data.config);
          pendingRefresh = false;
          void refresh(true);
        }
        return data;
      }

      async function locate(lat, lon) {
        return applyLocated(await api("/locate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lat, lon })
        }));
      }

      async function locateIp() {
        return applyLocated(await api("/locate/ip", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}"
        }));
      }

      async function locateRegion(adcode, label) {
        return applyLocated(await api("/locate/region", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ adcode, label })
        }));
      }

      /** 调试「特效」下拉：直接预览彩虹或季节彩蛋。 */
      function onDebugExtraChange(value) {
        const kind = value && value !== "auto" ? value : null;
        store.set({ debugExtra: kind });
        if (kind === "rainbow") {
          engine.showSeasonal(null);
          engine.showRainbow(90000);
        } else {
          engine.hideRainbow();
          engine.showSeasonal(kind);
        }
        applyEffect();
      }

      // 主题跟随
      ctx.effect(() => ctx.on("theme/change", () => {
        scheme = readScheme(ctx);
        engine.setOptions({ scheme });
      }), "weather-effects: theme");

      // 轮询
      ctx.effect(() => ctx.interval(() => {
        const { config, nextAt } = store.get();
        if (!configReady || !config || !config.enabled) return;
        if (document.hidden || refreshBusy) return;
        if (Date.now() >= nextAt) void refresh(false);
      }, 15000), "weather-effects: ticker");

      // 页面回到前台时补一次
      const onVisible = () => {
        const { config, nextAt } = store.get();
        if (!document.hidden && configReady && config && config.enabled && Date.now() >= nextAt) {
          void refresh(false);
        }
      };
      document.addEventListener("visibilitychange", onVisible);

      // 设置页
      ctx.effect(() => ctx.slots.inject("settings.section", () =>
        ctx.slots.register({
          name: "settings.section",
          id: "weather-effects",
          order: 24,
          label: "天气特效"
        }, () => h(SettingsPage, { commit, refresh, locate, locateIp, locateRegion }))
      ), "weather-effects: settings");

      // 设置页图标：太阳
      ctx.effect(() => ctx.slots.inject("settings.section.icon", () =>
        ctx.slots.register({
          name: "settings.section.icon",
          id: "weather-effects"
        }, (owner = {}) => h(WeatherIcon, { state: "sun", size: owner.size || 16 }))
      ), "weather-effects: settings icon");

      // 顶栏入口
      ctx.effect(() => ctx.slots.inject("conversation.session.header.actions", () =>
        ctx.slots.register({
          name: "conversation.session.header.actions",
          id: "weather-effects",
          order: 30,
          label: () => "天气"
        }, () => h(WeatherChip, {
          toggle: () => commit({ enabled: !store.get().config.enabled }),
          onDebugChange: (value) => {
            const effect = value && value !== "auto" ? value : null;
            store.set({ debugEffect: effect });
            applyEffect();
          },
          onDebugExtraChange,
          previewPreset,
          commitPreset,
          onTipClose: () => engine.setTransient(false)
        }))
      ), "weather-effects: header chip");

      // 启动：配置 → 首次天气
      (async () => {
        try {
          const data = await api("/config");
          if (data.ok && data.config) {
            store.set({ config: data.config });
            engine.setOptions({ scheme });
            applyEffect();
          }
        } catch (error) {
          store.set({
            config: DEFAULT_CONFIG,
            error: "配置读取失败，已使用默认设置：" + String((error && error.message) || error)
          });
          applyEffect();
        }
        configReady = true;
        void refresh(!store.get().weather);
      })();

      ctx.effect(() => () => {
        document.removeEventListener("visibilitychange", onVisible);
        window.clearTimeout(saveTimer);
        engine.destroy();
      }, "weather-effects: teardown");

      return { engine };
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  }
});