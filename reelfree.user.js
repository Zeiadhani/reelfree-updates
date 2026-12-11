// ==UserScript==
// @name         ReelFree
// @description  Instagram without the Reels doom-scroll. An hour of normal Instagram a day; after that, reels only one at a time from a friend's DM or an account you open.
// @version      1.15.0
// @match        https://www.instagram.com/*
// @match        https://instagram.com/*
// @run-at       document-start
// @inject-into  content
// @noframes
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const VERSION = '1.15.0';

  const CONFIG = {
    dailyReelMinutes: 60,  // minutes of reels a day with Instagram completely normal; then the limits switch on until midnight
    showReelTimer: true,   // show the time left while reels time is being counted
    resumeMinutes: 5,      // reopening Instagram within this many minutes returns to your last page (0 = off)
    hideFeedPosts: true,   // once limited, the home feed's posts are gone for the day (stories stay)
    hideFeedVideos: true,  // with hideFeedPosts off: once limited, blank video posts in the home feed too (on Instagram, feed videos are reels)
    showBadge: true,       // flash "ReelFree on" when Instagram loads, so you know the script is running
    fullscreen: true,      // hide the browser's toolbars on your first tap, where the browser allows it (Orion)
  };
  // The iPhone app sets its own values here before this script runs.
  if (typeof window === 'object' && window.__reelfreeConfig) Object.assign(CONFIG, window.__reelfreeConfig);

  // ---------------------------------------------------------------------------
  // Routes
  // ---------------------------------------------------------------------------

  const BASE = 'https://www.instagram.com';

  // First path segments that are Instagram pages, never usernames.
  const RESERVED = new Set([
    'about', 'accounts', 'api', 'ar', 'challenge', 'create', 'data', 'developer', 'direct',
    'directory', 'download', 'emails', 'explore', 'fxcal', 'graphql', 'legal', 'lite', 'nametag',
    'notifications', 'oauth', 'p', 'press', 'privacy', 'push', 'qp', 'reel', 'reels', 'session',
    'settings', 'static', 'stories', 'tv', 'web', 'your_activity',
  ]);
  const USERNAME = /^[A-Za-z0-9._]{1,30}$/;

  function classify(pathname) {
    const [a, b, c] = pathname.split('/').filter(Boolean);
    if (!a) return { type: 'home' };
    if (a === 'reels') return b ? { type: 'reel', id: b } : { type: 'reelsFeed' };
    if (a === 'reel' || a === 'tv') return b ? { type: 'reel', id: b } : { type: 'other' };
    if (a === 'direct') return { type: 'dm' };
    if (a === 'explore') {
      if (b === 'search') return { type: 'exploreSearch' };
      if (b === 'tags' || b === 'locations') return { type: 'tagOrLocation' };
      return { type: 'explore' };
    }
    if (a === 'stories') return { type: 'story' };
    if (a === 'p') return { type: 'post' };
    if (RESERVED.has(a) || !USERNAME.test(a)) return { type: 'other' };
    if (b === 'reel' && c) return { type: 'reel', id: c, owner: a };
    if (b === 'p' && c) return { type: 'post' };
    return { type: 'profile', user: a };
  }

  function contextFor(route, path) {
    switch (route.type) {
      case 'dm': return { kind: 'dm', url: path };
      case 'profile': return { kind: 'profile', user: route.user, url: path };
      case 'home': return { kind: 'home', url: '/' };
      default: return { kind: 'other', url: path };
    }
  }

  // ---------------------------------------------------------------------------
  // ReelGuard: once today's reels hour is used up, decides whether a reel may
  // be shown, based on where you came from. Reels are always one at a time:
  //   from a DM thread      -> only that reel, then back to the thread
  //   from an account page  -> only that reel, then back to the account's grid
  //   from a fresh tab      -> only that reel (a link someone sent you)
  //   from anywhere else    -> blocked, back to where you were
  // ---------------------------------------------------------------------------

  const ALLOW = Object.freeze({ action: 'allow' });
  const redirect = (to) => ({ action: 'redirect', to });

  class ReelGuard {
    constructor(saved) {
      this.ctx = (saved && saved.ctx) || null;         // last page that wasn't a reel
      this.session = (saved && saved.session) || null; // { mode, ids, returnUrl } while a reel is open
      this.played = 0;                                 // distinct reels seen playing (URL may not change)
    }

    toJSON() {
      return { ctx: this.ctx, session: this.session };
    }

    onUrl(href) {
      const path = new URL(href, BASE).pathname;
      const route = classify(path);
      if (route.type === 'reel') return this.onReel(route.id);
      this.session = null;
      if (route.type === 'reelsFeed') return redirect('/');
      this.ctx = contextFor(route, path);
      return ALLOW;
    }

    onReelPlayed() {
      if (!this.session) return ALLOW;
      this.played += 1;
      return this.enforce();
    }

    onReel(id) {
      if (this.session) {
        if (!this.session.ids.includes(id)) this.session.ids.push(id);
        return this.enforce();
      }
      const ctx = this.ctx;
      let returnUrl;
      if (!ctx) returnUrl = '/';
      else if (ctx.kind === 'dm') returnUrl = ctx.url;
      else if (ctx.kind === 'profile') returnUrl = `/${ctx.user}/`;
      else return redirect(ctx.url);
      this.session = { mode: 'single', ids: [id], returnUrl };
      this.played = 0;
      return ALLOW;
    }

    enforce() {
      const s = this.session;
      if (Math.max(s.ids.length, this.played) <= 1) return ALLOW;
      this.session = null;
      return redirect(s.returnUrl);
    }
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { CONFIG, classify, ReelGuard };
    return;
  }

  // ---------------------------------------------------------------------------
  // Page cleanup. Selectors use hrefs and aria labels, never Instagram's
  // generated class names, so they survive most redesigns. If something
  // reappears after an Instagram update, this is the place to fix it.
  // Every restriction applies only once today's reels hour is used up
  // (html[data-rf-limit]); before that, Instagram looks exactly as normal.
  // ---------------------------------------------------------------------------

  const RULES = {
    reelsNav: 'a[href="/reels/"], a[href$="instagram.com/reels/"]',
    appPrompts: 'a[href*="apps.apple.com"], a[href*="itunes.apple.com"], a[href^="instagram://"]',
    smartBanner: 'meta[name="apple-itunes-app"]',
    reelLink: 'a[href*="/reel/"]',
    // Anything inside a feed post that means it's a reel or video.
    reelPostHints: 'a[href*="/reel/"], video, svg[aria-label="Reel"], svg[aria-label="Clip"], svg[aria-label*="udio"]',
    dialog: '[role="dialog"]',
    scrollCandidates: 'main div, main section',
  };

  const LIMITED = 'html[data-rf-limit]';
  const FEED_GONE = 'html[data-rf-limit][data-rf-route="home"]';
  const OURS = '.rf-tabbar, .rf-badge, .rf-panel, .rf-timer, .rf-haptic, .rf-feed-done';  // ReelFree's own elements

  // Once the reels hour is used up, the home feed's posts are gone. They're
  // made invisible where they are (removing them makes Instagram's feed glitch
  // and keep loading more), and the page stays at the top: only the stories
  // and a note are left.
  const FEED_GONE_CSS = `
${FEED_GONE} article { visibility: hidden !important; pointer-events: none !important; }
${FEED_GONE}, ${FEED_GONE} body { overflow: hidden !important; overscroll-behavior: none !important; }
${FEED_GONE} .rf-feed-done { display: block; }
.rf-feed-done {
  display: none; position: fixed; left: 24px; right: 24px; top: 50%; transform: translateY(-50%);
  z-index: 1; pointer-events: none; text-align: center; white-space: pre-line;
  color: rgba(142, 142, 142, 0.95); font: 600 16px/1.4 -apple-system, system-ui, sans-serif;
}
.rf-feed-done small { display: block; margin-top: 6px; font-weight: 400; font-size: 14px; }`;

  // Video posts in the feed (on Instagram these are reels): the video is
  // blanked under a "Reel hidden" cover and paused from JS.
  const FEED_VIDEO_CSS = `
${LIMITED}[data-rf-route="home"] article video { visibility: hidden !important; }
${LIMITED}[data-rf-route="home"] article div:has(> video) { position: relative !important; }
${LIMITED}[data-rf-route="home"] article div:has(> video)::after {
  content: "Reel hidden"; position: absolute; inset: 0; z-index: 1;
  display: flex; align-items: center; justify-content: center; pointer-events: none;
  background: #121212; color: rgba(255, 255, 255, 0.6);
  font: 600 15px -apple-system, system-ui, sans-serif;
}`;

  // A whole reel post in the feed (creator, caption and buttons included) is
  // made invisible with a "Reel hidden" label in its place. It keeps its size,
  // so the feed never shifts.
  const REEL_POST_CSS = `
${LIMITED}[data-rf-route="home"] article.rf-reel-post { position: relative !important; pointer-events: none !important; }
${LIMITED}[data-rf-route="home"] article.rf-reel-post > * { visibility: hidden !important; }
${LIMITED}[data-rf-route="home"] article.rf-reel-post::after {
  content: "Reel hidden"; position: absolute; inset: 0; z-index: 1;
  display: flex; align-items: center; justify-content: center;
  color: rgba(142, 142, 142, 0.9); font: 600 15px -apple-system, system-ui, sans-serif;
}`;

  const CSS = `
${RULES.appPrompts} { display: none !important; }
${REEL_POST_CSS}
.rf-hidden { display: none !important; }

/* Reels tab */
${LIMITED} ${RULES.reelsNav}, ${LIMITED} .rf-reels-tab { display: none !important; }

/* Reels in the home feed are blanked where they are, never removed.
   Instagram lays its feed out from the posts' heights, so removing or
   collapsing posts makes it glitch, go blank and jump to the top. */
${LIMITED}[data-rf-route="home"] ${RULES.reelLink} { pointer-events: none !important; }
${LIMITED}[data-rf-route="home"] ${RULES.reelLink} img { visibility: hidden !important; }
${CONFIG.hideFeedVideos ? FEED_VIDEO_CSS : ''}
${CONFIG.hideFeedPosts ? FEED_GONE_CSS : ''}

/* Explore, hashtag and location grids. Search stays. */
${LIMITED}[data-rf-grid="off"] a[href*="/p/"],
${LIMITED}[data-rf-grid="off"] a[href*="/reel/"],
${LIMITED}[data-rf-grid="off"] div:has(> a[href*="/p/"]),
${LIMITED}[data-rf-grid="off"] div:has(> a[href*="/reel/"]) { display: none !important; }

/* One reel at a time: no scrolling on to more */
${LIMITED}[data-rf-single], ${LIMITED}[data-rf-single] body,
${LIMITED} .rf-locked { overflow: hidden !important; overscroll-behavior: none !important; }

.rf-badge {
  position: fixed; left: 50%; bottom: calc(env(safe-area-inset-bottom, 0px) + 72px);
  transform: translateX(-50%); z-index: 2147483647; pointer-events: none; max-width: 86vw;
  background: rgba(0, 0, 0, 0.8); color: #fff; border-radius: 999px; padding: 6px 12px;
  font: 600 13px -apple-system, system-ui, sans-serif; text-align: center;
}
.rf-timer {
  position: fixed; top: calc(env(safe-area-inset-top, 0px) + 8px); left: 50%; transform: translateX(-50%);
  z-index: 2147483646; pointer-events: none; opacity: 0; transition: opacity 0.3s;
  background: rgba(0, 0, 0, 0.65); color: #fff; border-radius: 999px; padding: 4px 10px;
  font: 600 12px -apple-system, system-ui, sans-serif; font-variant-numeric: tabular-nums;
}
.rf-timer.rf-timer-on { opacity: 1; }
.rf-panel {
  position: fixed; top: calc(env(safe-area-inset-top, 0px) + 4px); left: 8px; right: 8px;
  z-index: 2147483647; max-height: 45vh; overflow: auto; padding: 8px; border-radius: 8px;
  background: rgba(0, 0, 0, 0.88); color: #7CFC00; white-space: pre-wrap; word-break: break-all;
  font: 11px/1.4 ui-monospace, Menlo, monospace;
}

/* Bottom tab bar in the DM inbox: a copy of Instagram's own bar from another
   page, with its computed styles inlined, so it looks exactly the same. */
.rf-tabbar {
  position: fixed !important; left: 0 !important; right: 0 !important; bottom: 0 !important;
  z-index: 2147483000; margin: 0; padding-bottom: env(safe-area-inset-bottom, 0px);
}
.rf-tabbar a, .rf-tabbar [role="button"] { -webkit-tap-highlight-color: transparent; }
html[data-rf-tabbar] body {
  padding-bottom: calc(var(--rf-tabbar-height, 50px) + env(safe-area-inset-bottom, 0px)) !important;
}
/* Stand-in, only until Instagram's bar has been seen once */
.rf-tabbar-fallback {
  display: flex; align-items: stretch; background: #fff; color: #000;
  border-top: 0.5px solid rgba(0, 0, 0, 0.12);
}
.rf-tabbar-fallback[data-theme="dark"] { background: #000; color: #f5f5f5; border-top-color: rgba(255, 255, 255, 0.15); }
.rf-tabbar-fallback a { flex: 1 1 0; height: 50px; display: flex; align-items: center; justify-content: center; color: inherit !important; }
.rf-tabbar-fallback svg {
  width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 2;
  stroke-linecap: round; stroke-linejoin: round;
}
`;

  const STATE_KEY = 'reelfree:state';
  const LAST_KEY = 'reelfree:last';
  const LOOP_KEY = 'reelfree:redirects';
  const DEBUG_KEY = 'reelfree:debug';
  const REEL_TIME_KEY = 'reelfree:reelTime';

  const store = {
    get(area, key) {
      try { return JSON.parse(window[area].getItem(key)); } catch (_) { return null; }
    },
    set(area, key, value) {
      try { window[area].setItem(key, JSON.stringify(value)); } catch (_) { /* storage unavailable */ }
    },
  };

  // --- Error capture, so the status panel can show what went wrong ----------

  // Recent script activity, included in the debug report.
  const events = [];
  function log(type, detail) {
    events.push(`${new Date().toISOString().slice(11, 23)} ${type} ${detail || ''}`);
    if (events.length > 300) events.shift();
  }

  const errors = [];
  function report(err) {
    errors.push(String((err && err.message) || err));
    if (errors.length > 5) errors.shift();
    log('error', String((err && err.stack) || err).slice(0, 300));
  }
  const safe = (fn) => function (...args) {
    try { return fn.apply(this, args); } catch (err) { report(err); return undefined; }
  };

  // Visit instagram.com/#rfdebug to show the status panel; tap the panel to hide it.
  if (location.hash === '#rfdebug') store.set('sessionStorage', DEBUG_KEY, true);
  const debugOn = () => store.get('sessionStorage', DEBUG_KEY) === true;

  const guard = new ReelGuard(store.get('sessionStorage', STATE_KEY));
  const save = () => store.set('sessionStorage', STATE_KEY, guard);

  const style = document.createElement('style');
  style.textContent = CSS;
  const mountStyle = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };

  function showToast(text, ms = 3500) {
    if (!document.body) return;
    const toast = document.createElement('div');
    toast.className = 'rf-badge';
    toast.textContent = text;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), ms);
  }

  // --- Daily reels hour ----------------------------------------------------
  // Instagram is completely normal until you've spent CONFIG.dailyReelMinutes
  // watching reels today. Then the limits switch on until midnight. Time counts
  // while a reel page is open or a video is playing on screen, except in DMs
  // and stories.

  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function reelSecondsToday() {
    const saved = store.get('localStorage', REEL_TIME_KEY);
    return saved && saved.day === today() ? saved.seconds : 0;
  }

  const reelSecondsLeft = () => Math.max(0, CONFIG.dailyReelMinutes * 60 - reelSecondsToday());

  let limited = false;

  function isOnScreen(el) {
    const r = el.getBoundingClientRect();
    const visibleHeight = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return r.height > 0 && visibleHeight >= r.height * 0.5;
  }

  const videoPlaying = () => [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended && isOnScreen(v));

  // Only the one reel a friend sent you is free. Swiping on from it, whether
  // the address changes or the reel plays in an overlay inside the chat, counts.
  function watchingReels() {
    if (routeType === 'story') return false;
    if (routeType === 'dm') return dmPlays.size > 1 && videoPlaying();
    if (routeType === 'reel' && friendReelId !== null) {
      return classify(location.pathname).id !== friendReelId || reelPlays.size > 1;
    }
    if (routeType === 'reel' || routeType === 'reelsFeed') return true;
    return videoPlaying();
  }

  function tickReelTime() {
    updateLimit();
    if (limited || document.visibilityState !== 'visible' || !watchingReels()) {
      hideReelTimer();
      return;
    }
    const seconds = reelSecondsToday() + 1;
    store.set('localStorage', REEL_TIME_KEY, { day: today(), seconds });
    const left = Math.max(0, CONFIG.dailyReelMinutes * 60 - seconds);
    showReelTimer(left);
    if (left === 5 * 60) showToast('5 minutes of reels left today');
    if (left <= 0) {
      hideReelTimer(true);
      updateLimit();
    }
  }

  // The countdown pill, shown only while time is being counted. Its text is
  // updated in place, so the page-change observer isn't woken every second.
  let timer = null;
  let timerText = null;
  let timerIdleSince = 0;

  function showReelTimer(secondsLeft) {
    if (!CONFIG.showReelTimer || !document.body) return;
    if (!timer) {
      timer = document.createElement('div');
      timer.className = 'rf-timer';
      timerText = document.createTextNode('');
      timer.appendChild(timerText);
    }
    if (!timer.isConnected) document.body.appendChild(timer);
    const minutes = Math.floor(secondsLeft / 60);
    const seconds = String(secondsLeft % 60).padStart(2, '0');
    timerText.data = `Reels ${minutes}:${seconds} left`;
    timer.classList.add('rf-timer-on');
    timerIdleSince = 0;
  }

  // Fades out after 2 seconds of not counting (or straight away with `now`).
  function hideReelTimer(now = false) {
    if (!timer || !timer.classList.contains('rf-timer-on')) return;
    if (!timerIdleSince) timerIdleSince = Date.now();
    if (now || Date.now() - timerIdleSince >= 2000) timer.classList.remove('rf-timer-on');
  }

  // `announce` is false at page load, so the message only shows when the
  // limits switch on while you're using Instagram.
  function updateLimit(announce = true) {
    const now = reelSecondsLeft() === 0;
    if (now === limited) return;
    limited = now;
    const html = document.documentElement;
    if (limited) html.setAttribute('data-rf-limit', '');
    else html.removeAttribute('data-rf-limit');
    log('limit', limited ? "today's reels hour is used up" : 'reels hour available');
    if (limited) {
      if (announce) showToast("That's your hour of reels for today", 5000);
      lastHref = null;  // re-check the page you're on under the limits
      checkUrl();
    } else {
      document.querySelectorAll('.rf-locked').forEach((el) => el.classList.remove('rf-locked'));
    }
  }

  // Guard against redirect loops if Instagram ever bounces us back.
  function tooManyRedirects() {
    const now = Date.now();
    const recent = (store.get('sessionStorage', LOOP_KEY) || []).filter((t) => now - t < 5000);
    recent.push(now);
    store.set('sessionStorage', LOOP_KEY, recent);
    return recent.length > 3;
  }

  function act(decision) {
    if (decision.action !== 'redirect' || decision.to === location.pathname) return;
    if (!limited) return;  // reels hour still running: Instagram as normal
    if (tooManyRedirects()) {
      log('redirect-skipped', `loop guard, wanted ${redactPath(decision.to)}`);
      return;
    }
    log('redirect', redactPath(decision.to));
    location.replace(decision.to);
  }

  // --- "Resume where you left off" when reopening from the Home Screen -------

  const RESUMABLE = new Set(['dm', 'profile', 'post', 'exploreSearch']);

  function rememberLastPage(route) {
    if (RESUMABLE.has(route.type) || route.type === 'home') {
      store.set('localStorage', LAST_KEY, { path: location.pathname + location.search, t: Date.now() });
    }
  }

  function maybeResume() {
    if (!CONFIG.resumeMinutes || location.pathname !== '/' || location.hash) return false;
    const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    if (nav && nav.type !== 'navigate') return false; // reload or back/forward
    if (document.referrer.includes('instagram.com')) return false;
    const last = store.get('localStorage', LAST_KEY);
    if (!last || last.path === '/' || Date.now() - last.t > CONFIG.resumeMinutes * 60000) return false;
    location.replace(last.path);
    return true;
  }

  // --- Route tracking ------------------------------------------------------

  let lastHref = null;
  let routeType = null;
  let reelPlays = new Set();  // distinct reels played on a reel page
  let dmPlays = new Set();    // distinct full-screen videos played inside a DM thread
  let friendReelId = null;    // the reel opened from a chat, which doesn't use up reels time
  let lastPath = null;        // the page before this one
  let pageChanges = 0;        // counts address changes, so a late check knows you've moved on

  function isSingle() {
    return limited && routeType === 'reel' && guard.session !== null;
  }

  function applyRouteAttrs() {
    const html = document.documentElement;
    if (html.getAttribute('data-rf-route') !== routeType) html.setAttribute('data-rf-route', routeType);
    const gridOff = routeType === 'explore' || routeType === 'exploreSearch' || routeType === 'tagOrLocation';
    if (gridOff && !html.hasAttribute('data-rf-grid')) html.setAttribute('data-rf-grid', 'off');
    if (!gridOff && html.hasAttribute('data-rf-grid')) html.removeAttribute('data-rf-grid');
    if (limited && !html.hasAttribute('data-rf-limit')) html.setAttribute('data-rf-limit', '');
    if (isSingle()) {
      if (!html.hasAttribute('data-rf-single')) html.setAttribute('data-rf-single', '');
    } else if (html.hasAttribute('data-rf-single')) {
      html.removeAttribute('data-rf-single');
    }
    if (!feedGone()) feedClosed = false;
    if (!isSingle() && !feedGone()) {
      document.querySelectorAll('.rf-locked').forEach((el) => el.classList.remove('rf-locked'));
    }
  }

  // --- Home feed gone once the reels hour is used up -------------------------

  const feedGone = () => limited && CONFIG.hideFeedPosts && routeType === 'home';
  let feedClosed = false;  // already sent back to the top on this visit to Home
  let feedNote = null;

  function closeFeed() {
    if (!document.body) return;
    if (!feedNote) {
      feedNote = document.createElement('div');
      feedNote.className = 'rf-feed-done';
      feedNote.append('No more posts today');
      const detail = document.createElement('small');
      detail.textContent = 'Your reels hour is used up. Stories and messages still work.';
      feedNote.appendChild(detail);
    }
    if (!feedNote.isConnected) document.body.appendChild(feedNote);
    lockScrollers();
    for (const video of document.querySelectorAll('article video')) {
      if (video.paused) continue;
      soundChangedByUs.set(video, Date.now());
      video.muted = true;
      video.pause();
    }
    if (feedClosed) return;
    feedClosed = true;
    scrollTo(0, 0);
    document.querySelectorAll('.rf-locked').forEach((el) => { el.scrollTop = 0; });
    log('feed', 'posts gone for today');
  }

  function checkUrl() {
    const href = location.href;
    if (href === lastHref) return;
    lastHref = href;
    pageChanges += 1;
    const route = classify(location.pathname);
    if (route.type === 'reel' && routeType !== 'reel') reelPlays = new Set();
    // The reel a friend sent: the first one opened from inside a chat. Reels
    // reached from the inbox (like its Reels tab) aren't friends' reels.
    const cameFrom = lastPath || (routeType === null && guard.ctx ? guard.ctx.url : '');
    if (route.type !== 'reel') {
      friendReelId = null;
    } else if (routeType !== 'reel' && cameFrom.startsWith('/direct/t/')) {
      friendReelId = route.id;
    }
    lastPath = location.pathname;
    dmPlays = new Set();
    routeType = route.type;
    const decision = guard.onUrl(href);
    log('page', `${redactPath(location.pathname)} = ${route.type} -> ${decision.action}${limited ? '' : ' (reels hour)'}`);
    save();
    rememberLastPage(route);
    applyRouteAttrs();
    act(decision);
    scheduleTidy();
  }

  // Counts reels by playback too, in case a reel viewer swipes without changing the URL.
  function isFullScreenVideo(video, minHeight) {
    const r = video.getBoundingClientRect();
    const visible = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return r.height > innerHeight * minHeight && visible >= r.height * 0.6;
  }

  function onPlaying(event) {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement)) return;
    checkUrl();
    const key = video.currentSrc || video.src || video;
    const hidesFeedVideos = CONFIG.hideFeedPosts || CONFIG.hideFeedVideos;
    const hidden = routeType === 'home' && limited && hidesFeedVideos && video.closest('article');
    if (!hidden) fitSound(video);
    if (routeType === 'home' && hidesFeedVideos && video.closest('article')) {
      if (!limited) return;
      // Hidden feed posts shouldn't play sound behind their cover.
      soundChangedByUs.set(video, Date.now());
      video.muted = true;
      video.pause();
      return;
    }
    // Plays are tracked during the reels hour too, so reels time knows when
    // you've swiped past the reel a friend sent.
    if (routeType === 'dm') {
      // A reel opened from a DM as an overlay, without changing the URL:
      // the first one plays, swiping to a second reloads the chat.
      if (!isFullScreenVideo(video, 0.7)) return;
      dmPlays.add(key);
      if (!limited) return;
      log('dm-video', `full-screen video #${dmPlays.size} in a chat`);
      if (dmPlays.size > 1 && !tooManyRedirects()) {
        log('reload', 'second reel swiped to inside a chat');
        location.reload();
      }
      return;
    }
    if (routeType !== 'reel' || !isFullScreenVideo(video, 0.4) || reelPlays.has(key)) return;
    reelPlays.add(key);
    if (!limited) return;
    log('reel-played', `#${reelPlays.size}`);
    const decision = guard.onReelPlayed();
    save();
    act(decision);
  }

  // --- Sound follows the silent switch ---------------------------------------
  // Instagram's site starts every video muted. ReelFree's app (a page there may
  // turn sound on by itself) follows the phone's Ring/Silent switch instead:
  // with the ringer on, a video that starts playing muted gets Instagram's own
  // speaker button pressed, so its icon stays right, or is unmuted directly;
  // on silent, videos stay muted. Moving the switch mutes or unmutes the video
  // that's playing. Mute or unmute one yourself and the others follow your
  // choice until the switch moves (or you reopen the app); sound you turn on
  // yourself plays even on silent, like Instagram's app.
  //
  // While music or a podcast plays in another app, videos stay muted so it
  // keeps playing: the app is asked first (reelfreeAudio). Turning a video's
  // sound on yourself takes the sound, like Instagram's app: the music pauses.

  const MUTED_KEY = 'reelfree:muted';
  const SOUND_OFF_ICON = 'svg[aria-label="Audio is muted"]';
  const SOUND_ON_ICON = 'svg[aria-label="Audio is playing"]';
  const soundChangedByUs = new WeakMap();  // video -> when ReelFree last changed its sound
  let lastTap = { t: 0, target: null };
  let pressingSound = false;

  const inApp = () => !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.reelfreeBars);
  const userMuted = () => store.get('sessionStorage', MUTED_KEY) === true;
  const userUnmuted = () => store.get('sessionStorage', MUTED_KEY) === false;

  // Asks the app about sound: 'check' answers whether another app is playing
  // audio and whether the phone is on silent, 'take' takes the sound. Older
  // apps don't know; then sound is free to use.
  function askAudio(request) {
    const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.reelfreeAudio;
    const free = { otherAudio: false, silent: false };
    if (!handler) return Promise.resolve(free);
    try {
      return Promise.resolve(handler.postMessage(request)).then((reply) => reply || free, () => free);
    } catch (_) {
      return Promise.resolve(free);
    }
  }

  // The element holding this video and its controls, but no other video.
  function playerOf(video) {
    let player = null;
    for (let node = video.parentElement, i = 0; node && node !== document.body && i < 8; node = node.parentElement, i++) {
      if (node.querySelectorAll('video').length > 1) break;
      player = node;
    }
    return player;
  }

  // Turns a video's sound on or off with Instagram's speaker button, so its
  // icon (and Instagram's memory of sound on or off) stays right, or directly.
  // Returns whether the button was pressed.
  function setSound(video, on) {
    const player = playerOf(video);
    const icon = player && player.querySelector(on ? SOUND_OFF_ICON : SOUND_ON_ICON);
    const button = icon && icon.closest(NAV_ITEM);
    soundChangedByUs.set(video, Date.now());
    if (button) {
      pressingSound = true;
      try {
        button.click();
      } finally {
        pressingSound = false;
      }
    }
    if (video.muted === on) video.muted = !on;
    return !!button;
  }

  // A video started playing: sound on, unless the phone is on silent or
  // another app is playing audio.
  function fitSound(video) {
    if (!inApp()) return;
    if (!video.muted) {
      // Instagram remembered sound on. Fine, unless it wasn't you who just
      // pressed play and the phone is on silent or music is playing.
      if (Date.now() - lastTap.t < 800) return;
      askAudio('check').then(safe((reply) => {
        if (video.muted) return;
        if (reply.otherAudio) {
          setSound(video, false);
          log('sound', 'off: another app is playing audio');
        } else if (reply.silent && !userUnmuted()) {
          setSound(video, false);
          log('sound', 'off: the phone is on silent');
        }
      }));
      return;
    }
    if (userMuted()) return;
    if (video.getBoundingClientRect().height < innerHeight * 0.3) return;  // a small preview
    askAudio('check').then(safe((reply) => {
      if (reply.otherAudio) {
        log('sound', 'left off: another app is playing audio');
        return;
      }
      if (reply.silent && !userUnmuted()) {
        log('sound', 'left off: the phone is on silent');
        return;
      }
      if (!video.muted || video.paused || userMuted()) return;
      const pressed = setSound(video, true);
      log('sound', pressed ? "on, with Instagram's button" : 'on');
    }));
  }

  // Mutes every video. After one press of Instagram's button the others follow it.
  function quietAll() {
    let pressed = false;
    for (const video of document.querySelectorAll('video')) {
      if (video.muted) continue;
      if (pressed) {
        soundChangedByUs.set(video, Date.now());
        video.muted = true;
      } else {
        pressed = setSound(video, false);
      }
    }
  }

  // The app calls this when you come back while music is playing, before
  // videos resume.
  window.__reelfreeQuiet = safe(quietAll);

  // The app calls this when the Ring/Silent switch moves. Your earlier mute or
  // unmute no longer counts: the switch decides again.
  window.__reelfreeSilent = safe((silent) => {
    store.set('sessionStorage', MUTED_KEY, null);
    log('sound', silent ? 'phone switched to silent' : 'phone switched to ring');
    if (silent) {
      quietAll();
      return;
    }
    for (const video of document.querySelectorAll('video')) {
      if (video.muted && !video.paused && isOnScreen(video)) fitSound(video);
    }
  });

  function onTouchDown(event) {
    if (event.target instanceof Element) lastTap = { t: Date.now(), target: event.target };
  }

  // Your own taps on a speaker button.
  function onSoundTap(event) {
    if (pressingSound || !(event.target instanceof Element)) return;
    lastTap = { t: Date.now(), target: event.target };
    const button = event.target.closest(NAV_ITEM);
    if (!button) return;
    if (button.querySelector(SOUND_ON_ICON)) {
      store.set('sessionStorage', MUTED_KEY, true);
    } else if (button.querySelector(SOUND_OFF_ICON)) {
      store.set('sessionStorage', MUTED_KEY, false);
      askAudio('take');
    }
  }

  // A video muted or unmuted right after you touched it (tapping a reel mutes
  // it on Instagram) is your choice; changes ReelFree or Instagram make on
  // their own aren't.
  function onVolumeChange(event) {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement)) return;
    const now = Date.now();
    if (now - (soundChangedByUs.get(video) || 0) < 1000 || now - lastTap.t > 800) return;
    const player = playerOf(video);
    if (!player || !lastTap.target || !player.contains(lastTap.target)) return;
    store.set('sessionStorage', MUTED_KEY, video.muted);
    if (!video.muted) askAudio('take');
    log('sound', video.muted ? 'you muted it' : 'you turned it on');
  }

  // --- DOM cleanup ---------------------------------------------------------

  // Mark an element together with wrappers that exist only to hold it, so a
  // hidden nav item doesn't leave a gap.
  function markWithWrappers(selector, className) {
    for (const el of document.querySelectorAll(selector)) {
      let node = el;
      for (let i = 0; i < 3; i++) {
        const parent = node.parentElement;
        if (!parent || parent.children.length !== 1 || parent.matches('main, nav, header, footer, body, [role="navigation"]')) break;
        node = parent;
      }
      if (node !== el) node.classList.add(className);
    }
  }

  // Tapping a reel in the home feed does nothing (it would open the reel viewer).
  function blockFeedReelTap(event) {
    if (!limited || routeType !== 'home' || !(event.target instanceof Element)) return;
    if (!event.target.closest(RULES.reelLink)) return;
    event.preventDefault();
    event.stopPropagation();
    log('blocked', 'tap on a feed reel');
  }

  // Which post an article shows: the ID from its permalink, or '' while
  // Instagram hasn't filled it in yet.
  function postKey(article) {
    for (const link of article.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
      const match = /\/(?:p|reel)\/([^/?#]+)/.exec(link.getAttribute('href') || '');
      if (match) return match[1];
    }
    return '';
  }

  // Marks reel posts in the home feed so the CSS above hides all of them. A
  // mark stays even when Instagram unloads the post's video as it scrolls, so
  // the creator never flashes back. It's only removed if Instagram reuses the
  // element for a different post.
  function markReelPosts() {
    const hints = CONFIG.hideFeedVideos ? RULES.reelPostHints : RULES.reelLink;
    for (const article of document.querySelectorAll('article.rf-reel-post')) {
      const saved = article.getAttribute('data-rf-post');
      const key = postKey(article);
      if (saved && key && key !== saved) {
        article.classList.remove('rf-reel-post');
        article.removeAttribute('data-rf-post');
      } else if (key && !saved) {
        article.setAttribute('data-rf-post', key);
      }
    }
    for (const article of document.querySelectorAll('article:not(.rf-reel-post)')) {
      if (!article.querySelector(hints)) continue;
      article.classList.add('rf-reel-post');
      const key = postKey(article);
      if (key) article.setAttribute('data-rf-post', key);
    }
  }

  // A reel tapped on an account opens full screen, one reel at a time (the
  // guard sends you back to the account if you swipe to another).
  function openProfileReelFullScreen(event) {
    if (!limited || routeType !== 'profile' || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    let match = /\/reel\/([^/?#]+)/.exec(href);
    if (!match && link.querySelector('svg[aria-label="Clip"], svg[aria-label="Reel"], svg[aria-label="Reels"]')) {
      match = /\/p\/([^/?#]+)/.exec(href);
    }
    if (!match) return;
    event.preventDefault();
    event.stopPropagation();
    log('profile-reel', 'opening full screen');
    location.assign(`/reels/${match[1]}/`);
  }

  function lockScrollers() {
    for (const el of document.querySelectorAll(RULES.scrollCandidates)) {
      if (el.classList.contains('rf-locked') || el.closest(RULES.dialog)) continue;
      if (el.scrollHeight - el.clientHeight < 20) continue;
      const overflowY = getComputedStyle(el).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') el.classList.add('rf-locked');
    }
  }

  // --- Tab bar in the DM inbox --------------------------------------------
  // Instagram's mobile site drops its bottom bar in DMs. This puts back an
  // exact copy of the bar from another page: its elements with their computed
  // styles inlined, so colors, sizes and icons match. Messages is drawn as the
  // selected tab and the others as they look when not selected, and unread
  // counts are left out (a copy can't keep them up to date). Tapping a tab
  // switches page inside Instagram, without reloading. Chats keep the message
  // box at the bottom, like the app.

  const NAV_KEY = 'reelfree:navbar4';  // renamed to drop copies saved by older, looser detection
  const NAV_ITEM = 'a, button, [role="button"]';

  const SNAPSHOT_PROPS = [
    'display', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'gap',
    'justify-content', 'align-items', 'align-self', 'box-sizing', 'width', 'height', 'min-width',
    'min-height', 'max-width', 'max-height', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top-width',
    'border-top-style', 'border-top-color', 'border-right-width', 'border-right-style',
    'border-right-color', 'border-bottom-width', 'border-bottom-style', 'border-bottom-color',
    'border-left-width', 'border-left-style', 'border-left-color', 'border-radius', 'background-color',
    'color', 'fill', 'stroke', 'stroke-width', 'position', 'top', 'right', 'bottom', 'left', 'z-index',
    'overflow', 'font-family', 'font-size', 'font-weight', 'line-height', 'text-align', 'opacity',
    'visibility', 'object-fit', 'transform', 'cursor',
  ];

  // Instagram's own icons for the two tabs a copy can't show the right way:
  // Home not selected (a copy taken on Home shows it selected) and Messages
  // selected (Instagram never shows its bar in DMs).
  const HOME_ICON = '<path d="M9.005 16.545a2.997 2.997 0 0 1 2.997-2.997A2.997 2.997 0 0 1 15 16.545V22h7V11.543L12 2 2 11.543V22h7.005Z" style="fill:none;stroke:currentColor;stroke-linejoin:round;stroke-width:2px"></path>';
  const MESSAGES_SELECTED_ICON = '<path d="M22.91 2.388a.69.69 0 0 0-.597-.347l-20.625.002a.687.687 0 0 0-.482 1.178L7.26 9.16a.686.686 0 0 0 .778.128l7.612-3.657a.723.723 0 0 1 .937.248.688.688 0 0 1-.225.932l-7.144 4.52a.69.69 0 0 0-.3.743l2.102 8.692a.687.687 0 0 0 .566.518.655.655 0 0 0 .103.008.686.686 0 0 0 .59-.337L22.903 3.08a.688.688 0 0 0 .007-.692" style="fill:currentColor;stroke:none;fill-rule:evenodd"></path>';

  // Stand-in icons until Instagram's own bar has been seen once.
  const ICONS = {
    home: HOME_ICON,
    search: '<circle cx="10.5" cy="10.5" r="8.5"/><path d="M16.5 16.5 22 22"/>',
    messages: MESSAGES_SELECTED_ICON,
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  const FALLBACK_BAR = [
    `<a href="/" aria-label="Home">${icon('home')}</a>`,
    `<a href="/explore/search/" aria-label="Search">${icon('search')}</a>`,
    `<a href="/direct/inbox/" aria-label="Messages">${icon('messages')}</a>`,
  ].join('');

  function fragment(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content;
  }

  const MAX_BAR_HEIGHT = 150;
  const HOME_TAB = 'a[href="/"], svg[aria-label="Home"]';
  const OTHER_TAB = 'a[href^="/explore/"], a[href="/reels/"], a[href^="/direct/"]';

  // Only the tabs and what draws them: an element whose tabs, icons, pictures
  // and text are exactly the tab row's, with no text box. Anything more (a
  // comment box, a Follow button, a post's like/share row, a banner) means
  // it's part of the page around the bar.
  function onlyTabs(el, row) {
    if (el.querySelector('input, textarea, [contenteditable="true"]')) return false;
    if (navItems(el).length !== navItems(row).length) return false;
    if (el.querySelectorAll('svg, img').length !== row.querySelectorAll('svg, img').length) return false;
    return el.textContent.trim() === row.textContent.trim();
  }

  // Instagram's bottom bar: the row of tabs near the bottom of the screen
  // that holds Home, another tab page and 3+ tabs, plus the wrappers that
  // only give it its background and border. Nothing else along the bottom
  // edge ends up in the copy, even when it shares a container with the bar.
  function findInstagramNav() {
    for (const node of document.querySelectorAll(HOME_TAB)) {
      const home = node.closest(NAV_ITEM);
      if (!home || home.closest(OURS)) continue;
      const r = home.getBoundingClientRect();
      if (r.height === 0 || r.top < innerHeight - MAX_BAR_HEIGHT || r.top >= innerHeight) continue;
      let row = home.parentElement;
      for (; row && row !== document.body; row = row.parentElement) {
        if (row.getBoundingClientRect().height > MAX_BAR_HEIGHT) {
          row = null;
          break;
        }
        if (row.querySelector(OTHER_TAB) && navItems(row).length >= 3) break;
      }
      if (!row || row === document.body) continue;
      let bar = row;
      for (let parent = row.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (parent.getBoundingClientRect().height > MAX_BAR_HEIGHT || !onlyTabs(parent, row)) break;
        bar = parent;
      }
      const b = bar.getBoundingClientRect();
      if (b.width >= innerWidth * 0.6 && b.bottom >= innerHeight - 40) return bar;
    }
    return null;
  }

  function navItems(bar) {
    return [...bar.querySelectorAll(NAV_ITEM)].filter((el) => {
      const outer = el.parentElement && el.parentElement.closest(NAV_ITEM);
      if (outer && bar.contains(outer)) return false;
      return !!el.querySelector('svg, img');
    });
  }

  function navLabel(el) {
    const label = el.querySelector('svg[aria-label]');
    if (label) return label.getAttribute('aria-label');
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
    return el.querySelector('img') ? 'Profile' : '';
  }

  // A self-contained copy of an element: the same elements, each with its
  // computed style inlined and Instagram's classes removed. Unread counts and
  // dots are left out.
  function snapshot(el) {
    const copy = el.cloneNode(true);
    const sources = [el, ...el.querySelectorAll('*')];
    const targets = [copy, ...copy.querySelectorAll('*')];
    const badges = [];
    sources.forEach((node, i) => {
      const computed = getComputedStyle(node);
      const target = targets[i];
      target.removeAttribute('class');
      target.removeAttribute('id');
      target.setAttribute('style', SNAPSHOT_PROPS.map((p) => `${p}:${computed.getPropertyValue(p)}`).join(';'));
      if (i > 0 && isBadge(node, computed)) badges.push(target);
    });
    badges.forEach((badge) => badge.remove());
    return copy;
  }

  // An unread count or dot: something small, with no icon or picture in it,
  // that holds a number or is a colored spot laid over a tab.
  function isBadge(node, computed) {
    if (node.closest('svg') || node.matches('img') || node.querySelector('svg, img')) return false;
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.width > 32 || r.height > 32) return false;
    if (/^\d+\+?$/.test(node.textContent.trim())) return true;
    return computed.position === 'absolute' && rgbOf(node) !== null;
  }

  function snapshotBar(bar) {
    const copy = snapshot(bar);
    // The copy sits inside ReelFree's own fixed container.
    for (const prop of ['top', 'right', 'bottom', 'left', 'transform']) copy.style.setProperty(prop, 'auto');
    copy.style.setProperty('position', 'relative');
    copy.style.setProperty('width', '100%');
    copy.style.setProperty('transform', 'none');
    return copy.outerHTML;
  }

  // The bar's color: its own background, or the first one behind it.
  function solidBackground(el) {
    for (let node = el; node; node = node.parentElement) {
      const color = rgbOf(node);
      if (color) return color;
    }
    return pageColor();
  }

  const tabKey = (item) => item.getAttribute('href') || `label:${navLabel(item)}`;

  // Whether Instagram draws this tab as selected: it links the page you're on.
  function isCurrentTab(item) {
    const href = item.getAttribute('href');
    if (!href) return false;
    return href === '/' ? location.pathname === '/' : location.pathname.startsWith(href);
  }

  // The saved copy: { html, background, items }, where `items` holds each tab
  // as it looks when not selected. Read from storage only when it changed.
  let navCache = { raw: null, value: null };
  function savedNav() {
    let raw = null;
    try { raw = localStorage.getItem(NAV_KEY); } catch (_) { /* storage unavailable */ }
    if (raw !== navCache.raw) {
      let value = null;
      try { value = JSON.parse(raw); } catch (_) { /* damaged copy */ }
      navCache = { raw, value };
    }
    return navCache.value;
  }

  // Keep a copy of the bar, and of each tab while it isn't selected.
  // Pages whose bottom edge is Instagram's tab bar. Story and reel viewers are
  // excluded: their reply box and buttons along the bottom looked like a bar,
  // and a copy of the story viewer ended up in the DM inbox.
  const BAR_PAGES = new Set(['home', 'profile', 'explore', 'exploreSearch', 'tagOrLocation', 'post']);

  let navLearnedFor = null;
  function learnNav() {
    if (!BAR_PAGES.has(routeType) || navLearnedFor === location.pathname) return;
    const bar = findInstagramNav();
    if (!bar) return;
    navLearnedFor = location.pathname;
    const saved = savedNav();
    const items = Object.assign({}, saved && saved.items);
    for (const item of navItems(bar)) {
      if (!isCurrentTab(item)) items[tabKey(item)] = snapshot(item).outerHTML;
    }
    const next = JSON.stringify({ html: snapshotBar(bar), background: solidBackground(bar), items });
    if (next === navCache.raw) return;
    try { localStorage.setItem(NAV_KEY, next); } catch (_) { /* storage unavailable */ }
    log('tabbar', `copied ${navItems(bar).length} tabs from ${routeType}`);
  }

  // The tab's slot in the row: the outermost wrapper holding only this tab.
  function slotOf(item, items) {
    let node = item;
    while (node.parentElement && !items.some((other) => other !== item && node.parentElement.contains(other))) {
      node = node.parentElement;
    }
    return node;
  }

  function setIcon(item, html) {
    const svg = item.querySelector('svg');
    if (svg) svg.innerHTML = html;
  }

  // Messages, drawn as selected: Instagram's filled paper plane, or for any
  // other icon its shapes filled in, with lines cut through in the bar's color.
  function selectMessages(item, background) {
    const svg = item.querySelector('svg');
    if (!svg) return;
    if (svg.querySelector('polygon') && svg.querySelector('line')) {
      svg.innerHTML = MESSAGES_SELECTED_ICON;
      return;
    }
    for (const shape of svg.querySelectorAll('path, polygon, circle, ellipse, rect')) shape.style.setProperty('fill', 'currentColor');
    if (background) {
      for (const line of svg.querySelectorAll('line, polyline')) line.style.setProperty('stroke', `rgb(${background.join(',')})`);
    }
  }

  // A Messages tab for a bar that has none: another tab's slot, relinked,
  // placed before your profile picture.
  function addMessagesTab(bar) {
    const items = navItems(bar);
    const model = items.find((el) => el.getAttribute('href') && el.querySelector('svg') && !el.querySelector('img'));
    if (!model) return null;
    const slots = items.map((el) => slotOf(el, items));
    const copy = slotOf(model, items).cloneNode(true);
    const tab = copy.matches(NAV_ITEM) ? copy : copy.querySelector(NAV_ITEM);
    if (!tab) return null;
    tab.setAttribute('href', '/direct/inbox/');
    tab.removeAttribute('aria-label');
    const svg = tab.querySelector('svg');
    svg.setAttribute('aria-label', 'Messages');
    svg.innerHTML = MESSAGES_SELECTED_ICON;
    const profile = items.findIndex((el) => el.querySelector('img'));
    if (profile >= 0) slots[profile].before(copy);
    else slots[slots.length - 1].after(copy);
    // Share the row's width out again between one more tab.
    for (const slot of [...slots, copy]) {
      slot.style.setProperty('flex', '1 1 0');
      slot.style.setProperty('width', 'auto');
      slot.style.setProperty('min-width', '0');
    }
    if (copy.parentElement) copy.parentElement.style.setProperty('display', 'flex');
    return tab;
  }

  // The saved copy as the DM inbox shows it: every tab as it looks when not
  // selected, and Messages selected.
  function buildTabbar(saved) {
    const bar = fragment(saved.html).firstElementChild;
    if (!bar) return null;
    const learned = saved.items || {};
    let messages = null;
    for (const item of navItems(bar)) {
      let tab = item;
      const html = learned[tabKey(item)];
      const fresh = html && fragment(html).firstElementChild;
      if (fresh) {
        item.replaceWith(fresh);
        tab = fresh;
      } else if (item.getAttribute('href') === '/') {
        setIcon(item, HOME_ICON);
      }
      if ((tab.getAttribute('href') || '').startsWith('/direct/')) messages = tab;
    }
    if (messages) selectMessages(messages, saved.background);
    else addMessagesTab(bar);
    return bar;
  }

  function navSummary() {
    const saved = savedNav();
    if (!saved || !saved.html) return 'not copied yet (visit Home)';
    return `copied from Instagram, ${Object.keys(saved.items || {}).length} tabs seen unselected`;
  }

  // A tab that isn't a link (like New post) is opened by going Home and
  // tapping Instagram's own button there.
  let pendingNav = null;
  try {
    if (location.hash.startsWith('#rfnav=')) {
      pendingNav = { label: decodeURIComponent(location.hash.slice(7)), until: Date.now() + 8000 };
    }
  } catch (_) { /* malformed hash */ }

  function runPendingNav() {
    if (!pendingNav) return;
    if (Date.now() > pendingNav.until) {
      pendingNav = null;
      return;
    }
    const bar = findInstagramNav();
    const target = bar && navItems(bar).find((el) => navLabel(el) === pendingNav.label);
    if (!target) return;
    pendingNav = null;
    if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);
    target.click();
  }

  // Whether Instagram has left the DM inbox (its bar is back, or the chat list is gone).
  const leftInbox = () => !!findInstagramNav() || !document.querySelector('a[href^="/direct/t/"]');

  // Switch page the way Instagram's own links do, without reloading: change the
  // address and tell Instagram's router. If Instagram doesn't follow within
  // 1.5 seconds (and you haven't gone anywhere since), load the page normally.
  function spaNavigate(path, fallback = path, followed = leftInbox) {
    log('tab', redactPath(path));
    history.pushState(null, '', path);
    dispatchEvent(new PopStateEvent('popstate', { state: null }));
    checkUrl();
    const seen = pageChanges;
    setTimeout(safe(() => {
      if (pageChanges !== seen || followed()) return;
      log('tab', "Instagram didn't switch pages; loading normally");
      location.assign(fallback);
    }), 1500);
  }

  function onTabbarClick(event) {
    const item = event.target instanceof Element && event.target.closest(NAV_ITEM);
    if (!item || !tabbar || !tabbar.contains(item)) return;
    event.preventDefault();
    event.stopPropagation();
    const href = item.getAttribute('href');
    if (href) {
      spaNavigate(href);
    } else {
      const label = navLabel(item);
      pendingNav = { label, until: Date.now() + 8000 };
      spaNavigate('/', `/#rfnav=${encodeURIComponent(label)}`);
    }
  }

  function pageIsDark() {
    const color = pageColor();
    if (color) return 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2] < 128;
    return !!window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  }

  let tabbar = null;
  let tabbarSource = '';
  function renderTabbar() {
    const html = document.documentElement;
    const show = routeType === 'dm' && !location.pathname.startsWith('/direct/t/');
    if (!show) {
      if (tabbar) tabbar.remove();
      tabbar = null;
      if (html.hasAttribute('data-rf-tabbar')) html.removeAttribute('data-rf-tabbar');
      return;
    }
    if (!document.body) return;
    const saved = savedNav();
    const source = saved && saved.html ? navCache.raw : 'fallback';
    if (!tabbar || tabbarSource !== source) {
      if (tabbar) tabbar.remove();
      tabbar = document.createElement('div');
      tabbar.className = 'rf-tabbar';
      const bar = saved && saved.html ? buildTabbar(saved) : null;
      if (bar) {
        tabbar.append(bar);
        if (saved.background) tabbar.style.backgroundColor = `rgb(${saved.background.join(',')})`;
      } else {
        tabbar.classList.add('rf-tabbar-fallback');
        tabbar.append(fragment(FALLBACK_BAR));
      }
      tabbar.addEventListener('click', safe(onTabbarClick), true);
      tabbarSource = source;
    }
    if (!tabbar.isConnected) document.body.appendChild(tabbar);
    if (tabbar.classList.contains('rf-tabbar-fallback')) {
      const theme = pageIsDark() ? 'dark' : 'light';
      if (tabbar.getAttribute('data-theme') !== theme) tabbar.setAttribute('data-theme', theme);
    }
    const height = `${tabbar.offsetHeight || 50}px`;
    if (html.style.getPropertyValue('--rf-tabbar-height') !== height) html.style.setProperty('--rf-tabbar-height', height);
    if (!html.hasAttribute('data-rf-tabbar')) html.setAttribute('data-rf-tabbar', '');
  }

  // --- Haptics ---------------------------------------------------------------
  // A light tap when you touch a tab in the bottom bar. The iPhone app plays
  // it itself; in Safari (iOS 18 and newer), toggling a hidden switch makes the
  // same tick.

  function haptic() {
    const handlers = window.webkit && window.webkit.messageHandlers;
    if (handlers && handlers.reelfreeHaptic) {
      handlers.reelfreeHaptic.postMessage('tap');
      return;
    }
    const label = document.createElement('label');
    label.className = 'rf-haptic';
    label.setAttribute('aria-hidden', 'true');
    label.style.display = 'none';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.appendChild(input);
    (document.head || document.documentElement).appendChild(label);
    label.click();
    label.remove();
  }

  function onNavTap(event) {
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest(NAV_ITEM);
    if (!item) return;
    if (tabbar && tabbar.contains(item)) {
      haptic();
      return;
    }
    if (item.getBoundingClientRect().top < innerHeight - MAX_BAR_HEIGHT) return;
    const bar = findInstagramNav();
    if (bar && bar.contains(item)) haptic();
  }

  // --- Full screen ---------------------------------------------------------
  // Browsers only allow full screen from a tap, so this runs on every tap
  // until it's active (and again if something like the keyboard exits it).
  // Safari on iPhone doesn't offer this for pages, so there it does nothing.

  const fullscreenActive = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  function fullscreenRequest() {
    const root = document.documentElement;
    return root.requestFullscreen || root.webkitRequestFullscreen || null;
  }

  function goFullscreen() {
    const request = fullscreenRequest();
    if (!CONFIG.fullscreen || !request || fullscreenActive()) return;
    const result = request.call(document.documentElement);
    if (result && result.catch) result.catch(report);
  }

  // --- Colors for the app ----------------------------------------------------
  // The app paints the strips behind the status bar and the home indicator,
  // and the background shown while swiping back. This tells it the colors of
  // Instagram's own top and bottom bars and page, so they match.

  function rgbOf(el) {
    const rgba = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).map(Number);
    return rgba.length >= 3 && (rgba.length < 4 || rgba[3] > 0.5) ? rgba.slice(0, 3).map(Math.round) : null;
  }

  // The page's visible background: the first solid background behind the
  // middle of the screen, skipping posts and media. Instagram paints it on an
  // inner element, so <body> alone can be white while the page looks grey.
  // Only a page-sized container counts (full width, at least half the screen
  // tall), so message bubbles, loading placeholders and other small parts of
  // the page can't be mistaken for the background.
  function pageColor() {
    if (typeof document.elementFromPoint === 'function') {
      for (const y of [0.5, 0.35, 0.65]) {
        let el = document.elementFromPoint(innerWidth / 2, innerHeight * y);
        if (el && el.closest(OURS)) continue;
        for (; el; el = el.parentElement) {
          const r = el.getBoundingClientRect();
          if (r.width < innerWidth * 0.9 || r.height < innerHeight * 0.5) continue;
          const color = rgbOf(el);
          if (color) return color;
        }
      }
    }
    return (document.body && rgbOf(document.body)) || rgbOf(document.documentElement);
  }

  // The color of the fixed bar at this height, or the page background when
  // nothing fixed is there (so scrolling content never changes the color).
  function barColorAt(y) {
    let color = null;
    for (let el = document.elementFromPoint(innerWidth / 2, y); el; el = el.parentElement) {
      color = color || rgbOf(el);
      const position = getComputedStyle(el).position;
      if (position === 'fixed' || position === 'sticky') return color || pageColor();
    }
    return pageColor();
  }

  let lastBarColors = '';
  function reportBarColors() {
    const handlers = window.webkit && window.webkit.messageHandlers;
    const handler = handlers && handlers.reelfreeBars;
    if (!handler || !document.body) return;
    const colors = { top: barColorAt(1), bottom: barColorAt(innerHeight - 1), page: pageColor() };
    const key = JSON.stringify(colors);
    if (key === lastBarColors) return;
    lastBarColors = key;
    handler.postMessage(colors);
  }

  // --- New-message signals (iPhone app) -------------------------------------
  // When the page title, an unread counter or the inbox changes, Instagram has
  // probably received a message over its live connection. The app then checks
  // the inbox right away (only while it's in the background). Nothing about
  // the change itself is sent, only that something changed.

  let lastSignalKey = null;
  let lastSignalCheck = 0;
  let signalFollowUp = null;
  function watchMessageSignals() {
    const handlers = window.webkit && window.webkit.messageHandlers;
    const handler = handlers && handlers.reelfreeInstagramSignal;
    if (!handler) return;
    if (Date.now() - lastSignalCheck < 250) {
      // Look again shortly, so a change right after a look isn't missed.
      if (!signalFollowUp) {
        signalFollowUp = setTimeout(() => {
          signalFollowUp = null;
          safe(watchMessageSignals)();
        }, 300);
      }
      return;
    }
    lastSignalCheck = Date.now();
    const inbox = [...document.querySelectorAll('a[href^="/direct/"]')]
      .filter((a) => !a.closest(OURS))
      .map((a) => `${a.getAttribute('aria-label') || ''}${a.textContent.trim()}`)
      .join('|');
    const key = `${document.title}|${inbox}`;
    if (lastSignalKey !== null && key !== lastSignalKey) {
      const unread = unreadMessages();
      handler.postMessage(unread === null ? { reason: 'page changed' } : { reason: 'page changed', unread });
    }
    lastSignalKey = key;
  }

  // The number on Instagram's Messages tab (0 without one), or null when the
  // page doesn't show that tab. The app falls back on it for a notification
  // when it can't read the inbox.
  function unreadMessages() {
    const tabs = [...document.querySelectorAll('a[href^="/direct/inbox"]')].filter((a) => !a.closest(OURS));
    if (!tabs.length) return null;
    let unread = 0;
    for (const tab of tabs) {
      const digits = /\d+/.exec(tab.textContent || '');
      if (digits) unread = Math.max(unread, Number(digits[0]));
    }
    return unread;
  }

  // --- Debug report --------------------------------------------------------
  // The app builds this when you shake the phone. It describes the page's
  // layout and what the script did, with no text and no usernames, so problems
  // can be fixed against Instagram's real page.

  function redactPath(path) {
    const parts = String(path).split('/');
    return parts.map((part, i) => {
      if (i === 1 && part && !RESERVED.has(part) && USERNAME.test(part)) return '@user';
      if (i === 2 && parts[1] === 'stories' && part) return '@user';
      return part;
    }).join('/');
  }

  // Sudden jumps back up, and the page suddenly getting much shorter.
  const scrollTops = new WeakMap();
  let fingerDown = false;
  let lastPageHeight = 0;

  function onScroll(event) {
    const target = event.target === document ? (document.scrollingElement || document.documentElement) : event.target;
    if (!(target instanceof Element)) return;
    const top = target.scrollTop;
    const previous = scrollTops.get(target) || 0;
    scrollTops.set(target, top);
    if (previous - top > innerHeight * 1.5) {
      const where = target === document.scrollingElement ? 'page' : target.tagName.toLowerCase();
      log('jump', `${where} ${Math.round(previous)} -> ${Math.round(top)}, height ${target.scrollHeight}${fingerDown ? ', finger down' : ''}`);
    }
  }

  function trackPageHeight() {
    const height = document.documentElement.scrollHeight;
    if (lastPageHeight - height > innerHeight) log('shrink', `page height ${lastPageHeight} -> ${height}`);
    lastPageHeight = height;
  }

  function describeElement(el) {
    const bits = [el.tagName.toLowerCase()];
    const role = el.getAttribute('role');
    if (role) bits.push(`role=${role}`);
    const label = el.getAttribute('aria-label');
    if (label && label.length <= 40 && !label.includes("'s ")) bits.push(`label="${label}"`);
    const href = el.getAttribute('href');
    if (href) bits.push(`href=${redactPath(href.split('?')[0])}`);
    const rect = el.getBoundingClientRect();
    bits.push(`y=${Math.round(rect.top + scrollY)} h=${Math.round(rect.height)}`);
    const computed = getComputedStyle(el);
    if (computed.position !== 'static') bits.push(computed.position);
    if (computed.display === 'none') bits.push('display:none');
    if (computed.visibility === 'hidden') bits.push('hidden');
    if (computed.transform && computed.transform !== 'none') bits.push('transform');
    if (computed.overflowY === 'auto' || computed.overflowY === 'scroll') bits.push(`scroller(${Math.round(el.scrollTop)}/${el.scrollHeight})`);
    const ours = [...el.classList].filter((name) => name.startsWith('rf-'));
    if (ours.length) bits.push(ours.join(' '));
    if (el.children.length > 1) bits.push(`children=${el.children.length}`);
    return bits.join(' ');
  }

  function pageStructure(root) {
    const lines = [];
    const skip = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template']);
    let articles = 0;
    (function walk(el, depth) {
      if (lines.length >= 3000 || depth > 80) return;
      const tag = el.tagName.toLowerCase();
      if (skip.has(tag) || el.classList.contains('rf-panel')) return;
      // Wrappers with a single child are joined onto one line.
      let node = el;
      let line = describeElement(el);
      for (let i = 0; i < 8 && node.children.length === 1 && node.tagName.toLowerCase() !== 'svg'; i++) {
        node = node.children[0];
        line += ' > ' + describeElement(node);
      }
      lines.push('  '.repeat(Math.min(depth, 40)) + line);
      if (node.tagName.toLowerCase() === 'svg') return;
      if (node.tagName.toLowerCase() === 'article' && ++articles > 4) {
        lines.push('  '.repeat(Math.min(depth + 1, 40)) + '(post contents skipped)');
        return;
      }
      for (const child of node.children) walk(child, depth + 1);
    })(root, 0);
    if (lines.length >= 3000) lines.push('(truncated)');
    return lines;
  }

  function reelTimeSummary() {
    const minutes = Math.floor(reelSecondsToday() / 60);
    return limited
      ? `limits on (reels hour used: ${minutes} of ${CONFIG.dailyReelMinutes} min)`
      : `reels hour: ${minutes} of ${CONFIG.dailyReelMinutes} min used today`;
  }

  function buildReport() {
    const s = guard.session;
    return [
      `ReelFree debug report, script ${VERSION}`,
      `page ${redactPath(location.pathname)} (${routeType})`,
      `browser ${navigator.userAgent}`,
      `screen ${innerWidth}x${innerHeight}, scrolled ${Math.round(scrollY)} of ${document.documentElement.scrollHeight}`,
      reelTimeSummary(),
      `came from ${guard.ctx ? guard.ctx.kind : 'nothing'}; reel ${s ? 'open' : 'none open'}`,
      `DM tab bar: ${navSummary()}`,
      `errors ${errors.join(' | ') || 'none'}`,
      '',
      '--- recent activity ---',
      ...events,
      '',
      '--- page structure (no text, usernames removed) ---',
      ...(document.body ? pageStructure(document.body) : ['(no page yet)']),
    ].join('\n');
  }

  window.__reelfreeReport = () => safe(buildReport)() || `Report failed: ${errors.join(' | ')}`;

  // --- Status badge and debug panel ----------------------------------------

  let badgeShown = !CONFIG.showBadge;
  function showBadge() {
    if (badgeShown || !document.body) return;
    badgeShown = true;
    showToast('ReelFree on', 2500);
  }

  let panel = null;
  function renderPanel() {
    if (!debugOn()) {
      if (panel) panel.remove();
      panel = null;
      return;
    }
    if (!document.body) return;
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'rf-panel';
      panel.addEventListener('click', () => {
        store.set('sessionStorage', DEBUG_KEY, false);
        renderPanel();
      });
    }
    if (!panel.isConnected) document.body.appendChild(panel);
    const count = (selector) => document.querySelectorAll(selector).length;
    const s = guard.session;
    const navLinks = [...new Set([...document.querySelectorAll('a')]
      .filter((a) => a.querySelector('svg') && !a.closest('article'))
      .map((a) => {
        const label = a.querySelector('svg[aria-label]');
        return `${a.getAttribute('href')}${label ? ` (${label.getAttribute('aria-label')})` : ''}`;
      }))].slice(0, 14);
    const text = [
      `ReelFree ${VERSION} is running. Tap to close.`,
      reelTimeSummary(),
      `page: ${location.pathname} = ${routeType}`,
      `came from: ${guard.ctx ? `${guard.ctx.kind} ${guard.ctx.url}` : 'nothing yet'}`,
      `reel: ${s ? `open, exits to ${s.returnUrl}` : 'none open'}`,
      `page has: main ${count('main')}, article ${count('article')}, video ${count('video')}, reel links ${count('a[href*="/reel/"]')}, dialog ${count(RULES.dialog)}`,
      `icon links: ${navLinks.join(', ') || 'none'}`,
      `DM tab bar: ${navSummary()}`,
      `full screen: ${fullscreenRequest() ? (fullscreenActive() ? 'on' : 'available, tap to enter') : 'not supported here'}`,
      `errors: ${errors.length ? errors.join(' | ') : 'none'}`,
    ].join('\n');
    if (panel.textContent !== text) panel.textContent = text;
  }

  function tidy() {
    checkUrl();
    mountStyle();
    applyRouteAttrs();
    showBadge();
    document.querySelectorAll(RULES.smartBanner).forEach((el) => el.remove());
    markWithWrappers(RULES.reelsNav, 'rf-reels-tab');
    markWithWrappers(RULES.appPrompts, 'rf-hidden');
    if (isSingle()) lockScrollers();
    if (feedGone()) closeFeed();
    else if (limited && routeType === 'home') markReelPosts();
    if (routeType === 'dm' && dmPlays.size) {
      const viewerOpen = [...document.querySelectorAll('video')]
        .some((v) => v.getBoundingClientRect().height > innerHeight * 0.7);
      if (!viewerOpen) dmPlays = new Set();
    }
    if (routeType !== 'dm') {
      learnNav();
      runPendingNav();
    }
    renderTabbar();
    reportBarColors();
    trackPageHeight();
    renderPanel();
  }

  let tidyQueued = false;
  function scheduleTidy() {
    if (tidyQueued) return;
    tidyQueued = true;
    setTimeout(() => {
      tidyQueued = false;
      safe(tidy)();
    }, 120);
  }

  // --- Start ---------------------------------------------------------------

  function start() {
    if (maybeResume()) return;
    mountStyle();
    updateLimit(false);
    checkUrl();
    new MutationObserver(() => {
      scheduleTidy();
      safe(watchMessageSignals)();  // straight away, not after tidy's delay
    }).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('playing', safe(onPlaying), true);
    document.addEventListener('touchend', safe(goFullscreen), true);
    document.addEventListener('click', safe(goFullscreen), true);
    document.addEventListener('click', safe(blockFeedReelTap), true);
    document.addEventListener('click', safe(openProfileReelFullScreen), true);
    document.addEventListener('click', safe(onNavTap), true);
    document.addEventListener('click', safe(onSoundTap), true);
    document.addEventListener('volumechange', safe(onVolumeChange), true);
    addEventListener('pointerdown', safe(onTouchDown), { capture: true, passive: true });
    addEventListener('scroll', safe(onScroll), { capture: true, passive: true });
    addEventListener('touchstart', () => { fingerDown = true; }, { capture: true, passive: true });
    addEventListener('touchend', () => { fingerDown = false; }, { capture: true, passive: true });
    addEventListener('popstate', safe(checkUrl));
    addEventListener('pageshow', safe(checkUrl));
    setInterval(safe(checkUrl), 100);
    setInterval(safe(tickReelTime), 1000);
    scheduleTidy();
  }

  if (document.documentElement) {
    safe(start)();
  } else {
    new MutationObserver((_, observer) => {
      if (!document.documentElement) return;
      observer.disconnect();
      safe(start)();
    }).observe(document, { childList: true });
  }
})();
