// PageGuard — background service worker (MV3)

'use strict';

const DEFAULTS = {
  adBlock: true,
  tracking: true,
  malware: true,
  annoyances: true,
  popupGuard: true,
  hijackGuard: true,
  cosmetic: true,
  allowlist: [],
  customRules: [],
};

const RULESET_MAP = {
  adBlock: ['ads_base', 'ads_cn'],
  tracking: ['tracking'],
  annoyances: ['annoy'],
  malware: ['malware', 'risk'],
};

const ALL_RULESETS = ['ads_base', 'ads_cn', 'annoy', 'tracking', 'malware', 'risk', 'popupguard', 'adclick'];

const GESTURE_WINDOW_MS = 1500;

// In-memory state (restored from storage.session on wake-up)
let settings = { ...DEFAULTS };

// tabId -> { total, ads, trackers, malware, annoy, popups, jumps, clicks, last: [] }
const tabStats = new Map();
// tabId -> last committed (good) URL
const lastGoodUrl = new Map();
// tabId -> timestamp of last trusted user gesture (from content scripts)
const lastGestureAt = new Map();
// tabId -> { url, ts } of recently DNR-blocked main_frame requests
const blockedMainFrame = new Map();
// tabId -> keep stats after the next top-frame commit (used when bouncing back)
const keepStatsOnCommit = new Set();
// tabId -> url queued for bounce
const pendingBounce = new Map();
const bounceTimestamps = new Map(); // tabId -> [ts,...] to prevent loops

// action map: rulesetId -> Set(allow/redirect/modify ids)
let actionMap = null;
let popupHosts = null;
let adHosts = null;

const ready = init();

async function init() {
  await loadSessionState();
  await loadActionMap();
  await loadPopupHosts();
  await loadAdHosts();
}

async function loadActionMap() {
  try {
    const res = await fetch(chrome.runtime.getURL('data/action_map.json'));
    const obj = await res.json();
    actionMap = {};
    for (const [rs, m] of Object.entries(obj)) {
      const s = new Set();
      for (const k of ['allow', 'allowAllRequests', 'redirect', 'modifyHeaders', 'upgradeScheme']) {
        for (const id of m[k] || []) s.add(id);
      }
      actionMap[rs] = s;
    }
  } catch (e) {
    actionMap = null;
  }
}

async function loadPopupHosts() {
  try {
    const res = await fetch(chrome.runtime.getURL('data/popup_hosts.json'));
    popupHosts = new Set(await res.json());
  } catch (e) {
    popupHosts = new Set();
  }
}

async function loadAdHosts() {
  try {
    const res = await fetch(chrome.runtime.getURL('data/ad_hosts.json'));
    adHosts = new Set(await res.json());
  } catch (e) {
    adHosts = new Set();
  }
}

async function loadSessionState() {
  try {
    const data = await chrome.storage.session.get(['stats', 'lastGood', 'gestures']);
    if (data.stats) {
      for (const [k, v] of Object.entries(data.stats)) tabStats.set(Number(k), v);
    }
    if (data.lastGood) {
      for (const [k, v] of Object.entries(data.lastGood)) lastGoodUrl.set(Number(k), v);
    }
    if (data.gestures) {
      for (const [k, v] of Object.entries(data.gestures)) lastGestureAt.set(Number(k), v);
    }
  } catch (e) { /* session storage unavailable */ }
}

let persistTimer = 0;
function persistSession() {
  if (persistTimer) return;
  persistTimer = setTimeout(async () => {
    persistTimer = 0;
    try {
      const stats = {};
      for (const [k, v] of tabStats) stats[k] = v;
      const lastGood = {};
      for (const [k, v] of lastGoodUrl) lastGood[k] = v;
      const gestures = {};
      for (const [k, v] of lastGestureAt) gestures[k] = v;
      await chrome.storage.session.set({ stats, lastGood, gestures });
    } catch (e) { /* ignore */ }
  }, 400);
}

