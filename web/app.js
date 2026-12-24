/**
 * InstaExtract Client Engine
 * - Client-side humanized extraction
 * - Relational analysis (Mutuals, Don't Follow Back, Fans)
 * - Mobile deep-linking to native Instagram app
 * - AWS Ephemeral Session sync for QR hand-off
 */

const API_BASE = '/api';

// Check if current user is on mobile
function isMobileDevice() {
  return /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
}

// Deep-link to Instagram mobile app or fallback to web
function openProfile(username) {
  if (isMobileDevice()) {
    const nativeUri = `instagram://user?username=${username}`;
    const webUri = `https://www.instagram.com/${username}/`;
    
    // Attempt opening native app
    const start = Date.now();
    window.location.href = nativeUri;
    
    // Fallback if app not installed or not responsive
    setTimeout(() => {
      if (Date.now() - start < 1500) {
        window.open(webUri, '_blank');
      }
    }, 800);
  } else {
    window.open(`https://www.instagram.com/${username}/`, '_blank');
  }
}

// Upload dataset to AWS S3 via Lambda for QR sync
async function syncSessionToCloud(dataset) {
  const res = await fetch(`${API_BASE}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dataset)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to create cloud session (${res.status})`);
  }

  const result = await res.json();
  return result.sessionId;
}

// Fetch ephemeral session from AWS S3 via Lambda
async function fetchSessionFromCloud(sessionId) {
  const cleanId = encodeURIComponent(sessionId);
  const res = await fetch(`${API_BASE}/sessions/${cleanId}`);

  if (!res.ok) {
    throw new Error(`Session expired or not found (${res.status})`);
  }

  return await res.json();
}

// Relational Analyzer
function analyzeRelationships(following, followers) {
  const followerMap = new Map();
  const dedupFollowers = [];
  const seenFollowers = new Set();

  for (const u of followers) {
    if (!u.username) continue;
    const lower = u.username.toLowerCase();
    if (!seenFollowers.has(lower)) {
      seenFollowers.add(lower);
      dedupFollowers.push(u);
      followerMap.set(lower, u);
    }
  }

  const followingMap = new Map();
  const dedupFollowing = [];
  const seenFollowing = new Set();

  for (const u of following) {
    if (!u.username) continue;
    const lower = u.username.toLowerCase();
    if (!seenFollowing.has(lower)) {
      seenFollowing.add(lower);
      dedupFollowing.push(u);
      followingMap.set(lower, u);
    }
  }

  const mutuals = [];
  const notFollowingBack = [];
  const fans = [];

  // Following: mutuals vs not following back
  for (const u of dedupFollowing) {
    const lower = u.username.toLowerCase();
    u.followedByViewer = true;
    if (followerMap.has(lower)) {
      u.followsViewer = true;
      u.relationship = 'mutual';
      mutuals.push(u);
    } else {
      u.followsViewer = false;
      u.relationship = 'not_following_back';
      notFollowingBack.push(u);
    }
  }

  // Followers: fans (not followed back)
  for (const u of dedupFollowers) {
    const lower = u.username.toLowerCase();
    u.followsViewer = true;
    if (!followingMap.has(lower)) {
      u.followedByViewer = false;
      u.relationship = 'fan';
      fans.push(u);
    } else {
      u.followedByViewer = true;
      u.relationship = 'mutual';
    }
  }

  const uniqueUsers = new Map();
  const addUser = (u) => {
    const l = u.username.toLowerCase();
    if (!uniqueUsers.has(l)) uniqueUsers.set(l, { ...u });
    else {
      const existing = uniqueUsers.get(l);
      if (u.followedByViewer) existing.followedByViewer = true;
      if (u.followsViewer) existing.followsViewer = true;
      if (u.relationship) existing.relationship = u.relationship;
    }
  };

  mutuals.forEach(addUser);
  notFollowingBack.forEach(addUser);
  fans.forEach(addUser);

  // Normalize relationships
  const usersArray = Array.from(uniqueUsers.values()).map(u => {
    if (u.followedByViewer && u.followsViewer) u.relationship = 'mutual';
    else if (u.followedByViewer && !u.followsViewer) u.relationship = 'not_following_back';
    else if (!u.followedByViewer && u.followsViewer) u.relationship = 'fan';
    return u;
  });

  return {
    stats: {
      notFollowingBack: notFollowingBack.length,
      fans: fans.length,
      mutuals: mutuals.length,
      following: dedupFollowing.length,
      followers: dedupFollowers.length
    },
    users: usersArray
  };
}

// Parse cURL command text into URL, headers, and cookies
function parseCurl(curlText) {
  const urlMatch = curlText.match(/curl(?:\s+--url)?\s+['"]([^'"]+)['"]/);
  if (!urlMatch) throw new Error('Could not parse URL from cURL text.');
  const url = urlMatch[1];

  const headerMatches = Array.from(curlText.matchAll(/(?:-H|--header)\s+['"]([^'"]+)['"]/g)).map(m => m[1]);
  const cookieMatches = Array.from(curlText.matchAll(/(?:-b|--cookie)\s+['"]([^'"]+)['"]/g)).map(m => m[1]);

  const headers = {};
  headerMatches.forEach(h => {
    const idx = h.indexOf(':');
    if (idx !== -1) {
      const k = h.slice(0, idx).trim().toLowerCase();
      const v = h.slice(idx + 1).trim();
      headers[k] = v;
    }
  });

  if (cookieMatches.length > 0) {
    headers['cookie'] = cookieMatches.join('; ');
  }

  return { url, headers };
}

// Generate QR Code into DOM container
function renderQrCode(elementId, text) {
  const container = document.getElementById(elementId);
  if (!container) return;
  container.innerHTML = '';
  if (typeof QRCode !== 'undefined') {
    new QRCode(container, {
      text: text,
      width: 220,
      height: 220,
      colorDark: '#0d1117',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.H
    });
  } else {
    container.innerHTML = `<a href="${text}" target="_blank" style="color:#58a6ff;">${text}</a>`;
  }
}

// Bulk Follow Utilities (One Username Per Line)
function parseUsernamesList(text) {
  if (!text) return { usernames: [], count: 0, duplicatesCount: 0 };
  const lines = text.split(/[\r\n]+/);
  const seen = new Set();
  const usernames = [];
  let duplicatesCount = 0;

  for (let line of lines) {
    line = line.trim();
    if (!line) continue;

    // Handle URLs e.g. https://instagram.com/username
    if (line.includes('instagram.com/')) {
      const match = line.match(/instagram\.com\/([a-zA-Z0-9._]+)/);
      if (match && match[1]) line = match[1];
    }

    // Strip leading @
    if (line.startsWith('@')) {
      line = line.substring(1).trim();
    }

    // Sanitize valid Instagram username characters
    line = line.replace(/[^a-zA-Z0-9._]/g, '');
    if (!line) continue;

    const lower = line.toLowerCase();
    if (seen.has(lower)) {
      duplicatesCount++;
    } else {
      seen.add(lower);
      usernames.push(line);
    }
  }

  return {
    usernames,
    count: usernames.length,
    duplicatesCount
  };
}

