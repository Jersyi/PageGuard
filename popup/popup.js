'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let activeTabId = null;
let currentHost = '';
let currentSettings = null;

function sendMessage(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
        else resolve(res || {});
      });
    } catch (e) { resolve({ error: String(e) }); }
  });
}

function fmtTime(ts) {
  try {
    const d = new Date(ts);
    return d.toTimeString().slice(0, 8);
  } catch (e) { return ''; }
}

function kindLabel(type) {
  switch (type) {
    case 'ad': return '广告';
    case 'tracker': return '追踪';
    case 'malware': return '恶意站点';
    case 'annoy': return '骚扰';
    case 'popup': return '弹窗';
    case 'jump': return '跳转';
    case 'click': return '点击陷阱';
    default: return '拦截';
  }
}

function renderSettings(settings) {
  currentSettings = settings;
  for (const input of $$('input[data-setting]')) {
    const key = input.getAttribute('data-setting');
    input.checked = settings[key] !== false;
  }
  if ($('#pg-allowlist')) $('#pg-allowlist').value = (settings.allowlist || []).join('\n');
  if ($('#pg-custom-rules')) $('#pg-custom-rules').value = (settings.customRules || []).join('\n');
}

function renderAllowButton(allowed) {
  const btn = $('#pg-allow-toggle');
  if (!btn) return;
  btn.classList.toggle('is-on', !!allowed);
  btn.textContent = allowed ? '已在此站点暂停 · 点击恢复' : '在此站点暂停';
  btn.disabled = !currentHost;
}

function renderStats(stats) {
  const s = stats || {};
  $('#pg-count-total').textContent = s.total || 0;
  $('#pg-count-ads').textContent = s.ads || 0;
  $('#pg-count-popups').textContent = (s.popups || 0) + (s.jumps || 0);
  const list = $('#pg-log-list');
  const empty = $('#pg-log-empty');
  list.innerHTML = '';
  const entries = (s.last || []).slice().reverse();
  if (!entries.length) {
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  for (const e of entries) {
    const li = document.createElement('li');
    const top = document.createElement('div');
    top.className = 'pg-log-top';
    const k = document.createElement('span');
    k.className = 'pg-log-kind';
    k.textContent = kindLabel(e.type);
    const t = document.createElement('span');
    t.className = 'pg-log-time';
    t.textContent = fmtTime(e.t);
    top.appendChild(k); top.appendChild(t);
    li.appendChild(top);
    if (e.label) {
      const l = document.createElement('div');
      l.className = 'pg-log-url';
      l.textContent = e.label;
      li.appendChild(l);
    }
    if (e.d) {
      const u = document.createElement('div');
      u.className = 'pg-log-url';
      u.textContent = e.d;
      li.appendChild(u);
    }
    list.appendChild(li);
  }
}

async function refreshIncognitoState(tabInfo) {
  let allowed = false;
  try {
    allowed = await chrome.extension.isAllowedIncognitoAccess();
  } catch (e) { allowed = false; }
  const isIncogWin = !!(tabInfo && tabInfo.incognito);

  const chip = $('#pg-incog-chip');
  if (chip) chip.hidden = !isIncogWin;
  const tip = $('#pg-incog-tip');
  if (tip) tip.hidden = allowed; // 未获允许时显示开启引导
  return { allowed, isIncogWin };
}

async function refresh() {
  const tabInfo = await new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs && tabs[0] ? tabs[0] : null));
  });
  if (!tabInfo) {
    $('#pg-host').textContent = '无法读取当前标签页';
    return;
  }
  const incog = await refreshIncognitoState(tabInfo);
  activeTabId = tabInfo.id;
  const res = await sendMessage({ type: 'pg:get-tab-info', tabId: activeTabId });
  if (res && res.settings) {
    renderSettings(res.settings);
    currentHost = res.host || '';
    $('#pg-host').textContent = currentHost || '(内部页面)';
    if (!currentHost) {
      $('#pg-host').title = '此页面不支持拦截';
    }
    renderAllowButton(res.allowed);
    renderStats(res.stats);
    $('#pg-badge').hidden = !(res.stats && res.stats.total > 0);
    $('#pg-badge').textContent = (res.stats && res.stats.total) || 0;
    let footer = res.allowed ? '此站点已暂停防护' : '防护运行中';
    if (!incog.allowed) footer = '无痕模式未启用';
    else if (incog.isIncogWin) footer = '无痕模式防护中';
    $('#pg-footer-text').textContent = footer;
  }
}

function bindTabs() {
  for (const tab of $$('.pg-tab')) {
    tab.addEventListener('click', () => {
      for (const t of $$('.pg-tab')) t.classList.toggle('is-active', t === tab);
      for (const p of $$('.pg-panel')) p.classList.toggle('is-active', p.id === 'tab-' + tab.getAttribute('data-tab'));
    });
  }
}

function bindSwitches() {
  for (const input of $$('input[data-setting]')) {
    input.addEventListener('change', async () => {
      const key = input.getAttribute('data-setting');
      const value = input.checked;
      const res = await sendMessage({ type: 'pg:set-setting', key, value });
      if (res && res.error) {
        input.checked = !value;
        $('#pg-footer-text').textContent = '设置失败：' + res.error;
      } else if (res && res.settings) {
        currentSettings = res.settings;
        $('#pg-footer-text').textContent = '设置已保存';
        setTimeout(() => { $('#pg-footer-text').textContent = '防护运行中'; }, 1500);
      }
    });
  }
}

function bindAllowToggle() {
  const btn = $('#pg-allow-toggle');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!currentHost) return;
    const allowedNow = btn.classList.contains('is-on');
    const res = await sendMessage({ type: 'pg:toggle-allowlist', host: currentHost, allowed: !allowedNow });
    if (res && res.ok) {
      renderAllowButton(res.allowed);
      $('#pg-footer-text').textContent = res.allowed ? '此站点已暂停防护' : '防护已恢复';
    }
  });
}

function bindRules() {
  const save = $('#pg-save-rules');
  if (!save) return;
  save.addEventListener('click', async () => {
    const allow = await sendMessage({ type: 'pg:set-allowlist', list: $('#pg-allowlist').value });
    const custom = await sendMessage({ type: 'pg:set-custom-rules', list: $('#pg-custom-rules').value });
    if ((allow && allow.ok) && (custom && custom.ok)) {
      const tip = $('#pg-save-tip');
      tip.hidden = false;
      setTimeout(() => { tip.hidden = true; }, 1800);
    }
  });
}

function bindMisc() {
  const clear = $('#pg-clear-log');
  if (clear) {
    clear.addEventListener('click', async () => {
      if (activeTabId === null) return;
      await sendMessage({ type: 'pg:reset-stats', tabId: activeTabId });
      renderStats({ total: 0, ads: 0, popups: 0, last: [] });
    });
  }
  const openExt = $('#pg-open-options');
  if (openExt) {
    openExt.addEventListener('click', () => {
      chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    });
  }
  const openIncog = $('#pg-open-incog');
  if (openIncog) {
    openIncog.addEventListener('click', () => {
      chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  bindTabs();
  bindSwitches();
  bindAllowToggle();
  bindRules();
  bindMisc();
  refresh();

  // Live refresh while popup is open
  setInterval(async () => {
    if (activeTabId === null) return;
    const res = await sendMessage({ type: 'pg:get-tab-info', tabId: activeTabId });
    if (res && res.stats) {
      renderStats(res.stats);
      $('#pg-badge').hidden = !(res.stats.total > 0);
      $('#pg-badge').textContent = res.stats.total || 0;
    }
  }, 1200);
});
