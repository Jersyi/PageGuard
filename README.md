<p align="center">
  <img src="docs/banner.png" alt="PageGuard — Chrome 广告 / 跳转 / 弹窗防护扩展" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/License-GPL--3.0-22c55e?style=for-the-badge"></a>
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-MV3%20%C2%B7%20120%2B-2563eb?style=for-the-badge&logo=googlechrome&logoColor=white">
  <img alt="Rules" src="https://img.shields.io/badge/DNR%20Rules-131%2C628-7c3aed?style=for-the-badge">
  <img alt="Cosmetic" src="https://img.shields.io/badge/Cosmetic-87%2C145-0891b2?style=for-the-badge">
  <img alt="Incognito" src="https://img.shields.io/badge/Incognito-Supported-16a34a?style=for-the-badge">
  <img alt="Network" src="https://img.shields.io/badge/Network-Zero%20Requests-334155?style=for-the-badge">
</p>

<p align="center">
  <b>拦广告 · 防垃圾跳转 · 杀弹窗 · 隐藏骚扰元素</b><br>
  一个全部规则打包在本地、不联网、不收集浏览数据的 Chrome Manifest V3 扩展。
</p>

---

## 界面预览

<p align="center">
  <img src="docs/screenshots/popup.png" alt="防护面板" width="290">
  &nbsp;&nbsp;
  <img src="docs/screenshots/log.png" alt="本页拦截记录" width="290">
  &nbsp;&nbsp;
  <img src="docs/screenshots/rules.png" alt="自定义规则与白名单" width="290">
</p>

<p align="center"><sub>防护总开关 · 本页拦截记录 · 站点白名单与自定义规则</sub></p>

<p align="center">
  <img src="docs/screenshots/popup-incognito.png" alt="无痕模式面板" width="290">
</p>

<p align="center"><sub>无痕窗口中的面板：标题栏显示「无痕模式」标记，页脚显示「无痕模式防护中」</sub></p>

---

## 安装

**从源码加载（推荐，任何 Chrome 120+ 可用）：**

1. 下载本仓库或克隆到本地：`git clone https://github.com/Jersyi/PageGuard.git`
2. Chrome 地址栏打开 `chrome://extensions/`，右上角打开 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择仓库根目录（即 `manifest.json` 所在目录）
4. 点击工具栏拼图图标，把 **PageGuard** 固定到工具栏

> 仓库里没有预编译 CRX。需要离线备份时可以右键项目文件夹压缩为 zip，使用时解压后按上面步骤加载。

### 开启无痕模式（Chrome 强制手动）

扩展清单已声明 `"incognito": "spanning"`，可在无痕窗口工作，但 **Chrome 规定必须由用户手动开启**：

1. 打开 `chrome://extensions/`，找到 **PageGuard**，点击 **详细信息**
2. 打开 **在无痕模式下启用**
3. 此时无痕窗口里的广告拦截、元素隐藏、跳转/弹窗防护与计数全部生效

未开启时，面板顶部会显示黄色提示条，点击 **去开启** 直达上述设置页。

---

## 功能

| 防护 | 做什么 | 规则规模 |
| --- | --- | --- |
| 广告拦截 | 拦截广告网络与广告位请求（AdGuard Base + 中文广告列表） | 92,425 条 |
| 隐私追踪 | 统计、埋点、追踪像素；清理 URL 跟踪参数 | 2,605 条 |
| 恶意与风险站点 | 钓鱼、诈骗、恶意软件域名拦截 | 29,954 条 |
| 顽固骚扰 | 悬浮条、Cookie 提示、小组件、移动应用横幅 | 3,779 条 |
| **弹窗防护** | 弹窗域名加入主文档拦截 + 页面内拦 `window.open` + 关闭无手势自动弹窗标签页 | 2,865 条 + 2,561 个域名 |
| **点击弹窗/新标签广告** | 点击页面触发的新标签页/新窗口广告：68,000+ 个广告与 clickunder/popunder 域名加入主文档拦截，页面内 `window.open` 与新建标签页守卫直接拦截 | 67,975 条 |
| **垃圾跳转防护** | Navigation API 拦脚本/定时器/meta 强制跳转；拦透明覆盖层点击陷阱；识别跨域 iframe 强制的 `top.location` 并回退；主文档被拦截后自动回退上一页 | 源生 + 后台防护 |
| 元素隐藏 | 隐藏广告条、悬浮层、推广卡片、弹窗浮层 | 87,145 条 |

### 弹窗面板

- **防护**：7 个总开关，随时停用某项防护
- **记录**：当前标签页最近的拦截明细（广告 / 弹窗 / 跳转 / 点击陷阱）
- **自定义**：站点白名单（每行一个域名，暂停整站防护）+ 自定义拦截规则（`example.com`、`||example.com^`、`/ads/`、`||example.org^$third-party` 等）
- 站点卡片右上角 **在此站点暂停** 一键退出当前站点的所有拦截

---

## 工作方式

<p align="center">
  <img src="docs/architecture.png" alt="PageGuard 架构总览" width="100%">
</p>