function getStats(tabId) {
  let s = tabStats.get(tabId);
  if (!s) {
    s = { total: 0, ads: 0, trackers: 0, malware: 0, annoy: 0, popups: 0, jumps: 0, clicks: 0, last: [] };
    tabStats.set(tabId, s);
  }
  return s;
}

function pushEvent(tabId, type, label, detail) {
  if (tabId === undefined || tabId === null || tabId < 0) return;
  const s = getStats(tabId);
  s.total++;
  if (type === 'ad') s.ads++;
  else if (type === 'tracker') s.trackers++;
  else if (type === 'malware') s.malware++;
  else if (type === 'annoy') s.annoy++;
  else if (type === 'popup') s.popups++;
  else if (type === 'jump') s.jumps++;
  else if (type === 'click') s.clicks++;
  if (s.last.length > 30) s.last.shift();
  s.last.push({ t: Date.now(), type, label: label || '', d: (detail || '').slice(0, 180) });
  updateBadge(tabId);
  persistSession();
}

function updateBadge(tabId) {
  const s = tabStats.get(tabId);
  const n = s ? s.total : 0;
  const text = n > 999 ? '999+' : (n > 0 ? String(n) : '');
  try {
    chrome.action.setBadgeText({ tabId, text });
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' });
    if (n > 0 && chrome.action.setBadgeTextColor) {
      chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    }
  } catch (e) { /* tab may be gone */ }
}

// ---------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------
async function loadSettings() {
  try {
    const data = await chrome.storage.local.get(['settings']);
    settings = { ...DEFAULTS, ...(data.settings || {}) };
    if (!Array.isArray(settings.allowlist)) settings.allowlist = [];
    if (!Array.isArray(settings.customRules)) settings.customRules = [];
  } catch (e) {
    settings = { ...DEFAULTS };
  }
  return settings;
}

async function saveSettings() {
  try {
    await chrome.storage.local.set({ settings });
  } catch (e) { /* ignore */ }
}

function allResourceTypes() {
  return ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
    'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];
}

function normalizeDomain(d) {
  d = String(d || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '').replace(/^www\./, '');
  d = d.split('/')[0].split(':')[0].trim();
  if (!d || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return '';
  return d;
}

function hostMatchesHostList(host, list) {
  if (!host) return false;
  return list.some(d => d && (host === d || host.endsWith('.' + d)));
}

async function applyRulesets() {
  const enable = [];
  const disable = [];
  for (const id of ALL_RULESETS) {
    let on = true;
    if (id === 'popupguard') on = settings.popupGuard !== false;
    else {
      for (const [key, ids] of Object.entries(RULESET_MAP)) {
        if (ids.includes(id)) { on = settings[key] !== false; break; }
      }
    }
    (on ? enable : disable).push(id);
  }
  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds: enable,
      disableRulesetIds: disable,
    });
  } catch (e) { /* ignore */ }
}