// Standalone in-browser follow bot generator
function generateBulkFollowScript(usernames, speed) {
  return `(async function() {
  const targets = ${JSON.stringify(usernames)};
  let speed = ${JSON.stringify(speed || 'normal')};
  let isPaused = false;
  let isStopped = false;
  let currentIndex = 0;
  let followedCount = 0;
  let requestedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  const followedList = [];
  const requestedList = [];
  const skippedList = [];
  const failedList = [];

  if (!window.location.hostname.includes('instagram.com')) {
    alert('Please switch to your active tab on https://www.instagram.com where you are logged in, then paste this script in DevTools console!');
    return;
  }

  const old = document.getElementById('insta-follow-suite');
  if (old) old.remove();

  const panel = document.createElement('div');
  panel.id = 'insta-follow-suite';
  panel.style.cssText = 'position:fixed; bottom:24px; right:24px; z-index:2147483647; background:#161b22; color:#f0f6fc; border:1px solid #30363d; border-radius:14px; padding:18px; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; width:390px; max-height:92vh; overflow-y:auto; box-shadow:0 16px 48px rgba(0,0,0,0.85); font-size:13px; line-height:1.5; box-sizing:border-box;';
  panel.innerHTML = [
    '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">',
      '<div style="display:flex; align-items:center; gap:8px;">',
        '<span style="font-size:18px;">➕</span>',
        '<strong style="background:linear-gradient(45deg,#f09433,#dc2743,#bc1888);-webkit-background-clip:text;-webkit-text-fill-color:transparent; font-size:1.15rem; font-weight:700;">InstaExtract Follow Bot</strong>',
      '</div>',
      '<button id="ief-close-btn" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:1.4rem;line-height:1;padding:0;" title="Close">&times;</button>',
    '</div>',
    '<div style="font-size:0.84rem; color:#8b949e; margin-bottom:8px; display:flex; justify-content:space-between;">',
      '<span>Queue: <strong>' + targets.length + '</strong> profiles</span>',
      '<span id="ief-counts" style="color:#58a6ff; font-weight:600;">0 followed</span>',
    '</div>',
    '<div style="background:#21262d; border-radius:8px; padding:6px 10px; margin-bottom:10px; font-size:12px; display:flex; justify-content:space-between; align-items:center;">',
      '<span style="color:#8b949e;">Pacing Speed:</span>',
      '<select id="ief-speed-select" style="background:#161b22; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:2px 6px; font-size:11px; cursor:pointer;">',
        '<option value="fast"' + (speed === 'fast' ? ' selected' : '') + '>⚡ Fast (5s - 9s)</option>',
        '<option value="normal"' + (speed === 'normal' ? ' selected' : '') + '>🚶 Normal (10s - 18s)</option>',
        '<option value="safe"' + (speed === 'safe' ? ' selected' : '') + '>🛡️ Safe (20s - 35s)</option>',
      '</select>',
    '</div>',
    '<div id="ief-status" style="font-size:0.86rem; font-weight:600; margin-bottom:2px; color:#58a6ff;">Ready to start follow automation</div>',
    '<div id="ief-substatus" style="font-size:0.76rem; color:#8b949e; margin-bottom:8px;">Initializing queue of ' + targets.length + ' accounts...</div>',
    '<div style="height:5px; background:#30363d; border-radius:3px; overflow:hidden; margin-bottom:10px;">',
      '<div id="ief-prog-bar" style="height:100%; width:0%; background:linear-gradient(45deg,#f09433,#dc2743,#bc1888); transition:width 0.3s;"></div>',
    '</div>',
    '<div id="ief-log" style="height:95px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:6px 8px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:#8b949e; margin-bottom:10px; line-height:1.45; word-break:break-word;"></div>',
    '<div style="display:flex; gap:8px;">',
      '<button id="ief-toggle-btn" style="flex:1; background:linear-gradient(45deg,#f09433,#dc2743,#bc1888); color:white; border:none; border-radius:6px; padding:8px; font-weight:700; cursor:pointer; font-size:12px;">⏸ Pause</button>',
      '<button id="ief-stop-btn" style="background:#21262d; color:#ff7b72; border:1px solid #30363d; border-radius:6px; padding:8px 14px; cursor:pointer; font-size:12px;">Stop</button>',
    '</div>',
    '<div id="ief-results-container" style="display:none; margin-top:12px; background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:10px 12px;">',
      '<div style="font-weight:700; font-size:12px; color:#f0f6fc; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center;">',
        '<span>📊 Export Individual Lists:</span>',
        '<button id="ief-dl-all-btn" style="background:none; border:none; color:#58a6ff; font-size:11px; cursor:pointer; text-decoration:underline; padding:0;" title="Download complete JSON report">Download All (JSON)</button>',
      '</div>',
      '<div style="display:flex; flex-direction:column; gap:6px;">',
        '<div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#3fb950; font-weight:600;">✓ Followed (<span id="ief-res-followed-count">0</span>)</span>',
          '<div style="display:flex; gap:4px;">',
            '<button id="ief-copy-followed-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Copy followed usernames (one per line)">📋 Copy</button>',
            '<button id="ief-dl-followed-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Download followed usernames (.txt)">💾 .txt</button>',
          '</div>',
        '</div>',
        '<div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#58a6ff; font-weight:600;">📩 Requested (<span id="ief-res-requested-count">0</span>)</span>',
          '<div style="display:flex; gap:4px;">',
            '<button id="ief-copy-requested-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Copy requested usernames (one per line)">📋 Copy</button>',
            '<button id="ief-dl-requested-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Download requested usernames (.txt)">💾 .txt</button>',
          '</div>',
        '</div>',
        '<div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#e3b341; font-weight:600;">⏭ Skipped (<span id="ief-res-skipped-count">0</span>)</span>',
          '<div style="display:flex; gap:4px;">',
            '<button id="ief-copy-skipped-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Copy skipped usernames (one per line)">📋 Copy</button>',
            '<button id="ief-dl-skipped-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Download skipped usernames (.txt)">💾 .txt</button>',
          '</div>',
        '</div>',
        '<div id="ief-res-failed-row" style="display:none; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#ff7b72; font-weight:600;">✗ Failed (<span id="ief-res-failed-count">0</span>)</span>',
          '<div style="display:flex; gap:4px;">',
            '<button id="ief-copy-failed-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Copy failed usernames (one per line)">📋 Copy</button>',
            '<button id="ief-dl-failed-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;" title="Download failed usernames (.txt)">💾 .txt</button>',
          '</div>',
        '</div>',
      '</div>',
    '</div>'
  ].join('');
  document.body.appendChild(panel);

  const statusText = document.getElementById('ief-status');
  const substatusText = document.getElementById('ief-substatus');
  const progBar = document.getElementById('ief-prog-bar');
  const toggleBtn = document.getElementById('ief-toggle-btn');
  const stopBtn = document.getElementById('ief-stop-btn');
  const closeBtn = document.getElementById('ief-close-btn');
  const speedSelect = document.getElementById('ief-speed-select');
  const countsText = document.getElementById('ief-counts');
  const logBox = document.getElementById('ief-log');

  const copyFollowedBtn = document.getElementById('ief-copy-followed-btn');
  const dlFollowedBtn = document.getElementById('ief-dl-followed-btn');
  const copyRequestedBtn = document.getElementById('ief-copy-requested-btn');
  const dlRequestedBtn = document.getElementById('ief-dl-requested-btn');
  const copySkippedBtn = document.getElementById('ief-copy-skipped-btn');
  const dlSkippedBtn = document.getElementById('ief-dl-skipped-btn');
  const copyFailedBtn = document.getElementById('ief-copy-failed-btn');
  const dlFailedBtn = document.getElementById('ief-dl-failed-btn');
  const dlAllBtn = document.getElementById('ief-dl-all-btn');

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function log(msg, color) {
    console.log('[InstaExtract FollowBot]', msg);
    if (!logBox) return;
    const item = document.createElement('div');
    if (color) item.style.color = color;
    item.innerText = msg;
    logBox.appendChild(item);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function getCsrfToken() {
    const m = document.cookie.match(/csrftoken=([^;]+)/);
    return m ? m[1] : '';
  }

  function getViewerId() {
    const m = document.cookie.match(/ds_user_id=([0-9]+)/);
    return m ? m[1] : '';
  }

  function getRolloutHash() {
    try {
      const m = document.documentElement.innerHTML.match(/"rollout_hash":"([^"]+)"/) ||
                document.documentElement.innerHTML.match(/"rev":([0-9]+)/);
      return m ? m[1] : '1';
    } catch(e) {
      return '1';
    }
  }

  function getDtsgToken() {
    try {
      const el = document.querySelector('input[name="fb_dtsg"]');
      if (el && el.value) return el.value;
    } catch(e) {}
    try {
      const m = document.documentElement.innerHTML.match(/"DTSGInitialData",\[\],\{"token":"([^"]+)"\}/) ||
                document.documentElement.innerHTML.match(/"dtsg":\{"token":"([^"]+)"/) ||
                document.documentElement.innerHTML.match(/"token":"([A-Za-z0-9_-]{12,})"/);
      if (m && m[1]) return m[1];
    } catch(e) {}
    return '';
  }

  function getLsdToken() {
    try {
      const el = document.querySelector('input[name="lsd"]');
      if (el && el.value) return el.value;
    } catch(e) {}
    try {
      const m = document.documentElement.innerHTML.match(/"LSD",\[\],\{"token":"([^"]+)"\}/);
      if (m && m[1]) return m[1];
    } catch(e) {}
    return '';
  }

  function getJazoest(token) {
    if (!token) return '';
    let sum = 0;
    for (let i = 0; i < token.length; i++) {
      sum += token.charCodeAt(i);
    }
    return '2' + sum;
  }

  async function tryNativeModuleFollow(userId) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timeout = setTimeout(() => {
        if (!done) { done = true; reject(new Error('native_timeout')); }
      }, 3500);

      // Attempt 1: window.requireInterop
      try {
        if (typeof window.requireInterop === 'function') {
          const api = window.requireInterop('PolarisSharedAPI');
          if (api && typeof api.followUser === 'function') {
            api.followUser(userId).then(res => {
              if (!done) { done = true; clearTimeout(timeout); resolve(res); }
            }).catch(err => {
              if (!done) { done = true; clearTimeout(timeout); reject(err); }
            });
            return;
          }
        }
      } catch(e) {}

      // Attempt 2: window.requireLazy
      try {
        if (typeof window.requireLazy === 'function') {
          window.requireLazy(['PolarisSharedAPI'], function(api) {
            if (api && typeof api.followUser === 'function') {
              api.followUser(userId).then(res => {
                if (!done) { done = true; clearTimeout(timeout); resolve(res); }
              }).catch(err => {
                if (!done) { done = true; clearTimeout(timeout); reject(err); }
              });
            } else {
              if (!done) { done = true; clearTimeout(timeout); reject(new Error('no_api')); }
            }
          });
          return;
        }
      } catch(e) {}

      if (!done) { done = true; clearTimeout(timeout); reject(new Error('no_require')); }
    });
  }

  async function domFollowFallback(username) {
    log('Attempting DOM-level follow fallback for @' + username + '...', '#8b949e');
    return new Promise((resolve) => {
      let resolved = false;
      const win = window.open('/' + encodeURIComponent(username) + '/', 'ief_tab_' + Date.now(), 'width=460,height=580,top=120,left=120');
      if (!win) {
        resolve({ success: false, error: 'Popup blocked by browser' });
        return;
      }

      const finish = (result) => {
        if (resolved) return;
        resolved = true;
        try { win.close(); } catch(e) {}
        resolve(result);
      };

      let interval = setInterval(() => {
        try {
          if (win.closed) {
            clearInterval(interval);
            finish({ success: false, error: 'Window closed' });
            return;
          }
          const doc = win.document;
          if (!doc) return;

          const buttons = Array.from(doc.querySelectorAll('button'));
          const followBtn = buttons.find(b => {
            const txt = (b.innerText || '').trim().toLowerCase();
            return txt === 'follow' || txt === 'follow back';
          });
          const alreadyDone = buttons.find(b => {
            const txt = (b.innerText || '').trim().toLowerCase();
            return txt === 'following' || txt === 'requested';
          });

          if (alreadyDone) {
            clearInterval(interval);
            const txt = (alreadyDone.innerText || '').trim().toLowerCase();
            finish({ success: true, mode: txt === 'requested' ? 'requested' : 'followed' });
            return;
          }

          if (followBtn) {
            followBtn.click();
            clearInterval(interval);
            setTimeout(() => {
              try {
                const updatedButtons = Array.from(win.document.querySelectorAll('button'));
                const isReq = updatedButtons.some(b => (b.innerText || '').trim().toLowerCase() === 'requested');
                finish({ success: true, mode: isReq ? 'requested' : 'followed' });
              } catch(e) {
                finish({ success: true, mode: 'followed' });
              }
            }, 1200);
          }
        } catch(e) {}
      }, 400);

      setTimeout(() => {
        clearInterval(interval);
        finish({ success: false, error: 'DOM operation timed out' });
      }, 10000);
    });
  }

  function getDelay() {
    const s = speedSelect ? speedSelect.value : 'normal';
    if (s === 'fast') return Math.floor(Math.random() * 4000) + 5000;
    if (s === 'safe') return Math.floor(Math.random() * 15000) + 20000;
    return Math.floor(Math.random() * 8000) + 10000;
  }

  function updateCounts() {
    if (countsText) {
      countsText.innerHTML = '<span style="color:#3fb950; font-weight:700;">' + followedCount + ' followed</span>' +
        (requestedCount > 0 ? ' · <span style="color:#58a6ff; font-weight:700;">' + requestedCount + ' requested</span>' : '') +
        ' · <span style="color:#e3b341; font-weight:700;">' + skippedCount + ' skipped</span>' +
        (failedCount > 0 ? ' · <span style="color:#ff7b72; font-weight:700;">' + failedCount + ' failed</span>' : '') +
        ' <span style="color:#8b949e;">(' + currentIndex + '/' + targets.length + ')</span>';
    }
  }

  async function resolveTargetUser(username) {
    const cleanUser = String(username || '').replace(/^@+/, '').trim().toLowerCase();
    if (!cleanUser) return { invalid: true };

    try {
      const res = await fetch('/' + encodeURIComponent(cleanUser) + '/', {
        credentials: 'include'
      });
      const html = await res.text();

      // Check explicit 404
      if (html.includes('PolarisErrorRoot') && !html.includes('PolarisProfilePostsTabRoot')) {
        return { notFound: true, username: cleanUser };
      }

      // Extract user id from SSR profile payload
      const m = html.match(/"profile_id":"([0-9]+)"/) ||
                html.match(/"page_id":"profilePage_([0-9]+)"/) ||
                html.match(/"props":\{[^}]*"id":"([0-9]+)"/) ||
                html.match(/"user_id":"([0-9]+)"/) ||
                html.match(/"pk":"([0-9]{5,20})"/) ||
                html.match(/"pk_id":"([0-9]{5,20})"/) ||
                html.match(/"id":"([0-9]{5,20})"/);

      if (m && m[1]) {
        return {
          success: true,
          userId: m[1],
          username: cleanUser
        };
      }

      if (html.includes('PolarisErrorRoot') || res.status === 404) {
        return { notFound: true, username: cleanUser };
      }

      // Fallback: search via topsearch
      const csrf = getCsrfToken();
      if (csrf) {
        try {
          const sRes = await fetch('/api/v1/web/search/topsearch/?query=' + encodeURIComponent(cleanUser), {
            credentials: 'include',
            headers: {
              'x-csrftoken': csrf,
              'x-ig-app-id': '936619743392459',
              'x-asbd-id': '129477',
              'x-requested-with': 'XMLHttpRequest'
            }
          });
          if (sRes.ok) {
            const sData = await sRes.json();
            const hit = (sData.users || []).find(u => u.user && u.user.username.toLowerCase() === cleanUser);
            if (hit && hit.user && hit.user.pk) {
              return { success: true, userId: String(hit.user.pk), username: cleanUser };
            }
          }
        } catch(e) {}
      }

      return { notFound: true, username: cleanUser };
    } catch(e) {
      return { error: e.message, username: cleanUser };
    }
  }

  async function checkFriendshipStatus(userId, csrf) {
    if (!userId) return null;
    const rolloutHash = getRolloutHash();
    try {
      const res = await fetch('/api/v1/friendships/show/' + encodeURIComponent(userId) + '/', {
        method: 'GET',
        credentials: 'include',
        headers: {
          'x-csrftoken': csrf,
          'x-instagram-ajax': rolloutHash,
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          'x-ig-www-claim': '0',
          'x-requested-with': 'XMLHttpRequest'
        }
      });
      if (res.ok) {
        let text = await res.text();
        if (text && text.startsWith('for (;;);')) text = text.substring(9).trim();
        if (text && !text.startsWith('<')) {
          const d = JSON.parse(text);
          return {
            following: !!d.following,
            outgoing_request: !!d.outgoing_request,
            is_private: !!d.is_private,
            raw: d
          };
        }
      }
    } catch(e) {
      console.warn('[InstaExtract] checkFriendshipStatus error:', e);
    }
    return null;
  }

  async function sendFollowRequest(userId, username, csrf) {
    if (!userId) return { error: 'Missing userId' };
    const rolloutHash = getRolloutHash();
    const dtsg = getDtsgToken();
    const lsd = getLsdToken();
    const jazoestToken = dtsg || lsd || csrf;
    const jazoest = getJazoest(jazoestToken);

    // Layer 1: Native Instagram internal module call
    try {
      log('Attempting native internal Polaris follow call...', '#8b949e');
      const nativeRes = await tryNativeModuleFollow(userId);
      if (nativeRes) {
        log('Native follow call dispatched successfully (' + JSON.stringify(nativeRes) + ')', '#3fb950');
        if (nativeRes.result === 'requested') return { success: true, mode: 'requested' };
        return { success: true, mode: 'followed' };
      }
    } catch(e) {
      log('Native module bypass (' + (e.message || 'not loaded') + '), falling back to REST/GraphQL...', '#8b949e');
    }

    // Layer 2: Authenticated REST endpoint with complete Meta payload
    const headers = {
      'x-csrftoken': csrf,
      'x-instagram-ajax': rolloutHash,
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-ig-www-claim': '0',
      'x-requested-with': 'XMLHttpRequest',
      'content-type': 'application/x-www-form-urlencoded'
    };

    const bodyParams = new URLSearchParams();
    bodyParams.append('container_module', 'profile');
    bodyParams.append('nav_chain', 'PolarisFeedRoot:feedPage:1:unexpected');
    bodyParams.append('user_id', userId);
    bodyParams.append('include_follow_friction_check', 'true');
    if (dtsg) bodyParams.append('fb_dtsg', dtsg);
    if (jazoest) bodyParams.append('jazoest', jazoest);

    try {
      log('Dispatching REST follow mutation to userId: ' + userId + '...', '#8b949e');
      const res = await fetch('/api/v1/friendships/create/' + encodeURIComponent(userId) + '/', {
        method: 'POST',
        credentials: 'include',
        headers: headers,
        body: bodyParams.toString()
      });

      let text = await res.text();
      if (text.startsWith('for (;;);')) text = text.substring(9).trim();
      let data = null;
      try { data = JSON.parse(text); } catch(e) {}

      log('REST response HTTP ' + res.status + (data && data.status ? ' (' + data.status + ')' : ''), '#8b949e');

      if (res.status === 429 || (data && (data.message === 'feedback_required' || data.spam))) {
        return { rateLimited: true };
      }

      if (res.ok && data) {
        if (data.friendship_status) {
          if (data.friendship_status.following === true) return { success: true, mode: 'followed' };
          if (data.friendship_status.outgoing_request === true) return { success: true, mode: 'requested' };
        }
        if (data.result === 'following') return { success: true, mode: 'followed' };
        if (data.result === 'requested') return { success: true, mode: 'requested' };
        if (data.status === 'ok') return { success: true, mode: 'followed' };
      }
    } catch(e) {
      log('REST endpoint exception: ' + e.message, '#ff7b72');
    }

    // Layer 3: Native Web GraphQL Mutation (doc_id: 27767812149509802)
    try {
      log('Trying GraphQL follow mutation...', '#8b949e');
      const gqlParams = new URLSearchParams();
      gqlParams.append('doc_id', '27767812149509802');
      gqlParams.append('fb_api_req_friendly_name', 'usePolarisFollowUserFollowMutation');
      gqlParams.append('variables', JSON.stringify({
        data: { include_follow_friction_check: true },
        target_user_id: userId
      }));
      gqlParams.append('server_timestamps', 'true');
      if (dtsg) gqlParams.append('fb_dtsg', dtsg);
      if (jazoest) gqlParams.append('jazoest', jazoest);

      const gqlEndpoints = ['/api/graphql', '/graphql/query'];
      for (const ep of gqlEndpoints) {
        const gqlRes = await fetch(ep, {
          method: 'POST',
          credentials: 'include',
          headers: {
            ...headers,
            'x-fb-friendly-name': 'usePolarisFollowUserFollowMutation'
          },
          body: gqlParams.toString()
        });

        if (gqlRes.ok) {
          let gText = await gqlRes.text();
          if (gText.startsWith('for (;;);')) gText = gText.substring(9).trim();
          let gData = null;
          try { gData = JSON.parse(gText); } catch(e) {}
          if (gData && gData.data) {
            const fs = gData.data.xdt_create_friendship?.friendship_status;
            if (fs) {
              if (fs.following === true) return { success: true, mode: 'followed' };
              if (fs.outgoing_request === true) return { success: true, mode: 'requested' };
            }
          }
        }
      }
    } catch(e) {
      log('GraphQL follow exception: ' + e.message, '#ff7b72');
    }

    // Layer 4: Verification check - check if friendship status changed to following or requested
    await sleep(800);
    const verify = await checkFriendshipStatus(userId, csrf);
    if (verify) {
      if (verify.following) return { success: true, mode: 'followed' };
      if (verify.outgoing_request) return { success: true, mode: 'requested' };
    }

    // Layer 5: DOM-assisted fallback window if API was shielded
    if (username) {
      const domResult = await domFollowFallback(username);
      if (domResult && domResult.success) {
        return domResult;
      }
    }

    return { error: 'Action unconfirmed by server' };
  }

  async function processNext() {
    if (isPaused || isStopped || currentIndex >= targets.length) return;
    const rawUser = targets[currentIndex];
    const username = String(rawUser || '').replace(/^@+/, '').trim().toLowerCase();

    if (!username) {
      skippedCount++;
      if (rawUser) skippedList.push(String(rawUser).trim());
      currentIndex++;
      updateCounts();
      processNext();
      return;
    }

    const csrf = getCsrfToken();
    if (!csrf) {
      statusText.innerHTML = '<span style="color:#ff7b72;">❌ Authentication Error</span>';
      substatusText.innerText = 'Could not find csrftoken cookie. Please make sure you are logged in to instagram.com!';
      log('❌ csrftoken cookie not found in active session', '#ff7b72');
      return;
    }

    const viewerId = getViewerId();

    statusText.innerText = 'Auditing @' + username + ' (' + (currentIndex + 1) + '/' + targets.length + ')...';
    substatusText.innerText = 'Resolving user profile & friendship status in background...';
    log('[' + (currentIndex + 1) + '/' + targets.length + '] Resolving @' + username + '...', '#58a6ff');

    const info = await resolveTargetUser(username);

    if (info.invalid || info.notFound) {
      skippedCount++;
      skippedList.push(username);
      statusText.innerHTML = '<span style="color:#e3b341;">⏭ SKIPPED: Account Not Found</span>';
      substatusText.innerText = '@' + username + ' does not exist or has been disabled.';
      log('⏭ @' + username + ': Account not found or disabled', '#e3b341');
    } else if (info.error) {
      skippedCount++;
      skippedList.push(username);
      statusText.innerHTML = '<span style="color:#e3b341;">⏭ SKIPPED: Network Error</span>';
      substatusText.innerText = '@' + username + ': ' + info.error;
      log('⏭ @' + username + ': Network error (' + info.error + ')', '#e3b341');
    } else if (viewerId && info.userId === viewerId) {
      skippedCount++;
      skippedList.push(username);
      statusText.innerHTML = '<span style="color:#e3b341;">⏭ SKIPPED: Your Own Account</span>';
      substatusText.innerText = '@' + username + ' is your logged-in account.';
      log('⏭ @' + username + ': Logged-in viewer account skipped', '#e3b341');
    } else {
      // Pre-check friendship status
      statusText.innerText = 'Checking @' + username + '...';
      log('Checking friendship status for @' + username + ' (ID: ' + info.userId + ')...', '#8b949e');
      const status = await checkFriendshipStatus(info.userId, csrf);

      if (status && status.following) {
        skippedCount++;
        skippedList.push(username);
        statusText.innerHTML = '<span style="color:#e3b341;">⏭ SKIPPED: Already Following</span>';
        substatusText.innerText = 'You are already following @' + username + '.';
        log('⏭ @' + username + ': Already following', '#e3b341');
      } else if (status && status.outgoing_request) {
        skippedCount++;
        skippedList.push(username);
        statusText.innerHTML = '<span style="color:#e3b341;">⏭ SKIPPED: Already Requested</span>';
        substatusText.innerText = 'Follow request is already pending for private account @' + username + '.';
        log('⏭ @' + username + ': Follow request already pending (Private account)', '#e3b341');
      } else {
        // Send follow request
        statusText.innerText = 'Sending Follow Request to @' + username + '...';
        substatusText.innerText = 'Dispatching authenticated friendship mutation...';

        const outcome = await sendFollowRequest(info.userId, username, csrf);

        if (outcome.rateLimited) {
          statusText.innerHTML = '<span style="color:#ff7b72;">⚠️ Instagram Action Limit Detected</span>';
          substatusText.innerText = 'Instagram cooldown triggered. Pausing 60s to protect account...';
          log('⚠️ Action limit detected! Pausing 60s cooldown...', '#ff7b72');
          await sleep(60000);
          return;
        } else if (outcome.success) {
          if (outcome.mode === 'requested') {
            requestedCount++;
            requestedList.push(username);
            statusText.innerHTML = '<span style="color:#58a6ff;">📩 Follow Request Sent @' + username + '</span>';
            substatusText.innerText = 'Private profile request sent successfully!';
            log('📩 @' + username + ': Follow request sent (Private account)', '#58a6ff');
          } else {
            followedCount++;
            followedList.push(username);
            statusText.innerHTML = '<span style="color:#3fb950;">✓ Followed @' + username + '</span>';
            substatusText.innerText = 'Now following (' + followedCount + ' total followed)';
            log('✓ @' + username + ': Followed successfully', '#3fb950');
          }
        } else {
          failedCount++;
          failedList.push(username);
          statusText.innerHTML = '<span style="color:#ff7b72;">✗ Action not confirmed for @' + username + '</span>';
          substatusText.innerText = outcome.error || 'Follow request could not be completed.';
          log('✗ @' + username + ': Action unconfirmed (' + (outcome.error || 'error') + ')', '#ff7b72');
        }
      }
    }

    currentIndex++;
    updateCounts();
    progBar.style.width = Math.round((currentIndex / targets.length) * 100) + '%';

    if (currentIndex < targets.length) {
      const delay = getDelay();
      let remaining = Math.round(delay / 1000);
      const nextUser = String(targets[currentIndex] || '').replace(/^@+/, '').trim();
      substatusText.innerText = 'Next profile (@' + nextUser + ') in ' + remaining + 's (Pacing delay)...';
      log('⏳ Pacing delay ' + remaining + 's before next profile (@' + nextUser + ')...', '#8b949e');
      const timer = setInterval(() => {
        if (isPaused || isStopped) { clearInterval(timer); return; }
        remaining--;
        if (remaining > 0) {
          substatusText.innerText = 'Next profile (@' + nextUser + ') in ' + remaining + 's (Pacing delay)...';
        } else {
          clearInterval(timer);
          processNext();
        }
      }, 1000);
    } else {
      let headline = '🎉 Bulk Follow Finished!';
      let headlineColor = '#3fb950';

      if (failedCount > 0 && followedCount === 0 && requestedCount === 0 && skippedCount === 0) {
        headline = '❌ All Follow Requests Failed';
        headlineColor = '#ff7b72';
      } else if (failedCount > 0 && followedCount === 0 && requestedCount === 0) {
        headline = '⚠️ Completed with Issues (' + failedCount + ' failed, ' + skippedCount + ' skipped)';
        headlineColor = '#ff7b72';
      } else if (followedCount === 0 && requestedCount === 0 && skippedCount > 0) {
        headline = 'ℹ️ Completed (All Accounts Skipped)';
        headlineColor = '#e3b341';
      } else if (failedCount > 0) {
        headline = '✓ Completed (' + (followedCount + requestedCount) + ' success, ' + failedCount + ' failed, ' + skippedCount + ' skipped)';
        headlineColor = '#e3b341';
      } else {
        headline = '🎉 Bulk Follow Finished (' + (followedCount + requestedCount) + ' followed/requested)';
        headlineColor = '#3fb950';
      }

      statusText.innerHTML = '<span style="color:' + headlineColor + ';">' + headline + '</span>';
      substatusText.innerHTML = '<strong style="color:#3fb950;">' + followedCount + '</strong> followed · ' +
        (requestedCount > 0 ? '<strong style="color:#58a6ff;">' + requestedCount + '</strong> requested · ' : '') +
        '<strong style="color:#e3b341;">' + skippedCount + '</strong> skipped · ' +
        '<strong style="color:#ff7b72;">' + failedCount + '</strong> failed';

      log('🎉 Completed queue: ' + followedCount + ' followed, ' + (requestedCount > 0 ? requestedCount + ' requested, ' : '') + skippedCount + ' skipped, ' + failedCount + ' failed.', '#3fb950');

      toggleBtn.innerText = '✓ Finished';
      toggleBtn.disabled = true;

      showResultsSection();
    }
  }

  function copyList(name, list, btn) {
    if (!list || list.length === 0) {
      alert('The ' + name + ' list is currently empty.');
      return;
    }
    const text = list.join(String.fromCharCode(10));
    const oldText = btn ? btn.innerText : '';
    const oldColor = btn ? btn.style.color : '';
    navigator.clipboard.writeText(text).then(() => {
      if (btn) {
        btn.innerText = '✓ Copied!';
        btn.style.color = '#3fb950';
        setTimeout(() => {
          btn.innerText = oldText;
          btn.style.color = oldColor;
        }, 2200);
      }
      log('📋 Copied ' + list.length + ' ' + name + ' username(s) to clipboard', '#3fb950');
    }).catch(() => {
      prompt('Copy the ' + name + ' list below (one per line):', text);
    });
  }

  function downloadList(name, list, btn) {
    if (!list || list.length === 0) {
      alert('The ' + name + ' list is currently empty.');
      return;
    }
    const blob = new Blob([list.join(String.fromCharCode(10))], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'instagram_' + name.toLowerCase() + '_' + Date.now() + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    if (btn) {
      const oldText = btn.innerText;
      const oldColor = btn.style.color;
      btn.innerText = '✓ Saved!';
      btn.style.color = '#58a6ff';
      setTimeout(() => {
        btn.innerText = oldText;
        btn.style.color = oldColor;
      }, 2200);
    }
    log('💾 Downloaded ' + list.length + ' ' + name + ' username(s) (.txt)', '#58a6ff');
  }

  function downloadAllReport() {
    const report = {
      timestamp: new Date().toISOString(),
      stats: {
        totalTargets: targets.length,
        processed: currentIndex,
        followed: followedList.length,
        requested: requestedList.length,
        skipped: skippedList.length,
        failed: failedList.length
      },
      followed: followedList,
      requested: requestedList,
      skipped: skippedList,
      failed: failedList
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'follow_results_' + Date.now() + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    log('💾 Downloaded full follow results report (.json)', '#58a6ff');
  }

  function updateBtnState(copyBtn, dlBtn, list) {
    if (!copyBtn || !dlBtn) return;
    if (list.length === 0) {
      copyBtn.disabled = true;
      copyBtn.style.opacity = '0.45';
      copyBtn.style.cursor = 'not-allowed';
      dlBtn.disabled = true;
      dlBtn.style.opacity = '0.45';
      dlBtn.style.cursor = 'not-allowed';
    } else {
      copyBtn.disabled = false;
      copyBtn.style.opacity = '1';
      copyBtn.style.cursor = 'pointer';
      dlBtn.disabled = false;
      dlBtn.style.opacity = '1';
      dlBtn.style.cursor = 'pointer';
    }
  }

  function showResultsSection() {
    const resultsContainer = document.getElementById('ief-results-container');
    if (!resultsContainer) return;
    resultsContainer.style.display = 'block';

    const folCount = document.getElementById('ief-res-followed-count');
    if (folCount) folCount.innerText = followedList.length;

    const reqCount = document.getElementById('ief-res-requested-count');
    if (reqCount) reqCount.innerText = requestedList.length;

    const skipCount = document.getElementById('ief-res-skipped-count');
    if (skipCount) skipCount.innerText = skippedList.length;

    const failedRow = document.getElementById('ief-res-failed-row');
    const failedCountEl = document.getElementById('ief-res-failed-count');
    if (failedRow && failedCountEl) {
      if (failedList.length > 0) {
        failedRow.style.display = 'flex';
        failedCountEl.innerText = failedList.length;
      } else {
        failedRow.style.display = 'none';
      }
    }

    updateBtnState(copyFollowedBtn, dlFollowedBtn, followedList);
    updateBtnState(copyRequestedBtn, dlRequestedBtn, requestedList);
    updateBtnState(copySkippedBtn, dlSkippedBtn, skippedList);
    updateBtnState(copyFailedBtn, dlFailedBtn, failedList);

    panel.scrollTop = panel.scrollHeight;
  }

  if (copyFollowedBtn) copyFollowedBtn.onclick = function() { copyList('Followed', followedList, this); };
  if (dlFollowedBtn) dlFollowedBtn.onclick = function() { downloadList('followed', followedList, this); };

  if (copyRequestedBtn) copyRequestedBtn.onclick = function() { copyList('Requested', requestedList, this); };
  if (dlRequestedBtn) dlRequestedBtn.onclick = function() { downloadList('requested', requestedList, this); };

  if (copySkippedBtn) copySkippedBtn.onclick = function() { copyList('Skipped', skippedList, this); };
  if (dlSkippedBtn) dlSkippedBtn.onclick = function() { downloadList('skipped', skippedList, this); };

  if (copyFailedBtn) copyFailedBtn.onclick = function() { copyList('Failed', failedList, this); };
  if (dlFailedBtn) dlFailedBtn.onclick = function() { downloadList('failed', failedList, this); };

  if (dlAllBtn) dlAllBtn.onclick = function() { downloadAllReport(); };

  toggleBtn.onclick = () => {
    if (toggleBtn.disabled) return;
    if (isPaused) {
      isPaused = false;
      toggleBtn.innerText = '⏸ Pause';
      log('▶ Automation resumed by user', '#58a6ff');
      processNext();
    } else {
      isPaused = true;
      toggleBtn.innerText = '▶ Resume';
      substatusText.innerText = 'Automation paused by user';
      log('⏸ Automation paused by user', '#e3b341');
    }
  };

  stopBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    statusText.innerText = '🛑 Automation Stopped';
    substatusText.innerText = 'Queue halted at index ' + currentIndex + '/' + targets.length;
    log('🛑 Automation stopped by user at ' + currentIndex + '/' + targets.length, '#ff7b72');
    toggleBtn.disabled = true;
    showResultsSection();
  };

  closeBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    panel.remove();
  };

  // Auto-start on load
  log('🚀 Initialized queue with ' + targets.length + ' targets', '#8b949e');
  toggleBtn.innerText = '⏸ Pause';
  isPaused = false;
  processNext();
})();`;
}

