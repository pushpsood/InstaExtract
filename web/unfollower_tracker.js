/**
 * InstaExtract Unfollower Tracker UI & Diagnostic Coordinator
 * Renders persistent Browser DB (IndexedDB) follower memory, tracking start date,
 * variation breakdown, timeline cards, A/B snapshot comparator, and live diagnosis flows.
 */
(function (root) {
  'use strict';

  const DB = root.InstaTrackerDB;
  if (!DB) return;

  const FILTER_GROUPS = [
    { id: 'all_lost', label: 'All Lost', icon: '📉' },
    { id: 'unfollowed', label: 'Unfollowed You', icon: '💔' },
    { id: 'soft_blocked', label: 'Soft-Blocked / Removed', icon: '✂️' },
    { id: 'blocked', label: 'Blocked You', icon: '⛔' },
    { id: 'disabled', label: 'Disabled / Deactivated', icon: '💤' },
    { id: 'deleted', label: 'Deleted / Suspended', icon: '🗑️' },
    { id: 'unverified', label: 'Needs Verify', icon: '🕵️' },
    { id: 'renamed', label: 'Username Changed', icon: '🔄' },
    { id: 'returned', label: 'Reactivated / Returned', icon: '♻️' },
    { id: 'gained', label: 'New Followers', icon: '✨' },
    { id: 'all_memory', label: 'Full DB Memory', icon: '🧠' }
  ];

  const state = {
    hooks: {},
    activeAccountKey: null,
    accountState: null,
    allAccounts: [],
    isCloudReadOnly: false,
    cloudState: null,
    activeFilter: 'all_lost',
    searchQuery: '',
    sortBy: 'detected_desc',
    isDiagnosing: false,
    diagnoseProgress: { done: 0, total: 0, current: '' },
    delegationBound: false
  };

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatDateShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function formatDateFull(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatRelativeDays(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const diffMs = Date.now() - d.getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days === 1) return '1 day ago';
    return `${days} days ago`;
  }

  function formatTrackingDuration(iso) {
    if (!iso) return '0 days';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '0 days';
    const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / (24 * 60 * 60 * 1000)));
    if (days === 0) return 'Started today';
    if (days === 1) return '1 day tracked';
    return `${days} days tracked`;
  }

  function formatNum(n) {
    if (n === null || n === undefined || n < 0) return '?';
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return Number(n).toLocaleString();
  }

  function toast(msg) {
    if (state.hooks.showToast) state.hooks.showToast(msg);
  }

  function getActiveViewState() {
    if (state.isCloudReadOnly && state.cloudState) return state.cloudState;
    return state.accountState;
  }

  function notifySummary() {
    const view = getActiveViewState();
    if (state.hooks.onSummaryChanged) {
      state.hooks.onSummaryChanged(view?.summary || null, view?.account || null);
    }
  }

  async function refreshAccountState(accountKey) {
    state.allAccounts = await DB.listTrackedAccounts();
    if (accountKey) {
      state.activeAccountKey = accountKey;
      state.accountState = await DB.getAccountState(accountKey);
    } else if (state.activeAccountKey) {
      state.accountState = await DB.getAccountState(state.activeAccountKey);
    }
    notifySummary();
  }

  function getGroupCounts(view) {
    const mem = view?.memory || [];
    const evts = view?.events || [];

    const lostMems = mem.filter(m => m.wasEverFollower && !m.currentlyFollowsViewer && DB.LOSS_CODES.has(m.status));
    const counts = {
      all_lost: lostMems.length,
      unfollowed: 0,
      soft_blocked: 0,
      blocked: 0,
      disabled: 0,
      deleted: 0,
      unverified: 0,
      renamed: 0,
      returned: 0,
      gained: 0,
      all_memory: mem.filter(m => m.wasEverFollower).length
    };

    for (const m of lostMems) {
      const meta = DB.CLASSIFICATION_META[m.status];
      if (meta && counts[meta.group] !== undefined) counts[meta.group]++;
    }

    const seenRename = new Set();
    const seenReturn = new Set();
    const seenGain = new Set();
    for (const ev of evts) {
      if (ev.classification === 'username_changed' && !seenRename.has(ev.memoryKey)) {
        seenRename.add(ev.memoryKey);
        counts.renamed++;
      }
      if ((ev.classification === 'reactivated_returned' || ev.classification === 'refollowed') && !seenReturn.has(ev.memoryKey)) {
        seenReturn.add(ev.memoryKey);
        counts.returned++;
      }
      if (ev.classification === 'new_follower' && !seenGain.has(ev.memoryKey)) {
        seenGain.add(ev.memoryKey);
        counts.gained++;
      }
    }
    return counts;
  }

  function buildCardsForFilter(view) {
    const mem = view?.memory || [];
    const evts = view?.events || [];
    const filter = state.activeFilter;
    const q = state.searchQuery.trim().toLowerCase().replace(/^@+/, '');

    let items = [];

    if (filter === 'all_lost' || ['unfollowed', 'soft_blocked', 'blocked', 'disabled', 'deleted', 'unverified'].includes(filter)) {
      const lostMems = mem.filter(m => m.wasEverFollower && !m.currentlyFollowsViewer && DB.LOSS_CODES.has(m.status));
      for (const m of lostMems) {
        const meta = DB.CLASSIFICATION_META[m.status] || DB.CLASSIFICATION_META.needs_diagnosis;
        if (filter !== 'all_lost' && meta.group !== filter) continue;
        items.push({
          kind: 'memory_lost',
          memoryKey: m.memoryKey,
          pk: m.pk || '',
          username: m.username,
          previousUsernames: m.previousUsernames || [],
          fullName: m.fullName || '',
          profilePicUrl: m.profilePicUrl || '',
          isPrivate: !!m.isPrivate,
          isVerified: !!m.isVerified,
          followerCount: m.followerCount,
          followingCount: m.followingCount,
          classification: m.status,
          trackedSince: m.firstSeenFollowerAt || view.account?.trackingStartedAt,
          detectedAt: m.lossDetectedAt || m.lastSeenFollowerAt,
          verifiedAt: m.lossVerifiedAt,
          wasFollowingBefore: !!(m.diagnosticEvidence?.wasFollowingBefore ?? m.wasEverFollowing),
          stillFollowingNow: !!m.currentlyFollowedByViewer,
          evidence: m.diagnosticEvidence || null,
          userOverride: m.userOverride || null
        });
      }
    } else if (filter === 'renamed') {
      const seen = new Set();
      for (const ev of evts) {
        if (ev.classification !== 'username_changed' || seen.has(ev.memoryKey)) continue;
        seen.add(ev.memoryKey);
        items.push({
          kind: 'event',
          memoryKey: ev.memoryKey,
          pk: ev.pk || '',
          username: ev.username,
          previousUsername: ev.previousUsername || '',
          previousUsernames: ev.previousUsername ? [{ username: ev.previousUsername, changedAt: ev.detectedAt }] : [],
          fullName: ev.fullName || '',
          profilePicUrl: ev.profilePicUrl || '',
          classification: 'username_changed',
          trackedSince: ev.trackedSince,
          detectedAt: ev.detectedAt,
          verifiedAt: ev.verifiedAt,
          wasFollowingBefore: !!ev.wasFollowingBefore,
          stillFollowingNow: !!ev.stillFollowingNow,
          evidence: ev.evidence || null
        });
      }
    } else if (filter === 'returned') {
      const seen = new Set();
      for (const ev of evts) {
        if ((ev.classification !== 'reactivated_returned' && ev.classification !== 'refollowed') || seen.has(ev.memoryKey)) continue;
        seen.add(ev.memoryKey);
        items.push({
          kind: 'event',
          memoryKey: ev.memoryKey,
          pk: ev.pk || '',
          username: ev.username,
          fullName: ev.fullName || '',
          profilePicUrl: ev.profilePicUrl || '',
          isPrivate: !!ev.isPrivate,
          isVerified: !!ev.isVerified,
          followerCount: ev.followerCount,
          followingCount: ev.followingCount,
          classification: ev.classification,
          trackedSince: ev.trackedSince,
          detectedAt: ev.detectedAt,
          verifiedAt: ev.verifiedAt,
          wasFollowingBefore: !!ev.wasFollowingBefore,
          stillFollowingNow: !!ev.stillFollowingNow,
          evidence: ev.evidence || null
        });
      }
    } else if (filter === 'gained') {
      const seen = new Set();
      for (const ev of evts) {
        if (ev.classification !== 'new_follower' || seen.has(ev.memoryKey)) continue;
        seen.add(ev.memoryKey);
        items.push({
          kind: 'event',
          memoryKey: ev.memoryKey,
          pk: ev.pk || '',
          username: ev.username,
          fullName: ev.fullName || '',
          profilePicUrl: ev.profilePicUrl || '',
          isPrivate: !!ev.isPrivate,
          isVerified: !!ev.isVerified,
          followerCount: ev.followerCount,
          followingCount: ev.followingCount,
          classification: 'new_follower',
          trackedSince: ev.trackedSince,
          detectedAt: ev.detectedAt,
          verifiedAt: ev.verifiedAt,
          wasFollowingBefore: !!ev.wasFollowingBefore,
          stillFollowingNow: !!ev.stillFollowingNow,
          evidence: ev.evidence || null
        });
      }
    } else if (filter === 'all_memory') {
      for (const m of mem) {
        if (!m.wasEverFollower) continue;
        items.push({
          kind: 'memory_all',
          memoryKey: m.memoryKey,
          pk: m.pk || '',
          username: m.username,
          previousUsernames: m.previousUsernames || [],
          fullName: m.fullName || '',
          profilePicUrl: m.profilePicUrl || '',
          isPrivate: !!m.isPrivate,
          isVerified: !!m.isVerified,
          followerCount: m.followerCount,
          followingCount: m.followingCount,
          classification: m.currentlyFollowsViewer ? 'active_follower' : (m.status || 'needs_diagnosis'),
          trackedSince: m.firstSeenFollowerAt || view.account?.trackingStartedAt,
          detectedAt: m.currentlyFollowsViewer ? (m.lastSeenFollowerAt || m.firstSeenFollowerAt) : (m.lossDetectedAt || m.lastSeenFollowerAt),
          verifiedAt: m.lossVerifiedAt,
          wasFollowingBefore: !!m.wasEverFollowing,
          stillFollowingNow: !!m.currentlyFollowedByViewer,
          currentlyFollowsViewer: !!m.currentlyFollowsViewer,
          evidence: m.diagnosticEvidence || null
        });
      }
    }

    if (q) {
      items = items.filter(it => {
        const u = (it.username || '').toLowerCase();
        const fn = (it.fullName || '').toLowerCase();
        const prev = (it.previousUsername || '').toLowerCase();
        const prevList = (it.previousUsernames || []).map(p => (p.username || '').toLowerCase()).join(' ');
        const reason = (it.evidence?.reasonSummary || '').toLowerCase();
        return u.includes(q) || fn.includes(q) || prev.includes(q) || prevList.includes(q) || reason.includes(q);
      });
    }

    items.sort((a, b) => {
      if (state.sortBy === 'detected_desc') return new Date(b.detectedAt || 0) - new Date(a.detectedAt || 0);
      if (state.sortBy === 'detected_asc') return new Date(a.detectedAt || 0) - new Date(b.detectedAt || 0);
      if (state.sortBy === 'tracked_asc') return new Date(a.trackedSince || 0) - new Date(b.trackedSince || 0);
      if (state.sortBy === 'user_asc') return (a.username || '').localeCompare(b.username || '');
      if (state.sortBy === 'followers_desc') return (b.followerCount || 0) - (a.followerCount || 0);
      return 0;
    });

    return items;
  }

  function getBannerTrackingHtml() {
    const view = getActiveViewState();
    if (!view || !view.account) return '';
    const acct = view.account;
    const sum = view.summary || {};
    const started = formatDateShort(acct.trackingStartedAt);
    const duration = formatTrackingDuration(acct.trackingStartedAt);
    const lostCount = sum.lostTotal || 0;
    const snapCount = acct.snapshotCount || (view.snapshots ? view.snapshots.length : 1);
    const storageBadge = state.isCloudReadOnly ? '☁️ Cloud Mobile Sync' : `🗄️ Browser ${view.engineName === 'indexeddb' ? 'IndexedDB' : 'Local DB'}`;

    return `
      <div class="tracker-banner-pill-row">
        <span class="tracker-meta-pill" title="Tracking started on ${esc(formatDateFull(acct.trackingStartedAt))}">
          📅 Tracking since: <strong>${esc(started)}</strong> (${esc(duration)})
        </span>
        <span class="tracker-meta-pill">
          📸 <strong>${snapCount}</strong> snapshot${snapCount === 1 ? '' : 's'} · ${esc(storageBadge)}
        </span>
        <span class="tracker-meta-pill ${lostCount > 0 ? 'has-losses' : ''}">
          ${lostCount > 0 ? `📉 <strong>${lostCount}</strong> lost follower${lostCount === 1 ? '' : 's'} detected` : '✅ 0 unfollowers since tracking started'}
        </span>
      </div>
    `;
  }

  function getBadgeHtml(classification, item) {
    if (classification === 'active_follower') {
      return '<span class="ut-badge ut-badge-success">✓ Currently Following You</span>';
    }
    const meta = DB.CLASSIFICATION_META[classification] || DB.CLASSIFICATION_META.needs_diagnosis;
    let extra = '';
    if (item.previousUsernames && item.previousUsernames.length > 0 && classification !== 'username_changed') {
      const old = item.previousUsernames[item.previousUsernames.length - 1].username;
      extra = ` <span class="ut-rename-tag" title="Renamed from @${esc(old)}">🔄 was @${esc(old)}</span>`;
    }
    return `<span class="ut-badge ut-badge-${esc(meta.tone)}" title="${esc(meta.description)}">${meta.icon} ${esc(meta.label)}</span>${extra}`;
  }

  function renderTrackerPanel() {
    const container = document.getElementById('trackerWorkspace');
    if (!container) return;

    bindDelegation(container);

    const view = getActiveViewState();
    if (!view || !view.account) {
      container.innerHTML = `
        <div class="ut-empty-state">
          <h3>📉 Browser DB Unfollower Tracker Ready</h3>
          <p>Run your first 1-Click Extraction or import a JSON snapshot to save your initial follower memory locally in IndexedDB.</p>
        </div>
      `;
      return;
    }

    const acct = view.account;
    const sum = view.summary || {};
    const counts = getGroupCounts(view);
    const items = buildCardsForFilter(view);
    const pendingItems = (view.memory || []).filter(m =>
      m.wasEverFollower &&
      !m.currentlyFollowsViewer &&
      (m.status === 'needs_diagnosis' || m.status === 'blocked_or_disabled')
    );
    const activeUnfollowedMutuals = (view.memory || []).filter(m =>
      m.wasEverFollower &&
      !m.currentlyFollowsViewer &&
      m.status === 'unfollowed_mutual' &&
      m.currentlyFollowedByViewer
    );
    const snapCount = acct.snapshotCount || (view.snapshots ? view.snapshots.length : 1);

    const accountOptionsHtml = state.allAccounts.map(a => {
      const label = `${a.isSampleDemo ? '🔬 Demo: ' : (a.isTargetAudit ? '🔍 Profile: ' : '🟢 ')}@${a.username} (${a.snapshotCount || 1} snaps, since ${formatDateShort(a.trackingStartedAt)})`;
      return `<option value="${esc(a.accountKey)}"${a.accountKey === acct.accountKey ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('');

    const progressBannerHtml = state.isDiagnosing ? `
      <div class="ut-diagnose-progress">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:6px;">
          <strong>🔬 Live Instagram Diagnosis Running (${state.diagnoseProgress.done}/${state.diagnoseProgress.total})</strong>
          <span style="font-size:0.82rem; color:#8b949e;">Probing @${esc(state.diagnoseProgress.current)}...</span>
        </div>
        <div class="progress-track" style="width:100%; height:7px;">
          <div class="progress-fill" style="width:${state.diagnoseProgress.total > 0 ? Math.round((state.diagnoseProgress.done / state.diagnoseProgress.total) * 100) : 0}%; background:linear-gradient(45deg,#e1306c,#58a6ff);"></div>
        </div>
      </div>
    ` : '';

    const baselineNoticeHtml = (snapCount <= 1 && !acct.isSampleDemo) ? `
      <div class="ut-baseline-callout">
        <div style="font-size:1.35rem; line-height:1;">📅</div>
        <div style="flex:1;">
          <strong>Baseline Memory Saved — Tracking Started ${esc(formatDateFull(acct.trackingStartedAt))}!</strong>
          <p style="margin:4px 0 0; color:#c9d1d9; font-size:0.86rem; line-height:1.5;">
            All <strong>${(sum.activeFollowers || 0).toLocaleString()}</strong> followers are now remembered locally in your browser's IndexedDB.
            The next time you run an audit (or import a newer/older snapshot JSON), InstaExtract will automatically highlight who unfollowed, blocked you, soft-blocked, disabled their account, or changed their username.
          </p>
        </div>
        <button class="btn btn-secondary" data-action="open-snapshots" style="white-space:nowrap;">📥 Compare / Import JSON</button>
      </div>
    ` : '';

    const demoNoticeHtml = acct.isSampleDemo ? `
      <div class="ut-demo-callout">
        <div>
          <strong>🔬 Sample Tracking History Active (@${esc(acct.username)})</strong>
          <span style="color:#c9d1d9; font-size:0.85rem; display:block; margin-top:2px;">
            Demonstrating persistent IndexedDB memory from <strong>${esc(formatDateShort(acct.trackingStartedAt))}</strong> with synthetic demo examples of Unfollowed, Blocked You, Soft-Blocked, Disabled/Deactivated, Deleted, Username Changed, and Reactivated accounts. Your personal accounts are stored in separate IndexedDB keys.
          </span>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" data-action="simulate-demo-diff" style="background:var(--accent-gradient); font-size:0.82rem; padding:7px 12px;">🧪 Simulate Next-Day Diff</button>
        </div>
      </div>
    ` : '';

    const filterPillsHtml = FILTER_GROUPS.map(g => {
      const cnt = counts[g.id] || 0;
      const isActive = state.activeFilter === g.id;
      return `
        <button type="button" class="ut-filter-pill ${isActive ? 'active' : ''}" data-action="set-filter" data-filter="${esc(g.id)}">
          <span>${g.icon} ${esc(g.label)}</span>
          <span class="pill-count">${cnt}</span>
        </button>
      `;
    }).join('');

    const cardsHtml = items.length === 0
      ? `<div class="empty-msg" style="grid-column:1/-1; text-align:center; padding:44px 20px; color:var(--text-muted); background:var(--card-bg); border:1px solid var(--card-border); border-radius:12px;">
           ${state.searchQuery
             ? 'No tracked records match your search.'
             : (snapCount <= 1
               ? 'Baseline captured! No follower losses recorded yet — run another audit later to detect changes.'
               : 'No accounts in this category!')}
         </div>`
      : items.map(item => renderTrackerCard(item, acct)).join('');

    container.innerHTML = `
      <!-- Tracking Date & Memory Header -->
      <div class="ut-header-card">
        <div class="ut-header-top">
          <div>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
              <span class="ut-db-badge">🗄️ Browser IndexedDB Memory</span>
              ${acct.isSampleDemo ? '<span class="account-badge demo-badge">Demo Sandbox</span>' : '<span class="account-badge user-badge">Private Local History</span>'}
              ${state.isCloudReadOnly ? '<span class="ut-db-badge">📱 Mobile Sync Read-Only</span>' : ''}
            </div>
            <h2 style="font-size:1.3rem; margin:0; color:#f0f6fc;">
              Unfollower Tracker — <span class="highlight-username">@${esc(acct.username)}</span>
            </h2>
          </div>

          ${!state.isCloudReadOnly && state.allAccounts.length > 0 ? `
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <label for="utAccountSelect" style="font-size:0.8rem; color:#8b949e; font-weight:600;">Tracked Account:</label>
              <select id="utAccountSelect" class="sort-select" data-action="switch-account" style="max-width:300px; font-size:0.82rem; padding:6px 10px;">
                ${accountOptionsHtml}
              </select>
            </div>
          ` : ''}
        </div>

        <div class="ut-kpi-grid">
          <div class="ut-kpi-box">
            <span class="ut-kpi-label">📅 Tracking Since</span>
            <strong class="ut-kpi-value" title="${esc(formatDateFull(acct.trackingStartedAt))}">${esc(formatDateShort(acct.trackingStartedAt))}</strong>
            <span class="ut-kpi-sub">${esc(formatTrackingDuration(acct.trackingStartedAt))} · ${esc(formatDateFull(acct.trackingStartedAt))}</span>
          </div>
          <div class="ut-kpi-box">
            <span class="ut-kpi-label">🕒 Last Snapshot</span>
            <strong class="ut-kpi-value">${esc(formatRelativeDays(acct.lastSyncedAt))}</strong>
            <span class="ut-kpi-sub">${esc(formatDateFull(acct.lastSyncedAt))}</span>
          </div>
          <div class="ut-kpi-box">
            <span class="ut-kpi-label">📸 Snapshots &amp; Memory</span>
            <strong class="ut-kpi-value">${snapCount} Snapshot${snapCount === 1 ? '' : 's'}</strong>
            <span class="ut-kpi-sub">${(sum.rememberedProfiles || 0).toLocaleString()} total profiles remembered</span>
          </div>
          <div class="ut-kpi-box">
            <span class="ut-kpi-label">📉 Unfollow Breakdown</span>
            <strong class="ut-kpi-value" style="color:${counts.all_lost > 0 ? '#ff7b72' : '#3fb950'};">${counts.all_lost} Lost</strong>
            <span class="ut-kpi-sub">${counts.unfollowed} unfollowed · ${counts.blocked} blocked · ${counts.disabled + counts.deleted} disabled/deleted</span>
          </div>
        </div>

        <div class="ut-header-actions">
          ${!state.isCloudReadOnly ? `
            <button class="btn" data-action="diagnose-pending" style="background:var(--accent-gradient); font-weight:700;" ${state.isDiagnosing ? 'disabled' : ''}>
              🔬 Diagnose Pending / Unverified (${pendingItems.length})
            </button>
            <button class="btn btn-secondary" data-action="open-snapshots">📸 Snapshots &amp; Compare (${snapCount})</button>
            <button class="btn btn-secondary" data-action="open-backup">💾 Backup / Restore DB</button>
          ` : ''}
          <button class="btn btn-secondary" data-action="export-tracker-csv">📥 Export Tracker CSV</button>
          ${activeUnfollowedMutuals.length > 0 && !state.isCloudReadOnly ? `
            <button class="btn btn-danger" data-action="queue-unfollowers">🚫 Unfollow Active Non-Followers (${activeUnfollowedMutuals.length})</button>
          ` : ''}
        </div>
      </div>

      ${progressBannerHtml}
      ${baselineNoticeHtml}
      ${demoNoticeHtml}

      <!-- Variation Filter Pills -->
      <div class="ut-filters-bar">
        ${filterPillsHtml}
      </div>

      <!-- Search & Sort Toolbar -->
      <div class="ut-toolbar">
        <input type="text" class="search-box" id="utSearchInput" placeholder="Search @username, previous @handle, name, or diagnostic reason..." value="${esc(state.searchQuery)}">
        <select class="sort-select" id="utSortSelect">
          <option value="detected_desc"${state.sortBy === 'detected_desc' ? ' selected' : ''}>Sort: Most Recently Detected</option>
          <option value="detected_asc"${state.sortBy === 'detected_asc' ? ' selected' : ''}>Sort: Oldest Detected</option>
          <option value="tracked_asc"${state.sortBy === 'tracked_asc' ? ' selected' : ''}>Sort: Longest Followed</option>
          <option value="user_asc"${state.sortBy === 'user_asc' ? ' selected' : ''}>Sort: Username (A → Z)</option>
          <option value="followers_desc"${state.sortBy === 'followers_desc' ? ' selected' : ''}>Sort: Most Followers</option>
        </select>
      </div>

      <!-- Cards Grid -->
      <div class="ut-cards-grid">
        ${cardsHtml}
      </div>
    `;

    // Bind input & select events directly after render
    const searchIn = document.getElementById('utSearchInput');
    if (searchIn) {
      searchIn.oninput = (e) => {
        state.searchQuery = e.target.value;
        const caret = e.target.selectionStart;
        renderTrackerPanel();
        const nextIn = document.getElementById('utSearchInput');
        if (nextIn) {
          nextIn.focus();
          if (typeof caret === 'number') nextIn.setSelectionRange(caret, caret);
        }
      };
    }

    const sortSel = document.getElementById('utSortSelect');
    if (sortSel) {
      sortSel.onchange = (e) => {
        state.sortBy = e.target.value;
        renderTrackerPanel();
      };
    }

    const acctSel = document.getElementById('utAccountSelect');
    if (acctSel) {
      acctSel.onchange = async (e) => {
        await refreshAccountState(e.target.value);
        renderTrackerPanel();
        toast(`Switched tracker view to @${state.accountState?.account?.username || e.target.value}`);
      };
    }
  }

  function renderTrackerCard(item, acct) {
    const avatarUrl = item.profilePicUrl
      ? item.profilePicUrl
      : `https://ui-avatars.com/api/?name=${encodeURIComponent(item.username || 'u')}&background=21262d&color=8b949e`;

    const badgeHtml = getBadgeHtml(item.classification, item);
    const prevNameBanner = item.classification === 'username_changed' && item.previousUsername
      ? `<div class="ut-rename-highlight">Renamed from <strong>@${esc(item.previousUsername)}</strong> → <strong>@${esc(item.username)}</strong> (Same Account ID — Not an unfollow)</div>`
      : '';

    const relContextTags = [];
    if (item.wasFollowingBefore) {
      relContextTags.push('<span class="ut-mini-tag">Was Mutual</span>');
    } else if (item.classification !== 'new_follower') {
      relContextTags.push('<span class="ut-mini-tag">Was Fan</span>');
    }

    if (item.stillFollowingNow) {
      relContextTags.push('<span class="ut-mini-tag ut-mini-warn">You Still Follow</span>');
    } else if (item.wasFollowingBefore && item.classification !== 'active_follower' && item.classification !== 'username_changed' && item.classification !== 'reactivated_returned' && item.classification !== 'refollowed') {
      relContextTags.push('<span class="ut-mini-tag ut-mini-broken">Following Link Severed</span>');
    }

    if (item.followerCount >= 0) {
      relContextTags.push(`<span class="ut-mini-tag">👥 ${formatNum(item.followerCount)}</span>`);
    }

    const conf = item.evidence?.confidence;
    if (conf === 'high') relContextTags.push('<span class="ut-mini-tag ut-mini-conf-high">✓ High Confidence</span>');
    else if (conf === 'user_verified') relContextTags.push('<span class="ut-mini-tag ut-mini-conf-high">👤 User Verified</span>');
    else if (conf === 'medium' || conf === 'pending') relContextTags.push('<span class="ut-mini-tag ut-mini-conf-med">🕵️ Needs Verify</span>');

    const dateLabel = item.classification === 'new_follower'
      ? 'Followed on'
      : (item.classification === 'username_changed'
        ? 'Renamed on'
        : (item.classification === 'reactivated_returned' || item.classification === 'refollowed'
          ? 'Returned on'
          : (item.classification === 'active_follower' ? 'Last seen' : 'Detected lost')));

    const isUnverifiedOrAmbiguous = item.classification === 'needs_diagnosis' || item.classification === 'blocked_or_disabled';
    const isLost = DB.LOSS_CODES.has(item.classification);

    return `
      <div class="ut-card ${isLost ? 'ut-card-lost' : ''}" data-memkey="${esc(item.memoryKey)}">
        <div class="ut-card-top">
          <div class="profile-info">
            <div class="avatar-wrap">
              <img class="avatar" src="${esc(avatarUrl)}" alt="${esc(item.username)}" onerror="this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(item.username || 'u')}&background=21262d&color=8b949e'">
            </div>
            <div class="user-details">
              <div class="user-row">
                <a class="username" href="https://www.instagram.com/${encodeURIComponent(item.username)}/" target="_blank" rel="noopener">@${esc(item.username)}</a>
                ${item.isVerified ? '<span class="verified-icon" title="Verified">✓</span>' : ''}
                ${item.isPrivate ? '<span class="ut-lock-icon" title="Private">🔒</span>' : ''}
              </div>
              <span class="full-name">${item.fullName ? esc(item.fullName) : '<em style="opacity:0.5;">No display name</em>'}</span>
            </div>
          </div>
          <button class="open-btn" data-action="open-profile" data-username="${esc(item.username)}">Open ↗</button>
        </div>

        <div class="ut-badge-row">
          ${badgeHtml}
        </div>

        ${prevNameBanner}

        <div class="ut-timeline-strip">
          <div><span>📅 Tracked since:</span> <strong>${esc(formatDateShort(item.trackedSince))}</strong></div>
          <div><span>🚨 ${dateLabel}:</span> <strong>${esc(formatDateShort(item.detectedAt))}</strong> (${esc(formatRelativeDays(item.detectedAt))})</div>
          ${item.verifiedAt ? `<div><span>🔬 Verified:</span> <strong>${esc(formatDateShort(item.verifiedAt))}</strong></div>` : ''}
        </div>

        ${relContextTags.length ? `<div class="ut-mini-tags-row">${relContextTags.join('')}</div>` : ''}

        ${item.evidence?.reasonSummary ? `
          <div class="ut-evidence-box">
            <strong>Diagnostic Signal:</strong> ${esc(item.evidence.reasonSummary)}
          </div>
        ` : ''}

        ${!state.isCloudReadOnly && !acct.isSampleDemo ? `
          <div class="ut-card-actions">
            ${isLost ? `
              <button class="ut-btn-sm" data-action="diagnose-one" data-memkey="${esc(item.memoryKey)}" data-username="${esc(item.username)}" data-pk="${esc(item.pk)}">🔬 Re-check Live</button>
              <button class="ut-btn-sm" data-action="open-verify-modal" data-memkey="${esc(item.memoryKey)}" data-username="${esc(item.username)}">${isUnverifiedOrAmbiguous ? '🕵️ Verify Incognito / Tag' : '🏷️ Update Verdict'}</button>
            ` : ''}
          </div>
        ` : (!state.isCloudReadOnly && acct.isSampleDemo && isLost ? `
          <div class="ut-card-actions">
            <button class="ut-btn-sm" data-action="open-verify-modal" data-memkey="${esc(item.memoryKey)}" data-username="${esc(item.username)}">🏷️ Test Reclassify Verdict</button>
          </div>
        ` : '')}
      </div>
    `;
  }

  function bindDelegation(container) {
    if (state.delegationBound) return;
    state.delegationBound = true;
    container.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (action === 'set-filter') {
        state.activeFilter = btn.getAttribute('data-filter') || 'all_lost';
        renderTrackerPanel();
      } else if (action === 'open-profile') {
        const uname = btn.getAttribute('data-username');
        if (uname && state.hooks.openProfile) state.hooks.openProfile(uname);
      } else if (action === 'diagnose-pending') {
        await runDiagnosePendingFlow();
      } else if (action === 'diagnose-one') {
        const uname = btn.getAttribute('data-username');
        const pk = btn.getAttribute('data-pk');
        await runDiagnoseSingleFlow([{ username: uname, pk: pk }]);
      } else if (action === 'open-verify-modal') {
        openVerifyPublicModal(btn.getAttribute('data-memkey'), btn.getAttribute('data-username'));
      } else if (action === 'open-snapshots') {
        openSnapshotsModal();
      } else if (action === 'open-backup') {
        openBackupModal();
      } else if (action === 'export-tracker-csv') {
        exportTrackerCsv();
      } else if (action === 'queue-unfollowers') {
        queueActiveUnfollowersForUnfollow();
      } else if (action === 'simulate-demo-diff') {
        await simulateDemoDiff();
      }
    });
  }

  async function tryConnectedBridge() {
    if (state.hooks.pingLiveBridge) {
      return await state.hooks.pingLiveBridge();
    }
    return false;
  }

  async function diagnoseBatchViaBridge(targets, limitAuto = 50) {
    const view = getActiveViewState();
    if (!view || !view.account || !targets.length) return { count: 0, interrupted: false };

    const slice = targets.slice(0, limitAuto);
    state.isDiagnosing = true;
    state.diagnoseProgress = { done: 0, total: slice.length, current: slice[0]?.username || '' };
    renderTrackerPanel();

    let updatedCount = 0;
    let interrupted = false;

    for (let i = 0; i < slice.length; i++) {
      const t = slice[i];
      state.diagnoseProgress = { done: i, total: slice.length, current: t.username || t.pk };
      renderTrackerPanel();

      try {
        const probeRes = await state.hooks.sendDiagnoseViaBridge(t.username, t.pk);
        if (probeRes && probeRes.success) {
          const applied = await DB.applyDiagnosisResult(view.account.accountKey, probeRes);
          if (applied && applied.updated) {
            updatedCount++;
          } else if (applied && applied.retryableError) {
            toast(`⚠️ ${applied.error}`);
            interrupted = true;
            break;
          }
        } else if (probeRes && (probeRes.rateLimited || probeRes.authError)) {
          toast(`⚠️ ${probeRes.error}`);
          interrupted = true;
          break;
        }
      } catch (err) {
        toast(`⚠️ Bridge diagnosis interrupted: ${err.message || err}`);
        interrupted = true;
        break;
      }

      if (i < slice.length - 1) {
        const jitter = Math.floor(Math.random() * 600) + 1100;
        await new Promise(r => setTimeout(r, jitter));
      }
    }

    state.isDiagnosing = false;
    state.diagnoseProgress = { done: slice.length, total: slice.length, current: '' };
    await refreshAccountState(view.account.accountKey);
    renderTrackerPanel();
    return { count: updatedCount, interrupted };
  }

  async function runDiagnosePendingFlow() {
    const view = getActiveViewState();
    if (!view || !view.account) return;
    const pending = (view.memory || [])
      .filter(m => m.wasEverFollower && !m.currentlyFollowsViewer && (m.status === 'needs_diagnosis' || m.status === 'blocked_or_disabled'))
      .map(m => ({ username: m.username, pk: m.pk || '' }));

    if (pending.length === 0) {
      toast('All lost followers are already verified!');
      return;
    }

    if (view.account.isSampleDemo) {
      toast('Demo mode uses simulated historical classifications. Run a live audit on your account to probe Instagram live!');
      return;
    }

    const hasBridge = await tryConnectedBridge();
    if (hasBridge) {
      const res = await diagnoseBatchViaBridge(pending, 40);
      if (res.count > 0) {
        toast(`🔬 Diagnosed ${res.count} missing follower(s) via live Instagram bridge!`);
      }
      return;
    }

    openDiagnoseModal(pending);
  }

  async function runDiagnoseSingleFlow(targets) {
    const view = getActiveViewState();
    if (!view || !view.account || view.account.isSampleDemo) return;
    const hasBridge = await tryConnectedBridge();
    if (hasBridge) {
      const res = await diagnoseBatchViaBridge(targets, 1);
      if (res.count > 0) {
        toast(`🔬 Verified live status for @${targets[0].username}`);
      }
      return;
    }
    openDiagnoseModal(targets);
  }

  function openDiagnoseModal(targets) {
    const modal = document.getElementById('trackerDiagnoseModal');
    if (!modal) return;
    const countEl = document.getElementById('tdModalCount');
    const previewEl = document.getElementById('tdModalPreview');
    const copyBtn = document.getElementById('tdCopyScriptBtn');
    const pasteTa = document.getElementById('tdPasteJsonInput');
    if (pasteTa) pasteTa.value = '';

    const list = targets || [];
    if (countEl) countEl.innerText = list.length;
    if (previewEl) {
      previewEl.innerHTML = list.slice(0, 25).map((t, i) => `${i + 1}. @${esc(t.username)}`).join('<br>') +
        (list.length > 25 ? `<br><span style="color:#8b949e;">...and ${list.length - 25} more</span>` : '');
    }

    modal.dataset.targetsJson = JSON.stringify(list);
    if (copyBtn) {
      copyBtn.onclick = () => {
        if (typeof root.generateUnfollowerDiagnosisScript !== 'function') {
          alert('Diagnostic script generator not loaded.');
          return;
        }
        const dashUrl = state.hooks.getDashboardSelfUrl ? state.hooks.getDashboardSelfUrl() : 'https://instaextract.in/dashboard.html';
        const script = root.generateUnfollowerDiagnosisScript(list, {
          dashboardUrl: dashUrl,
          accountKey: state.activeAccountKey || ''
        });
        navigator.clipboard.writeText(script).then(() => {
          const old = copyBtn.innerText;
          copyBtn.innerText = '✓ Copied! Paste in Instagram Console';
          copyBtn.style.background = '#238636';
          setTimeout(() => {
            copyBtn.innerText = old;
            copyBtn.style.background = 'var(--accent-gradient)';
          }, 3500);
          toast(`Copied Unfollower Diagnostic Script for ${list.length} profile(s)!`);
        }).catch(() => prompt('Copy the Diagnostic Script below:', script));
      };
    }

    modal.style.display = 'flex';
  }

  function closeDiagnoseModal() {
    const modal = document.getElementById('trackerDiagnoseModal');
    if (modal) modal.style.display = 'none';
  }

  async function applyPastedDiagnosisJson() {
    const ta = document.getElementById('tdPasteJsonInput');
    if (!ta || !ta.value.trim()) {
      alert('Paste the Diagnosis JSON copied from the Instagram HUD first.');
      return;
    }
    try {
      const parsed = JSON.parse(ta.value.trim());
      const results = Array.isArray(parsed) ? parsed : (parsed.results || []);
      if (!Array.isArray(results) || results.length === 0) {
        alert('No diagnosis results found in JSON.');
        return;
      }
      const applied = await applyBatchDiagnosisResults(parsed.accountKey || state.activeAccountKey, results);
      closeDiagnoseModal();
      toast(`✅ Applied live classifications for ${applied} profile(s)!`);
    } catch (err) {
      alert('Invalid JSON: ' + err.message);
    }
  }

  async function applyBatchDiagnosisResults(accountKey, results) {
    const targetKey = accountKey || state.activeAccountKey;
    if (!targetKey || !Array.isArray(results)) return 0;
    let count = 0;
    for (const r of results) {
      const res = await DB.applyDiagnosisResult(targetKey, r);
      if (res && res.updated) count++;
    }
    await refreshAccountState(targetKey);
    renderTrackerPanel();
    return count;
  }

  function openVerifyPublicModal(memoryKey, username) {
    const modal = document.getElementById('trackerVerifyModal');
    if (!modal) return;
    const clean = DB.normalizeUsername(username);
    modal.dataset.memoryKey = memoryKey;
    modal.dataset.username = clean;

    const titleUser = document.getElementById('tvModalUser');
    const urlInput = document.getElementById('tvProfileUrl');
    const noteIn = document.getElementById('tvCustomNote');
    if (titleUser) titleUser.innerText = '@' + clean;
    if (urlInput) urlInput.value = `https://www.instagram.com/${clean}/`;
    if (noteIn) noteIn.value = '';
    modal.style.display = 'flex';
  }

  function closeVerifyPublicModal() {
    const modal = document.getElementById('trackerVerifyModal');
    if (modal) modal.style.display = 'none';
  }

  async function applyManualVerdict(newClassification) {
    const modal = document.getElementById('trackerVerifyModal');
    if (!modal) return;
    const memKey = modal.dataset.memoryKey;
    const noteIn = document.getElementById('tvCustomNote');
    const note = noteIn ? noteIn.value.trim() : '';
    const view = getActiveViewState();
    if (!view || !view.account || !memKey) return;

    await DB.overrideClassification(view.account.accountKey, memKey, newClassification, note);
    await refreshAccountState(view.account.accountKey);
    closeVerifyPublicModal();
    renderTrackerPanel();
    const label = (DB.CLASSIFICATION_META[newClassification] || {}).label || newClassification;
    toast(`Updated verdict to: ${label}`);
  }

  function copyVerifyUrl() {
    const urlIn = document.getElementById('tvProfileUrl');
    if (!urlIn) return;
    navigator.clipboard.writeText(urlIn.value).then(() => {
      toast('Copied profile URL! Open it in a Private / Incognito browser window.');
    });
  }

  function openSnapshotsModal() {
    const modal = document.getElementById('trackerSnapshotsModal');
    if (!modal) return;
    const view = getActiveViewState();
    const snaps = view?.snapshots || [];

    const listEl = document.getElementById('tsSnapshotsList');
    const selA = document.getElementById('tsCompareA');
    const selB = document.getElementById('tsCompareB');
    const diffOut = document.getElementById('tsDiffOutput');

    if (listEl) {
      if (snaps.length === 0) {
        listEl.innerHTML = '<div style="color:#8b949e;">No snapshots recorded yet.</div>';
      } else {
        listEl.innerHTML = snaps.slice().reverse().map((s, idx) => `
          <div class="ut-snap-row">
            <div>
              <strong>#${snaps.length - idx} · ${esc(formatDateFull(s.capturedAt))}</strong>
              <span class="ut-mini-tag" style="margin-left:6px;">${esc(s.source || 'audit')}</span>
              ${s.isCompleteFollowers === false ? '<span class="ut-mini-tag ut-mini-warn">Partial Cap</span>' : ''}
              <div style="font-size:0.8rem; color:#8b949e; margin-top:2px;">
                Followers: <strong>${s.stats?.followers ?? 0}</strong> · Following: <strong>${s.stats?.following ?? 0}</strong> · Mutuals: <strong>${s.stats?.mutuals ?? 0}</strong>
                ${s.diffStats?.lost ? ` · <span style="color:#ff7b72;">-${s.diffStats.lost} lost</span>` : ''}
                ${s.diffStats?.gained ? ` · <span style="color:#3fb950;">+${s.diffStats.gained} new</span>` : ''}
              </div>
            </div>
          </div>
        `).join('');
      }
    }

    if (selA && selB) {
      const opts = snaps.map((s, idx) =>
        `<option value="${esc(s.snapshotId)}">#${idx + 1} · ${esc(formatDateFull(s.capturedAt))} (${s.stats?.followers ?? 0} followers)</option>`
      ).join('');
      selA.innerHTML = opts;
      selB.innerHTML = opts;
      if (snaps.length >= 2) {
        selA.value = snaps[0].snapshotId;
        selB.value = snaps[snaps.length - 1].snapshotId;
      }
    }
    if (diffOut) diffOut.innerHTML = '<span style="color:#8b949e;">Select two snapshots and click Compare.</span>';

    const dateIn = document.getElementById('tsHistoricalDate');
    if (dateIn && !dateIn.value) {
      dateIn.value = new Date().toISOString().slice(0, 16);
    }

    modal.style.display = 'flex';
  }

  function closeSnapshotsModal() {
    const modal = document.getElementById('trackerSnapshotsModal');
    if (modal) modal.style.display = 'none';
  }

  function runSnapshotComparison() {
    const view = getActiveViewState();
    const snaps = view?.snapshots || [];
    const selA = document.getElementById('tsCompareA');
    const selB = document.getElementById('tsCompareB');
    const diffOut = document.getElementById('tsDiffOutput');
    if (!selA || !selB || !diffOut) return;

    const snapA = snaps.find(s => s.snapshotId === selA.value);
    const snapB = snaps.find(s => s.snapshotId === selB.value);
    if (!snapA || !snapB || snapA.snapshotId === snapB.snapshotId) {
      diffOut.innerHTML = '<span style="color:#e3b341;">Please select two different snapshots to compare.</span>';
      return;
    }

    const [older, newer] = new Date(snapA.capturedAt) <= new Date(snapB.capturedAt) ? [snapA, snapB] : [snapB, snapA];
    const diff = DB.compareTwoSnapshots(older, newer);
    if (!diff) return;

    diffOut.innerHTML = `
      <div style="margin-bottom:8px; font-size:0.84rem; color:#c9d1d9;">
        Comparing <strong>${esc(formatDateShort(diff.olderCapturedAt))}</strong> → <strong>${esc(formatDateShort(diff.newerCapturedAt))}</strong>:
        <span style="color:#ff7b72; font-weight:700;">${diff.lost.length} lost</span> ·
        <span style="color:#3fb950; font-weight:700;">${diff.gained.length} gained</span> ·
        <span style="color:#58a6ff; font-weight:700;">${diff.renamed.length} renamed</span>
      </div>
      ${diff.lost.length > 0 ? `
        <div style="margin-bottom:6px; font-size:0.8rem;">
          <strong style="color:#ff7b72;">Lost Followers:</strong>
          ${diff.lost.map(u => `@${esc(u.username)} (${u.stillFollowingNow ? 'you still follow' : (u.wasMutual ? 'both links broken' : 'was fan')})`).join(', ')}
        </div>
      ` : ''}
      ${diff.gained.length > 0 ? `
        <div style="margin-bottom:6px; font-size:0.8rem;">
          <strong style="color:#3fb950;">Gained Followers:</strong>
          ${diff.gained.map(u => `@${esc(u.username)}`).join(', ')}
        </div>
      ` : ''}
      ${diff.renamed.length > 0 ? `
        <div style="font-size:0.8rem;">
          <strong style="color:#58a6ff;">Renamed (Same ID):</strong>
          ${diff.renamed.map(r => `@${esc(r.oldUsername)} → @${esc(r.newUsername)}`).join(', ')}
        </div>
      ` : ''}
    `;
  }

  async function importHistoricalSnapshotFile(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.users)) {
        alert('Invalid snapshot JSON: missing "users" array.');
        return;
      }

      // Extract timestamp from JSON, filename (instaextract_user_1764...json), date input, or file.lastModified
      let capturedAt = parsed.capturedAt || '';
      if (!capturedAt) {
        const tsMatch = file.name.match(/_(\d{13})\.json$/);
        if (tsMatch && tsMatch[1]) {
          capturedAt = new Date(parseInt(tsMatch[1], 10)).toISOString();
        } else {
          const customInput = document.getElementById('tsHistoricalDate')?.value;
          capturedAt = customInput ? new Date(customInput).toISOString() : new Date(file.lastModified || Date.now()).toISOString();
        }
      }

      const res = await DB.ingestSnapshot(parsed, {
        capturedAt,
        source: 'json_import',
        force: true
      });
      await refreshAccountState(res.account.accountKey);
      openSnapshotsModal();
      renderTrackerPanel();
      toast(`📸 Imported snapshot for @${res.account.username} (${formatDateShort(capturedAt)})!`);
    } catch (err) {
      alert('Failed to import snapshot: ' + err.message);
    }
  }

  function openBackupModal() {
    const modal = document.getElementById('trackerBackupModal');
    if (modal) modal.style.display = 'flex';
  }

  function closeBackupModal() {
    const modal = document.getElementById('trackerBackupModal');
    if (modal) modal.style.display = 'none';
  }

  async function exportTrackerBackupJson() {
    const view = getActiveViewState();
    if (!view || !view.account) return;
    const bundle = await DB.exportAccountBundle(view.account.accountKey);
    if (!bundle) return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `instaextract_tracker_backup_${view.account.username}_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('💾 Exported full Browser DB backup!');
  }

  async function importTrackerBackupFile(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const imported = await DB.importAccountBundle(parsed);
      await refreshAccountState(imported.account.accountKey);
      closeBackupModal();
      renderTrackerPanel();
      toast(`✅ Restored Browser DB memory for @${imported.account.username}!`);
    } catch (err) {
      alert('Could not restore backup: ' + err.message);
    }
  }

  async function wipeActiveAccountHistory() {
    const view = getActiveViewState();
    if (!view || !view.account) return;
    if (!confirm(`Delete all Browser DB tracking history & snapshots for @${view.account.username}? This cannot be undone.`)) return;
    const key = view.account.accountKey;
    await DB.deleteAccountHistory(key);
    const accounts = await DB.listTrackedAccounts();
    state.activeAccountKey = accounts[0]?.accountKey || null;
    await refreshAccountState(state.activeAccountKey);
    closeBackupModal();
    renderTrackerPanel();
    toast(`🗑️ Cleared tracking history for @${view.account.username}`);
  }

  function exportTrackerCsv() {
    const view = getActiveViewState();
    if (!view) return;
    const items = buildCardsForFilter(view);
    const rows = [
      ['Username', 'PreviousUsernames', 'FullName', 'Status', 'TrackedSince', 'DetectedAt', 'VerifiedAt', 'WasMutual', 'YouStillFollow', 'Confidence', 'Evidence']
    ];
    for (const it of items) {
      const meta = DB.CLASSIFICATION_META[it.classification] || { label: it.classification };
      const prevs = (it.previousUsernames || []).map(p => p.username).join('; ');
      rows.push([
        it.username,
        `"${prevs.replace(/"/g, '""')}"`,
        `"${(it.fullName || '').replace(/"/g, '""')}"`,
        `"${(meta.label || it.classification).replace(/"/g, '""')}"`,
        it.trackedSince || '',
        it.detectedAt || '',
        it.verifiedAt || '',
        it.wasFollowingBefore ? 'Yes' : 'No',
        it.stillFollowingNow ? 'Yes' : 'No',
        it.evidence?.confidence || '',
        `"${(it.evidence?.reasonSummary || '').replace(/"/g, '""')}"`
      ]);
    }
    const csv = 'data:text/csv;charset=utf-8,' + rows.map(r => r.join(',')).join('\n');
    const a = document.createElement('a');
    a.href = encodeURI(csv);
    a.download = `instaextract_unfollowers_${view.account?.username || 'tracker'}_${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast(`📥 Exported ${items.length} tracker records to CSV!`);
  }

  function queueActiveUnfollowersForUnfollow() {
    const view = getActiveViewState();
    if (!view) return;
    const targets = (view.memory || [])
      .filter(m => m.wasEverFollower && !m.currentlyFollowsViewer && m.status === 'unfollowed_mutual' && m.currentlyFollowedByViewer)
      .map(m => ({ username: m.username, pk: m.pk || '', fullName: m.fullName || '' }));

    if (targets.length === 0) {
      toast('No active unfollowers that you still follow.');
      return;
    }
    if (state.hooks.openUnfollowModalForCustomTargets) {
      state.hooks.openUnfollowModalForCustomTargets(targets);
    }
  }

  async function simulateDemoDiff() {
    const view = getActiveViewState();
    if (!view || !view.account?.isSampleDemo) return;
    const now = new Date().toISOString();
    const rand = Math.floor(Math.random() * 900) + 100;

    // Pick current demo dataset users and simulate one active unfollow + one new follower + one return
    const currentMem = (view.memory || []).filter(m => m.currentlyFollowsViewer || m.currentlyFollowedByViewer);
    const simulatedUsers = currentMem.map(m => ({
      pk: m.pk,
      username: m.username,
      fullName: m.fullName,
      isPrivate: m.isPrivate,
      isVerified: m.isVerified,
      profilePicUrl: m.profilePicUrl,
      followerCount: m.followerCount,
      followingCount: m.followingCount,
      followsViewer: !!m.currentlyFollowsViewer,
      followedByViewer: !!m.currentlyFollowedByViewer
    }));

    // Add a synthetic follower in step 1 or remove one synthetic active follower in step 2
    const simUserPk = '9900099' + rand;
    const existingDemoSim = simulatedUsers.find(u => u.username.startsWith('demo_sim_'));
    if (existingDemoSim) {
      // Simulate them unfollowing while viewer still follows
      existingDemoSim.followsViewer = false;
      existingDemoSim.followedByViewer = true;
      toast(`🧪 Simulated @${existingDemoSim.username} unfollowing you!`);
    } else {
      simulatedUsers.push({
        pk: simUserPk,
        username: `demo_sim_${rand}`,
        fullName: `Simulated Follower ${rand}`,
        isPrivate: false,
        isVerified: false,
        followerCount: 510,
        followingCount: 420,
        followsViewer: true,
        followedByViewer: true
      });
      toast(`🧪 Simulated new mutual follower @demo_sim_${rand} — click again to simulate them unfollowing!`);
    }

    await DB.ingestSnapshot({
      auditRunId: 'sim_' + Date.now(),
      capturedAt: now,
      account: view.account,
      users: simulatedUsers
    }, { source: 'demo_seed', capturedAt: now });

    await refreshAccountState(view.account.accountKey);
    renderTrackerPanel();
  }

  /**
   * Main lifecycle hook called whenever dashboard loads or imports a dataset.
   */
  async function onDatasetLoaded(dataset, opts = {}) {
    if (!dataset || !Array.isArray(dataset.users)) return null;

    if (opts.isCloudSession) {
      state.isCloudReadOnly = true;
      const summary = dataset.trackerSummary || null;
      if (summary && summary.account) {
        state.cloudState = {
          engineName: 'cloud',
          account: summary.account,
          snapshots: summary.snapshots || [],
          memory: summary.memory || [],
          events: summary.events || [],
          summary: summary.summary || {}
        };
      } else {
        state.cloudState = null;
      }
      notifySummary();
      return state.cloudState;
    }

    state.isCloudReadOnly = false;
    state.cloudState = null;

    if (dataset.account && dataset.account.isSampleDemo) {
      const demoState = await DB.seedDemoTrackerHistoryIfEmpty(dataset);
      state.allAccounts = await DB.listTrackedAccounts();
      state.activeAccountKey = demoState.account.accountKey;
      state.accountState = demoState;
      notifySummary();
      return demoState;
    }

    const ingestRes = await DB.ingestSnapshot(dataset, {
      source: opts.source || 'live_auditor',
      capturedAt: opts.capturedAt || dataset.capturedAt,
      auditRunId: opts.auditRunId || dataset.auditRunId,
      force: !!opts.force
    });

    await refreshAccountState(ingestRes.account.accountKey);

    if (!ingestRes.deduplicated && !ingestRes.isBaseline && ingestRes.diffStats) {
      const ds = ingestRes.diffStats;
      if (ds.lost > 0 || ds.gained > 0 || ds.renamed > 0 || ds.returned > 0) {
        toast(`📉 Tracker Update: ${ds.lost} lost · ${ds.gained} new · ${ds.renamed} renamed`);
      }
    }

    // Automatically diagnose up to 15 pending missing followers if live Instagram bridge is open
    if (opts.autoDiagnose !== false && !ingestRes.deduplicated) {
      const pending = (state.accountState?.memory || [])
        .filter(m => m.wasEverFollower && !m.currentlyFollowsViewer && m.status === 'needs_diagnosis')
        .map(m => ({ username: m.username, pk: m.pk || '' }));
      if (pending.length > 0 && await tryConnectedBridge()) {
        diagnoseBatchViaBridge(pending, 15).catch(() => {});
      }
    }

    return state.accountState;
  }

  function buildMobileSyncSummary() {
    const view = getActiveViewState();
    if (!view || !view.account) return null;
    const relevantMem = (view.memory || []).filter(m =>
      (m.wasEverFollower && !m.currentlyFollowsViewer) ||
      (m.previousUsernames && m.previousUsernames.length > 0) ||
      m.reFollowedAt
    );
    return {
      account: view.account,
      summary: view.summary,
      snapshots: (view.snapshots || []).slice(-10).map(s => ({
        snapshotId: s.snapshotId,
        capturedAt: s.capturedAt,
        source: s.source,
        stats: s.stats,
        diffStats: s.diffStats
      })),
      memory: relevantMem.slice(0, 400),
      events: (view.events || []).slice(0, 400)
    };
  }

  root.InstaUnfollowerTracker = {
    init(hooks) {
      state.hooks = hooks || {};
    },
    onDatasetLoaded,
    applyBatchDiagnosisResults,
    renderTrackerPanel,
    getBannerTrackingHtml,
    buildMobileSyncSummary,
    openDiagnoseModal,
    closeDiagnoseModal,
    applyPastedDiagnosisJson,
    openVerifyPublicModal,
    closeVerifyPublicModal,
    applyManualVerdict,
    copyVerifyUrl,
    openSnapshotsModal,
    closeSnapshotsModal,
    runSnapshotComparison,
    importHistoricalSnapshotFile,
    openBackupModal,
    closeBackupModal,
    exportTrackerBackupJson,
    importTrackerBackupFile,
    wipeActiveAccountHistory,
    exportTrackerCsv,
    refreshAccountState,
    getActiveViewState
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
