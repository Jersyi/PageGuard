// PageGuard — MAIN-world guard (runs at document_start, before page scripts).
// Preceded by either content/guard_top_data.js (top frame) or content/guard_sub_data.js (all frames).
(() => {
  if (globalThis.__PG_GUARD_LOADED__) return;
  globalThis.__PG_GUARD_LOADED__ = true;

  const D = globalThis.__PG_DATA__ || { popupHosts: [], popupAllow: [], adHosts: [], topDomains: [] };

  // Settings default to enabled at document_start; the isolated world syncs
  // the user's real settings right after (see 'to-main' message below).
  const CFG = {
    popupGuard: true,
    hijackGuard: true,
  };

  const POPUP_HOSTS = new Set(D.popupHosts || []);
  const POPUP_ALLOW = new Set(D.popupAllow || []);
  const AD_HOSTS = new Set(D.adHosts || []);
  const TOP_DOMAINS = new Set(D.topDomains || []);

  const IS_TOP = (() => { try { return window.top === window; } catch (e) { return false; } })();
  const LOC = (() => { try { return new URL(location.href); } catch (e) { return null; } })();
  const CUR_HOST = LOC ? LOC.hostname.toLowerCase() : '';

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------
  function hostMatches(host, set) {
    if (!host) return false;
    if (set.has(host)) return true;
    let i = host.indexOf('.');
    while (i > 0) {
      const parent = host.slice(i + 1);
      if (set.has(parent)) return true;
      i = host.indexOf('.', i + 1);
    }
    return false;
  }

  function isTopDomain(host) {
    return hostMatches(host, TOP_DOMAINS);
  }

  function isIpHost(host) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(':') >= 0 || /^\[.*\]$/.test(host);
  }

  function siteOf(host) {
    const parts = (host || '').split('.');
    if (parts.length <= 2) return host;
    if (isIpHost(host)) return host;
    const n = parts.length;
    if (parts[n - 1].length === 2 && /^(com|net|org|gov|edu|ac|co|or|ne|go)$/.test(parts[n - 2])) {
      return parts[n - 3] + '.' + parts[n - 2] + '.' + parts[n - 1];
    }
    return parts[n - 2] + '.' + parts[n - 1];
  }

  function sameSite(a, b) {
    a = (a || '').toLowerCase();
    b = (b || '').toLowerCase();
    if (!a || !b) return true;
    return a === b || siteOf(a) === siteOf(b);
  }

  function parseHttpUrl(urlStr) {
    try {
      const u = new URL(String(urlStr), location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u;
    } catch (e) {
      return null;
    }
  }

  function hostInPopupList(host) {
    if (!host) return false;
    if (isTopDomain(host)) return false;
    return hostMatches(host, POPUP_HOSTS);
  }

  // Ad/clickunder hosts: block window.open and scripted main_frame jumps to
  // known ad networks even when a user gesture is present (click-triggered
  // popunder/clickunder ads open a new tab on click).
  function hostInAdList(host) {
    if (!host) return false;
    return hostMatches(host, AD_HOSTS);
  }

  function isAllowedPopupTarget(host) {
    return hostMatches(host, POPUP_ALLOW);
  }

  // ---------------------------------------------------------------------
  // Messaging to isolated world
  // ---------------------------------------------------------------------
  function report(kind, detail) {
    try {
      window.postMessage({ __pg: 1, dir: 'to-iso', kind, detail: detail || null }, '*');
    } catch (e) { /* ignore */ }
  }

  // Receive settings / host info from isolated world
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__pg !== 1 || d.dir !== 'to-main') return;
    if (d.cfg && typeof d.cfg === 'object') {
      if (typeof d.cfg.popupGuard === 'boolean') CFG.popupGuard = d.cfg.popupGuard;
      if (typeof d.cfg.hijackGuard === 'boolean') CFG.hijackGuard = d.cfg.hijackGuard;
    }
  }, false);

  // ---------------------------------------------------------------------
  // Trusted gesture tracking
  // ---------------------------------------------------------------------
  let lastGesture = 0;
  let lastGestureReport = 0;

  function onGesture(e) {
    if (e.isTrusted === false) return;
    const now = Date.now();
    lastGesture = now;
    if (now - lastGestureReport > 300) {
      lastGestureReport = now;
      report('gesture', { top: IS_TOP });
    }
    if (e.type === 'click') checkClick(e);
  }
  for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'click']) {
    window.addEventListener(ev, onGesture, true);
  }

  function hasRecentGesture(ms = 1200) {
    return (Date.now() - lastGesture) < ms;
  }

  // ---------------------------------------------------------------------
  // Navigation guard
  // ---------------------------------------------------------------------
  function looksLikeAuthHost(host) {
    return /(^|\.)(accounts|login|auth|sso|signin|oauth|id|passport|account|cas)\./.test(host) ||
      /(^|\.)(accounts|login|auth|sso|signin|oauth|passport)\./.test(host);
  }

  function decideNavigation({ dest, userInitiated, formData, sameDoc }) {
    if (!dest || sameDoc) return null;
    const destHost = dest.hostname.toLowerCase();
    const crossSite = !sameSite(destHost, CUR_HOST);

    // 1. Popup / popunder domain guard
    if (CFG.popupGuard && hostInPopupList(destHost) && !isAllowedPopupTarget(destHost)) {
      if (userInitiated) return null; // user deliberately clicked a link
      return 'popup-host';
    }

    // 1b. Clickunder/popunder ad networks: block scripted main_frame jumps to
    // known ad hosts (click-triggered new-tab ads land here).
    if (CFG.popupGuard && hostInAdList(destHost) && !isAllowedPopupTarget(destHost)) {
      if (userInitiated) return null; // user deliberately clicked a link
      return 'ad-host';
    }

    if (CFG.hijackGuard && crossSite) {
      // 2. Script / timer / meta-refresh driven cross-site jumps without any gesture
      if (!userInitiated && !formData) {
        if (hasRecentGesture(6000) && isTopDomain(CUR_HOST) && isTopDomain(destHost)) return null;
        if (looksLikeAuthHost(destHost)) return null;
        return 'forced-redirect';
      }
      // 3. Auto-submitted form to another site (hidden form spam)
      if (!userInitiated && formData && !hasRecentGesture()) {
        return 'auto-form';
      }
    }
    return null;
  }

  if (window.navigation && typeof window.navigation.addEventListener === 'function') {
    try {
      window.navigation.addEventListener('navigate', (e) => {
        let dest = null;
        try { dest = new URL(e.destination.url); } catch (err) { return; }
        if (dest.protocol !== 'http:' && dest.protocol !== 'https:') return;
        const sameDoc = e.destination.sameDocument || e.hashChange;
        const reason = decideNavigation({
          dest,
          userInitiated: e.userInitiated,
          formData: !!e.formData,
          sameDoc,
        });
        if (reason && e.cancelable) {
          e.preventDefault();
          try { e.stopImmediatePropagation(); } catch (err) { /* ignore */ }
          report('blocked-nav', { reason, dest: dest.href, src: location.href, top: IS_TOP, navType: e.navigationType });
        }
      }, true);
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------------
  // window.open guard
  // ---------------------------------------------------------------------
  let openWindowStart = 0;
  let opensInWindow = 0;
  const origOpen = window.open;
  if (typeof origOpen === 'function') {
    window.open = function (url, target, features) {
      const now = Date.now();
      if (now - openWindowStart > 1000) { openWindowStart = now; opensInWindow = 0; }
      opensInWindow++;

      let u = null;
      if (url !== undefined && url !== null && String(url) !== '') {
        u = parseHttpUrl(String(url));
      }
      const destHost = u ? u.hostname.toLowerCase() : '';
      const userActive = !!(navigator.userActivation && navigator.userActivation.isActive);
      const recent = hasRecentGesture();
      let verdict = null;

      if (CFG.popupGuard) {
        if (destHost && hostInPopupList(destHost) && !isAllowedPopupTarget(destHost)) {
          verdict = 'popup-host';
        }
        // Clickunder/popunder ad networks: block window.open even when the
        // user just clicked (the ad opens a new tab on click).
        if (!verdict && destHost && hostInAdList(destHost) && !isAllowedPopupTarget(destHost)) {
          verdict = 'ad-host';
        }
        if (!verdict && destHost && !sameSite(destHost, CUR_HOST) && !userActive && !recent) {
          if (!isTopDomain(destHost) || !isTopDomain(CUR_HOST)) verdict = 'popup-no-gesture';
        }
        if (!verdict && opensInWindow > 2) verdict = 'popup-burst';
      }

      if (verdict) {
        report('blocked-window', { reason: verdict, url: u ? u.href : String(url || ''), src: location.href, top: IS_TOP, userActive, recent });
        return null;
      }
      if (userActive || recent) report('window-open', { url: u ? u.href : String(url || ''), top: IS_TOP });
      try { return origOpen.apply(this, arguments); } catch (e) { return null; }
    };
  }

  // ---------------------------------------------------------------------
  // Click guard: invisible full-screen overlay traps & ad click hijacks
  // ---------------------------------------------------------------------
  function describe(el) {
    try {
      let cls = '';
      if (el.className && typeof el.className === 'string') cls = '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
      return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls;
    } catch (e) { return '?'; }
  }

  function getRect(el) {
    try {
      const r = el.getBoundingClientRect();
      return { w: r.width || el.offsetWidth || 0, h: r.height || el.offsetHeight || 0 };
    } catch (e) { return null; }
  }

  function isInvisibleOverlay(el) {
    try {
      if (!el || el.nodeType !== 1) return null;
      const cs = getComputedStyle(el);
      const pos = cs.position;
      if (pos !== 'fixed' && pos !== 'absolute') return null;
      if (cs.pointerEvents === 'none') return null;
      const r = getRect(el);
      if (!r) return null;
      const vw = Math.max(window.innerWidth, document.documentElement.clientWidth || 0);
      const vh = Math.max(window.innerHeight, document.documentElement.clientHeight || 0);
      if (vw < 200 || vh < 200) return null;
      const area = r.w * r.h;
      if (area < vw * vh * 0.45) return null;
      const bg = cs.backgroundColor || '';
      let alpha = 1;
      const m = bg.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const parts = m[1].split(',');
        alpha = parts.length >= 4 ? parseFloat(parts[3]) : 1;
      } else if (bg === 'transparent') alpha = 0;
      const hasBgImage = cs.backgroundImage && cs.backgroundImage !== 'none';
      const hasBorder = cs.borderStyle && cs.borderStyle !== 'none' && parseFloat(cs.borderWidth || '0') > 0;
      const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
      const hasText = (el.textContent || '').trim().length > 2;
      const z = parseInt(cs.zIndex, 10);
      if (isNaN(z)) return null;
      if (alpha < 0.12 && !hasBgImage && !hasBorder && !hasShadow && !hasText) {
        return { z, areaRatio: area / (vw * vh) };
      }
      return null;
    } catch (e) { return null; }
  }

  const AD_URL_RE = /(?:doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google\.|adnxs\.com|popads\.net|popcash\.net|onclickads\.net|adsterra\.com|propellerads\.com|mgid\.com|taboola\.com|outbrain\.com|revcontent\.com|clickadu\.com|exoclick\.com|juicyads\.com|trafficjunky\.(?:com|net)|adcash\.com|popunder)/i;

  function looksLikeAdElement(el) {
    try {
      const href = el.getAttribute && (el.getAttribute('href') || el.getAttribute('data-href') || el.getAttribute('data-url') || '');
      const onClick = el.getAttribute && (el.getAttribute('onclick') || '');
      const idc = ((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '')).toLowerCase();
      if (/(^|[^a-z])(ad|ads|advert|advertisement|sponsor|sponsored|promo|popup|popunder|click-?track)([^a-z]|$)/.test(idc)) return true;
      if (href && AD_URL_RE.test(href)) return true;
      if (/location\s*\.\s*(href|assign|replace)|window\s*\.\s*open|top\s*\.\s*location/.test(onClick)) return true;
      return false;
    } catch (e) { return false; }
  }

  function checkClick(e) {
    if (e.isTrusted === false || !CFG.hijackGuard) return;
    const t = e.target;
    if (!t || t.nodeType !== 1) return;
    const chain = [];
    let el = t;
    for (let i = 0; el && i < 6; i++) { chain.push(el); el = el.parentElement; }

    for (const c of chain) {
      const ov = isInvisibleOverlay(c);
      if (ov) {
        e.preventDefault();
        e.stopImmediatePropagation();
        try { c.style.setProperty('pointer-events', 'none', 'important'); } catch (err) { /* ignore */ }
        report('blocked-click', { reason: looksLikeAdElement(c) || c.tagName === 'A' ? 'ad-overlay' : 'invisible-overlay', src: location.href, target: describe(c), top: IS_TOP });
        return;
      }
    }
    const first = chain[0];
    if (first.tagName === 'A') {
      const href = first.getAttribute('href') || '';
      if (href && AD_URL_RE.test(href)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        report('blocked-click', { reason: 'ad-link', href: href.slice(0, 300), src: location.href, top: IS_TOP });
      }
    }
  }

  // Programmatic .click() on ad-looking links
  const origClick = HTMLElement.prototype.click;
  if (typeof origClick === 'function') {
    HTMLElement.prototype.click = function () {
      try {
        if (CFG.hijackGuard) {
          if (this.tagName === 'A' && looksLikeAdElement(this) && AD_URL_RE.test(this.getAttribute('href') || '')) {
            report('blocked-click', { reason: 'programmatic-ad-click', href: this.getAttribute('href') || '', src: location.href, top: IS_TOP });
            return undefined;
          }
          if (isInvisibleOverlay(this)) {
            report('blocked-click', { reason: 'programmatic-overlay-click', src: location.href, target: describe(this), top: IS_TOP });
            return undefined;
          }
        }
      } catch (e) { /* ignore */ }
      return origClick.apply(this, arguments);
    };
  }

  // Auto-disable obvious dynamically injected invisible overlays
  let scanScheduled = false;
  function scanOverlays() {
    if (!CFG.hijackGuard) return;
    try {
      const els = document.querySelectorAll('body > div, body > a, body > ins, body > iframe');
      for (const el of els) {
        const ov = isInvisibleOverlay(el);
        if (!ov) continue;
        const hasMedia = el.querySelector && el.querySelector('img,video,canvas,iframe,svg');
        if (!hasMedia && !(el.textContent || '').trim()) {
          report('blocked-overlay', { target: describe(el), src: location.href, top: IS_TOP });
          try {
            el.style.setProperty('display', 'none', 'important');
            el.style.setProperty('pointer-events', 'none', 'important');
          } catch (err) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }

  try {
    new MutationObserver(() => {
      if (scanScheduled) return;
      scanScheduled = true;
      setTimeout(() => { scanScheduled = false; scanOverlays(); }, 900);
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { /* ignore */ }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(scanOverlays, 1000), { once: true });
  }

  // Debug handle (non-enumerable)
  try {
    Object.defineProperty(window, '__PG__', {
      value: Object.freeze({
        version: '1.0.0',
        cfg: CFG,
        popupCount: POPUP_HOSTS.size,
        isPopupHost(h) { return hostInPopupList(String(h).toLowerCase()); },
        hasRecentGesture,
      }),
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (e) { /* ignore */ }
})();