// Standalone in-browser DM (Direct Message) automation script generator
function generateBulkMessageScript(targets, messageTemplate, speed, mode) {
  const normalizedTargets = (targets || []).map(t => {
    if (typeof t === 'string') return { username: t, pk: '', fullName: '' };
    return {
      username: String(t.username || ''),
      pk: String(t.pk || ''),
      fullName: String(t.fullName || '')
    };
  }).filter(t => t.username);

  return `(async function() {
  const targets = ${JSON.stringify(normalizedTargets)};
  const messageTemplate = ${JSON.stringify(String(messageTemplate || ''))};
  let speed = ${JSON.stringify(speed || 'normal')};
  let deliveryMode = ${JSON.stringify(mode || 'smart')};
  let isPaused = true;
  let isStopped = false;
  let hasStarted = false;
  let isProcessing = false;
  let currentIndex = 0;
  let sentCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let dmWin = null;

  const sentList = [];
  const skippedList = [];
  const failedList = [];

  if (!window.location.hostname.includes('instagram.com')) {
    alert('Please switch to your active tab on https://www.instagram.com where you are logged in, then paste this script in DevTools console!');
    return;
  }

  if (!messageTemplate.trim()) {
    alert('Message text is empty.');
    return;
  }

  const old = document.getElementById('insta-dm-suite');
  if (old) old.remove();

  const panel = document.createElement('div');
  panel.id = 'insta-dm-suite';
  panel.style.cssText = 'position:fixed; bottom:24px; right:24px; z-index:2147483647; background:#161b22; color:#f0f6fc; border:1px solid #30363d; border-radius:14px; padding:18px; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; width:400px; max-height:92vh; overflow-y:auto; box-shadow:0 16px 48px rgba(0,0,0,0.85); font-size:13px; line-height:1.5; box-sizing:border-box;';
  panel.innerHTML = [
    '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">',
      '<div style="display:flex; align-items:center; gap:8px;">',
        '<span style="font-size:18px;">💬</span>',
        '<strong style="background:linear-gradient(45deg,#3897f0,#833ab4,#e1306c);-webkit-background-clip:text;-webkit-text-fill-color:transparent; font-size:1.12rem; font-weight:700;">InstaExtract DM Auto-Pilot</strong>',
      '</div>',
      '<button id="iedm-close-btn" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:1.4rem;line-height:1;padding:0;" title="Close">&times;</button>',
    '</div>',
    '<div style="font-size:0.84rem; color:#8b949e; margin-bottom:8px; display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">',
      '<span>Queue: <strong>' + targets.length + '</strong> profile(s)</span>',
      '<span id="iedm-counts" style="color:#58a6ff; font-weight:600;">0 sent (0/' + targets.length + ')</span>',
    '</div>',
    '<div id="iedm-msg-preview" style="background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:8px 10px; margin-bottom:10px; font-size:11.5px; color:#c9d1d9; max-height:66px; overflow-y:auto; white-space:pre-wrap; word-break:break-word;"></div>',
    '<div style="background:#21262d; border-radius:8px; padding:7px 10px; margin-bottom:10px; font-size:12px; display:flex; flex-direction:column; gap:6px;">',
      '<div style="display:flex; justify-content:space-between; align-items:center;">',
        '<span style="color:#8b949e;">Delivery Engine:</span>',
        '<select id="iedm-mode-select" style="background:#161b22; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:2px 6px; font-size:11px; cursor:pointer;">',
          '<option value="smart"' + (deliveryMode === 'smart' ? ' selected' : '') + '>⚡ Smart Auto (API + Window Fallback)</option>',
          '<option value="dom"' + (deliveryMode === 'dom' ? ' selected' : '') + '>🪟 Visual DM Window (UI Clicker)</option>',
        '</select>',
      '</div>',
      '<div style="display:flex; justify-content:space-between; align-items:center;">',
        '<span style="color:#8b949e;">Pacing Speed:</span>',
        '<select id="iedm-speed-select" style="background:#161b22; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:2px 6px; font-size:11px; cursor:pointer;">',
          '<option value="safe"' + (speed === 'safe' ? ' selected' : '') + '>🛡️ Safe (25s - 45s)</option>',
          '<option value="normal"' + (speed === 'normal' ? ' selected' : '') + '>🚶 Normal (15s - 25s)</option>',
          '<option value="fast"' + (speed === 'fast' ? ' selected' : '') + '>⚡ Fast (8s - 14s)</option>',
        '</select>',
      '</div>',
    '</div>',
    '<div id="iedm-guide-msg" style="display:none; background:rgba(88,166,255,0.14); border:1px solid rgba(88,166,255,0.4); border-radius:8px; padding:10px 12px; margin-bottom:10px; font-size:11.5px; color:#c9d1d9; line-height:1.45;">',
      '<strong style="color:#58a6ff;">🪟 DM Helper Window Needed:</strong><br>',
      'Your browser blocked opening the Instagram DM helper window automatically. Click below once to open it and resume!',
      '<div style="margin-top:8px;">',
        '<button id="iedm-open-win-btn" style="background:#58a6ff; color:#0d1117; border:none; border-radius:6px; padding:6px 12px; font-size:11.5px; cursor:pointer; font-weight:700;">🪟 Open DM Helper Window &amp; Resume</button>',
      '</div>',
    '</div>',
    '<div id="iedm-status" style="font-size:0.86rem; font-weight:600; margin-bottom:2px; color:#58a6ff;">Ready to send messages</div>',
    '<div id="iedm-substatus" style="font-size:0.76rem; color:#8b949e; margin-bottom:8px;">Click Start below to begin human-paced DM delivery.</div>',
    '<div style="height:5px; background:#30363d; border-radius:3px; overflow:hidden; margin-bottom:10px;">',
      '<div id="iedm-prog-bar" style="height:100%; width:0%; background:linear-gradient(45deg,#3897f0,#833ab4,#e1306c); transition:width 0.3s;"></div>',
    '</div>',
    '<div id="iedm-log" style="height:95px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:6px 8px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:#8b949e; margin-bottom:10px; line-height:1.45; word-break:break-word;"></div>',
    '<div style="display:flex; gap:8px;">',
      '<button id="iedm-toggle-btn" style="flex:1; background:linear-gradient(45deg,#3897f0,#833ab4,#e1306c); color:white; border:none; border-radius:6px; padding:9px; font-weight:700; cursor:pointer; font-size:12px;">▶ Start DM Auto-Pilot</button>',
      '<button id="iedm-stop-btn" style="background:#21262d; color:#ff7b72; border:1px solid #30363d; border-radius:6px; padding:9px 14px; cursor:pointer; font-size:12px;">Stop</button>',
    '</div>',
    '<div id="iedm-results-container" style="display:none; margin-top:12px; background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:10px 12px;">',
      '<div style="font-weight:700; font-size:12px; color:#f0f6fc; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center;">',
        '<span>📊 Delivery Report:</span>',
        '<button id="iedm-dl-all-btn" style="background:none; border:none; color:#58a6ff; font-size:11px; cursor:pointer; text-decoration:underline; padding:0;">Download JSON</button>',
      '</div>',
      '<div style="display:flex; flex-direction:column; gap:6px;">',
        '<div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#3fb950; font-weight:600;">✓ Sent (<span id="iedm-res-sent-count">0</span>)</span>',
          '<button id="iedm-copy-sent-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;">📋 Copy</button>',
        '</div>',
        '<div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#e3b341; font-weight:600;">⏭ Skipped (<span id="iedm-res-skipped-count">0</span>)</span>',
          '<button id="iedm-copy-skipped-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;">📋 Copy</button>',
        '</div>',
        '<div id="iedm-res-failed-row" style="display:none; justify-content:space-between; align-items:center; font-size:11.5px; background:#161b22; padding:5px 8px; border-radius:6px; border:1px solid #21262d;">',
          '<span style="color:#ff7b72; font-weight:600;">✗ Failed (<span id="iedm-res-failed-count">0</span>)</span>',
          '<button id="iedm-copy-failed-btn" style="background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:3px 8px; font-size:11px; font-weight:600; cursor:pointer;">📋 Copy</button>',
        '</div>',
      '</div>',
    '</div>'
  ].join('');
  document.body.appendChild(panel);

  const previewEl = document.getElementById('iedm-msg-preview');
  const statusText = document.getElementById('iedm-status');
  const substatusText = document.getElementById('iedm-substatus');
  const progBar = document.getElementById('iedm-prog-bar');
  const toggleBtn = document.getElementById('iedm-toggle-btn');
  const stopBtn = document.getElementById('iedm-stop-btn');
  const closeBtn = document.getElementById('iedm-close-btn');
  const speedSelect = document.getElementById('iedm-speed-select');
  const modeSelect = document.getElementById('iedm-mode-select');
  const countsText = document.getElementById('iedm-counts');
  const logBox = document.getElementById('iedm-log');
  const guideMsg = document.getElementById('iedm-guide-msg');
  const openWinBtn = document.getElementById('iedm-open-win-btn');

  if (previewEl) {
    previewEl.innerText = 'Message: "' + messageTemplate + '"';
  }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function log(msg, color) {
    console.log('[InstaExtract DMBot]', msg);
    if (!logBox) return;
    const item = document.createElement('div');
    if (color) item.style.color = color;
    item.innerText = msg;
    logBox.appendChild(item);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function stripAt(raw) {
    let u = String(raw || '').trim();
    while (u.startsWith('@')) u = u.slice(1);
    return u.trim();
  }

  function renderMessageForTarget(target) {
    const uname = stripAt(target.username);
    const full = String(target.fullName || '').trim();
    const first = full ? full.split(' ').filter(Boolean)[0] : uname;
    let msg = messageTemplate;
    if (msg.indexOf('{username}') !== -1) msg = msg.split('{username}').join(uname);
    if (msg.indexOf('{fullname}') !== -1) msg = msg.split('{fullname}').join(full || uname);
    if (msg.indexOf('{name}') !== -1) msg = msg.split('{name}').join(first);
    return msg;
  }

  function getCsrfToken() {
    const m = document.cookie.match(/csrftoken=([^;]+)/);
    return m ? m[1] : '';
  }

  function getViewerId() {
    const m = document.cookie.match(/ds_user_id=([0-9]+)/);
    return m ? m[1] : '';
  }

  function getWwwClaim() {
    try {
      return sessionStorage.getItem('www-claim-v2') || localStorage.getItem('www-claim-v2') || '0';
    } catch(e) {
      return '0';
    }
  }

  function getRolloutHash() {
    try {
      const html = document.documentElement.innerHTML;
      const m = html.match(/"rollout_hash":"([^"]+)"/) || html.match(/"rev":([0-9]+)/);
      return m ? m[1] : '1';
    } catch(e) {
      return '1';
    }
  }

  function getDtsgToken() {
    try {
      const el = document.querySelector('input[name="fb_dtsg"]');
      if (el && el.value) return el.value;
    } catch(e) {}
    try {
      const html = document.documentElement.innerHTML;
      const idx = html.indexOf('DTSGInitialData');
      if (idx !== -1) {
        const m = html.slice(idx, idx + 220).match(/"token":"([^"]+)"/);
        if (m && m[1]) return m[1];
      }
      const dIdx = html.indexOf('"dtsg"');
      if (dIdx !== -1) {
        const m = html.slice(dIdx, dIdx + 220).match(/"token":"([^"]+)"/);
        if (m && m[1]) return m[1];
      }
    } catch(e) {}
    return '';
  }

  function getJazoest(token) {
    if (!token) return '';
    let sum = 0;
    for (let i = 0; i < token.length; i++) sum += token.charCodeAt(i);
    return '2' + sum;
  }

  function getDelay() {
    const s = speedSelect ? speedSelect.value : 'normal';
    if (s === 'fast') return Math.floor(Math.random() * 6000) + 8000;
    if (s === 'safe') return Math.floor(Math.random() * 20000) + 25000;
    return Math.floor(Math.random() * 10000) + 15000;
  }

  function updateCounts() {
    if (countsText) {
      countsText.innerHTML = '<span style="color:#3fb950; font-weight:700;">' + sentCount + ' sent</span>' +
        ' · <span style="color:#e3b341; font-weight:700;">' + skippedCount + ' skipped</span>' +
        (failedCount > 0 ? ' · <span style="color:#ff7b72; font-weight:700;">' + failedCount + ' failed</span>' : '') +
        ' <span style="color:#8b949e;">(' + currentIndex + '/' + targets.length + ')</span>';
    }
  }

  async function resolveUserPk(username, csrf) {
    const clean = stripAt(username).toLowerCase();
    if (!clean) return '';
    try {
      const res = await fetch('/api/v1/users/web_profile_info/?username=' + encodeURIComponent(clean), {
        credentials: 'include',
        headers: {
          'x-csrftoken': csrf,
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          'x-requested-with': 'XMLHttpRequest'
        }
      });
      if (res.ok) {
        const d = await res.json();
        const u = d.data && d.data.user;
        if (u && (u.id || u.pk)) return String(u.id || u.pk);
      }
    } catch(e) {}

    try {
      const pRes = await fetch('/' + encodeURIComponent(clean) + '/', { credentials: 'include' });
      const html = await pRes.text();
      const m = html.match(/"profile_id":"([0-9]+)"/) ||
                html.match(/"page_id":"profilePage_([0-9]+)"/) ||
                html.match(/"user_id":"([0-9]+)"/) ||
                html.match(/"pk":"([0-9]{5,20})"/) ||
                html.match(/"id":"([0-9]{5,20})"/);
      if (m && m[1]) return String(m[1]);
    } catch(e) {}
    return '';
  }

  async function sendDmViaApi(target, text, csrf) {
    const pk = target.pk || await resolveUserPk(target.username, csrf);
    if (!pk) return { fallbackToDom: true };
    target.pk = pk;

    const rolloutHash = getRolloutHash();
    const dtsg = getDtsgToken();
    const jazoest = getJazoest(dtsg || csrf);
    const clientCtx = String(Date.now()) + String(Math.floor(Math.random() * 900000 + 100000));

    const headers = {
      'x-csrftoken': csrf,
      'x-instagram-ajax': rolloutHash,
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-ig-www-claim': getWwwClaim(),
      'x-requested-with': 'XMLHttpRequest',
      'content-type': 'application/x-www-form-urlencoded'
    };

    const body = new URLSearchParams();
    body.append('recipient_users', JSON.stringify([[String(pk)]]));
    body.append('action', 'send_item');
    body.append('is_shh_mode', '0');
    body.append('client_context', clientCtx);
    body.append('mutation_token', clientCtx);
    body.append('offline_threading_id', clientCtx);
    body.append('text', text);
    if (dtsg) body.append('fb_dtsg', dtsg);
    if (jazoest) body.append('jazoest', jazoest);

    try {
      const res = await fetch('/api/v1/direct_v2/threads/broadcast/text/', {
        method: 'POST',
        credentials: 'include',
        headers: headers,
        body: body.toString()
      });

      let raw = await res.text();
      if (raw.startsWith('for (;;);')) raw = raw.substring(9).trim();
      let data = null;
      try { data = JSON.parse(raw); } catch(e) {}

      if (res.status === 429 || (data && (data.message === 'feedback_required' || data.spam))) {
        return { rateLimited: true };
      }

      if (res.ok && data && data.status === 'ok' && (data.payload || data.item_id || data.thread_id)) {
        return { success: true, via: 'api' };
      }

      if (data && data.message && (
        data.message.toLowerCase().includes('cannot') ||
        data.message.toLowerCase().includes('disabled') ||
        data.message.toLowerCase().includes('privacy') ||
        data.message.toLowerCase().includes('not allowed')
      )) {
        return { skipped: true, message: data.message };
      }

      return { fallbackToDom: true };
    } catch(e) {
      return { fallbackToDom: true };
    }
  }

  function openOrReuseDmWindow(initialUrl) {
    if (dmWin && !dmWin.closed) return dmWin;
    dmWin = window.open(initialUrl || 'https://www.instagram.com/direct/inbox/', 'ie_dm_worker', 'width=540,height=720,top=60,left=60');
    return dmWin;
  }

  function dismissDmPopups(doc) {
    if (!doc) return;
    try {
      const dialogs = Array.from(doc.querySelectorAll('div[role="dialog"]'));
      for (const dlg of dialogs) {
        const btns = Array.from(dlg.querySelectorAll('button, div[role="button"]'));
        const notNow = btns.find(b => {
          const t = (b.innerText || '').trim().toLowerCase();
          return t === 'not now' || t === 'cancel';
        });
        if (notNow && (dlg.innerText || '').toLowerCase().includes('notification')) {
          notNow.click();
        }
      }
    } catch(e) {}
  }

  function findDmComposer(doc) {
    if (!doc) return null;
    return doc.querySelector('div[role="textbox"][contenteditable="true"][aria-label*="Message" i]') ||
           doc.querySelector('div[role="textbox"][contenteditable="true"][data-lexical-editor="true"]') ||
           doc.querySelector('div[role="textbox"][contenteditable="true"]') ||
           doc.querySelector('textarea[placeholder*="Message" i]') ||
           doc.querySelector('textarea[aria-label*="Message" i]');
  }

  function getComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      return (el.value || '').trim();
    }
    const zwsp = String.fromCharCode(8203);
    return (el.innerText || el.textContent || '').split(zwsp).join('').trim();
  }

  async function setInputSafe(win, doc, input, value) {
    if (!input) return;
    try {
      input.focus();
      input.select();
      try { doc.execCommand('insertText', false, value); } catch(e) {}
      await sleep(80);
      if (input.value !== value) {
        if (input._valueTracker) {
          input._valueTracker.setValue(value === '' ? '__cleared__' : '');
        }
        const proto = input.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value');
        if (setter && setter.set) setter.set.call(input, value);
        else input.value = value;
        input.dispatchEvent(new win.InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: value }));
        input.dispatchEvent(new win.Event('change', { bubbles: true }));
      }
    } catch(e) {}
  }

  async function insertComposerText(win, doc, composer, value) {
    if (!composer) return false;
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      await setInputSafe(win, doc, composer, value);
      return (getComposerText(composer).length > 0);
    }

    try {
      const wanted = String(value || '').trim();
      if (getComposerText(composer) === wanted) return true;

      composer.focus();
      const sel = win.getSelection();
      if (getComposerText(composer).length > 0) {
        const clearRange = doc.createRange();
        clearRange.selectNodeContents(composer);
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(clearRange);
        }
        try { doc.execCommand('delete', false, null); } catch(e) {}
        await sleep(80);
      }

      const range = doc.createRange();
      range.selectNodeContents(composer);
      range.collapse(false);
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }

      // Attempt 1: Native execCommand (Lexical handles its beforeinput event and often returns false even when successful!)
      try { doc.execCommand('insertText', false, value); } catch(e) {}
      await sleep(180);
      if (getComposerText(composer).length > 0) return true;

      // Attempt 2: Synthetic beforeinput ONLY if composer is still empty after Lexical commit
      composer.dispatchEvent(new win.InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: 'insertText',
        data: value
      }));
      await sleep(180);
      if (getComposerText(composer).length > 0) return true;

      // Attempt 3: Synthetic paste ONLY if still empty
      try {
        const dt = new win.DataTransfer();
        dt.setData('text/plain', value);
        composer.dispatchEvent(new win.ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        }));
        await sleep(180);
      } catch(e) {}
      if (getComposerText(composer).length > 0) return true;

      // Attempt 4: Direct textContent fallback ONLY if still empty
      composer.textContent = value;
      composer.dispatchEvent(new win.InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertText',
        data: value
      }));
      await sleep(100);
      return (getComposerText(composer).length > 0);
    } catch(e) {
      return false;
    }
  }

  function findSendButton(doc, composer) {
    if (!doc) return null;
    const isSendCandidate = (el) => {
      if (!el || el.closest('nav')) return false;
      if (el.getAttribute('aria-disabled') === 'true' || el.disabled) return false;
      const txt = (el.innerText || '').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
      return txt === 'send' || aria === 'send';
    };

    let scope = composer ? composer.parentElement : null;
    for (let i = 0; i < 6 && scope && scope !== doc.body; i++) {
      const localBtns = Array.from(scope.querySelectorAll('button, div[role="button"]'));
      const found = localBtns.find(isSendCandidate);
      if (found) return found;
      scope = scope.parentElement;
    }

    const allBtns = Array.from(doc.querySelectorAll('button, div[role="button"]'));
    return allBtns.find(isSendCandidate) || null;
  }

  async function tryDirectNewInWindow(win, cleanUser) {
    try {
      win.location.href = 'https://www.instagram.com/direct/new/';
    } catch(e) {
      return { failed: true, message: 'Could not open Direct compose' };
    }
    await sleep(1400);

    const searchStart = Date.now();
    let searchInput = null;
    while (Date.now() - searchStart < 9000) {
      if (isPaused || isStopped) return { paused: true };
      if (win.closed) return { needsWindow: true };
      try {
        const doc = win.document;
        if (doc && doc.readyState === 'complete') {
          dismissDmPopups(doc);
          searchInput = doc.querySelector('input[name="queryBox"]') ||
                        doc.querySelector('input[placeholder*="Search" i]') ||
                        doc.querySelector('input[aria-label*="Search" i]');
          if (searchInput) break;
        }
      } catch(e) {}
      await sleep(300);
    }

    if (!searchInput) return { skipped: true, message: 'Direct compose search input not available' };

    await setInputSafe(win, win.document, searchInput, cleanUser);
    await sleep(600);

    const rowStart = Date.now();
    let userRow = null;
    while (Date.now() - rowStart < 6500) {
      if (isPaused || isStopped) return { paused: true };
      try {
        const doc = win.document;
        const els = Array.from(doc.querySelectorAll('span, div[dir="auto"]'));
        for (const el of els) {
          const txt = stripAt((el.innerText || '').trim().toLowerCase());
          if (txt === cleanUser.toLowerCase()) {
            const btn = el.closest('div[role="button"], button, label') || el.parentElement;
            if (btn && !btn.closest('nav')) {
              userRow = btn;
              break;
            }
          }
        }
        if (userRow) break;
      } catch(e) {}
      await sleep(300);
    }

    if (!userRow) return { skipped: true, message: 'Recipient cannot be messaged via Direct search' };

    userRow.click();
    await sleep(450);

    const chatStart = Date.now();
    while (Date.now() - chatStart < 4000) {
      try {
        const doc = win.document;
        const chatBtn = Array.from(doc.querySelectorAll('button, div[role="button"]')).find(b => {
          const t = (b.innerText || '').trim().toLowerCase();
          return (t === 'chat' || t === 'next') && b.getAttribute('aria-disabled') !== 'true' && !b.disabled;
        });
        if (chatBtn) {
          chatBtn.click();
          return { openedThread: true };
        }
      } catch(e) {}
      await sleep(250);
    }

    return { skipped: true, message: 'Chat button unavailable for this user' };
  }

  async function sendDmViaDom(target, text) {
    const cleanUser = stripAt(target.username);
    const targetUrl = 'https://www.instagram.com/' + encodeURIComponent(cleanUser) + '/';
    const win = openOrReuseDmWindow(targetUrl);
    if (!win) return { needsWindow: true };

    try {
      if (!win.location.href.toLowerCase().includes('/' + cleanUser.toLowerCase())) {
        win.location.href = targetUrl;
      }
    } catch(e) {
      try { win.location.href = targetUrl; } catch(err) { return { needsWindow: true }; }
    }

    await sleep(1200);

    // 1. Wait for profile page and look for Message button
    const profileStart = Date.now();
    let msgBtn = null;
    let profileLoadedAt = 0;

    while (Date.now() - profileStart < 12000) {
      if (isPaused || isStopped) return { paused: true };
      if (win.closed) return { needsWindow: true };

      try {
        const doc = win.document;
        if (doc && doc.readyState === 'complete' && win.location.pathname.toLowerCase().includes(cleanUser.toLowerCase())) {
          if (!profileLoadedAt) profileLoadedAt = Date.now();
          dismissDmPopups(doc);

          const bodyTxt = (doc.body ? doc.body.innerText : '').toLowerCase();
          if (Date.now() - profileLoadedAt > 1200 && (bodyTxt.includes("page isn't available") || bodyTxt.includes("sorry, this page"))) {
            return { skipped: true, message: 'Profile not found or unavailable' };
          }

          const btns = Array.from(doc.querySelectorAll('button, div[role="button"], a[role="link"], a[role="button"]'));
          msgBtn = btns.find(b => {
            if (b.closest('nav')) return false;
            const txt = (b.innerText || '').trim().toLowerCase();
            const aria = (b.getAttribute('aria-label') || '').trim().toLowerCase();
            return txt === 'message' || txt === 'send message' || aria === 'message';
          });
          if (msgBtn) break;

          // If profile action area is loaded without a Message button after 3.5s, fall back to /direct/new/
          if (Date.now() - profileLoadedAt > 3500) break;
        }
      } catch(e) {}
      await sleep(350);
    }

    if (msgBtn) {
      msgBtn.click();
    } else {
      log('No direct profile Message button for @' + cleanUser + ', trying Direct compose...', '#8b949e');
      const directRes = await tryDirectNewInWindow(win, cleanUser);
      if (directRes && (directRes.paused || directRes.needsWindow || directRes.skipped || directRes.failed)) {
        return directRes;
      }
    }

    // 2. Wait for DM composer box
    const compStart = Date.now();
    let composer = null;
    while (Date.now() - compStart < 10000) {
      if (isPaused || isStopped) return { paused: true };
      if (win.closed) return { needsWindow: true };
      try {
        const doc = win.document;
        dismissDmPopups(doc);
        const bodyTxt = (doc.body ? doc.body.innerText : '').toLowerCase();
        if (bodyTxt.includes("you can't message this account") || bodyTxt.includes("not everyone can message")) {
          return { skipped: true, message: 'Recipient restricts incoming DMs' };
        }
        composer = findDmComposer(doc);
        if (composer) break;
      } catch(e) {}
      await sleep(300);
    }

    if (!composer) {
      return { skipped: true, message: 'DM box did not open (account may block messages)' };
    }

    // 3. Type message and send
    const doc = win.document;
    const inserted = await insertComposerText(win, doc, composer, text);
    if (!inserted) {
      return { failed: true, message: 'Could not insert text into message box' };
    }

    await sleep(500);

    const sendBtn = findSendButton(doc, composer);
    if (sendBtn) {
      sendBtn.click();
    } else {
      composer.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      composer.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }

    // 4. Verify composer cleared
    const verifyStart = Date.now();
    while (Date.now() - verifyStart < 4500) {
      try {
        if (getComposerText(composer) === '') {
          return { success: true, via: 'dom' };
        }
      } catch(e) {}
      await sleep(250);
    }

    return { failed: true, message: 'Could not confirm DM send in UI' };
  }

  function showResultsSection() {
    const resBox = document.getElementById('iedm-results-container');
    if (!resBox) return;
    resBox.style.display = 'block';
    const sc = document.getElementById('iedm-res-sent-count');
    const kc = document.getElementById('iedm-res-skipped-count');
    const fc = document.getElementById('iedm-res-failed-count');
    const fRow = document.getElementById('iedm-res-failed-row');
    if (sc) sc.innerText = sentList.length;
    if (kc) kc.innerText = skippedList.length;
    if (fc) fc.innerText = failedList.length;
    if (fRow) fRow.style.display = failedList.length > 0 ? 'flex' : 'none';
    panel.scrollTop = panel.scrollHeight;
  }

  async function processNext() {
    if (isProcessing || isPaused || isStopped || currentIndex >= targets.length) return;
    isProcessing = true;
    try {
      const t = targets[currentIndex];
      const cleanUser = stripAt(t.username);
      const csrf = getCsrfToken();

      if (!csrf) {
        statusText.innerHTML = '<span style="color:#ff7b72;">❌ Authentication Error</span>';
        substatusText.innerText = 'Please make sure you are logged in to instagram.com!';
        return;
      }

      const viewerId = getViewerId();
      if (viewerId && t.pk && String(t.pk) === String(viewerId)) {
        skippedCount++;
        skippedList.push(cleanUser);
        log('⏭ @' + cleanUser + ': Skipped (your own account)', '#e3b341');
        currentIndex++;
        updateCounts();
        progBar.style.width = Math.round((currentIndex / targets.length) * 100) + '%';
        isProcessing = false;
        processNext();
        return;
      }

      const msgToSend = renderMessageForTarget(t);
      const activeMode = modeSelect ? modeSelect.value : deliveryMode;

      statusText.innerText = 'Messaging @' + cleanUser + ' (' + (currentIndex + 1) + '/' + targets.length + ')...';
      substatusText.innerText = activeMode === 'dom' ? 'Opening profile & DM composer...' : 'Attempting authenticated Direct delivery...';
      log('[' + (currentIndex + 1) + '/' + targets.length + '] Sending DM to @' + cleanUser + '...', '#58a6ff');

      let res = null;
      if (activeMode === 'smart') {
        res = await sendDmViaApi(t, msgToSend, csrf);
        if (res && res.fallbackToDom) {
          substatusText.innerText = 'Switching to DM Helper Window for @' + cleanUser + '...';
          res = await sendDmViaDom(t, msgToSend);
        }
      } else {
        res = await sendDmViaDom(t, msgToSend);
      }

      if (res && res.paused) return;

      if (res && res.needsWindow) {
        isPaused = true;
        toggleBtn.innerText = '▶ Resume';
        guideMsg.style.display = 'block';
        statusText.innerHTML = '<span style="color:#58a6ff;">🪟 Click "Open DM Helper Window & Resume" above!</span>';
        substatusText.innerText = 'Browser blocked automatic popup; 1 click grants permission for all remaining messages.';
        log('🪟 Waiting for user click to open DM Helper Window...', '#58a6ff');
        return;
      }

      if (res && res.rateLimited) {
        statusText.innerHTML = '<span style="color:#ff7b72;">⚠️ Instagram Action Limit Detected</span>';
        substatusText.innerText = 'Cooling down 60s to protect your account...';
        log('⚠️ Action limit detected! Cooling down 60s...', '#ff7b72');
        await sleep(60000);
        if (!isPaused && !isStopped) {
          isProcessing = false;
          processNext();
        }
        return;
      }

      if (res && res.success) {
        sentCount++;
        sentList.push(cleanUser);
        guideMsg.style.display = 'none';
        const viaTxt = res.via === 'api' ? ' (⚡ API)' : ' (🪟 UI)';
        statusText.innerHTML = '<span style="color:#3fb950;">✓ Sent DM to @' + cleanUser + viaTxt + '</span>';
        substatusText.innerText = sentCount + ' sent so far';
        log('✓ @' + cleanUser + ': DM sent' + viaTxt, '#3fb950');
      } else if (res && res.skipped) {
        skippedCount++;
        skippedList.push(cleanUser);
        statusText.innerHTML = '<span style="color:#e3b341;">⏭ Skipped @' + cleanUser + '</span>';
        substatusText.innerText = res.message || 'Skipped';
        log('⏭ @' + cleanUser + ': ' + (res.message || 'Skipped'), '#e3b341');
      } else {
        failedCount++;
        failedList.push(cleanUser);
        statusText.innerHTML = '<span style="color:#ff7b72;">✗ Failed @' + cleanUser + '</span>';
        substatusText.innerText = (res && res.message) || 'Could not send message';
        log('✗ @' + cleanUser + ': ' + ((res && res.message) || 'Failed'), '#ff7b72');
      }

      currentIndex++;
      updateCounts();
      progBar.style.width = Math.round((currentIndex / targets.length) * 100) + '%';

      if (currentIndex < targets.length) {
        const delay = getDelay();
        let remaining = Math.round(delay / 1000);
        const nextUser = stripAt(targets[currentIndex].username);
        log('⏳ Pacing delay ' + remaining + 's before @' + nextUser + '...', '#8b949e');
        const timer = setInterval(() => {
          if (isPaused || isStopped) { clearInterval(timer); return; }
          remaining--;
          if (remaining > 0) {
            substatusText.innerText = 'Next message (@' + nextUser + ') in ' + remaining + 's...';
          } else {
            clearInterval(timer);
            processNext();
          }
        }, 1000);
      } else {
        statusText.innerHTML = '<span style="color:#3fb950; font-weight:700;">🎉 DM Queue Complete!</span>';
        substatusText.innerText = sentCount + ' sent · ' + skippedCount + ' skipped · ' + failedCount + ' failed';
        log('🎉 Finished queue: ' + sentCount + ' sent, ' + skippedCount + ' skipped, ' + failedCount + ' failed.', '#3fb950');
        toggleBtn.innerText = '✓ Finished';
        toggleBtn.disabled = true;
        showResultsSection();
      }
    } finally {
      isProcessing = false;
    }
  }

  function copySimpleList(name, arr, btn) {
    if (!arr.length) { alert('The ' + name + ' list is empty.'); return; }
    const txt = arr.join(String.fromCharCode(10));
    navigator.clipboard.writeText(txt).then(() => {
      if (btn) {
        const old = btn.innerText;
        btn.innerText = '✓ Copied!';
        setTimeout(() => { btn.innerText = old; }, 2000);
      }
    }).catch(() => prompt('Copy ' + name + ':', txt));
  }

  const copySentBtn = document.getElementById('iedm-copy-sent-btn');
  const copySkippedBtn = document.getElementById('iedm-copy-skipped-btn');
  const copyFailedBtn = document.getElementById('iedm-copy-failed-btn');
  const dlAllBtn = document.getElementById('iedm-dl-all-btn');

  if (copySentBtn) copySentBtn.onclick = function() { copySimpleList('Sent', sentList, this); };
  if (copySkippedBtn) copySkippedBtn.onclick = function() { copySimpleList('Skipped', skippedList, this); };
  if (copyFailedBtn) copyFailedBtn.onclick = function() { copySimpleList('Failed', failedList, this); };
  if (dlAllBtn) dlAllBtn.onclick = function() {
    const report = { timestamp: new Date().toISOString(), messageTemplate, sent: sentList, skipped: skippedList, failed: failedList };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dm_results_' + Date.now() + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (openWinBtn) {
    openWinBtn.onclick = () => {
      const firstUser = targets[currentIndex] ? stripAt(targets[currentIndex].username) : '';
      const url = firstUser ? ('https://www.instagram.com/' + encodeURIComponent(firstUser) + '/') : 'https://www.instagram.com/direct/inbox/';
      const w = openOrReuseDmWindow(url);
      if (w) {
        guideMsg.style.display = 'none';
        isPaused = false;
        toggleBtn.innerText = '⏸ Pause';
        processNext();
      } else {
        alert('Popup still blocked! Please allow popups for instagram.com in your browser address bar.');
      }
    };
  }

  toggleBtn.onclick = () => {
    if (toggleBtn.disabled) return;
    if (!hasStarted || isPaused) {
      hasStarted = true;
      isPaused = false;
      toggleBtn.innerText = '⏸ Pause';
      // Pre-open reusable DM helper window synchronously inside user click if Visual DM mode selected
      if ((modeSelect ? modeSelect.value : deliveryMode) === 'dom') {
        const firstUser = targets[currentIndex] ? stripAt(targets[currentIndex].username) : '';
        openOrReuseDmWindow(firstUser ? ('https://www.instagram.com/' + encodeURIComponent(firstUser) + '/') : 'https://www.instagram.com/direct/inbox/');
      }
      log('▶ DM Auto-Pilot started', '#58a6ff');
      processNext();
    } else {
      isPaused = true;
      toggleBtn.innerText = '▶ Resume';
      substatusText.innerText = 'Paused by user';
      log('⏸ Paused by user', '#e3b341');
    }
  };

  stopBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    statusText.innerText = '🛑 Automation Stopped';
    substatusText.innerText = 'Stopped at ' + currentIndex + '/' + targets.length;
    log('🛑 Stopped by user', '#ff7b72');
    toggleBtn.disabled = true;
    showResultsSection();
  };

  closeBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    panel.remove();
  };

  log('💬 Ready with ' + targets.length + ' target(s). Click Start DM Auto-Pilot.', '#8b949e');
})();`;
}