async function applyDynamicRules() {
  const addRules = [];
  // Allowlist: allowAllRequests on main_frame, priority very high
  let id = 1;
  for (const raw of settings.allowlist || []) {
    const d = normalizeDomain(raw);
    if (!d) continue;
    addRules.push({
      id: id++,
      priority: 3000000,
      action: { type: 'allowAllRequests' },
      condition: {
        urlFilter: '||' + d + '^',
        resourceTypes: ['main_frame'],
      },
    });
    if (id > 4900) break;
  }
  // Custom block list: plain domain, ||domain^, |substring|, /path, or
  // ABP-style pattern with $third-party / $domain= options.
  id = 5000;
  for (const raw of settings.customRules || []) {
    const txt = String(raw || '').trim();
    if (!txt || txt.startsWith('!') || txt.startsWith('#')) continue;
    let urlFilter = '';
    let thirdParty = false;
    let initiators = null;
    let excludedInitiators = null;
    // Split trailing $options only when the pattern contains || / | anchor or
    // starts with / — plain domains never carry ABP modifiers.
    const dollarIdx = txt.lastIndexOf('$');
    let pattern = txt;
    if (dollarIdx > 0) {
      const opts = txt.slice(dollarIdx + 1).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const optPart = txt.slice(dollarIdx + 1);
      if (/\b(third-party|3p|~third-party|domain=)\b/.test(optPart)) {
        pattern = txt.slice(0, dollarIdx);
        for (const o of opts) {
          if (o === 'third-party' || o === '3p') thirdParty = true;
          else if (o.startsWith('domain=')) {
            initiators = [];
            excludedInitiators = [];
            for (const d of o.slice(7).split('|')) {
              const dd = normalizeDomain(d.replace(/^~/, ''));
              if (!dd) continue;
              if (d.startsWith('~')) excludedInitiators.push(dd); else initiators.push(dd);
            }
          }
        }
      }
    }
    if (/^(?:\|\||\|)/.test(pattern)) {
      urlFilter = pattern;
    } else if (pattern.startsWith('/') || pattern.startsWith('&') || pattern.startsWith('?')) {
      urlFilter = pattern;
    } else {
      const d = normalizeDomain(pattern);
      if (d) urlFilter = '||' + d + '^';
    }
    if (!urlFilter) continue;
    const condition = { urlFilter, resourceTypes: allResourceTypes() };
    if (thirdParty) condition.domainType = 'thirdParty';
    if (initiators && initiators.length) condition.initiatorDomains = initiators;
    if (excludedInitiators && excludedInitiators.length) condition.excludedInitiatorDomains = excludedInitiators;
    addRules.push({
      id: id++,
      priority: 2500000,
      action: { type: 'block' },
      condition,
    });
    if (id > 9000) break;
  }
  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeRuleIds = existing.map(r => r.id);
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
  } catch (e) { /* ignore */ }
}

async function broadcastSettings() {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map(t => chrome.tabs.sendMessage(t.id, { type: 'pg:settings', settings }).catch(() => {})));
  } catch (e) { /* ignore */ }
}

async function applyAll() {
  await Promise.all([applyRulesets(), applyDynamicRules()]);
  await broadcastSettings();
}

// ---------------------------------------------------------------------
// DNR event classification
// ---------------------------------------------------------------------
function classifyRuleset(rulesetId) {
  if (rulesetId === 'popupguard') return 'popup';
  if (rulesetId === 'adclick') return 'popup';
  if (rulesetId === 'ads_base' || rulesetId === 'ads_cn') return 'ad';
  if (rulesetId === 'tracking') return 'tracker';
  if (rulesetId === 'annoy') return 'annoy';
  if (rulesetId === 'malware' || rulesetId === 'risk') return 'malware';
  return 'ad';
}

const RULESET_LABEL = {
  popupguard: '弹窗/跳转域名',
  adclick: '广告点击跳转',
  ads_base: '广告网络',
  ads_cn: '中文广告',
  tracking: '隐私追踪',
  annoy: '页面骚扰',
  malware: '恶意/诈骗站点',
  risk: '高危域名',
};

function isCountableRule(rulesetId, ruleId) {
  // Only count rules that actually block or redirect/modify; ignore allow exceptions.
  if (!actionMap) return true;
  const m = actionMap[rulesetId];
  if (!m) return true;
  return !m.has(ruleId);
}

// ---------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------
chrome.runtime.onInstalled.addListener(async () => {
  await ready;
  await loadSettings();
  await saveSettings();
  await applyAll();
});

chrome.runtime.onStartup.addListener(async () => {
  await ready;
  await loadSettings();
  await applyAll();
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.settings) {
    settings = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
    await applyRulesets();
    await applyDynamicRules();
  }
});

chrome.runtime.onSuspend.addListener(() => {
  persistSession();
});

