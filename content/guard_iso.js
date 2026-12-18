// PageGuard — isolated-world bridge (runs at document_start in every frame).
// Relays MAIN-world guard reports to the background, syncs settings into the
// MAIN world, and applies element-hiding (cosmetic) rules.

(() => {
  'use strict';
  if (globalThis.__PG_ISO_LOADED__) return;
  globalThis.__PG_ISO_LOADED__ = true;

  const api = (typeof browser !== 'undefined') ? browser : chrome;
  const IS_TOP = (() => { try { return window.top === window; } catch (e) { return false; } })();

  let host = '';
  try { host = location.hostname.toLowerCase(); } catch (e) { /* ignore */ }

  const DEFAULT_SETTINGS = {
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
  let settings = { ...DEFAULT_SETTINGS };

  function inAllowlist() {
    if (!host || !Array.isArray(settings.allowlist)) return false;
    for (const raw of settings.allowlist) {
      const d = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
      if (d && (host === d || host.endsWith('.' + d))) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------
  // Settings sync
  // ---------------------------------------------------------------------
  function pushSettings() {
    const cfg = {
      popupGuard: !!settings.popupGuard && !inAllowlist(),
      hijackGuard: !!settings.hijackGuard && !inAllowlist(),
    };
    try {
      window.postMessage({ __pg: 1, dir: 'to-main', cfg }, '*');
    } catch (e) { /* ignore */ }
    return cfg;
  }

  // Read settings directly from storage.local (no dependence on service worker
  // responsiveness) and react to changes live via storage.onChanged.
  function readSettingsFromStorage() {
    try {
      const p = chrome.storage.local.get(['settings']);
      if (p && typeof p.then === 'function') {
        p.then((data) => {
          if (data && data.settings) {
            settings = { ...DEFAULT_SETTINGS, ...data.settings };
            pushSettings();
            if (inAllowlist() || settings.cosmetic === false) clearCosmetic();
            else applyCosmetic();
          }
        }).catch(() => {});
      }
    } catch (e) { /* ignore */ }
  }
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) {
        settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
        pushSettings();
        if (inAllowlist() || settings.cosmetic === false) clearCosmetic();
        else applyCosmetic();
      }
    });
  } catch (e) { /* ignore */ }

  // Ask background for current settings (fallback)
  function pullSettings() {
    readSettingsFromStorage();
  }

  try {
    api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg) return false;
      if (msg.type === 'pg:settings') {
        settings = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
        pushSettings();
        if (inAllowlist() || !settings.cosmetic) clearCosmetic();
        else applyCosmetic();
        try { sendResponse({ ok: true }); } catch (e) { /* ignore */ }
      }
      return false;
    });
  } catch (e) { /* ignore */ }

  // ---------------------------------------------------------------------
  // MAIN <-> background event bridge
  // ---------------------------------------------------------------------
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__pg !== 1 || d.dir !== 'to-iso') return;
    try {
      api.runtime.sendMessage({
        type: 'pg:event',
        kind: d.kind,
        detail: d.detail,
        host,
        frameTop: IS_TOP,
        url: (location.href || '').slice(0, 400),
        ts: Date.now(),
      });
    } catch (err) { /* ignore */ }
  }, false);

  pushSettings();
  // NOTE: initial cosmetic bootstrap is at the end of this file so that all
  // cosmetic state (const/let below) is initialized first.

  // ---------------------------------------------------------------------
  // Cosmetic filtering (element hiding)
  // ---------------------------------------------------------------------
  const STYLE_ID = 'pg-cosmetic-style';
  let applied = false;
  let applyPromise = null;

  function fnv1a(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function hostSuffixes(h) {
    const out = [h];
    let i = h.indexOf('.');
    while (i > 0) { out.push(h.slice(i + 1)); i = h.indexOf('.', i + 1); }
    return out;
  }

  let lastCss = '';

  function styleParent() {
    // Append to documentElement so the style lands after <head> content
    // (same-specificity rules: later document order wins).
    return document.body || document.head || document.documentElement || null;
  }

  let domReadyHooked = false;
  function hookDomReady() {
    if (domReadyHooked) return;
    domReadyHooked = true;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        ensureStyleLast();
        // Also re-assert shortly after to beat late page style appends
        setTimeout(ensureStyleLast, 250);
      }, { once: true });
    }
  }

  function writeStyle(css) {
    lastCss = css;
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      const parent = styleParent();
      if (!parent) { hookDomReady(); return false; }
      el = document.createElement('style');
      el.id = STYLE_ID;
      el.setAttribute('data-pg', 'cosmetic');
      try { parent.appendChild(el); } catch (e) { return false; }
      hookDomReady();
    }
    if (el.textContent !== css) el.textContent = css;
    return true;
  }

  function ensureStyleLast() {
    if (!lastCss) return;
    const el = document.getElementById(STYLE_ID);
    const parent = styleParent();
    if (!parent) return;
    if (!el) {
      writeStyle(lastCss);
      return;
    }
    // Move to the end so it comes after page styles
    if (el.parentNode !== parent) {
      try { parent.appendChild(el); } catch (e) { /* ignore */ }
    }
  }

  function clearCosmetic() {
    const el = document.getElementById(STYLE_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    lastCss = '';
    applied = false;
    // Also undo procedural hiding applied via inline styles
    try {
      document.querySelectorAll('[data-pg-hidden]').forEach((n) => {
        n.style.removeProperty('display');
        n.removeAttribute('data-pg-hidden');
      });
    } catch (e) { /* ignore */ }
  }

  function buildCssFor(entry, exceptions, out) {
    if (!entry) return;
    if (entry.s) {
      for (const sel of entry.s) {
        if (!exceptions || !exceptions.has(sel)) out.push(sel + '{display:none !important}');
      }
    }
    if (entry.st) {
      for (const sel of Object.keys(entry.st)) {
        if (!exceptions || !exceptions.has(sel)) out.push(sel + '{' + entry.st[sel] + '}');
      }
    }
    if (entry.rm) {
      for (const sel of entry.rm) {
        if (!exceptions || !exceptions.has(sel)) out.push(sel + '{display:none !important}');
      }
    }
  }

  function collectWild(wild, h) {
    const out = [];
    for (const pat of Object.keys(wild)) {
      if (pat.indexOf('*') < 0) {
        if (h === pat) out.push(wild[pat]);
        continue;
      }
      // convert wildcard pattern to regex, escape the rest
      const rx = new RegExp('^' + pat.split('*').map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      if (rx.test(h)) out.push(wild[pat]);
    }
    return out;
  }

  async function loadJson(path) {
    const res = await fetch(api.runtime.getURL(path));
    return res.json();
  }

  function applyCosmetic() {
    if (applied) return Promise.resolve();
    if (applyPromise) return applyPromise;
    if (!host || inAllowlist()) return Promise.resolve();

    applyPromise = (async () => {
      try {
        const meta = await loadJson('cosmetic/meta.json');
        const suffixes = hostSuffixes(host);
        if ((meta.ehide || []).some(d => suffixes.includes(d))) { applied = true; return; }
        const isGh = (meta.ghide || []).some(d => suffixes.includes(d));

        const idx = fnv1a(host) % meta.shards;
        const [shard, generic, wild] = await Promise.all([
          loadJson('cosmetic/shard_' + idx + '.json'),
          loadJson('cosmetic/generic.json'),
          loadJson('cosmetic/wild.json'),
        ]);

        const exceptions = new Set();
        const metaEx = meta.domExOnly || {};
        const entries = [];
        const up = [];
        const tx = [];
        for (const suf of suffixes) {
          if (Object.prototype.hasOwnProperty.call(shard, suf)) {
            const e = shard[suf];
            if (e.ex) for (const x of e.ex) exceptions.add(x);
            if (e.s && e.s.length || e.st && Object.keys(e.st).length || e.rm && e.rm.length) entries.push(e);
            if (e.up) up.push(...e.up);
            if (e.tx) tx.push(...e.tx);
          }
          if (Object.prototype.hasOwnProperty.call(metaEx, suf)) {
            for (const x of metaEx[suf]) exceptions.add(x);
          }
        }
        const wildEntries = collectWild(wild, host);
        for (const e of wildEntries) {
          if (e.up) up.push(...e.up);
          if (e.tx) tx.push(...e.tx);
        }

        const cssParts = [];
        for (const e of entries) buildCssFor(e, exceptions, cssParts);
        for (const e of wildEntries) buildCssFor(e, exceptions, cssParts);
        if (!isGh) {
          // Generic rules apply to all sites, except selectors excepted for this domain
          buildCssFor(generic, exceptions, cssParts);
        }

        const css = cssParts.join('\n');
        // Re-check settings after async loads: the allowlist/cosmetic toggle may
        // have arrived from storage while the data files were being fetched.
        if (inAllowlist() || settings.cosmetic === false) {
          applied = false;
          return;
        }
        if (css) writeStyle(css);
        applied = true;

        if (up.length || tx.length) scheduleExtended(up, tx);

        try {
          api.runtime.sendMessage({ type: 'pg:cosmetic-applied', host, rules: cssParts.length });
        } catch (e) { /* ignore */ }
      } catch (e) {
        // Data files missing: ignore
      } finally {
        applyPromise = null;
      }
    })();
    return applyPromise;
  }

  // Procedural rules: :upward(n) and :has-text(...) / :contains(...)
  let extUp = null, extTx = null, extTimer = 0;
  function applyExtendedOnce() {
    if (!extUp) return;
    for (const [sel, n] of extUp) {
      try {
        document.querySelectorAll(sel).forEach(el => {
          let p = el;
          for (let i = 0; i < n && p; i++) p = p.parentElement;
          if (p && p.nodeType === 1) p.style.setProperty('display', 'none', 'important');
        });
      } catch (e) { /* ignore */ }
    }
    for (const [sel, arg] of extTx) {
      try {
        let rx;
        if (arg.startsWith('/') && arg.lastIndexOf('/') > 0) {
          const last = arg.lastIndexOf('/');
          try { rx = new RegExp(arg.slice(1, last), arg.slice(last + 1)); }
          catch (e) { rx = null; }
        } else {
          rx = new RegExp(arg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        }
        if (!rx) continue;
        document.querySelectorAll(sel).forEach(el => {
          if (rx.test(el.textContent || '')) el.style.setProperty('display', 'none', 'important');
        });
      } catch (e) { /* ignore */ }
    }
  }

  function scheduleExtended(up, tx) {
    extUp = up; extTx = tx;
    const run = () => { try { applyExtendedOnce(); } catch (e) { /* ignore */ } };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => setTimeout(run, 250), { once: true });
    } else {
      setTimeout(run, 250);
    }
    try {
      const mo = new MutationObserver(() => {
        if (extTimer) return;
        extTimer = setTimeout(() => { extTimer = 0; run(); }, 1500);
      });
      if (document.documentElement) mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------
  // Cosmetic bootstrap (initial hide with default settings, then sync real
  // settings from storage.local which may disable it or allowlist the site).
  // ---------------------------------------------------------------------
  if (!inAllowlist() && settings.cosmetic !== false) applyCosmetic();
  pullSettings();
})();