// Standalone in-browser Live Profile Stats Fetcher + Bridge script generator
function generateLiveStatsScript(targets, options) {
  const opts = options || {};
  const normalizedTargets = (targets || []).map(t => {
    if (typeof t === 'string') return { username: t, pk: '' };
    return {
      username: String(t.username || ''),
      pk: String(t.pk || '')
    };
  }).filter(t => t.username);

  const dashboardUrl = String(opts.dashboardUrl || 'https://instaextract.in/dashboard.html');

  return `(async function() {
  const targets = ${JSON.stringify(normalizedTargets)};
  const dashboardUrl = ${JSON.stringify(dashboardUrl)};
  let isPaused = false;
  let isStopped = false;
  let currentIndex = 0;
  let successCount = 0;
  let failCount = 0;
  const updates = [];
  const openedDashboardWindows = new Set();

  if (!window.location.hostname.includes('instagram.com')) {
    alert('Please switch to your active tab on https://www.instagram.com where you are logged in, then paste this script in DevTools console!');
    return;
  }

  const old = document.getElementById('insta-stats-suite');
  if (old) old.remove();

  const panel = document.createElement('div');
  panel.id = 'insta-stats-suite';
  panel.style.cssText = 'position:fixed; bottom:24px; right:24px; z-index:2147483647; background:#161b22; color:#f0f6fc; border:1px solid #30363d; border-radius:14px; padding:18px; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; width:390px; max-height:90vh; overflow-y:auto; box-shadow:0 16px 48px rgba(0,0,0,0.85); font-size:13px; line-height:1.5; box-sizing:border-box;';
  panel.innerHTML = [
    '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">',
      '<div style="display:flex; align-items:center; gap:8px;">',
        '<span style="font-size:18px;">📊</span>',
        '<strong style="background:linear-gradient(45deg,#58a6ff,#bc1888);-webkit-background-clip:text;-webkit-text-fill-color:transparent; font-size:1.1rem; font-weight:700;">InstaExtract Live Stats</strong>',
      '</div>',
      '<button id="ies-close-btn" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:1.4rem;line-height:1;padding:0;" title="Close">&times;</button>',
    '</div>',
    '<div style="font-size:0.84rem; color:#8b949e; margin-bottom:8px; display:flex; justify-content:space-between;">',
      '<span>Queue: <strong>' + targets.length + '</strong> profile(s)</span>',
      '<span id="ies-counts" style="color:#58a6ff; font-weight:600;">0/' + targets.length + ' fetched</span>',
    '</div>',
    '<div id="ies-status" style="font-size:0.88rem; font-weight:600; margin-bottom:2px; color:#58a6ff;">Fetching live Instagram stats...</div>',
    '<div id="ies-substatus" style="font-size:0.78rem; color:#8b949e; margin-bottom:8px;">Connecting with your residential session...</div>',
    '<div style="height:6px; background:#30363d; border-radius:3px; overflow:hidden; margin-bottom:10px;">',
      '<div id="ies-prog-bar" style="height:100%; width:0%; background:linear-gradient(45deg,#58a6ff,#3fb950); transition:width 0.3s;"></div>',
    '</div>',
    '<div id="ies-log" style="height:120px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:6px 8px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:#8b949e; margin-bottom:10px; line-height:1.45; word-break:break-word;"></div>',
    '<div style="display:flex; gap:8px; margin-bottom:8px;">',
      '<button id="ies-toggle-btn" style="flex:1; background:#21262d; color:#f0f6fc; border:1px solid #30363d; border-radius:6px; padding:7px; font-weight:600; cursor:pointer; font-size:12px;">⏸ Pause</button>',
      '<button id="ies-stop-btn" style="background:#21262d; color:#ff7b72; border:1px solid #30363d; border-radius:6px; padding:7px 14px; cursor:pointer; font-size:12px;">Stop</button>',
    '</div>',
    '<div id="ies-actions" style="display:none; flex-direction:column; gap:6px;">',
      '<button id="ies-sync-btn" style="width:100%; background:linear-gradient(45deg,#3897f0,#833ab4,#e1306c); color:white; border:none; border-radius:7px; padding:9px; font-weight:700; cursor:pointer; font-size:12.5px;">🚀 Sync Stats &amp; Connect Dashboard</button>',
      '<button id="ies-copy-btn" style="width:100%; background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; padding:7px; font-size:11.5px; cursor:pointer;">📋 Copy Stats JSON</button>',
    '</div>'
  ].join('');
  document.body.appendChild(panel);

  const statusText = document.getElementById('ies-status');
  const substatusText = document.getElementById('ies-substatus');
  const countsText = document.getElementById('ies-counts');
  const progBar = document.getElementById('ies-prog-bar');
  const logBox = document.getElementById('ies-log');
  const toggleBtn = document.getElementById('ies-toggle-btn');
  const stopBtn = document.getElementById('ies-stop-btn');
  const closeBtn = document.getElementById('ies-close-btn');
  const actionsWrap = document.getElementById('ies-actions');
  const syncBtn = document.getElementById('ies-sync-btn');
  const copyBtn = document.getElementById('ies-copy-btn');

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function log(msg, color) {
    if (!logBox) return;
    const item = document.createElement('div');
    if (color) item.style.color = color;
    item.innerText = msg;
    logBox.appendChild(item);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function stripAt(raw) {
    let u = String(raw || '').trim();
    while (u.startsWith('@')) u = u.slice(1);
    return u.trim().toLowerCase();
  }

  function isDigits(s) {
    if (!s) return false;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 48 || c > 57) return false;
    }
    return true;
  }

  function pickValidCount() {
    for (let i = 0; i < arguments.length; i++) {
      const v = arguments[i];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
      if (typeof v === 'string' && isDigits(v.trim())) return parseInt(v.trim(), 10);
    }
    return null;
  }

  function getCsrfToken() {
    const parts = document.cookie.split(';');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].trim();
      if (p.startsWith('csrftoken=')) return p.slice(10);
    }
    return '';
  }

  async function safeParseIgJson(res) {
    let raw = await res.text();
    if (raw && raw.startsWith('for (;;);')) raw = raw.substring(9).trim();
    return JSON.parse(raw);
  }

  function isAllowedDashboardOrigin(origin, source) {
    if (source && openedDashboardWindows.has(source)) return true;
    if (!origin) return false;
    if (origin === 'https://instaextract.in' || origin === 'https://www.instaextract.in') return true;
    if (origin === 'http://localhost' || origin.startsWith('http://localhost:') || origin === 'http://127.0.0.1' || origin.startsWith('http://127.0.0.1:')) return true;
    try {
      const u = new URL(origin);
      if (u.protocol === 'https:' && u.hostname.endsWith('.cloudfront.net')) return true;
    } catch(e) {}
    return false;
  }

  async function fetchUserStatsLive(username, pk) {
    const cleanUser = stripAt(username);
    let resolvedPk = pk ? String(pk).trim() : '';
    if (!cleanUser && !resolvedPk) return { success: false, error: 'Missing username' };

    const csrf = getCsrfToken();
    const headers = {
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-requested-with': 'XMLHttpRequest'
    };
    if (csrf) headers['x-csrftoken'] = csrf;

    let lastStatus = 0;
    let rateLimited = false;

    if (cleanUser) {
      try {
        const res = await fetch('/api/v1/users/web_profile_info/?username=' + encodeURIComponent(cleanUser), {
          credentials: 'include',
          headers: headers
        });
        lastStatus = res.status;
        if (res.status === 429) rateLimited = true;
        if (res.ok) {
          const d = await safeParseIgJson(res);
          const u = (d && d.data && d.data.user) ? d.data.user : (d && d.user ? d.user : null);
          if (u) {
            if (!resolvedPk && (u.id || u.pk)) resolvedPk = String(u.id || u.pk);
            const fCnt = pickValidCount(u.edge_followed_by && u.edge_followed_by.count, u.follower_count, u.followers_count);
            const flCnt = pickValidCount(u.edge_follow && u.edge_follow.count, u.following_count);
            if (fCnt !== null && flCnt !== null) {
              return {
                success: true,
                username: u.username || cleanUser,
                pk: resolvedPk,
                followerCount: fCnt,
                followingCount: flCnt,
                isPrivate: typeof u.is_private === 'boolean' ? u.is_private : undefined,
                isVerified: typeof u.is_verified === 'boolean' ? u.is_verified : undefined,
                fullName: typeof u.full_name === 'string' ? u.full_name : undefined
              };
            }
          }
        }
      } catch(e) {}
    }

    if (!resolvedPk && cleanUser && !rateLimited) {
      try {
        const sRes = await fetch('/api/v1/web/search/topsearch/?query=' + encodeURIComponent(cleanUser), {
          credentials: 'include',
          headers: headers
        });
        if (sRes.status === 429) rateLimited = true;
        if (sRes.ok) {
          const sData = await safeParseIgJson(sRes);
          const list = sData && sData.users ? sData.users : [];
          const hit = list.find(item => item && item.user && item.user.username && item.user.username.toLowerCase() === cleanUser);
          if (hit && hit.user && (hit.user.pk || hit.user.id)) {
            resolvedPk = String(hit.user.pk || hit.user.id);
          }
        }
      } catch(e) {}
    }

    if (resolvedPk && !rateLimited) {
      try {
        const infoRes = await fetch('/api/v1/users/' + encodeURIComponent(resolvedPk) + '/info/', {
          credentials: 'include',
          headers: headers
        });
        lastStatus = infoRes.status;
        if (infoRes.status === 429) rateLimited = true;
        if (infoRes.ok) {
          const infoData = await safeParseIgJson(infoRes);
          const u = (infoData && infoData.user) ? infoData.user : (infoData && infoData.data && infoData.data.user ? infoData.data.user : null);
          if (u) {
            const fCnt = pickValidCount(u.follower_count, u.followers_count, u.edge_followed_by && u.edge_followed_by.count);
            const flCnt = pickValidCount(u.following_count, u.edge_follow && u.edge_follow.count);
            if (fCnt !== null && flCnt !== null) {
              return {
                success: true,
                username: u.username || cleanUser,
                pk: String(u.pk || u.id || resolvedPk),
                followerCount: fCnt,
                followingCount: flCnt,
                isPrivate: typeof u.is_private === 'boolean' ? u.is_private : undefined,
                isVerified: typeof u.is_verified === 'boolean' ? u.is_verified : undefined,
                fullName: typeof u.full_name === 'string' ? u.full_name : undefined
              };
            }
          }
        }
      } catch(e) {}
    }

    if (rateLimited) return { success: false, rateLimited: true, status: 429, error: 'Rate limited by Instagram (HTTP 429)' };
    if (lastStatus === 401 || lastStatus === 403) return { success: false, authError: true, status: lastStatus, error: 'Session expired or unauthorized' };
    if (lastStatus === 404) return { success: false, notFound: true, status: 404, error: 'Profile not found' };
    return { success: false, status: lastStatus, error: 'Could not fetch live stats' };
  }

  // Install persistent bridge so newly synced dashboard tabs get live 1-click Check Stats
  if (window.__instaExtractBridgeHandler) {
    window.removeEventListener('message', window.__instaExtractBridgeHandler);
  }
  window.__instaExtractBridgeHandler = async function(event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (!isAllowedDashboardOrigin(event.origin, event.source)) return;
    const replyOrigin = event.origin && event.origin !== 'null' ? event.origin : '*';

    if (msg.type === 'INSTA_BRIDGE_PING') {
      try {
        event.source && event.source.postMessage({ type: 'INSTA_BRIDGE_PONG', requestId: msg.requestId || null }, replyOrigin);
      } catch(e) {}
      return;
    }

    if (msg.type === 'INSTA_FETCH_USER_STATS') {
      const result = await fetchUserStatsLive(msg.username, msg.pk);
      try {
        event.source && event.source.postMessage({
          type: 'INSTA_USER_STATS_RESULT',
          requestId: msg.requestId,
          requestedUsername: stripAt(msg.username),
          ...result
        }, replyOrigin);
      } catch(e) {}
    }
  };
  window.addEventListener('message', window.__instaExtractBridgeHandler);

  function syncToDashboard() {
    const patchPayload = { type: 'INSTA_STATS_PATCH', updates: updates };
    const serialized = JSON.stringify(patchPayload);
    let targetOrigin = 'https://instaextract.in';
    try { targetOrigin = new URL(dashboardUrl).origin; } catch(e) {}
    const win = window.open(dashboardUrl, '_blank');
    if (win) {
      openedDashboardWindows.add(win);
      win.name = serialized;
      let attempts = 0;
      const timer = setInterval(() => {
        attempts++;
        try { win.postMessage(patchPayload, targetOrigin); } catch(e) {}
        if (attempts >= 10) clearInterval(timer);
      }, 450);
      return true;
    }
    return false;
  }

  function showDoneActions() {
    if (actionsWrap) actionsWrap.style.display = 'flex';
    toggleBtn.disabled = true;
    const autoSynced = updates.length > 0 ? syncToDashboard() : false;
    if (autoSynced) {
      substatusText.innerText = 'Synced ' + updates.length + ' profile(s) to dashboard! Keep this tab open for live Check Stats.';
    } else if (updates.length > 0) {
      substatusText.innerText = 'Click "Sync Stats & Connect Dashboard" below to apply updates.';
    }
  }

  async function processNext() {
    if (isPaused || isStopped || currentIndex >= targets.length) return;
    const t = targets[currentIndex];
    const clean = stripAt(t.username);
    statusText.innerText = 'Checking @' + clean + ' (' + (currentIndex + 1) + '/' + targets.length + ')...';
    substatusText.innerText = 'Querying live Instagram profile counts...';

    let res = await fetchUserStatsLive(clean, t.pk);
    if (res && res.rateLimited) {
      statusText.innerHTML = '<span style="color:#ff7b72;">⚠️ Rate Limit Cooldown (35s)...</span>';
      log('⚠️ HTTP 429 for @' + clean + '. Cooling down 35s...', '#ff7b72');
      await sleep(35000);
      if (isPaused || isStopped) return;
      res = await fetchUserStatsLive(clean, t.pk);
    }

    if (res && res.success) {
      successCount++;
      updates.push({
        username: res.username || clean,
        requestedUsername: clean,
        pk: res.pk || t.pk || '',
        followerCount: res.followerCount,
        followingCount: res.followingCount,
        isPrivate: res.isPrivate,
        isVerified: res.isVerified,
        fullName: res.fullName
      });
      log('✓ @' + clean + ': ' + Number(res.followerCount).toLocaleString() + ' followers · ' + Number(res.followingCount).toLocaleString() + ' following', '#3fb950');
    } else {
      failCount++;
      log('✗ @' + clean + ': ' + ((res && res.error) || 'Failed'), '#ff7b72');
    }

    currentIndex++;
    countsText.innerText = currentIndex + '/' + targets.length + ' checked';
    progBar.style.width = Math.round((currentIndex / targets.length) * 100) + '%';

    if (currentIndex < targets.length) {
      const delay = Math.floor(Math.random() * 1000) + 1400;
      await sleep(delay);
      processNext();
    } else {
      statusText.innerHTML = '<span style="color:#3fb950;">✅ Complete: ' + successCount + ' fetched' + (failCount ? ', ' + failCount + ' failed' : '') + '</span>';
      showDoneActions();
    }
  }

  toggleBtn.onclick = () => {
    if (toggleBtn.disabled) return;
    isPaused = !isPaused;
    toggleBtn.innerText = isPaused ? '▶ Resume' : '⏸ Pause';
    if (!isPaused) processNext();
    else substatusText.innerText = 'Paused by user.';
  };

  stopBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    statusText.innerText = '🛑 Stopped (' + successCount + ' fetched)';
    showDoneActions();
  };

  closeBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    panel.remove();
  };

  if (syncBtn) {
    syncBtn.onclick = () => {
      if (!syncToDashboard()) {
        alert('Popup blocked! Allow popups for instagram.com or copy the Stats JSON.');
      }
    };
  }

  if (copyBtn) {
    copyBtn.onclick = () => {
      const jsonStr = JSON.stringify({ type: 'INSTA_STATS_PATCH', updates: updates }, null, 2);
      navigator.clipboard.writeText(jsonStr).then(() => {
        copyBtn.innerText = '✓ Copied Stats JSON!';
        setTimeout(() => { copyBtn.innerText = '📋 Copy Stats JSON'; }, 2500);
      }).catch(() => prompt('Copy stats JSON:', jsonStr));
    };
  }

  if (targets.length === 0) {
    statusText.innerText = '🔗 Live Stats Bridge Active';
    substatusText.innerText = 'Click Sync below to link your dashboard tab.';
    showDoneActions();
  } else {
    processNext();
  }
})();`;
}