// ---------------------------------------------------------------------
// DNR matched events (count only block/redirect/modify rules)
// ---------------------------------------------------------------------
if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
  chrome.declarativeNetRequest.onRuleMatchedDebug.addListener((info) => {
    try {
      const rule = info.rule || {};
      const req = info.request || {};
      const tabId = req.tabId;
      if (tabId === undefined || tabId < 0) return;
      if (!isCountableRule(rule.rulesetId, rule.ruleId)) return;
      const cat = classifyRuleset(rule.rulesetId);
      if (req.type === 'main_frame') {
        blockedMainFrame.set(tabId, { url: req.url, ts: Date.now(), rulesetId: rule.rulesetId });
        keepStatsOnCommit.add(tabId);
      }
      pushEvent(tabId, cat, RULESET_LABEL[rule.rulesetId] || '广告', req.url || '');
      if (req.type === 'main_frame' && (cat === 'popup' || cat === 'malware')) {
        scheduleBounce(tabId, req.url, cat);
      }
    } catch (e) { /* ignore */ }
  });
}

function scheduleBounce(tabId, blockedUrl, cat) {
  const now = Date.now();
  const arr = (bounceTimestamps.get(tabId) || []).filter(t => now - t < 5000);
  if (arr.length >= 2) return; // avoid loops
  arr.push(now);
  bounceTimestamps.set(tabId, arr);
  const prev = lastGoodUrl.get(tabId);
  if (!prev || prev === blockedUrl) return;
  keepStatsOnCommit.add(tabId);
  pendingBounce.set(tabId, prev);
  chrome.tabs.update(tabId, { url: prev }).catch(() => {});
}

// Error-based bounce for DNR main-frame blocks (e.g. custom dynamic rules)
chrome.webNavigation.onErrorOccurred.addListener((details) => {
  if (details.frameId !== 0) return;
  if (details.error !== 'net::ERR_BLOCKED_BY_CLIENT') return;
  const tabId = details.tabId;
  const prev = lastGoodUrl.get(tabId);
  if (!prev) {
    // A brand-new tab (e.g. window.open('') then location = ad URL) has no
    // previous page. If the blocked destination is a known popup/ad host,
    // close the leftover blank tab instead of leaving an error page.
    (async () => {
      await ready;
      const host = hostOf(details.url);
      if (host && ((popupHosts && popupHosts.has(host)) || (adHosts && adHosts.has(host)))) {
        // Count the blocked ad popup on the tab that opened it (if still known)
        const t = await chrome.tabs.get(tabId).catch(() => null);
        const openerId = t && t.openerTabId;
        if (openerId !== undefined && openerId !== null) {
          pushEvent(openerId, 'popup', '拦截广告点击弹窗', details.url);
        }
        chrome.tabs.remove(tabId).catch(() => {});
      }
    })().catch(() => {});
    return;
  }
  const rec = blockedMainFrame.get(tabId);
  const blockedUrl = rec ? rec.url : details.url;
  if (prev === blockedUrl) return;
  const now = Date.now();
  if (blockedMainFrame.has(tabId)) {
    const r = blockedMainFrame.get(tabId);
    if (now - r.ts > 3000) return; // stale
  }
  const arr = (bounceTimestamps.get(tabId) || []).filter(t => now - t < 5000);
  if (arr.length >= 2) return;
  arr.push(now);
  bounceTimestamps.set(tabId, arr);
  keepStatsOnCommit.add(tabId);
  setTimeout(() => {
    chrome.tabs.update(tabId, { url: prev }).catch(() => {});
  }, 30);
});

// ---------------------------------------------------------------------
// Cross-origin-iframe forced top navigation guard.
// A common ad trick: a third-party iframe runs top.location = "junk".
// In that case webRequest sees main_frame with an `initiator` origin that
// differs from both the current top page origin and the destination origin.
// We detect it passively (webRequest is read-only without webRequestBlocking)
// and bounce the tab back to the previous committed URL.
// ---------------------------------------------------------------------
function originOf(url) {
  try { return new URL(url).origin; } catch (e) { return ''; }
}