- **网络层**：199,603 条静态 `declarativeNetRequest` 规则由 Chrome 原生编译执行，不占用页面 JS 线程；`rules/*.json` 共 8 个规则集，对应面板上的各防护开关。
- **页面内**：`content/guard_main.js` 在 `document_start` 的 `MAIN` 世界运行，用 Navigation API 取消脚本触发的跨站跳转，拦截 `window.open` 弹窗（含点击触发的 clickunder/popunder 广告域名）和全屏透明覆盖层点击；`content/guard_iso.js` 在隔离世界负责消息桥、设置同步和元素隐藏样式注入。
- **元素隐藏**：87,145 条规则按域名哈希拆成 64 个分片（每片 ≤ 80 KB），页面只加载当前网站对应的那一片；支持 `:has()`、`:style()`、`:remove()`、`:upward()`、`:has-text()` 等扩展语法。
- **后台**：`background/service_worker.js` 管理规则集开关、统计与徽标、站点白名单、自定义规则、主文档拦截后的回退、跨域 iframe 强制跳转回退、无手势弹窗标签页防护，以及点击触发的广告新标签页关闭（67,975 个广告/clickunder 域名）。

---

## 已验证的行为（Chrome 159 实测）

| 场景 | 结果 |
| --- | --- |
| 广告请求 `ad.doubleclick.net/ads.js` | `net::ERR_BLOCKED_BY_CLIENT`，正常请求 200 |
| 广告脚本 `adnxs.com/ads.js` | 被重定向为 0 字节 noop 脚本，原广告脚本不执行 |
| 元素隐藏 `#BannerBox` | `display: none`，普通元素不受影响 |
| 脚本跳转 `location.href` / `location.replace` / meta refresh / `a.click()` | 全部被 Navigation API 取消，页面留在原地 |
| `window.open('http://0i0i0i0.com/pop', '_blank')` | 返回 `null`，不产生新标签页；同站 `window.open` 正常放行 |
| 全屏透明覆盖层上的点击 | 被拦截并把该层设为 `pointer-events: none` |
| 跨域 iframe 执行 `top.location.href = junk` | 识别并回退，标签页留在原页面，计数 +1 |
| 点击已知弹窗域名链接 | 主文档被 DNR 拦截后自动回退原页 |
| 点击触发 `window.open('https://bucklechemistdensity.com/sklnk/...', '_blank')` | 页面内返回 `null` 或后台关闭新标签页，不产生广告页；计数 +1 |
| 点击 `target="_blank"` 的广告链接（如 `/sklnk/...`） | 新标签页被主文档规则拦截并关闭，原页停留 |
| 站点白名单切换 | 立即停用该站元素隐藏与页面内防护 |
| 无痕窗口（开启权限后） | 广告拦截、元素隐藏、脚本跳转拦截、覆盖层拦截、弹窗拦截、计数全部生效 |
| 无痕权限未开启 | 面板显示「无痕模式防护未开启」引导条 |

---

## 目录结构

```text
PageGuard/
├── manifest.json               MV3 清单（incognito: spanning、规则集、内容脚本、权限）
├── background/
│   └── service_worker.js       规则集开关 · 统计徽标 · 白名单 · 自定义规则 · 跳转/弹窗后台防护
├── content/
│   ├── guard_data.js           生成的弹窗/广告域名表 + Tranco 5000 安全站点表
│   ├── guard_main.js           MAIN world 守卫（Navigation API / window.open / 点击陷阱）
│   └── guard_iso.js            隔离世界桥接、设置同步、元素隐藏注入
├── popup/
│   ├── popup.html / popup.css  面板界面
│   └── popup.js                面板逻辑与无痕状态提示
├── rules/                      8 个静态 DNR 规则集（约 35 MB）
│   ├── ads_base.json           广告基础
│   ├── ads_cn.json             中文广告
│   ├── annoy.json              骚扰
│   ├── tracking.json           隐私追踪
│   ├── malware.json            恶意 URL
│   ├── risk.json               高风险站点
│   ├── popupguard.json         $popup 弹窗域名拦截
│   └── adclick.json            点击弹窗/新标签广告域名主文档拦截（67,975 条）
├── cosmetic/                   generic.json + wild.json + shard_0..63.json + meta.json
├── data/                       popup_hosts.json · ad_hosts.json · action_map.json · top_domains.json
├── web-accessible-resources/   23 个重定向占位资源（noopjs、nooptext、1x1 透明图等）
├── icons/                      16 / 32 / 48 / 128 图标
├── docs/                       README 用展示图
└── LICENSE                     GPL-3.0
```

---

## 规则来源

- 网络规则基于 [AdGuard 过滤列表](https://github.com/AdguardTeam/FiltersRegistry) 的预构建 DNR 规则集（`@adguard/dnr-rulesets`，GPL-3.0），覆盖广告、追踪、恶意站点、骚扰等分类。
- 弹窗域名规则从 AdGuard / EasyList / CJX 列表的 `$popup` 规则提取并转换为 `main_frame` 拦截规则（Chrome DNR 不支持 `$popup` 修饰符）。
- 元素隐藏规则由 AdGuard Base / Chinese / Popups / Annoyances / Widgets / Mobile 与 CJX 列表编译，并在真实 Chrome 中逐条校验选择器合法性（剔除 Chrome 不接受的 666 条）。

## 已知限制

- Manifest V3 下没有 `webRequestBlocking`，跨域 iframe 强制的 `top.location` 跳转采用「检测后回退」而非网络层直接拦截，极快的跳转有极小概率先闪现目标页再回退。
- 页面内跳转防护依赖 Chrome 102+ 的 Navigation API。
- 元素隐藏选择器已逐条校验，但网站改版后仍可能有个别失效或误隐藏；遇到误拦时把该站点加入「自定义 → 站点白名单」即可完全停用该站防护。

---

## License

[GPL-3.0](LICENSE)。规则数据来自 AdGuard（GPL-3.0）。
