# dsh-weather-effects 设计报告

> 目标：读取当前位置的实时天气，在你现有的 `dsh-wallpaper-rotator` 壁纸上叠加对应的天气特效（雨、雪、雾、雷暴、云、晴夜星空等），设置页可配置位置与刷新间隔（默认 1 小时），天气变化时自动切换特效。

- 工作目录：`/Users/handy/project/github/dsh/dsh-weather`
- 参考实现：[dsh-glass-weather](https://github.com/w-j-y-wjy/dsh-glass-weather)、[dsh-theme-shelter](https://github.com/ifer47/dsh-theme-shelter)
- 现有环境：`~/.dsh/profiles/web`，组合包含 `dsh-wallpaper-rotator`（`~/.dsh/wallpaper-rotator.json`，壁纸目录 `~/.dsh/skin`，panelAlpha 80 / baseAlpha 55 / blur 10px）

---

## 1. 结论（推荐方案）

做一个**独立插件** `dsh-weather-effects`，不改造 `dsh-wallpaper-rotator`：

| 半区 | 职责 |
|---|---|
| Host 半（`lib/index.js`） | 配置持久化（`$DSH_HOME/weather-effects.json`）、代理 Open-Meteo 请求、位置解析（城市 / 浏览器定位 / IP 兜底）、服务端缓存与失败降级 |
| Client 半（`lib/client.js`） | 全屏特效层（canvas + 少量 DOM 雾/夜/闪层）、天气→特效状态机、设置页（`settings.section`）、刷新定时器、与主题明暗联动 |

三条关键决策：

1. **特效层与壁纸层分离**：壁纸仍由 `dsh-wallpaper-rotator` 的 `html::before/::after`（`z-index:-1`）负责，我们只追加自己的固定层，**不改它的任何 CSS 变量、不接管主题令牌**，两个插件可独立装卸。
2. **把网络与位置放在 Host 半**：浏览器只拿 `/plugins/weather-effects/current`，避免 CORS、第三方定位 API 的前端限流、以及把坐标散落在页面里；缓存和"1 小时刷新"由服务端统一执行。
3. **特效引擎自研、借鉴 theme-shelter 的物理参数**：雨滴终端速度、雪的风场、闪电分叉、雾层漂移的数值直接复用其实现思路，但**不做**它的调色接管、音频、壁纸库、IndexedDB 自定义壁纸——那是主题插件的范围，与"天气特效"叠加会互相打架。

首版特效集合（12 种）：晴日、晴夜、少云、阴云、雾、毛毛雨、雨、阵雨、雷暴、雨夹雪、雪、暴雪；另附「大风」增补层与「冰雹」小球。

---

## 2. 两个参考项目的取舍

### 2.1 dsh-glass-weather（v0.3.0）

值得直接借用的：

- **数据面**：Open-Meteo `current` 字段组合（温度、weather_code、降水、雨/雪分量、风速、阵风、云量、湿度、能见度、气压）+ `is_day`；`WMO_TEXT` 中文文案表；`REQUEST_TIMEOUT_MS = 8000`。
- **定位链**：手动城市 geocode → 上次坐标缓存（30 分钟 TTL）→ 浏览器 `navigator.geolocation`（5s 超时）→ `ipwho.is` / `ipinfo.io` 城市级兜底；反向地理编码用 BigDataCloud（只取地名）。
- **粒子层性能契约**（`src/client/widget/fx.ts` 头注释，成熟且已实战）：
  - 单 `requestAnimationFrame` 循环，按时间戳门控到 **30fps**；
  - `devicePixelRatio` 仅用于后备缓冲，**上限 1.5**；
  - 文档隐藏或画布尺寸为 0 时跳过绘制并重置帧时钟（避免恢复时超大 delta）；
  - `prefers-reduced-motion: reduce` 下不启动循环，运行中偏好翻转则停止；
  - 粒子的创建与复用放在预设切换时，绘制循环零分配；
  - 构造函数不自动启动，显式 `start()`。
- **设置面**：`settings.plugins.tab` 自绘卡片 + `configForms.get(entryId)` 读写 Host 配置；Host 侧 `Config = z.object({...}).volatile()`，settings 写入实时生效。

不借鉴：23 种状态的严重天气徽标体系（沙尘暴/台风/寒潮等）——本期只关心"能下什么特效"，不必上告警语义；顶栏胶囊组件（可作为二期可选）。

### 2.2 dsh-theme-shelter（v0.7.3）

值得直接借用的：

- **层结构**：`#dsh-weather-root`（`position:fixed; inset:0; pointer-events:none`）+ canvas + mist / night / flash 四个子层；固定层与 canvas 分离，渐变、夜色、闪光用 DOM/CSS，粒子用 canvas。
- **雨**：终端速度 `v = 9.2·√(d/3)`（d 为等效直径），随阻力收敛；水花按落速 16% 抛射、重力 900 px/s²；少量积水涟漪。
- **雪**：位置相关的风场（同一 x 附近共享相位）+ 正弦横向摆动 + 底部积雪脊（首版可省）。
- **闪电**：中点位移递归分叉 + 随机闪光强度 + 距离编码的雷鸣（首版无音频，只保留闪光与电光）。
- **雷声/音频与 Range、nosniff、外站 Origin 403** 的 Host 只读路由写法（我们有写入，路由更简单，但安全头照抄）。
- **教训**：它把自己的背景层 `z-index:-1` 铺在壁纸之上并把 `--dsw-alias-bg-base` 改成透明来"接管"界面。我们**不**做主题接管——否则会和 `dsh-wallpaper-rotator` 的主题覆盖互相覆盖，且面板底色变化会破坏用户已经调好的观感。

不借鉴：47 个 `--dsw-alias-*` 令牌覆盖、25 张内置壁纸、IndexedDB、右下角 FAB 面板、音效、夜间配色预设。

### 2.3 两者都没有解决、而我们必须解决的问题

- 与 `dsh-wallpaper-rotator` 的**层序**：壁纸是 `html::before`（当前）+ `html::after`（淡入下一张，均 `z-index:-1`）。我们追加到 `body` 的层同为负 z-index，按树序落在 `::before` 之上、`::after` 之下——正常时贴在壁纸上，交叉淡化的 1.2s 内会被新壁纸短暂盖住。可接受，也可在切换瞬间把特效层淡到 70% 再回来。
- **可见性**：壁纸插件默认 `panelAlpha 80 / baseAlpha 55 / blur 10px`，若我们把特效放在壁纸层，它只在半透明面板与对话区里透出来，毛玻璃区域呈"雨打窗"的模糊感。见 §4 的层级选项。

---

## 3. 总体架构

```
浏览器                                     宿主 (dsh web)
┌──────────────────────────────┐          ┌──────────────────────────────┐
│ lib/client.js                │          │ lib/index.js                 │
│  ├ 设置页 settings.section   │  fetch   │  ├ GET/POST /config          │
│  ├ 刷新定时器 (interval 60m) │ ───────► │  ├ GET /current   (缓存/降级)│
│  ├ 天气→预设状态机           │          │  ├ GET /geocode?q=           │
│  ├ 特效层 #dsh-weather-fx     │          │  ├ POST /locate   (坐标落地) │
│  │   ├ canvas 粒子            │          │  └ 上游: Open-Meteo / ipwho.is  │
│  │   ├ .mist 雾/云渐层        │          │      BigDataCloud(反查地名)  │
│  │   ├ .night 夜色压暗        │          │                              │
│  │   └ .flash 闪电闪光        │          │  $DSH_HOME/weather-effects.json│
│  └ ctx.theme → 明暗/配色      │          └──────────────────────────────┘
└──────────────────────────────┘
```

- 浏览器半在 `window.__ModuleLoader__.load({ id: "dsh-weather-effects", factory })` 中注册（与壁纸插件一致），无构建步骤，直接用 ESM 语法写 `lib/client.js`；React 经 `require("react")` 从平台模块表取。
- 注册后 `ctx.effect(...)` 挂载，卸载时移除节点、样式、监听器，恢复宿主原样。
- `inject`：`["slots", "theme", "timer"]`（`theme` 用于明暗判断，`timer` 用于定时器；slots 用于设置页）。

### 3.1 文件结构

```
dsh-weather/
├── package.json            # dsh.bundle.patch + dsh.client.platform=web, immediately
├── cordis.patch.yml        # insert: id: weather-effects, name: dsh-weather-effects
├── lib/
│   ├── index.js            # Host：配置/路由/上游抓取/缓存
│   └── client.js           # Client：特效引擎 + 设置页 + 定时器（单文件，分节注释）
├── src/                    # 可选：TS 源与类型（首版可以只留 lib/）
├── docs/DESIGN.md          # 本报告
└── README.md
```

`package.json` 关键字段（与壁纸插件同构）：

```json
{
  "name": "dsh-weather-effects",
  "type": "module",
  "main": "lib/index.js",
  "exports": { ".": "./lib/index.js", "./client": "./lib/client.js", "./package.json": "./package.json" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": [], "immediately": true }
  }
}
```

`cordis.patch.yml`（行 id 全局唯一，**不要**用 glass-weather 的 `weather`）：

```yaml
- insert:
    - id: weather-effects
      name: dsh-weather-effects
```

---

## 4. 分层与视觉

### 4.1 DOM 层

```html
<div id="dsh-weather-fx" aria-hidden="true">   <!-- fixed inset:0, pointer-events:none -->
  <div class="dswf-mist"></div>                <!-- 雾/云/晴日暖光：radial/linear 渐变 -->
  <canvas class="dswf-canvas"></canvas>        <!-- 粒子 -->
  <div class="dswf-night"></div>               <!-- 夜色压暗 + 冷色偏移 -->
  <div class="dswf-flash"></div>               <!-- 闪电整屏闪光 -->
</div>
```

配合 `html { }` 无侵入：不新增全局变量，不覆盖主题令牌；所有选择器带 `.dswf-` 前缀。

### 4.2 层级选项（设置项 `layer`）

| 取值 | z-index | 效果 | 适用 |
|---|---|---|---|
| `wallpaper`（默认） | `-1`，追加在 `body` 末尾 | 位于壁纸 `::before` 之上、界面内容之下，透过半透明面板与对话区可见 | 贴合"壁纸上的天气"；毛玻璃区域呈雨窗感 |
| `front` | `2147482000`，`pointer-events:none` | 铺在整界面之上，文字之上有一层很淡的粒子 | 效果更明确；theme-shelter 的做法 |

技术细节（`wallpaper`）：`#root` 等界面容器通常形成自己的层叠上下文（`isolation` 或定位），`z-index:-1` 的固定层会落到其下方；`html::before` 是负 z-index 组里树序最靠前的元素，我们追加在 `body` 末尾因此排在它之后、`html::after` 之前。若实测被界面不透明底色完全遮住（未开壁纸插件时），设置页提示"切到前景层"。

### 4.3 与 `dsh-wallpaper-rotator` 的协同

- 不改它的变量；只读它的 `--dsw-alias-*` 结果做亮度判断。
- 壁纸交叉淡化时（`transitionMs=1200`），`html::after` 会盖住壁纸层特效约 1.2s；监听 `transitionend` 不可行（伪元素无事件），用 `MutationObserver` 监听 `documentElement.style` 的 `--wp-next-op` 变化即可：`next` 非 0 时把特效层 opacity 降到 0.75，归零后恢复。此为可选优化（M4）。
- 若用户切换壁纸文件夹，无需响应——层是独立的。

### 4.4 视觉基调

- 粒子颜色从主题明暗派生：浅色主题用冷灰蓝白，深色主题用亮白 + 低 alpha；不使用固定 hex 覆盖。
- 默认 `opacity 0.55`（可 0.2–1 调），避免遮挡正文。
- 底雾用 `radial-gradient(150% 78% at 50% -20%, ...)` 单顶光，禁止上下双渐变（theme-shelter 注释里提到会在中部出现"水面"接缝）。
- 预设切换用 800ms 整体淡入淡出，不做逐粒子变形。

---

## 5. 天气数据

### 5.1 上游接口

```
GET https://api.open-meteo.com/v1/forecast
  ?latitude={lat}&longitude={lon}
  &current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,
           precipitation,rain,snowfall,weather_code,cloud_cover,
           pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility
  &daily=sunrise,sunset
  &timezone=auto&forecast_days=1
```

- 免密钥；`timezone=auto` 让 `is_day`、日出日落按当地时间。
- 地理编码：`https://geocoding-api.open-meteo.com/v1/search?name={q}&count=5&language=zh&format=json`
- 反向地名（浏览器定位后取名）：`https://api.bigdatacloud.net/data/reverse-geocode-client`
- IP 兜底（仅首次、无城市、无坐标时）：`https://ipwho.is/`
- 全部请求 `AbortSignal.timeout(8000)`；Host 侧串行化（single-flight），避免并发重复打上游。

### 5.2 位置解析顺序（Host）

1. 配置里已有 `coords.lat/lon`（用户搜索城市或点过"使用我的位置"）→ 直接用；
2. `city` 非空 → geocode → 取第一条写回 `coords`；
3. 都没有 → `ipwho.is` 兜底（缓存 24h）；
4. 全部失败 → 返回 `no_location`，前端提示"请先在设置里填写城市"，不显示任何特效。

浏览器定位按钮流程：`navigator.geolocation.getCurrentPosition` → `POST /locate {lat,lon}` → Host 反查地名 → 写 `coords` 并返回 → 设置页刷新。

### 5.3 刷新与缓存

- 默认 `refreshMinutes = 60`（用户可 5–360）。
- Host 缓存 TTL = `refreshMinutes`，`GET /current?force=1` 绕过；同一时刻只允许一个上游请求在飞。
- 前端每 60s 检查是否到期（`ctx.interval`，参考壁纸插件 `tick` 每秒判断 `nextAt`），到期才请求；页面隐藏时跳过。
- 上游失败：返回上一次成功的数据并 `stale: true` + `error` 文本；前端保留当前特效，5/10/20 分钟退避重试，成功后重置。首次就失败则特效层隐藏。
- 天气码变化 → 预设切换；温度/风变化只影响强度参数，不切预设（避免抖动）。为防抖，连续两次拿到不同 `weather_code` 才切换（或 10 分钟内最多切一次）。

### 5.4 WMO → 特效映射（首版）

| weather_code | 含义 | 预设 |
|---|---|---|
| 0 | 晴 | `sun`（浅色）/ `night`（`is_day=0`） |
| 1, 2 | 晴间多云 / 局部多云 | `cloud-light` |
| 3 | 阴 | `cloud-heavy` |
| 45, 48 | 雾 / 雾凇 | `fog` |
| 51, 53 | 毛毛雨 | `drizzle` |
| 55, 61, 63 | 雨（小~中） | `rain` |
| 65, 80, 81, 82 | 暴雨 / 阵雨 | `shower`（82 用 `storm` 强度） |
| 66, 67, 56, 57 | 冻雨 / 雨夹雪 | `sleet` |
| 71, 73, 77, 85 | 雪 | `snow` |
| 75, 86 | 暴雪 | `blizzard` |
| 95, 96, 99 | 雷暴 / 冰雹 | `thunder`（96/99 追加 `hail` 层） |
| 其它 | 未知 | 沿用上一个预设；首次则 `none` |

增补层（与主预设独立开关）：

- 大风：`wind_gusts_10m ≥ 40 km/h` → 斜向风线与落叶感粒子；`≥ 60` 加强。风向取 `wind_direction_10m`，粒子角度 = 风向 + 90°。
- 强降水：`precipitation ≥ 4 mm/h` 时雨滴数量 ×1.4、长度 +20%。
- 能见度：`visibility ≤ 1000m` 且无雾码时补一层薄雾。

---

## 6. 特效引擎

### 6.1 结构

单文件内分节：`sprite()` 预渲染 → `createEngine()` → `presets` → `state` → `tick`。

- 精灵预渲染（离屏 canvas，2x）：雨滴珠、雪花（两种晶型：六角点阵 / 软光点）、光点、星、尘、冰晶。每帧只 `drawImage`，不逐粒子建 gradient。
- 状态：`preset`、`intensity`、`scheme`、`isDay`、`w/h/dpr`、`wind`。
- 每帧：`dt ≤ 64ms`，`clearRect` → 逐层 `step+draw`。

### 6.2 预设与粒子预算

| 预设 | 粒子 | 速度 | 尺寸 | 备注 |
|---|---|---|---|---|
| sun | 24 尘 | 8–16 px/s | 2 px | 顶部暖光晕；仅白天 |
| night | 120 星 | 静止 | 1–2 px | 呼吸闪烁；月光柔光 |
| cloud-light | 5 云团 | 4–8 px/s | 160–320 px | 预渲染软椭圆，视差漂移 |
| cloud-heavy | 8 云团 | 3–6 px/s | 240–480 px | 更灰更低 |
| fog | 5 雾带 | 6–14 px/s | 大 | 顶部光 + 横向漂移，低 alpha |
| drizzle | 140 | 480–680 px/s | len 8–12 | alpha .25 |
| rain | 300 | 820–1200 px/s | len 14–22 | 底部水花并发 ~40 |
| shower | 420 | ×1.2 | len 18–26 | 水花 ~80 |
| thunder | 380 | 同 shower | 同上 | 闪电：平均 8s 一次，闪光 2–4 帧，分叉 6 级 |
| sleet | 220 | 混合 | 雨+雪 | 冰晶闪烁点 |
| snow | 160 | 30–70 px/s | r 1–3.5 | 风摆 ±20px，两种晶型 |
| blizzard | 320 | 90–140 px/s | r 2–5 | 强横向风 |
| hail | 60 | 900–1300 px/s | r 3–5 | 落地一次弹跳 |
| wind | 12 风线 | 400–700 px/s | len 60–140 | alpha .12，旋转角取风向 |

最坏情况约 450–500 个活动对象，全 2D `drawImage` + 少量 `fillRect`，中端机器 30fps 无压力。

### 6.3 性能与可访问性

- 30fps 门控（可按设置改 60）；隐藏页停表；`resize` 用 `requestAnimationFrame` 合并；DPR 上限 2。
- `prefers-reduced-motion: reduce`：只绘制一帧静态画面（雨/雪仍然可见但不运动），不启动循环。
- 画布 `contain: strict`，根层 `pointer-events:none`、`aria-hidden="true"`，不进入 tab 顺序。
- 内存：精灵与粒子数组在预设切换时整体替换旧引用，GC 友好；不保留历史帧。
- 电池：`navigator.getBattery` 不引入；隐藏/失焦停表已足够。

### 6.4 昼夜

- 以 `is_day` 为准；缺失时用 `daily.sunrise/sunset[0]` 与 `current.time` 比较。
- 夜间：整体亮度 ×0.8、雨滴偏冷、雾层更亮（月光反射）；晴夜才显示星空。

---

## 7. 设置页

`ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: "weather-effects", order: 26, label: "天气特效" }, ...))`，与壁纸插件相邻。

| 区块 | 控件 | 默认 |
|---|---|---|
| 位置 | 城市输入框 + 搜索下拉结果 + 「使用我的位置」 | 空（自动 IP 定位） |
| 状态 | 当前地点 / 天气文案 / 温度 / 数据时间 / 陈旧提示 | — |
| 刷新 | 间隔（分钟，5–360）、「立即刷新」 | 60 |
| 特效 | 总开关、手动预设（跟随天气/晴/夜/云/雾/雨/雪/雷暴/关闭）、强度 0.5–2、不透明度 0.2–1、层级（壁纸层/前景层） | 开 / 跟随 / 1 / 0.55 / 壁纸层 |
| 附加 | 大风粒子、闪电、夜间压暗 | 开/开/开 |

- 表单为受控组件（`React.useState`），「保存」后 `POST /config`，服务端回写并立刻重新拉一次 `/current`；「重置」恢复默认。
- 位置搜索防抖 400ms 调 `/geocode`；结果点击后保存 `coords + label`，清空 `city` 时保留坐标但标为"未指定"。
- 提示：未安装/未启用壁纸插件时给一行灰色说明"壁纸层特效需要半透明界面才明显"。

可选二期：会话顶栏一个 28px 天气胶囊（temperature + 图标 + 点击刷新），实现方式参考 glass-weather 的 `conversation.session.header.actions`，本期不做。

---

## 8. 配置与接口

### 8.1 `$DSH_HOME/weather-effects.json`

```json
{
  "enabled": true,
  "city": "",
  "coords": { "lat": 31.2304, "lon": 121.4737, "label": "上海", "at": 1764864000000 },
  "refreshMinutes": 60,
  "layer": "wallpaper",
  "opacity": 0.55,
  "intensity": 1,
  "manualEffect": "auto",
  "extraWind": true,
  "lightning": true,
  "nightDim": true
}
```

写盘用临时文件 + rename，防半截文件；读取失败回退默认值。

### 8.2 路由（`kind: "prefix"`, path `/plugins/weather-effects`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/config` | 返回配置 |
| POST | `/config` | 合并保存（白名单字段、clamp 范围），返回保存后配置 |
| GET | `/current?force=1` | `{ config, weather, fetchedAt, stale, error? }`；服务端缓存 |
| GET | `/geocode?q=上海` | `[{ name, admin1, country, lat, lon }]` 最多 5 条 |
| POST | `/locate` | `{ lat, lon }` → 反查地名 → 写 coords → `{ coords }` |

统一错误体：`{ error: { code: "upstream_timeout" | "geocode_failed" | "no_location" | "bad_request", message } }`；`/current` 上游失败仍返回 200 + `stale: true`，前端保留最后一帧特效。

安全：仅同源使用，`content-type: application/json`、`cache-control: no-store`（`/config`）、`x-content-type-options: nosniff`；不接受任意 URL 入参，不接受文件路径。

### 8.3 天气响应形态

```ts
interface WeatherNow {
  code: number; text: string;
  temperature: number; apparent: number;
  isDay: boolean;
  precipitation: number; rain: number; snowfall: number;
  cloudCover: number; humidity: number; visibility: number;
  windSpeed: number; windGust: number; windDirection: number;
  sunrise?: string; sunset?: string;
  place: string; lat: number; lon: number;
  fetchedAt: number;
}
```

---

## 9. 实施计划与验收

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M1 Host 骨架 | package.json / patch / 配置读写 / `/config`、`/current`、`/geocode`、`/locate` | `curl` 四个接口返回正确；刷新 60 分钟缓存命中；断网返回 stale 旧数据 |
| M2 引擎 | 精灵、预设、tick、层挂载、明暗适配、reduced-motion、隐藏停表 | 手动预设逐一切换可见；DevTools 中 CPU 空闲条件下 ≤5% 单核；切后台帧停止 |
| M3 设置页 | 位置搜索、定位、间隔、强度、层级、保存/重置 | 设置持久化到 JSON，重启 `dsh web` 后保留；修改 1 分钟内生效 |
| M4 打磨 | 天气切换 800ms 淡入淡出、防抖、壁纸交叉淡化联动、陈旧提示、README | 连续切换无闪烁；壁纸换图时特效不断裂 |

安装与联调：

```bash
dsh plugin --profile web add /Users/handy/project/github/dsh/dsh-weather
# 重启 dsh web，打开 http://127.0.0.1:3080
# 设置 → 天气特效，填城市/点定位，观察 canvas 与控制台
```

自动化/人工检查：manifest 合法（`dsh plugin` 能加载）、控制台无 slot 崩溃、浅色/深色两套主题下文字可读、与壁纸插件同时启用不互相覆盖变量、卸载后 `#dsh-weather-fx` 与 `<style data-plugin-css="dsh-weather-effects">` 消失。

---

## 10. 风险与待确认

| 风险 | 说明 | 对策 |
|---|---|---|
| 层级选择影响观感 | 壁纸层在 `panelAlpha 80 / blur 10px` 下偏弱 | 默认壁纸层，设置页一键切前景层；README 配图说明 |
| 与 theme-shelter 冲突 | 它把 `#dsh-weather-root` 放在 `2147480000` 并接管 47 个令牌，会盖住我们的层 | 两者功能重叠，文档建议二选一；不做兼容层 |
| 与 glass-weather 行 id 冲突 | 它用 `weather` | 我们用 `weather-effects`，命名空间隔离 |
| Open-Meteo 可达性 | 国内网络偶发超时 | 8s 超时 + 服务端缓存 + stale 降级；不引入密钥依赖 |
| 持续 60fps 耗电 | 笔记本电池 | 30fps 门控、隐藏停表、reduced-motion 静态帧 |
| 位置隐私 | 坐标写入本地 JSON | 仅本机 `$DSH_HOME`，不发往除天气/地名服务外的第三方 |

待你确认：

1. 默认层级用「壁纸层（贴壁纸）」还是「前景层（铺满界面）」？我建议先做壁纸层并保留开关。
2. 是否需要顶栏天气胶囊（温度 + 一键刷新）？一期不做，二期可加。
3. 特效风格偏「写实物理」（theme-shelter 的雨雪手感）还是「轻量省电」（低密度、30fps）？默认后者。
4. 是否需要雨声/雷声（体积会增大，且需要用户手势解锁音频）？默认不做。

---

## 附录 A：WMO 码全表（Open-Meteo）

| 码 | 文案 | 码 | 文案 |
|---|---|---|---|
| 0 | 晴 | 51/53/55 | 毛毛雨（轻/中/密） |
| 1 | 晴间多云 | 56/57 | 冻毛毛雨 |
| 2 | 局部多云 | 61/63/65 | 雨（小/中/大） |
| 3 | 阴 | 66/67 | 冻雨 |
| 45 | 雾 | 71/73/75 | 雪（小/中/大） |
| 48 | 雾凇 | 77 | 雪粒 |
| 80/81/82 | 阵雨（小/中/强） | 85/86 | 阵雪 |
| 95 | 雷暴 | 96/99 | 雷暴伴冰雹 |

## 附录 B：与两个参考插件的边界

- `dsh-glass-weather`：只做顶栏胶囊与 `get_weather` 工具，粒子是小尺寸装饰；适合作为"信息面"参考。
- `dsh-theme-shelter`：完整主题（壁纸、调色、音频、面板），自带天气但以"主题"为中心；适合作为"引擎与层结构"参考。
- 本插件：只负责"把真实天气映射成覆盖在用户现有壁纸上的特效"，不接管主题、不替代壁纸、不注册模型工具（可作为后续可选项）。