// Standalone in-browser Missing Follower Diagnostic Script (Unfollowed vs Blocked vs Disabled vs Renamed)
function generateUnfollowerDiagnosisScript(targets, options) {
  const opts = options || {};
  const normalizedTargets = (targets || []).map(t => {
    if (typeof t === 'string') return { username: t, pk: '' };
    return {
      username: String(t.username || ''),
      pk: String(t.pk || '')
    };
  }).filter(t => t.username || t.pk);

  const dashboardUrl = String(opts.dashboardUrl || 'https://instaextract.in/dashboard.html');
  const accountKey = String(opts.accountKey || '');

  return `(async function() {
  const targets = ${JSON.stringify(normalizedTargets)};
  const dashboardUrl = ${JSON.stringify(dashboardUrl)};
  const accountKey = ${JSON.stringify(accountKey)};
  let isPaused = false;
  let isStopped = false;
  let currentIndex = 0;
  let doneCount = 0;
  let blockedCount = 0;
  let disabledCount = 0;
  let unfollowedCount = 0;
  const results = [];
  const openedDashboardWindows = new Set();

  if (!window.location.hostname.includes('instagram.com')) {
    alert('Please switch to your active tab on https://www.instagram.com where you are logged in, then paste this script in DevTools console!');
    return;
  }

  const old = document.getElementById('insta-diagnose-suite');
  if (old) old.remove();

  const panel = document.createElement('div');
  panel.id = 'insta-diagnose-suite';
  panel.style.cssText = 'position:fixed; bottom:24px; right:24px; z-index:2147483647; background:#161b22; color:#f0f6fc; border:1px solid #30363d; border-radius:14px; padding:18px; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; width:405px; max-height:90vh; overflow-y:auto; box-shadow:0 16px 48px rgba(0,0,0,0.85); font-size:13px; line-height:1.5; box-sizing:border-box;';
  panel.innerHTML = [
    '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">',
      '<div style="display:flex; align-items:center; gap:8px;">',
        '<span style="font-size:18px;">🔬</span>',
        '<strong style="background:linear-gradient(45deg,#f09433,#dc2743,#58a6ff);-webkit-background-clip:text;-webkit-text-fill-color:transparent; font-size:1.1rem; font-weight:700;">InstaExtract Unfollower Classifier</strong>',
      '</div>',
      '<button id="ied-close-btn" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:1.4rem;line-height:1;padding:0;" title="Close">&times;</button>',
    '</div>',
    '<div style="font-size:0.84rem; color:#8b949e; margin-bottom:8px; display:flex; justify-content:space-between;">',
      '<span>Queue: <strong>' + targets.length + '</strong> missing account(s)</span>',
      '<span id="ied-counts" style="color:#58a6ff; font-weight:600;">0/' + targets.length + ' probed</span>',
    '</div>',
    '<div id="ied-status" style="font-size:0.88rem; font-weight:600; margin-bottom:2px; color:#58a6ff;">Diagnosing unfollows vs blocks vs disabled...</div>',
    '<div id="ied-substatus" style="font-size:0.78rem; color:#8b949e; margin-bottom:8px;">Running authenticated + public checks from your residential IP...</div>',
    '<div style="height:6px; background:#30363d; border-radius:3px; overflow:hidden; margin-bottom:10px;">',
      '<div id="ied-prog-bar" style="height:100%; width:0%; background:linear-gradient(45deg,#e1306c,#58a6ff); transition:width 0.3s;"></div>',
    '</div>',
    '<div id="ied-log" style="height:130px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:6px 8px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; color:#8b949e; margin-bottom:10px; line-height:1.45; word-break:break-word;"></div>',
    '<div style="display:flex; gap:8px; margin-bottom:8px;">',
      '<button id="ied-toggle-btn" style="flex:1; background:#21262d; color:#f0f6fc; border:1px solid #30363d; border-radius:6px; padding:7px; font-weight:600; cursor:pointer; font-size:12px;">⏸ Pause</button>',
      '<button id="ied-stop-btn" style="background:#21262d; color:#ff7b72; border:1px solid #30363d; border-radius:6px; padding:7px 14px; cursor:pointer; font-size:12px;">Stop</button>',
    '</div>',
    '<div id="ied-actions" style="display:none; flex-direction:column; gap:6px;">',
      '<button id="ied-sync-btn" style="width:100%; background:linear-gradient(45deg,#f09433,#dc2743,#bc1888); color:white; border:none; border-radius:7px; padding:9px; font-weight:700; cursor:pointer; font-size:12.5px;">🚀 Sync Results to Unfollower Tracker</button>',
      '<button id="ied-copy-btn" style="width:100%; background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; padding:7px; font-size:11.5px; cursor:pointer;">📋 Copy Diagnosis JSON</button>',
    '</div>'
  ].join('');
  document.body.appendChild(panel);

  const statusText = document.getElementById('ied-status');
  const substatusText = document.getElementById('ied-substatus');
  const countsText = document.getElementById('ied-counts');
  const progBar = document.getElementById('ied-prog-bar');
  const logBox = document.getElementById('ied-log');
  const toggleBtn = document.getElementById('ied-toggle-btn');
  const stopBtn = document.getElementById('ied-stop-btn');
  const closeBtn = document.getElementById('ied-close-btn');
  const actionsWrap = document.getElementById('ied-actions');
  const syncBtn = document.getElementById('ied-sync-btn');
  const copyBtn = document.getElementById('ied-copy-btn');

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function log(msg, color) {
    if (!logBox) return;
    const item = document.createElement('div');
    if (color) item.style.color = color;
    item.innerText = msg;
    logBox.appendChild(item);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function stripAt(raw) {
    let u = String(raw || '').trim();
    while (u.startsWith('@')) u = u.slice(1);
    return u.trim().toLowerCase();
  }

  function getCsrfToken() {
    const parts = document.cookie.split(';');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].trim();
      if (p.startsWith('csrftoken=')) return p.slice(10);
    }
    return '';
  }

  async function safeParseIgJson(res) {
    let raw = await res.text();
    if (raw && raw.startsWith('for (;;);')) raw = raw.substring(9).trim();
    return JSON.parse(raw);
  }

  function isAllowedDashboardOrigin(origin, source) {
    if (source && openedDashboardWindows.has(source)) return true;
    if (!origin) return false;
    if (origin === 'https://instaextract.in' || origin === 'https://www.instaextract.in') return true;
    if (origin === 'http://localhost' || origin.startsWith('http://localhost:') || origin === 'http://127.0.0.1' || origin.startsWith('http://127.0.0.1:')) return true;
    try {
      const u = new URL(origin);
      if (u.protocol === 'https:' && u.hostname.endsWith('.cloudfront.net')) return true;
    } catch(e) {}
    return false;
  }

  async function probeMissingUser(username, pk) {
    const cleanUser = stripAt(username);
    let resolvedPk = pk ? String(pk).trim() : '';
    let resolvedUsername = cleanUser;
    const csrf = getCsrfToken();
    const headers = {
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-requested-with': 'XMLHttpRequest'
    };
    if (csrf) headers['x-csrftoken'] = csrf;

    let rateLimited = false;
    let authError = false;
    let authWebProfileStatus = 0;
    let authWebProfileFound = false;
    let authPkInfoStatus = 0;
    let authPkInfoFound = false;
    let friendshipStatus = null;
    let topsearchFound = false;

    if (cleanUser) {
      try {
        const res = await fetch('/api/v1/users/web_profile_info/?username=' + encodeURIComponent(cleanUser), {
          credentials: 'include',
          headers: headers
        });
        authWebProfileStatus = res.status;
        if (res.status === 429) rateLimited = true;
        else if (res.status === 401 || res.status === 403) authError = true;
        else if (res.ok) {
          const d = await safeParseIgJson(res);
          const u = d && d.data && d.data.user ? d.data.user : (d && d.user ? d.user : null);
          if (u && (u.id || u.pk || u.username)) {
            authWebProfileFound = true;
            if (u.id || u.pk) resolvedPk = String(u.id || u.pk);
            if (u.username) resolvedUsername = String(u.username).toLowerCase();
          }
        }
      } catch(e) {}
    }

    if (resolvedPk && !rateLimited && !authError) {
      try {
        const infoRes = await fetch('/api/v1/users/' + encodeURIComponent(resolvedPk) + '/info/', {
          credentials: 'include',
          headers: headers
        });
        authPkInfoStatus = infoRes.status;
        if (infoRes.status === 429) rateLimited = true;
        else if (infoRes.status === 401 || infoRes.status === 403) authError = true;
        else if (infoRes.ok) {
          const infoData = await safeParseIgJson(infoRes);
          const u = infoData && infoData.user ? infoData.user : (infoData && infoData.data && infoData.data.user ? infoData.data.user : null);
          if (u && (u.username || u.pk || u.id)) {
            authPkInfoFound = true;
            if (u.username) resolvedUsername = String(u.username).toLowerCase();
          }
        }
      } catch(e) {}
    }

    if (resolvedPk && !rateLimited && !authError) {
      try {
        const fsRes = await fetch('/api/v1/friendships/show/' + encodeURIComponent(resolvedPk) + '/', {
          credentials: 'include',
          headers: headers
        });
        if (fsRes.status === 429) rateLimited = true;
        else if (fsRes.ok) {
          const fsData = await safeParseIgJson(fsRes);
          if (fsData && typeof fsData === 'object' && fsData.status !== 'fail') {
            friendshipStatus = {
              found: true,
              following: !!fsData.following,
              followed_by: !!fsData.followed_by,
              blocking: !!fsData.blocking,
              incoming_request: !!fsData.incoming_request,
              outgoing_request: !!fsData.outgoing_request,
              is_private: !!fsData.is_private
            };
          }
        }
      } catch(e) {}
    }

    if (!authWebProfileFound && !authPkInfoFound && !(friendshipStatus && friendshipStatus.found) && cleanUser && !rateLimited && !authError) {
      try {
        const sRes = await fetch('/api/v1/web/search/topsearch/?query=' + encodeURIComponent(cleanUser), {
          credentials: 'include',
          headers: headers
        });
        if (sRes.status === 429) rateLimited = true;
        else if (sRes.ok) {
          const sData = await safeParseIgJson(sRes);
          const hit = (sData.users || []).find(item =>
            (item && item.user && item.user.username && item.user.username.toLowerCase() === cleanUser) ||
            (resolvedPk && item && item.user && String(item.user.pk || item.user.id || '') === resolvedPk)
          );
          if (hit && hit.user) {
            topsearchFound = true;
            if (hit.user.username) resolvedUsername = hit.user.username.toLowerCase();
            if (!resolvedPk && (hit.user.pk || hit.user.id)) resolvedPk = String(hit.user.pk || hit.user.id);
          }
        }
      } catch(e) {}
    }

    if (rateLimited) return { success: false, rateLimited: true, error: 'Rate limited (HTTP 429)' };
    if (authError) return { success: false, authError: true, error: 'Session unauthorized' };

    let anonCheckStatus = 'skipped';
    let anonCheckDetail = '';
    const authFound = authWebProfileFound || authPkInfoFound || !!(friendshipStatus && friendshipStatus.found) || topsearchFound;

    if (!authFound && cleanUser) {
      try {
        const anonApiRes = await fetch('/api/v1/users/web_profile_info/?username=' + encodeURIComponent(cleanUser), {
          credentials: 'omit',
          headers: {
            'x-ig-app-id': '936619743392459',
            'x-requested-with': 'XMLHttpRequest'
          }
        });
        if (anonApiRes.status === 429) {
          anonCheckStatus = 'rate_limited';
        } else if (anonApiRes.ok) {
          const ad = await safeParseIgJson(anonApiRes);
          if (ad && ad.data && ad.data.user) {
            anonCheckStatus = 'exists';
            anonCheckDetail = 'Public API returned active profile (200 OK)';
          } else if (ad && ad.require_login) {
            anonCheckStatus = 'login_wall';
          } else {
            anonCheckStatus = 'not_found';
            anonCheckDetail = 'Public API returned null user';
          }
        } else if (anonApiRes.status === 404) {
          anonCheckStatus = 'not_found';
          anonCheckDetail = 'Public API returned HTTP 404';
        } else {
          anonCheckStatus = 'login_wall';
        }
      } catch(e) {
        anonCheckStatus = 'error';
      }

      if (anonCheckStatus === 'login_wall' || anonCheckStatus === 'error') {
        try {
          const anonHtmlRes = await fetch('/' + encodeURIComponent(cleanUser) + '/', {
            credentials: 'omit',
            redirect: 'follow'
          });
          if (anonHtmlRes.url && anonHtmlRes.url.indexOf('/accounts/login') !== -1) {
            anonCheckStatus = 'login_wall';
            anonCheckDetail = 'Anonymous web request hit login gate';
          } else {
            const html = await anonHtmlRes.text();
            const lowerHtml = html.toLowerCase();
            if (lowerHtml.indexOf("sorry, this page isn't available") !== -1 || html.indexOf('PolarisErrorRoot') !== -1 || (anonHtmlRes.status === 404 && lowerHtml.indexOf('login') === -1)) {
              anonCheckStatus = 'not_found';
              anonCheckDetail = 'Public profile HTML returned Page Not Found (404)';
            } else if (lowerHtml.indexOf('(@' + cleanUser + ')') !== -1 || html.indexOf('"profile_id":') !== -1 || html.indexOf('"edge_followed_by"') !== -1) {
              anonCheckStatus = 'exists';
              anonCheckDetail = 'Public profile HTML loaded without login';
            } else {
              anonCheckStatus = 'login_wall';
              anonCheckDetail = 'Public HTML showed login wall';
            }
          }
        } catch(e) {}
      }
    }

    return {
      success: true,
      username: cleanUser,
      requestedUsername: cleanUser,
      pk: resolvedPk,
      resolvedUsername: resolvedUsername,
      resolvedPk: resolvedPk,
      authWebProfileStatus: authWebProfileStatus,
      authWebProfileFound: authWebProfileFound,
      authPkInfoStatus: authPkInfoStatus,
      authPkInfoFound: authPkInfoFound,
      friendshipStatus: friendshipStatus,
      topsearchFound: topsearchFound,
      anonCheckStatus: anonCheckStatus,
      anonCheckDetail: anonCheckDetail
    };
  }

  if (window.__instaExtractBridgeHandler) {
    window.removeEventListener('message', window.__instaExtractBridgeHandler);
  }
  window.__instaExtractBridgeHandler = async function(event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (!isAllowedDashboardOrigin(event.origin, event.source)) return;
    const replyOrigin = event.origin && event.origin !== 'null' ? event.origin : '*';

    if (msg.type === 'INSTA_BRIDGE_PING') {
      try { event.source && event.source.postMessage({ type: 'INSTA_BRIDGE_PONG', requestId: msg.requestId || null }, replyOrigin); } catch(e) {}
      return;
    }
    if (msg.type === 'INSTA_DIAGNOSE_MISSING_USER') {
      const r = await probeMissingUser(msg.username, msg.pk);
      try {
        event.source && event.source.postMessage({
          type: 'INSTA_DIAGNOSE_RESULT',
          requestId: msg.requestId,
          requestedUsername: stripAt(msg.username),
          ...r
        }, replyOrigin);
      } catch(e) {}
    }
  };
  window.addEventListener('message', window.__instaExtractBridgeHandler);

  function syncToDashboard() {
    const patchPayload = { type: 'INSTA_DIAGNOSE_BATCH_PATCH', accountKey: accountKey, results: results };
    const serialized = JSON.stringify(patchPayload);
    let targetOrigin = 'https://instaextract.in';
    try { targetOrigin = new URL(dashboardUrl).origin; } catch(e) {}
    const win = window.open(dashboardUrl, '_blank');
    if (win) {
      openedDashboardWindows.add(win);
      win.name = serialized;
      let attempts = 0;
      const timer = setInterval(() => {
        attempts++;
        try { win.postMessage(patchPayload, targetOrigin); } catch(e) {}
        if (attempts >= 10) clearInterval(timer);
      }, 450);
      return true;
    }
    return false;
  }

  function showDoneActions() {
    if (actionsWrap) actionsWrap.style.display = 'flex';
    toggleBtn.disabled = true;
    const autoSynced = results.length > 0 ? syncToDashboard() : false;
    if (autoSynced) {
      substatusText.innerText = 'Synced ' + results.length + ' diagnosis result(s) to dashboard!';
    } else if (results.length > 0) {
      substatusText.innerText = 'Click "Sync Results to Unfollower Tracker" below.';
    }
  }

  async function processNext() {
    if (isPaused || isStopped || currentIndex >= targets.length) return;
    const t = targets[currentIndex];
    const clean = stripAt(t.username);
    statusText.innerText = 'Probing @' + (clean || t.pk) + ' (' + (currentIndex + 1) + '/' + targets.length + ')...';
    substatusText.innerText = 'Checking authenticated + anonymous profile reachability...';

    let res = await probeMissingUser(clean, t.pk);
    if (res && res.rateLimited) {
      statusText.innerHTML = '<span style="color:#ff7b72;">⚠️ Rate Limit Cooldown (35s)...</span>';
      log('⚠️ HTTP 429 for @' + clean + '. Cooling down 35s...', '#ff7b72');
      await sleep(35000);
      if (isPaused || isStopped) return;
      res = await probeMissingUser(clean, t.pk);
    }

    if (res && res.success) {
      doneCount++;
      results.push(res);
      const authActive = res.authWebProfileFound || res.authPkInfoFound || (res.friendshipStatus && res.friendshipStatus.found) || res.topsearchFound;
      if (authActive) {
        unfollowedCount++;
        const renameNote = (res.resolvedUsername && clean && res.resolvedUsername !== clean) ? ' (renamed -> @' + res.resolvedUsername + ')' : '';
        log('💔 @' + clean + ': Active profile' + renameNote + ' -> Unfollowed / Soft-Blocked', '#ff7b72');
      } else if (res.anonCheckStatus === 'exists') {
        blockedCount++;
        log('⛔ @' + clean + ': Hidden from you, exists publicly -> BLOCKED YOU', '#f85149');
      } else if (res.anonCheckStatus === 'not_found') {
        disabledCount++;
        log('💤 @' + clean + ': Unavailable everywhere -> DISABLED / DELETED', '#a371f7');
      } else {
        log('🕵️ @' + clean + ': Hidden from you; public check login-walled -> Verify incognito', '#e3b341');
      }
    } else {
      log('✗ @' + clean + ': ' + ((res && res.error) || 'Probe failed'), '#ff7b72');
    }

    currentIndex++;
    countsText.innerText = currentIndex + '/' + targets.length + ' probed';
    progBar.style.width = Math.round((currentIndex / targets.length) * 100) + '%';

    if (currentIndex < targets.length) {
      const delay = Math.floor(Math.random() * 900) + 1300;
      await sleep(delay);
      processNext();
    } else {
      statusText.innerHTML = '<span style="color:#3fb950;">✅ Complete: ' + doneCount + ' diagnosed</span>';
      showDoneActions();
    }
  }

  toggleBtn.onclick = () => {
    if (toggleBtn.disabled) return;
    isPaused = !isPaused;
    toggleBtn.innerText = isPaused ? '▶ Resume' : '⏸ Pause';
    if (!isPaused) processNext();
    else substatusText.innerText = 'Paused by user.';
  };

  stopBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    statusText.innerText = '🛑 Stopped (' + doneCount + ' diagnosed)';
    showDoneActions();
  };

  closeBtn.onclick = () => {
    isStopped = true;
    isPaused = true;
    panel.remove();
  };

  if (syncBtn) {
    syncBtn.onclick = () => {
      if (!syncToDashboard()) {
        alert('Popup blocked! Allow popups for instagram.com or copy the Diagnosis JSON.');
      }
    };
  }

  if (copyBtn) {
    copyBtn.onclick = () => {
      const jsonStr = JSON.stringify({ type: 'INSTA_DIAGNOSE_BATCH_PATCH', accountKey: accountKey, results: results }, null, 2);
      navigator.clipboard.writeText(jsonStr).then(() => {
        copyBtn.innerText = '✓ Copied Diagnosis JSON!';
        setTimeout(() => { copyBtn.innerText = '📋 Copy Diagnosis JSON'; }, 2500);
      }).catch(() => prompt('Copy diagnosis JSON:', jsonStr));
    };
  }

  if (targets.length === 0) {
    statusText.innerText = '🔗 Live Classifier Bridge Active';
    substatusText.innerText = 'Click Sync below to connect to your dashboard.';
    showDoneActions();
  } else {
    processNext();
  }
})();`;
}
