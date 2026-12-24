/**
 * InstaExtract In-Browser Standalone Auditor
 * Self-contained extraction engine designed to run directly on instagram.com
 * Supports:
 * - Auditing logged-in viewer account
 * - Auditing ANY specified username on request
 * - Anti-bot safe limit controls (up to max 10,000 followers and following)
 * - Safe residential pacing (jitter + reading pauses + rate-limit backoff)
 * - Zero CSP & CORS issues (transfers via window.name & postMessage)
 */
(async function() {
  // Prevent duplicate instances
  const existingHud = document.getElementById('instaextract-hud');
  if (existingHud) {
    existingHud.remove();
  }

  // Verify hostname
  if (!window.location.hostname.includes('instagram.com')) {
    alert('Please open https://www.instagram.com where you are logged in, then run this script or bookmarklet!');
    return;
  }

  const MAX_ALLOWED_LIMIT = 10000;
  const config = window.INSTA_AUDIT_CONFIG || {};
  let targetLimit = Math.min(Math.max(parseInt(config.limit || 2500, 10), 100), MAX_ALLOWED_LIMIT);
  let preconfiguredTarget = config.targetUser ? String(config.targetUser).replace(/^@+/, '').trim() : '';

  // 1. Inject Floating HUD
  const hud = document.createElement('div');
  hud.id = 'instaextract-hud';
  hud.style.cssText = [
    'position: fixed',
    'bottom: 24px',
    'right: 24px',
    'z-index: 2147483647',
    'width: 390px',
    'max-height: 90vh',
    'overflow-y: auto',
    'background: #161b22',
    'color: #f0f6fc',
    'border: 1px solid #30363d',
    'border-radius: 14px',
    'padding: 18px',
    'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    'box-shadow: 0 16px 48px rgba(0,0,0,0.85)',
    'font-size: 13.5px',
    'line-height: 1.5',
    'box-sizing: border-box'
  ].join(';');

  hud.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
      <div style="display:flex; align-items:center; gap:8px;">
        <span style="font-size:18px;">⚡</span>
        <strong style="font-size:16px; background:linear-gradient(45deg,#f09433,#dc2743,#bc1888);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">InstaExtract Auditor</strong>
      </div>
      <button id="ie-close-btn" style="background:none; border:none; color:#8b949e; font-size:20px; cursor:pointer; line-height:1;" title="Close">&times;</button>
    </div>

    <!-- On-Demand Profile Target Selection Panel -->
    <div id="ie-target-panel" style="background:#0d1117; border:1px solid #30363d; border-radius:10px; padding:12px; margin-bottom:14px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <span style="font-weight:700; color:#58a6ff; font-size:12px;">🎯 AUDIT TARGET &amp; SAFETY LIMIT:</span>
        <span id="ie-limit-badge" style="background:rgba(88,166,255,0.15); color:#58a6ff; font-size:10.5px; padding:2px 7px; border-radius:4px; font-weight:700; border:1px solid rgba(88,166,255,0.3);">Max ${targetLimit.toLocaleString()}</span>
      </div>
      <div style="display:flex; gap:6px; margin-bottom:8px;">
        <input type="text" id="ie-target-input" placeholder="Your account or enter @username..." style="flex:1; background:#161b22; color:#f0f6fc; border:1px solid #30363d; border-radius:6px; padding:7px 10px; font-size:12px; outline:none;" value="${preconfiguredTarget ? '@' + preconfiguredTarget : ''}">
        <button id="ie-start-btn" style="background:linear-gradient(45deg,#f09433,#dc2743); color:white; border:none; border-radius:6px; padding:7px 12px; font-weight:700; cursor:pointer; font-size:12px; white-space:nowrap;">Audit Profile</button>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; font-size:11.5px; color:#8b949e;">
        <span>Safety Limit:</span>
        <select id="ie-limit-select" style="background:#161b22; color:#c9d1d9; border:1px solid #30363d; border-radius:4px; padding:2px 6px; font-size:11px; cursor:pointer;">
          <option value="1000"${targetLimit === 1000 ? ' selected' : ''}>🛡️ Safe (1k accounts)</option>
          <option value="2500"${targetLimit === 2500 ? ' selected' : ''}>🛡️ Balanced (2.5k accounts)</option>
          <option value="5000"${targetLimit === 5000 ? ' selected' : ''}>⚠️ Extended (5k accounts)</option>
          <option value="10000"${targetLimit === 10000 ? ' selected' : ''}>🚨 Max Limit (10k accounts)</option>
        </select>
      </div>
    </div>

    <div id="ie-status" style="font-weight:600; color:#58a6ff; margin-bottom:4px;">Initializing audit...</div>
    <div id="ie-substatus" style="color:#8b949e; font-size:11.5px; margin-bottom:10px;">Reading session context...</div>
    
    <div style="height:7px; background:#21262d; border-radius:99px; overflow:hidden; margin-bottom:12px;">
      <div id="ie-progress" style="width:0%; height:100%; background:linear-gradient(45deg,#f09433,#dc2743,#bc1888); transition:width 0.3s ease;"></div>
    </div>

    <div id="ie-action-container" style="display:none; margin-bottom:12px;"></div>

    <div style="font-size:11px; color:#8b949e; display:flex; justify-content:space-between; border-top:1px solid #30363d; padding-top:8px;">
      <span>🔒 100% Client-Side</span>
      <span>🛡️ Anti-Bot Paced (Max 10k)</span>
    </div>
  `;
  document.body.appendChild(hud);

  const statusEl = document.getElementById('ie-status');
  const substatusEl = document.getElementById('ie-substatus');
  const progressEl = document.getElementById('ie-progress');
  const actionContainer = document.getElementById('ie-action-container');
  const closeBtn = document.getElementById('ie-close-btn');
  const targetInput = document.getElementById('ie-target-input');
  const startBtn = document.getElementById('ie-start-btn');
  const limitSelect = document.getElementById('ie-limit-select');
  const limitBadge = document.getElementById('ie-limit-badge');

  let isAborted = false;
  let isRunning = false;

  closeBtn.onclick = () => {
    isAborted = true;
    hud.remove();
  };

  limitSelect.onchange = () => {
    targetLimit = parseInt(limitSelect.value, 10);
    limitBadge.innerText = `Max ${targetLimit.toLocaleString()}`;
  };

  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  const openedDashboardWindows = new Set();

  function pickValidCount(...vals) {
    for (const v of vals) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
      if (typeof v === 'string' && /^[0-9]+$/.test(v.trim())) return parseInt(v.trim(), 10);
    }
    return null;
  }

  function isAllowedDashboardOrigin(origin, source) {
    if (source && openedDashboardWindows.has(source)) return true;
    if (!origin) return false;
    if (origin === 'https://instaextract.in' || origin === 'https://www.instaextract.in') return true;
    if (/^https:\/\/[a-z0-9-]+\.cloudfront\.net$/i.test(origin)) return true;
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
    return false;
  }

  async function safeParseIgJson(res) {
    let raw = await res.text();
    if (raw && raw.startsWith('for (;;);')) raw = raw.substring(9).trim();
    return JSON.parse(raw);
  }

  // 2. Resolve CSRF Token and Viewer Profile
  function getCsrfToken() {
    const m = document.cookie.match(/csrftoken=([^;]+)/);
    return m ? m[1] : '';
  }

  async function resolveViewer(csrf) {
    let userId = '';
    let username = '';
    let fullName = '';
    let profilePicUrl = '';

    const m = document.cookie.match(/ds_user_id=([0-9]+)/);
    if (m && m[1]) userId = m[1];

    try {
      if (window._sharedData && window._sharedData.config) {
        if (window._sharedData.config.viewerId) userId = userId || String(window._sharedData.config.viewerId);
        if (window._sharedData.config.viewer) {
          username = username || window._sharedData.config.viewer.username || '';
          fullName = fullName || window._sharedData.config.viewer.full_name || '';
          profilePicUrl = profilePicUrl || window._sharedData.config.viewer.profile_pic_url || '';
        }
      }
    } catch(e) {}

    try {
      const res = await fetch('/api/v1/accounts/current_user/?edit=true', {
        headers: {
          'x-csrftoken': csrf,
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          'x-requested-with': 'XMLHttpRequest'
        }
      });
      if (res.ok) {
        const d = await res.json();
        if (d && d.user) {
          userId = userId || String(d.user.pk || d.user.id || '');
          username = username || d.user.username || '';
          fullName = fullName || d.user.full_name || '';
          profilePicUrl = profilePicUrl || d.user.profile_pic_url || '';
        }
      }
    } catch(e) {}

    if (!username) {
      try {
        const links = Array.from(document.querySelectorAll('a[href^="/"]'));
        for (const a of links) {
          const href = a.getAttribute('href') || '';
          const match = href.match(/^\/([a-zA-Z0-9._]+)\/?$/);
          if (match && !['explore', 'reels', 'direct', 'stories', 'your_activity', 'accounts'].includes(match[1])) {
            const img = a.querySelector('img');
            if (img && (img.alt?.includes('profile picture') || a.getAttribute('role') === 'link')) {
              username = match[1];
              break;
            }
          }
        }
      } catch(e) {}
    }

    if (!userId || !username) {
      const scripts = Array.from(document.querySelectorAll('script'));
      for (const s of scripts) {
        const txt = s.textContent || '';
        if (!userId) {
          const matchId = txt.match(/"viewerId":"([0-9]+)"/) || txt.match(/"actorID":"([0-9]+)"/) || txt.match(/"id":"([0-9]+)","username"/);
          if (matchId && matchId[1]) userId = matchId[1];
        }
        if (!username) {
          const matchUser = txt.match(/"username":"([a-zA-Z0-9._]+)"/);
          if (matchUser && matchUser[1]) username = matchUser[1];
        }
      }
    }

    if (userId && !username) {
      try {
        const res = await fetch(`/api/v1/users/${userId}/info/`, {
          headers: {
            'x-csrftoken': csrf,
            'x-ig-app-id': '936619743392459',
            'x-asbd-id': '129477',
            'x-requested-with': 'XMLHttpRequest'
          }
        });
        if (res.ok) {
          const d = await res.json();
          if (d && d.user) {
            username = d.user.username || '';
            fullName = d.user.full_name || '';
            profilePicUrl = d.user.profile_pic_url || '';
          }
        }
      } catch(e) {}
    }

    return { userId, username, fullName, profilePicUrl };
  }

  // 3. Resolve Target Profile by Username
  async function resolveTargetProfile(targetUsername, csrf) {
    const cleanUser = String(targetUsername || '').replace(/^@+/, '').trim().toLowerCase();
    if (!cleanUser) return null;

    statusEl.innerText = `Resolving @${cleanUser}...`;
    substatusEl.innerText = 'Checking profile privacy & follower counts...';

    // Try web_profile_info
    try {
      const res = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(cleanUser)}`, {
        headers: {
          'x-csrftoken': csrf,
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          'x-requested-with': 'XMLHttpRequest'
        }
      });

      if (res.ok) {
        const d = await safeParseIgJson(res);
        const u = d.data?.user;
        if (u) {
          const fCnt = pickValidCount(u.edge_followed_by?.count, u.follower_count, u.followers_count);
          const flCnt = pickValidCount(u.edge_follow?.count, u.following_count);
          return {
            userId: String(u.id || u.pk),
            username: u.username || cleanUser,
            fullName: u.full_name || '',
            isPrivate: !!u.is_private,
            isVerified: !!u.is_verified,
            profilePicUrl: u.profile_pic_url || '',
            followersCount: fCnt !== null ? fCnt : 0,
            followingCount: flCnt !== null ? flCnt : 0
          };
        }
      }
    } catch(e) {}

    // Fallback: fetch HTML SSR payload
    try {
      const hRes = await fetch(`/${encodeURIComponent(cleanUser)}/`);
      if (hRes.ok) {
        const html = await hRes.text();
        const idMatch = html.match(/"profile_id":"([0-9]+)"/) ||
                        html.match(/"id":"([0-9]{5,20})"/) ||
                        html.match(/"props":\{[^}]*"id":"([0-9]+)"/);
        if (idMatch && idMatch[1]) {
          const isPriv = html.includes('"is_private":true');
          const isVer = html.includes('"is_verified":true');
          return {
            userId: idMatch[1],
            username: cleanUser,
            fullName: '',
            isPrivate: isPriv,
            isVerified: isVer,
            profilePicUrl: '',
            followersCount: 0,
            followingCount: 0
          };
        }
      }
    } catch(e) {}

    return null;
  }

  // 4. Helper to fetch paginated friendships with Anti-Bot Pacing & Max 10k Limit
  async function fetchAll(type, userId, csrf, limit) {
    const users = [];
    const deactivatedGroupUsers = [];
    const seen = new Set();
    let maxId = '';
    let pageCount = 0;
    let isComplete = true;
    const actualLimit = Math.min(Math.max(limit || 2500, 50), MAX_ALLOWED_LIMIT);

    while (users.length < actualLimit) {
      if (isAborted) throw new Error('Audit cancelled by user.');
      pageCount++;

      let url = `/api/v1/friendships/${userId}/${type}/?count=50`;
      if (type === 'followers') {
        url += '&search_surface=follow_list_page';
      }
      if (maxId) url += `&max_id=${encodeURIComponent(maxId)}`;

      statusEl.innerText = `Fetching ${type === 'followers' ? 'Followers' : 'Following'}...`;
      substatusEl.innerText = `Collected ${users.length} of ${actualLimit.toLocaleString()} max ${type} (Page ${pageCount})...`;

      let res;
      try {
        res = await fetch(url, {
          headers: {
            'x-csrftoken': csrf,
            'x-ig-app-id': '936619743392459',
            'x-asbd-id': '129477',
            'x-requested-with': 'XMLHttpRequest'
          }
        });
      } catch(netErr) {
        substatusEl.innerText = `Network retry in 3s (${netErr.message})...`;
        await sleep(3000);
        continue;
      }

      if (!res.ok) {
        if (res.status === 429) {
          for (let sec = 30; sec > 0; sec--) {
            if (isAborted) throw new Error('Audit cancelled by user.');
            substatusEl.innerText = `⚠️ Rate limit detected. Cooldown pause: ${sec}s to avoid Instagram bot detection...`;
            await sleep(1000);
          }
          continue;
        }

        let errDetails = '';
        try {
          const errData = await res.json();
          if (errData && errData.message) errDetails = ` (${errData.message})`;
        } catch(e) {}

        if (res.status === 400 && users.length > 0) {
          // If we already collected a good batch, don't fail the whole audit
          console.warn(`[InstaExtract] Page ${pageCount} ended with HTTP 400. Stopping fetch safely.`);
          isComplete = false;
          break;
        }

        throw new Error(`Failed to fetch ${type}: HTTP ${res.status}${errDetails}`);
      }

      const data = await res.json();
      const list = data.users || [];
      for (const u of list) {
        if (users.length >= actualLimit) break;
        const unameLower = (u.username || '').toLowerCase();
        const key = u.pk ? `pk:${u.pk}` : `u:${unameLower}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const fCnt = pickValidCount(u.follower_count, u.followerCount, u.edge_followed_by?.count);
        const flCnt = pickValidCount(u.following_count, u.followingCount, u.edge_follow?.count);
        users.push({
          username: u.username,
          pk: String(u.pk),
          fullName: u.full_name || '',
          isPrivate: !!u.is_private,
          isVerified: !!u.is_verified,
          profilePicUrl: u.profile_pic_url || '',
          hasAnonymousProfilePicture: !!u.has_anonymous_profile_picture,
          latestReelMedia: u.latest_reel_media || 0,
          followerCount: fCnt !== null ? fCnt : -1,
          followingCount: flCnt !== null ? flCnt : -1
        });
      }

      // Capture deactivated/flagged group hints (e.g. Instagram's "Deactivated accounts" group)
      if (type === 'followers' && Array.isArray(data.groups)) {
        for (const g of data.groups) {
          const gName = `${g.group || ''} ${g.title || ''} ${g.subtitle || ''}`.toLowerCase();
          if (gName.includes('deactivat') || gName.includes('disabled')) {
            for (const gu of (g.facepile || [])) {
              if (gu && (gu.username || gu.pk)) {
                deactivatedGroupUsers.push({
                  pk: String(gu.pk || gu.id || ''),
                  username: gu.username || '',
                  fullName: gu.full_name || '',
                  groupTitle: g.title || g.group || 'Deactivated'
                });
              }
            }
          }
        }
      }

      // Progress bar updates
      const pct = type === 'followers'
        ? Math.min(Math.round((users.length / actualLimit) * 45), 45)
        : 45 + Math.min(Math.round((users.length / actualLimit) * 45), 45);
      progressEl.style.width = pct + '%';

      if (users.length >= actualLimit && data.next_max_id) {
        isComplete = false;
        break;
      }
      if (!data.next_max_id || users.length >= actualLimit) break;
      maxId = data.next_max_id;

      // Anti-bot humanized jitter pause (1.4s - 2.5s)
      const delay = Math.floor(Math.random() * 1100) + 1400;
      if (pageCount % 8 === 0) {
        // Periodic reading pause every 8 pages to look like authentic human behavior
        substatusEl.innerText = `Human pacing pause (3.5s) to prevent Meta automation detection...`;
        await sleep(3500);
      } else {
        await sleep(delay);
      }
    }

    return { users, isComplete, deactivatedGroupUsers };
  }

  // 5. Main Execution Function
  async function runAudit(targetUserOverride) {
    if (isRunning) return;
    isRunning = true;
    isAborted = false;
    actionContainer.style.display = 'none';
    progressEl.style.width = '5%';

    const csrf = getCsrfToken();
    if (!csrf) {
      statusEl.innerText = '❌ Authentication Error';
      substatusEl.innerText = 'Could not find csrftoken cookie. Please make sure you are logged in to instagram.com!';
      isRunning = false;
      return;
    }

    try {
      statusEl.innerText = 'Resolving user profile...';
      const viewer = await resolveViewer(csrf);
      if (!viewer.userId && !targetUserOverride) {
        statusEl.innerText = '❌ Login session not found';
        substatusEl.innerText = 'Please ensure you are fully logged into instagram.com and refresh.';
        isRunning = false;
        return;
      }

      let auditTarget = viewer;
      let isOtherProfile = false;

      const rawInput = targetUserOverride || targetInput.value.trim();
      const cleanCustom = rawInput.replace(/^@+/, '').trim();

      if (cleanCustom && cleanCustom.toLowerCase() !== (viewer.username || '').toLowerCase()) {
        isOtherProfile = true;
        const resolved = await resolveTargetProfile(cleanCustom, csrf);
        if (!resolved) {
          statusEl.innerText = '❌ Profile Not Found';
          substatusEl.innerText = `Could not resolve profile info for @${cleanCustom}. Make sure the handle is spelled correctly.`;
          isRunning = false;
          return;
        }

        if (resolved.isPrivate) {
          substatusEl.innerHTML = `⚠️ <strong>@${resolved.username} is private:</strong> Instagram only allows inspecting followers for accounts you already follow. Attempting access...`;
          await sleep(1500);
        }

        auditTarget = resolved;
      }

      const activeUsername = auditTarget.username || (auditTarget.userId ? `user_${auditTarget.userId}` : 'target_profile');
      statusEl.innerText = `Auditing @${activeUsername}...`;
      substatusEl.innerText = `Safety limit: Up to ${targetLimit.toLocaleString()} accounts per list (Paced residential fetch)...`;

      // Fetch Followers
      const followersRes = await fetchAll('followers', auditTarget.userId, csrf, targetLimit);
      const followers = followersRes.users;
      progressEl.style.width = '48%';
      substatusEl.innerText = `Fetched ${followers.length} followers. Resting 3s before following list...`;
      await sleep(3000);

      // Fetch Following
      const followingRes = await fetchAll('following', auditTarget.userId, csrf, targetLimit);
      const following = followingRes.users;
      progressEl.style.width = '88%';

      // Relational Analysis
      statusEl.innerText = 'Analyzing relationships...';
      substatusEl.innerText = `Comparing ${followers.length} followers vs ${following.length} following...`;

      const followerMap = new Map();
      followers.forEach(u => followerMap.set(u.username.toLowerCase(), u));

      const followingMap = new Map();
      following.forEach(u => followingMap.set(u.username.toLowerCase(), u));

      const mutuals = [];
      const notFollowingBack = [];
      const fans = [];

      // People target follows
      following.forEach(u => {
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
      });

      // People who follow target
      followers.forEach(u => {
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
      });

      // Unified unique profiles list
      const uniqueUsers = new Map();
      const addUser = (u) => {
        const l = u.username.toLowerCase();
        if (!uniqueUsers.has(l)) uniqueUsers.set(l, { ...u });
        else {
          const existing = uniqueUsers.get(l);
          if (u.followedByViewer) existing.followedByViewer = true;
          if (u.followsViewer) existing.followsViewer = true;
          if (u.relationship) existing.relationship = u.relationship;
          if (u.followerCount >= 0) existing.followerCount = u.followerCount;
          if (u.followingCount >= 0) existing.followingCount = u.followingCount;
        }
      };

      mutuals.forEach(addUser);
      notFollowingBack.forEach(addUser);
      fans.forEach(addUser);

      const analyzedUsers = Array.from(uniqueUsers.values());

      const resultDataset = {
        auditRunId: 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        capturedAt: new Date().toISOString(),
        isCompleteFollowers: followersRes.isComplete,
        isCompleteFollowing: followingRes.isComplete,
        deactivatedGroupUsers: followersRes.deactivatedGroupUsers || [],
        account: {
          pk: String(auditTarget.userId || ''),
          username: activeUsername,
          fullName: auditTarget.fullName || '',
          profilePicUrl: auditTarget.profilePicUrl || '',
          followersCount: auditTarget.followersCount || followers.length,
          followingCount: auditTarget.followingCount || following.length,
          isSampleDemo: false,
          isTargetAudit: isOtherProfile,
          safetyLimit: targetLimit
        },
        stats: {
          notFollowingBack: notFollowingBack.length,
          fans: fans.length,
          mutuals: mutuals.length,
          following: following.length,
          followers: followers.length
        },
        users: analyzedUsers
      };

      progressEl.style.width = '100%';
      statusEl.innerText = `✅ Audit Complete for @${activeUsername}!`;
      substatusEl.innerText = `Found ${notFollowingBack.length} non-mutuals (${mutuals.length} mutuals, ${fans.length} fans). Keep this tab open for live 📊 Check Stats.`;

      // Launch Dashboard with Zero-CSP window transfer
      const serialized = JSON.stringify(resultDataset);
      const dashboardUrl = config.dashboardUrl || 'https://instaextract.in/dashboard.html';
      let dashboardOrigin = 'https://instaextract.in';
      try {
        dashboardOrigin = new URL(dashboardUrl).origin;
      } catch(e) {}

      function openDashboardWindow() {
        const win = window.open(dashboardUrl, '_blank');
        if (win) {
          openedDashboardWindows.add(win);
          win.name = serialized; // Transferred via window.name (immune to CSP & CORS)
          let attempts = 0;
          const interval = setInterval(() => {
            attempts++;
            try {
              win.postMessage({ type: 'INSTA_DATASET', data: resultDataset }, dashboardOrigin);
            } catch(e) {}
            if (attempts >= 10) clearInterval(interval);
          }, 500);
          return true;
        }
        return false;
      }

      const autoOpened = openDashboardWindow();

      // Render Completion Actions inside HUD
      actionContainer.style.display = 'block';
      actionContainer.innerHTML = `
        <div style="background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:10px; margin-bottom:10px; font-size:12px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; padding-bottom:6px; border-bottom:1px solid #21262d;">
            <span style="color:#58a6ff; font-weight:700;">👤 Audited Account:</span>
            <span style="color:#f0f6fc; font-weight:700; font-family:monospace;">@${activeUsername}</span>
          </div>
          <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
            <span style="color:#ff7b72;">🚫 Don't Follow Back:</span>
            <strong>${notFollowingBack.length.toLocaleString()}</strong>
          </div>
          <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
            <span style="color:#58a6ff;">🤝 Mutual Friends:</span>
            <strong>${mutuals.length.toLocaleString()}</strong>
          </div>
          <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
            <span style="color:#e3b341;">⭐ Fans (Not Followed):</span>
            <strong>${fans.length.toLocaleString()}</strong>
          </div>
          <div style="display:flex; justify-content:space-between; font-size:11px; color:#8b949e; border-top:1px dashed #21262d; padding-top:4px; margin-top:4px;">
            <span>🛡️ Applied Safety Cap:</span>
            <span>Max ${targetLimit.toLocaleString()} accounts</span>
          </div>
        </div>

        <button id="ie-open-btn" style="width:100%; background:linear-gradient(45deg,#f09433,#dc2743,#bc1888); color:white; border:none; border-radius:8px; padding:10px; font-weight:700; cursor:pointer; font-size:13.5px; margin-bottom:8px; box-shadow:0 4px 14px rgba(225,48,108,0.4);">
          ${autoOpened ? '🚀 View Dashboard Tab' : '🚀 Open Dashboard Now (Click)'}
        </button>

        <div style="display:flex; gap:8px;">
          <button id="ie-copy-btn" style="flex:1; background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; padding:7px; font-size:11px; cursor:pointer;">📋 Copy JSON</button>
          <button id="ie-dl-btn" style="flex:1; background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; padding:7px; font-size:11px; cursor:pointer;">💾 Download</button>
        </div>
      `;

      document.getElementById('ie-open-btn').onclick = () => {
        openDashboardWindow();
      };

      document.getElementById('ie-copy-btn').onclick = async function() {
        try {
          await navigator.clipboard.writeText(serialized);
          this.innerText = '✓ Copied!';
          setTimeout(() => this.innerText = '📋 Copy JSON', 2500);
        } catch(e) {
          prompt('Copy your dataset JSON:', serialized);
        }
      };

      document.getElementById('ie-dl-btn').onclick = () => {
        const blob = new Blob([serialized], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `instaextract_${activeUsername}_${Date.now()}.json`;
        a.click();
      };

    } catch(err) {
      if (!isAborted) {
        statusEl.innerText = '⚠️ Audit Error';
        substatusEl.innerText = err.message || 'An unexpected error occurred.';
      }
    } finally {
      isRunning = false;
    }
  }

  // 6. Live Stats Bridge for Dashboard "📊 Check Stats" requests
  async function fetchUserStatsLive(username, pk, csrf) {
    const cleanUser = String(username || '').replace(/^@+/, '').trim().toLowerCase();
    let resolvedPk = pk ? String(pk).trim() : '';
    if (!cleanUser && !resolvedPk) {
      return { success: false, error: 'Missing username' };
    }

    const activeCsrf = csrf || getCsrfToken();
    const headers = {
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-requested-with': 'XMLHttpRequest'
    };
    if (activeCsrf) headers['x-csrftoken'] = activeCsrf;

    let lastStatus = 0;
    let rateLimited = false;

    if (cleanUser) {
      try {
        const res = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(cleanUser)}`, {
          credentials: 'include',
          headers
        });
        lastStatus = res.status;
        if (res.status === 429) rateLimited = true;
        if (res.ok) {
          const d = await safeParseIgJson(res);
          const u = d?.data?.user || d?.user;
          if (u) {
            if (!resolvedPk && (u.id || u.pk)) resolvedPk = String(u.id || u.pk);
            const fCnt = pickValidCount(u.edge_followed_by?.count, u.follower_count, u.followers_count);
            const flCnt = pickValidCount(u.edge_follow?.count, u.following_count);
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
        const sRes = await fetch(`/api/v1/web/search/topsearch/?query=${encodeURIComponent(cleanUser)}`, {
          credentials: 'include',
          headers
        });
        if (sRes.status === 429) rateLimited = true;
        if (sRes.ok) {
          const sData = await safeParseIgJson(sRes);
          const hit = (sData.users || []).find(item => item?.user?.username?.toLowerCase() === cleanUser);
          if (hit?.user && (hit.user.pk || hit.user.id)) {
            resolvedPk = String(hit.user.pk || hit.user.id);
          }
        }
      } catch(e) {}
    }

    if (resolvedPk && !rateLimited) {
      try {
        const infoRes = await fetch(`/api/v1/users/${encodeURIComponent(resolvedPk)}/info/`, {
          credentials: 'include',
          headers
        });
        lastStatus = infoRes.status;
        if (infoRes.status === 429) rateLimited = true;
        if (infoRes.ok) {
          const infoData = await safeParseIgJson(infoRes);
          const u = infoData?.user || infoData?.data?.user;
          if (u) {
            const fCnt = pickValidCount(u.follower_count, u.followers_count, u.edge_followed_by?.count);
            const flCnt = pickValidCount(u.following_count, u.edge_follow?.count);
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

    if (rateLimited) {
      return { success: false, rateLimited: true, status: 429, error: 'Rate limited by Instagram (HTTP 429)' };
    }
    if (lastStatus === 401 || lastStatus === 403) {
      return { success: false, authError: true, status: lastStatus, error: 'Instagram session expired or unauthorized' };
    }
    if (lastStatus === 404) {
      return { success: false, notFound: true, status: 404, error: 'Profile not found or username changed' };
    }
    return { success: false, status: lastStatus, error: 'Could not retrieve live stats from Instagram' };
  }

  // 7. Live Missing-Follower Diagnostic Probe (Unfollowed vs Blocked vs Disabled vs Renamed)
  async function diagnoseMissingUserLive(username, pk, csrf) {
    const cleanUser = String(username || '').replace(/^@+/, '').trim().toLowerCase();
    let resolvedPk = pk ? String(pk).trim() : '';
    let resolvedUsername = cleanUser;

    if (!cleanUser && !resolvedPk) {
      return { success: false, error: 'Missing username and pk' };
    }

    const activeCsrf = csrf || getCsrfToken();
    const headers = {
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-requested-with': 'XMLHttpRequest'
    };
    if (activeCsrf) headers['x-csrftoken'] = activeCsrf;

    let rateLimited = false;
    let authError = false;
    let authWebProfileStatus = 0;
    let authWebProfileFound = false;
    let authPkInfoStatus = 0;
    let authPkInfoFound = false;
    let friendshipStatus = null;
    let topsearchFound = false;

    // Step 1: Authenticated web_profile_info by username
    if (cleanUser) {
      try {
        const res = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(cleanUser)}`, {
          credentials: 'include',
          headers
        });
        authWebProfileStatus = res.status;
        if (res.status === 429) rateLimited = true;
        else if (res.status === 401 || res.status === 403) authError = true;
        else if (res.ok) {
          const d = await safeParseIgJson(res);
          const u = d?.data?.user || d?.user;
          if (u && (u.id || u.pk || u.username)) {
            authWebProfileFound = true;
            if (u.id || u.pk) resolvedPk = String(u.id || u.pk);
            if (u.username) resolvedUsername = String(u.username).toLowerCase();
          }
        }
      } catch(e) {}
    }

    // Step 2: Authenticated PK info lookup (catches username changes even if old username returns 404)
    if (resolvedPk && !rateLimited && !authError) {
      try {
        const infoRes = await fetch(`/api/v1/users/${encodeURIComponent(resolvedPk)}/info/`, {
          credentials: 'include',
          headers
        });
        authPkInfoStatus = infoRes.status;
        if (infoRes.status === 429) rateLimited = true;
        else if (infoRes.status === 401 || infoRes.status === 403) authError = true;
        else if (infoRes.ok) {
          const infoData = await safeParseIgJson(infoRes);
          const u = infoData?.user || infoData?.data?.user;
          if (u && (u.username || u.pk || u.id)) {
            authPkInfoFound = true;
            if (u.username) resolvedUsername = String(u.username).toLowerCase();
          }
        }
      } catch(e) {}
    }

    // Step 3: Authenticated friendships/show/{pk}
    if (resolvedPk && !rateLimited && !authError) {
      try {
        const fsRes = await fetch(`/api/v1/friendships/show/${encodeURIComponent(resolvedPk)}/`, {
          credentials: 'include',
          headers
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

    // Step 4: Fallback topsearch if still not found
    if (!authWebProfileFound && !authPkInfoFound && !(friendshipStatus && friendshipStatus.found) && cleanUser && !rateLimited && !authError) {
      try {
        const sRes = await fetch(`/api/v1/web/search/topsearch/?query=${encodeURIComponent(cleanUser)}`, {
          credentials: 'include',
          headers
        });
        if (sRes.status === 429) rateLimited = true;
        else if (sRes.ok) {
          const sData = await safeParseIgJson(sRes);
          const hit = (sData.users || []).find(item =>
            (item?.user?.username && item.user.username.toLowerCase() === cleanUser) ||
            (resolvedPk && item?.user && String(item.user.pk || item.user.id || '') === resolvedPk)
          );
          if (hit?.user) {
            topsearchFound = true;
            if (hit.user.username) resolvedUsername = hit.user.username.toLowerCase();
            if (!resolvedPk && (hit.user.pk || hit.user.id)) resolvedPk = String(hit.user.pk || hit.user.id);
          }
        }
      } catch(e) {}
    }

    if (rateLimited) {
      return { success: false, rateLimited: true, error: 'Rate limited by Instagram (HTTP 429)' };
    }
    if (authError) {
      return { success: false, authError: true, error: 'Instagram session expired or unauthorized' };
    }

    // Step 5: Anonymous (logged-out) public existence check ONLY when authenticated lookup could not reach the profile!
    let anonCheckStatus = 'skipped';
    let anonCheckDetail = '';
    const authFound = authWebProfileFound || authPkInfoFound || !!(friendshipStatus && friendshipStatus.found) || topsearchFound;

    if (!authFound && cleanUser) {
      try {
        const anonApiRes = await fetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(cleanUser)}`, {
          credentials: 'omit',
          headers: {
            'x-ig-app-id': '936619743392459',
            'x-requested-with': 'XMLHttpRequest'
          }
        });
        if (anonApiRes.status === 429) {
          anonCheckStatus = 'rate_limited';
          anonCheckDetail = 'Public API rate limited (HTTP 429)';
        } else if (anonApiRes.ok) {
          const ad = await safeParseIgJson(anonApiRes);
          if (ad?.data?.user) {
            anonCheckStatus = 'exists';
            anonCheckDetail = 'Unauthenticated public API returned active profile (200 OK)';
          } else if (ad?.require_login) {
            anonCheckStatus = 'login_wall';
            anonCheckDetail = 'Public API requested login';
          } else {
            anonCheckStatus = 'not_found';
            anonCheckDetail = 'Public API returned null user (account unavailable)';
          }
        } else if (anonApiRes.status === 404) {
          anonCheckStatus = 'not_found';
          anonCheckDetail = 'Public API returned HTTP 404 Not Found';
        } else {
          anonCheckStatus = 'login_wall';
          anonCheckDetail = `Public API returned HTTP ${anonApiRes.status}`;
        }
      } catch(e) {
        anonCheckStatus = 'error';
      }

      if (anonCheckStatus === 'login_wall' || anonCheckStatus === 'error') {
        try {
          const anonHtmlRes = await fetch(`/${encodeURIComponent(cleanUser)}/`, {
            credentials: 'omit',
            redirect: 'follow'
          });
          if (anonHtmlRes.url && anonHtmlRes.url.includes('/accounts/login')) {
            anonCheckStatus = 'login_wall';
            anonCheckDetail = 'Anonymous web request redirected to /accounts/login';
          } else {
            const html = await anonHtmlRes.text();
            const lowerHtml = html.toLowerCase();
            if (lowerHtml.includes("sorry, this page isn't available") || html.includes('PolarisErrorRoot') || (anonHtmlRes.status === 404 && !lowerHtml.includes('login'))) {
              anonCheckStatus = 'not_found';
              anonCheckDetail = 'Public profile HTML returned "Page isn\'t available" (404)';
            } else if (html.includes(`(@${cleanUser})`) || lowerHtml.includes(`(@${cleanUser})`) || html.includes('"profile_id":') || html.includes('"edge_followed_by"')) {
              anonCheckStatus = 'exists';
              anonCheckDetail = 'Public profile HTML loaded profile metadata without login';
            } else {
              anonCheckStatus = 'login_wall';
              anonCheckDetail = 'Public profile HTML showed login gate';
            }
          }
        } catch(e) {}
      }
    }

    return {
      success: true,
      username: cleanUser,
      pk: resolvedPk,
      resolvedUsername,
      resolvedPk,
      authWebProfileStatus,
      authWebProfileFound,
      authPkInfoStatus,
      authPkInfoFound,
      friendshipStatus,
      topsearchFound,
      anonCheckStatus,
      anonCheckDetail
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
      try {
        event.source?.postMessage({
          type: 'INSTA_BRIDGE_PONG',
          requestId: msg.requestId || null
        }, replyOrigin);
      } catch(e) {}
      return;
    }

    if (msg.type === 'INSTA_FETCH_USER_STATS') {
      const requestId = msg.requestId;
      const username = String(msg.username || '').replace(/^@+/, '').trim().toLowerCase();
      const pk = msg.pk ? String(msg.pk).trim() : '';
      const result = await fetchUserStatsLive(username, pk, getCsrfToken());
      try {
        event.source?.postMessage({
          type: 'INSTA_USER_STATS_RESULT',
          requestId,
          requestedUsername: username,
          ...result
        }, replyOrigin);
      } catch(e) {}
      return;
    }

    if (msg.type === 'INSTA_DIAGNOSE_MISSING_USER') {
      const requestId = msg.requestId;
      const username = String(msg.username || '').replace(/^@+/, '').trim().toLowerCase();
      const pk = msg.pk ? String(msg.pk).trim() : '';
      const result = await diagnoseMissingUserLive(username, pk, getCsrfToken());
      try {
        event.source?.postMessage({
          type: 'INSTA_DIAGNOSE_RESULT',
          requestId,
          requestedUsername: username,
          ...result
        }, replyOrigin);
      } catch(e) {}
    }
  };
  window.addEventListener('message', window.__instaExtractBridgeHandler);

  // Bind HUD start button
  startBtn.onclick = () => {
    runAudit(targetInput.value.trim());
  };

  targetInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      runAudit(targetInput.value.trim());
    }
  };

  // If a pre-configured target was specified in INSTA_AUDIT_CONFIG, run immediately
  if (preconfiguredTarget) {
    statusEl.innerText = `Starting on-demand audit for @${preconfiguredTarget}...`;
    runAudit(preconfiguredTarget);
  } else {
    // Detect logged in viewer and set as placeholder/initial state
    const csrf = getCsrfToken();
    if (csrf) {
      resolveViewer(csrf).then(viewer => {
        if (viewer && viewer.username && !targetInput.value) {
          targetInput.placeholder = `@${viewer.username} (or enter any profile)`;
          statusEl.innerText = `Ready to audit @${viewer.username}`;
          substatusEl.innerText = `Click 'Audit Profile' to begin, or change target username/safety limit above.`;
        }
      });
    }
  }
})();