const extOrigin = (() => { try { return new URL(chrome.runtime.getURL('/')).origin; } catch (e) { return 'chrome-extension://'; } })();
// url we ourselves set via chrome.tabs.update while bouncing; ignore the
// resulting webRequest (its initiator is our extension origin).
const selfNavTo = new Map(); // tabId -> { url, ts }

if (chrome.webRequest && chrome.webRequest.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener((details) => {
    try {
      if (details.type !== 'main_frame' || details.tabId < 0) return;
      (async () => {
        await ready;
        if (settings.hijackGuard === false) return;
        const tabId = details.tabId;
        const now = Date.now();
        // Ignore navigations issued by this extension itself (bounce recovery).
        if ((details.initiator || '').startsWith(extOrigin)) return;
        const pendingSelf = selfNavTo.get(tabId);
        if (pendingSelf && now - pendingSelf.ts < 2000) return;
        const prev = lastGoodUrl.get(tabId);
        if (!prev || prev === details.url) return;
        const init = originOf(details.initiator || '');
        if (!init) return;
        const prevO = originOf(prev);
        const destO = originOf(details.url);
        if (!prevO || !destO) return;
        // Only when initiator is a *foreign* third-party (an iframe on another site)
        if (init === prevO || init === destO) return;
        if (now - (lastGestureAt.get(tabId) || 0) < 3000) return; // user-driven (e.g. payment iframe)
        const arr = (bounceTimestamps.get(tabId) || []).filter(t => now - t < 5000);
        if (arr.length >= 2) return;
        arr.push(now);
        bounceTimestamps.set(tabId, arr);
        keepStatsOnCommit.add(tabId);
        selfNavTo.set(tabId, { url: prev, ts: now });
        // Prevent the pending navigation from committing: set the tab back.
        pushEvent(tabId, 'jump', '拦截 iframe 强制跳转', details.url);
        try { await chrome.tabs.update(tabId, { url: prev }); } catch (e) { /* ignore */ }
      })().catch(() => {});
    } catch (e) { /* ignore */ }
  }, { urls: ['<all_urls>'], types: ['main_frame'] });
}

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0) return;
  const tabId = details.tabId;
  blockedMainFrame.delete(tabId);
  pendingBounce.delete(tabId);
  // Don't treat about:blank / chrome-error as a "good" previous page: a
  // popunder tab created via window.open('') commits about:blank first.
  if (/^https?:/i.test(details.url || '')) {
    lastGoodUrl.set(tabId, details.url);
  } else {
    lastGoodUrl.delete(tabId);
  }
  persistSession();
  if (keepStatsOnCommit.has(tabId)) {
    keepStatsOnCommit.delete(tabId);
    updateBadge(tabId);
  } else {
    const fresh = { total: 0, ads: 0, trackers: 0, malware: 0, annoy: 0, popups: 0, jumps: 0, clicks: 0, last: [] };
    tabStats.set(tabId, fresh);
    updateBadge(tabId);
    persistSession();
  }
});

// ---------------------------------------------------------------------
// Popup tab guard: ONLY close a newly opened tab when ALL of:
//   - opener tab exists and is an http(s) page (not about:blank/extension)
//   - no recent trusted gesture in the opener
//   - the new tab is not active AND stays non-active (user didn't switch to it)
//   - destination host is a known popup host OR cross-site non-top domain
// This catches popunders opened via <a target=_blank>.click() or iframes
// while never touching normal tabs (Ctrl+T / + button have no opener).
// ---------------------------------------------------------------------
function hostOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase();
  } catch (e) { return ''; }
}

function isTopHost(host, topSet) {
  if (!host) return false;
  if (topSet.has(host)) return true;
  let i = host.indexOf('.');
  while (i > 0) {
    const p = host.slice(i + 1);
    if (topSet.has(p)) return true;
    i = host.indexOf('.', i + 1);
  }
  return false;
}

chrome.tabs.onCreated.addListener((tab) => {
  (async () => {
    try {
      if (tab.openerTabId === undefined || tab.openerTabId === null) return;
      const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
      if (!opener || !/^https?:/.test(opener.url || '')) return;
      const now = Date.now();
      const g = lastGestureAt.get(tab.openerTabId) || 0;
      const tabId = tab.id;
      // A programmatic window.open() creates an ACTIVE new tab; a user
      // clicking a target=_blank link also creates an active tab. We must
      // still catch known popup/ad domains in both cases, while leaving
      // ordinary new tabs (no opener) alone.
      setTimeout(async () => {
        try {
          const t = await chrome.tabs.get(tabId).catch(() => null);
          if (!t) return;
          const url = t.pendingUrl || t.url || '';
          const host = hostOf(url);
          if (!host) return;
          const openerHost = hostOf(opener.url);
          const destIsPopupHost = popupHosts && popupHosts.has(host);
          const destIsAdHost = adHosts && adHosts.has(host);
          const sameSite = (() => {
            const a = host.split('.').slice(-2).join('.');
            const b = (openerHost || '').split('.').slice(-2).join('.');
            return a === b;
          })();
          // Known popup/ad domains are closed regardless of gesture: a click
          // on a page must never open a tab to a clickunder/popunder network.
          if (destIsPopupHost || destIsAdHost) {
            pushEvent(tab.openerTabId, 'popup', destIsAdHost ? '拦截广告点击弹窗' : '拦截自动弹窗标签页', url);
            await chrome.tabs.remove(tabId).catch(() => {});
            return;
          }
          // Remaining rules only apply to background tabs (active tab = user is looking at it)
          if (t.active) return;
          // No recent gesture -> programmatic popup/popunder
          const g2 = lastGestureAt.get(tab.openerTabId) || 0;
          if (Date.now() - g2 < GESTURE_WINDOW_MS) return;
          if (!sameSite && !isTopHost(host, new Set())) {
            pushEvent(tab.openerTabId, 'popup', '拦截自动弹窗标签页', url);
            await chrome.tabs.remove(tabId).catch(() => {});
          }
        } catch (e) { /* ignore */ }
      }, 150);
    } catch (e) { /* ignore */ }
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStats.delete(tabId);
  lastGoodUrl.delete(tabId);
  lastGestureAt.delete(tabId);
  blockedMainFrame.delete(tabId);
  pendingBounce.delete(tabId);
  keepStatsOnCommit.delete(tabId);
  bounceTimestamps.delete(tabId);
  persistSession();
});

// ---------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'pg:get-settings') {
    loadSettings().then(s => sendResponse({ settings: s })).catch(() => sendResponse({ settings }));
    return true;
  }

  if (msg.type === 'pg:event') {
    const tabId = sender.tab ? sender.tab.id : -1;
    const kind = msg.kind;
    const d = msg.detail || {};
    if (kind === 'gesture') {
      if (tabId >= 0) {
        lastGestureAt.set(tabId, Date.now());
        persistSession();
      }
    } else if (kind === 'blocked-nav') {
      pushEvent(tabId, 'jump', jumpReasonLabel(d.reason), (d.dest || msg.url || ''));
    } else if (kind === 'blocked-window') {
      pushEvent(tabId, 'popup', popupReasonLabel(d.reason), (d.url || msg.url || ''));
    } else if (kind === 'window-open') {
      // allowed
    } else if (kind === 'blocked-click' || kind === 'blocked-overlay') {
      pushEvent(tabId, 'click', clickReasonLabel(d.reason), (d.target || d.href || msg.url || ''));
    }
    try { sendResponse({ ok: true }); } catch (e) { /* ignore */ }
    return false;
  }

  if (msg.type === 'pg:cosmetic-applied') {
    try { sendResponse({ ok: true }); } catch (e) { /* ignore */ }
    return false;
  }

  if (msg.type === 'pg:get-tab-info') {
    (async () => {
      await ready;
      const tabId = msg.tabId;
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (e) { /* ignore */ }
      let host = '';
      try { host = tab && tab.url ? new URL(tab.url).hostname.toLowerCase() : ''; } catch (e) { /* ignore */ }
      const s = getStats(tabId);
      const allowed = !!host && (settings.allowlist || []).some(raw => {
        const d = normalizeDomain(raw);
        return d && (host === d || host.endsWith('.' + d));
      });
      sendResponse({
        settings,
        host,
        tabId,
        allowed,
        stats: s,
        rulesetInfo: ALL_RULESETS,
      });
    })().catch(e => sendResponse({ error: String(e) }));
    return true;
  }

  if (msg.type === 'pg:set-setting') {
    (async () => {
      await loadSettings();
      const { key, value } = msg;
      if (key in DEFAULTS && key !== 'allowlist' && key !== 'customRules') {
        settings[key] = !!value;
        await saveSettings();
        await applyAll();
        sendResponse({ ok: true, settings });
      } else {
        sendResponse({ ok: false, error: 'unknown key' });
      }
    })().catch(e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'pg:toggle-allowlist') {
    (async () => {
      await loadSettings();
      const host = normalizeDomain(msg.host);
      if (!host) { sendResponse({ ok: false, error: 'bad host' }); return; }
      const list = new Set((settings.allowlist || []).map(normalizeDomain).filter(Boolean));
      if (msg.allowed) list.add(host); else list.delete(host);
      settings.allowlist = Array.from(list);
      await saveSettings();
      await applyAll();
      sendResponse({ ok: true, settings, allowed: msg.allowed });
    })().catch(e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'pg:set-allowlist') {
    (async () => {
      await loadSettings();
      const arr = (Array.isArray(msg.list) ? msg.list : String(msg.list || '').split(/[\n,]+/)).map(normalizeDomain).filter(Boolean);
      settings.allowlist = Array.from(new Set(arr));
      await saveSettings();
      await applyAll();
      sendResponse({ ok: true, settings });
    })().catch(e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'pg:set-custom-rules') {
    (async () => {
      await loadSettings();
      const arr = (Array.isArray(msg.list) ? msg.list : String(msg.list || '').split('\n')).map(s => String(s || '').trim()).filter(Boolean);
      settings.customRules = Array.from(new Set(arr)).slice(0, 4000);
      await saveSettings();
      await applyAll();
      sendResponse({ ok: true, settings });
    })().catch(e => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'pg:reset-stats') {
    const tabId = msg.tabId;
    if (typeof tabId === 'number') {
      tabStats.set(tabId, { total: 0, ads: 0, trackers: 0, malware: 0, annoy: 0, popups: 0, jumps: 0, clicks: 0, last: [] });
      updateBadge(tabId);
      persistSession();
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

// ---------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------
function jumpReasonLabel(reason) {
  if (reason === 'popup-host') return '拦截跳到弹窗域名';
  if (reason === 'forced-redirect') return '拦截自动跳转';
  if (reason === 'auto-form') return '拦截自动提交跳转';
  return '拦截可疑跳转';
}
function popupReasonLabel(reason) {
  if (reason === 'popup-host') return '拦截弹窗域名';
  if (reason === 'ad-host') return '拦截广告点击弹窗';
  if (reason === 'popup-no-gesture') return '拦截自动弹窗';
  if (reason === 'popup-burst') return '拦截连续弹窗';
  return '拦截弹窗';
}
function clickReasonLabel(reason) {
  if (reason === 'invisible-overlay' || reason === 'invisible-overlay-generic' || reason === 'ad-overlay') return '拦截透明覆盖层点击陷阱';
  if (reason === 'programmatic-overlay-click') return '拦截程序化覆盖层点击';
  if (reason === 'ad-link' || reason === 'ad-link-click' || reason === 'programmatic-ad-click') return '拦截广告链接点击';
  return '拦截可疑点击';
}
