/**
 * InstaExtract Persistent Browser DB & Unfollower Diff Engine
 *
 * Stores per-account follower memory, historical snapshots, and classified
 * follower-change events locally inside IndexedDB (with safe memory fallback).
 *
 * Differentiates:
 * - Unfollowed You (You Still Follow) [unfollowed_mutual]
 * - Fan Unfollowed You [unfollowed_fan]
 * - Soft-Blocked / Removed You & Unfollowed [removed_and_unfollowed]
 * - Blocked You (Confirmed via session-hidden + public-exists) [blocked_you]
 * - You Blocked Them [you_blocked]
 * - Disabled / Temporarily Deactivated [disabled_deactivated]
 * - Deleted / Suspended Account [deleted_suspended]
 * - Blocked or Disabled (Needs Public/Incognito Verification) [blocked_or_disabled]
 * - Pending Live Diagnosis [needs_diagnosis]
 * - Username Changed (Same PK, no false unfollow!) [username_changed]
 * - Reactivated & Returned / Re-followed [reactivated_returned / refollowed]
 * - New Followers [new_follower]
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.InstaTrackerDB = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DB_NAME = 'InstaExtractTrackerDB';
  const DB_VERSION = 1;
  const STORES = {
    ACCOUNTS: 'accounts',
    SNAPSHOTS: 'snapshots',
    MEMORY: 'memory',
    EVENTS: 'events'
  };

  const CLASSIFICATION_META = {
    unfollowed_mutual: {
      code: 'unfollowed_mutual',
      group: 'unfollowed',
      label: 'Unfollowed You (You Follow)',
      shortLabel: 'Unfollowed',
      icon: '💔',
      tone: 'danger',
      description: 'Account is active, stopped following you, and you still follow them.'
    },
    unfollowed_fan: {
      code: 'unfollowed_fan',
      group: 'unfollowed',
      label: 'Fan Unfollowed You',
      shortLabel: 'Fan Unfollowed',
      icon: '👋',
      tone: 'warning',
      description: 'Account is active and stopped following you (you were not following them).'
    },
    removed_and_unfollowed: {
      code: 'removed_and_unfollowed',
      group: 'soft_blocked',
      label: 'Soft-Blocked / Removed You',
      shortLabel: 'Soft-Blocked',
      icon: '✂️',
      tone: 'orange',
      description: 'Previously mutual; both follow links were broken without you unfollowing, while the profile remains active and reachable.'
    },
    blocked_you: {
      code: 'blocked_you',
      group: 'blocked',
      label: 'Blocked You',
      shortLabel: 'Blocked You',
      icon: '⛔',
      tone: 'critical',
      description: 'Hidden/404 from your logged-in Instagram session while confirmed active publicly.'
    },
    you_blocked: {
      code: 'you_blocked',
      group: 'you_blocked',
      label: 'Blocked by You',
      shortLabel: 'You Blocked',
      icon: '🛑',
      tone: 'muted',
      description: 'Your account is currently blocking this profile.'
    },
    disabled_deactivated: {
      code: 'disabled_deactivated',
      group: 'disabled',
      label: 'Disabled / Deactivated',
      shortLabel: 'Disabled',
      icon: '💤',
      tone: 'purple',
      description: 'Account is unavailable both to you and publicly (or flagged in Instagram deactivated groups).'
    },
    deleted_suspended: {
      code: 'deleted_suspended',
      group: 'deleted',
      label: 'Deleted / Suspended',
      shortLabel: 'Deleted',
      icon: '🗑️',
      tone: 'gray',
      description: 'Account appears permanently deleted, banned, or removed from Instagram.'
    },
    blocked_or_disabled: {
      code: 'blocked_or_disabled',
      group: 'unverified',
      label: 'Blocked or Disabled (Verify)',
      shortLabel: 'Blocked / Disabled?',
      icon: '🕵️',
      tone: 'amber',
      description: 'Unavailable from your logged-in session; public check hit login wall. Verify publicly in incognito.'
    },
    needs_diagnosis: {
      code: 'needs_diagnosis',
      group: 'unverified',
      label: 'Pending Live Diagnosis',
      shortLabel: 'Needs Check',
      icon: '⏳',
      tone: 'info',
      description: 'Disappeared from followers. Run live Instagram diagnosis to differentiate Unfollow vs Block vs Disabled.'
    },
    username_changed: {
      code: 'username_changed',
      group: 'renamed',
      label: 'Changed Username',
      shortLabel: 'Renamed',
      icon: '🔄',
      tone: 'blue',
      description: 'Same Instagram numeric ID (PK) reappeared under a new @username.'
    },
    reactivated_returned: {
      code: 'reactivated_returned',
      group: 'returned',
      label: 'Reactivated & Returned',
      shortLabel: 'Reactivated',
      icon: '♻️',
      tone: 'success',
      description: 'Previously disabled/unavailable account came back online and follows you again.'
    },
    refollowed: {
      code: 'refollowed',
      group: 'returned',
      label: 'Re-followed You',
      shortLabel: 'Re-followed',
      icon: '🔁',
      tone: 'success',
      description: 'Previously unfollowed you and has now followed you back.'
    },
    new_follower: {
      code: 'new_follower',
      group: 'gained',
      label: 'New Follower',
      shortLabel: 'New Follower',
      icon: '✨',
      tone: 'success',
      description: 'Started following you since tracking began.'
    }
  };

  const LOSS_CODES = new Set([
    'unfollowed_mutual',
    'unfollowed_fan',
    'removed_and_unfollowed',
    'blocked_you',
    'you_blocked',
    'disabled_deactivated',
    'deleted_suspended',
    'blocked_or_disabled',
    'needs_diagnosis'
  ]);

  function normalizeUsername(raw) {
    let s = String(raw || '').trim();
    while (s.startsWith('@')) s = s.slice(1);
    return s.trim().toLowerCase();
  }

  function cleanUsernameDisplay(raw) {
    let s = String(raw || '').trim();
    while (s.startsWith('@')) s = s.slice(1);
    return s.trim();
  }

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 9);
    return `${prefix}_${Date.now()}_${rand}`;
  }

  function fnv1aHash(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c + (i & 255));
      h2 = Math.imul(h2, 0x01000193);
    }
    return ((h1 >>> 0).toString(16).padStart(8, '0')) + ((h2 >>> 0).toString(16).padStart(8, '0'));
  }

  function getUserIdentityToken(u) {
    const pk = u && (u.pk || u.id || u.userId) ? String(u.pk || u.id || u.userId).trim() : '';
    const uname = normalizeUsername(u && u.username);
    return pk ? `pk:${pk}` : `u:${uname}`;
  }

  function computeDatasetFingerprint(accountKey, dataset) {
    const users = Array.isArray(dataset?.users) ? dataset.users : [];
    const followersTokens = [];
    const followingTokens = [];
    for (const u of users) {
      if (!u || (!u.username && !u.pk)) continue;
      const tok = `${getUserIdentityToken(u)}:${normalizeUsername(u.username)}`;
      if (u.followsViewer) followersTokens.push(tok);
      if (u.followedByViewer) followingTokens.push(tok);
    }
    followersTokens.sort();
    followingTokens.sort();
    const hints = Array.isArray(dataset?.deactivatedGroupUsers)
      ? dataset.deactivatedGroupUsers.map(u => getUserIdentityToken(u)).sort()
      : [];
    const payload = `${accountKey}|F:${followersTokens.join(',')}|G:${followingTokens.join(',')}|D:${hints.join(',')}`;
    return fnv1aHash(payload);
  }

  /**
   * Storage Backend: IndexedDB with graceful in-memory fallback (and injectable backend for Node tests).
   */
  function createMemoryAdapter() {
    const tables = {
      [STORES.ACCOUNTS]: new Map(),
      [STORES.SNAPSHOTS]: new Map(),
      [STORES.MEMORY]: new Map(),
      [STORES.EVENTS]: new Map()
    };
    const keyProp = {
      [STORES.ACCOUNTS]: 'accountKey',
      [STORES.SNAPSHOTS]: 'snapshotId',
      [STORES.MEMORY]: 'memoryKey',
      [STORES.EVENTS]: 'eventId'
    };

    return {
      engineName: 'memory',
      async getAll(storeName) {
        return Array.from(tables[storeName].values()).map(v => JSON.parse(JSON.stringify(v)));
      },
      async getByAccount(storeName, accountKey) {
        const res = [];
        for (const v of tables[storeName].values()) {
          if (v.accountKey === accountKey) res.push(JSON.parse(JSON.stringify(v)));
        }
        return res;
      },
      async get(storeName, key) {
        const v = tables[storeName].get(key);
        return v ? JSON.parse(JSON.stringify(v)) : null;
      },
      async put(storeName, item) {
        const k = item[keyProp[storeName]];
        tables[storeName].set(k, JSON.parse(JSON.stringify(item)));
        return item;
      },
      async putBatch(storeName, items) {
        const kp = keyProp[storeName];
        for (const item of items) {
          tables[storeName].set(item[kp], JSON.parse(JSON.stringify(item)));
        }
      },
      async delete(storeName, key) {
        tables[storeName].delete(key);
      },
      async deleteByAccount(storeName, accountKey) {
        for (const [k, v] of tables[storeName].entries()) {
          if (v.accountKey === accountKey) tables[storeName].delete(k);
        }
      },
      async clearAll() {
        Object.values(tables).forEach(m => m.clear());
      }
    };
  }

  function createIndexedDBAdapter() {
    let dbPromise = null;

    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('IndexedDB unavailable'));
          return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORES.ACCOUNTS)) {
            db.createObjectStore(STORES.ACCOUNTS, { keyPath: 'accountKey' });
          }
          if (!db.objectStoreNames.contains(STORES.SNAPSHOTS)) {
            const snapStore = db.createObjectStore(STORES.SNAPSHOTS, { keyPath: 'snapshotId' });
            snapStore.createIndex('by_account', 'accountKey', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORES.MEMORY)) {
            const memStore = db.createObjectStore(STORES.MEMORY, { keyPath: 'memoryKey' });
            memStore.createIndex('by_account', 'accountKey', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORES.EVENTS)) {
            const evtStore = db.createObjectStore(STORES.EVENTS, { keyPath: 'eventId' });
            evtStore.createIndex('by_account', 'accountKey', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
      });
      return dbPromise;
    }

    async function withStore(storeName, mode, fn) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let result;
        try {
          result = fn(store, tx);
        } catch (err) {
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
    }

    return {
      engineName: 'indexeddb',
      async getAll(storeName) {
        return withStore(storeName, 'readonly', (store) => store.getAll());
      },
      async getByAccount(storeName, accountKey) {
        if (storeName === STORES.ACCOUNTS) {
          const item = await withStore(storeName, 'readonly', (store) => store.get(accountKey));
          return item ? [item] : [];
        }
        return withStore(storeName, 'readonly', (store) => store.index('by_account').getAll(accountKey));
      },
      async get(storeName, key) {
        return withStore(storeName, 'readonly', (store) => store.get(key));
      },
      async put(storeName, item) {
        await withStore(storeName, 'readwrite', (store) => store.put(item));
        return item;
      },
      async putBatch(storeName, items) {
        if (!items || items.length === 0) return;
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite');
          const store = tx.objectStore(storeName);
          for (const item of items) {
            store.put(item);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error('IndexedDB batch put failed'));
        });
      },
      async delete(storeName, key) {
        await withStore(storeName, 'readwrite', (store) => store.delete(key));
      },
      async deleteByAccount(storeName, accountKey) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite');
          const store = tx.objectStore(storeName);
          if (storeName === STORES.ACCOUNTS) {
            store.delete(accountKey);
          } else {
            const req = store.index('by_account').openKeyCursor(IDBKeyRange.only(accountKey));
            req.onsuccess = (e) => {
              const cursor = e.target.result;
              if (cursor) {
                store.delete(cursor.primaryKey);
                cursor.continue();
              }
            };
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error('IndexedDB deleteByAccount failed'));
        });
      },
      async clearAll() {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const names = [STORES.ACCOUNTS, STORES.SNAPSHOTS, STORES.MEMORY, STORES.EVENTS];
          const tx = db.transaction(names, 'readwrite');
          names.forEach(n => tx.objectStore(n).clear());
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error('IndexedDB clearAll failed'));
        });
      }
    };
  }

  function createTrackerInstance(customAdapter) {
    let adapter = customAdapter || null;
    let initPromise = null;
    let opQueue = Promise.resolve();

    async function ensureAdapter() {
      if (adapter) return adapter;
      if (initPromise) return initPromise;
      initPromise = (async () => {
        if (typeof indexedDB !== 'undefined') {
          try {
            const idb = createIndexedDBAdapter();
            // Probe open
            await idb.getAll(STORES.ACCOUNTS);
            adapter = idb;
            return adapter;
          } catch (err) {
            console.warn('[InstaTrackerDB] IndexedDB unavailable, falling back to memory:', err);
          }
        }
        adapter = createMemoryAdapter();
        return adapter;
      })();
      return initPromise;
    }

    function serialized(fn) {
      const next = opQueue.then(() => fn(), () => fn());
      opQueue = next.catch(() => {});
      return next;
    }

    function resolveAccountMatch(datasetAccount, existingAccounts) {
      const isDemo = !!(datasetAccount && datasetAccount.isSampleDemo);
      const isTarget = !!(datasetAccount && datasetAccount.isTargetAudit);
      const uname = normalizeUsername(datasetAccount && datasetAccount.username);
      const pk = datasetAccount && (datasetAccount.pk || datasetAccount.userId)
        ? String(datasetAccount.pk || datasetAccount.userId).trim()
        : '';

      const sameBucket = existingAccounts.filter(a => !!a.isSampleDemo === isDemo);

      if (pk) {
        const byPk = sameBucket.find(a => a.pk && String(a.pk) === pk && !!a.isTargetAudit === isTarget);
        if (byPk) return { accountKey: byPk.accountKey, existing: byPk, isDemo, isTarget, username: uname || byPk.username, pk };
      }
      if (uname) {
        const byUname = sameBucket.find(a => normalizeUsername(a.username) === uname && !!a.isTargetAudit === isTarget);
        if (byUname) return { accountKey: byUname.accountKey, existing: byUname, isDemo, isTarget, username: uname, pk: pk || byUname.pk || '' };
      }

      const displayHandle = uname || (pk ? `user_${pk}` : (isDemo ? 'impushps' : 'personal_account'));
      let accountKey;
      if (isDemo) accountKey = `demo:${displayHandle}`;
      else if (isTarget) accountKey = `target:${pk ? 'pk:' + pk : displayHandle}`;
      else accountKey = `acct:${pk ? 'pk:' + pk : displayHandle}`;

      return { accountKey, existing: null, isDemo, isTarget, username: displayHandle, pk };
    }

    function makeMemoryKey(accountKey, pk, usernameLower) {
      if (pk) return `${accountKey}::pk:${pk}`;
      return `${accountKey}::u:${usernameLower}`;
    }

    function buildAccountSummary(memoryList, eventsList) {
      let activeFollowers = 0;
      let activeFollowing = 0;
      let activeMutuals = 0;
      let lostTotal = 0;
      const byGroup = {
        unfollowed: 0,
        unfollowed_mutual: 0,
        unfollowed_fan: 0,
        soft_blocked: 0,
        blocked: 0,
        you_blocked: 0,
        disabled: 0,
        deleted: 0,
        unverified: 0,
        renamed: 0,
        returned: 0,
        gained: 0
      };

      for (const m of memoryList) {
        if (m.currentlyFollowsViewer) activeFollowers++;
        if (m.currentlyFollowedByViewer) activeFollowing++;
        if (m.currentlyFollowsViewer && m.currentlyFollowedByViewer) activeMutuals++;

        if (m.wasEverFollower && !m.currentlyFollowsViewer && LOSS_CODES.has(m.status)) {
          lostTotal++;
          const meta = CLASSIFICATION_META[m.status];
          if (meta && meta.group && byGroup[meta.group] !== undefined) {
            byGroup[meta.group]++;
          }
          if (m.status === 'unfollowed_mutual') byGroup.unfollowed_mutual++;
          if (m.status === 'unfollowed_fan') byGroup.unfollowed_fan++;
        }
      }

      const seenRenames = new Set();
      const seenReturned = new Set();
      const seenGained = new Set();
      for (const ev of eventsList) {
        if (ev.classification === 'username_changed' && !seenRenames.has(ev.memoryKey)) {
          seenRenames.add(ev.memoryKey);
          byGroup.renamed++;
        }
        if ((ev.classification === 'reactivated_returned' || ev.classification === 'refollowed') && !seenReturned.has(ev.memoryKey)) {
          seenReturned.add(ev.memoryKey);
          byGroup.returned++;
        }
        if (ev.classification === 'new_follower' && !seenGained.has(ev.memoryKey)) {
          seenGained.add(ev.memoryKey);
          byGroup.gained++;
        }
      }

      return {
        activeFollowers,
        activeFollowing,
        activeMutuals,
        rememberedProfiles: memoryList.length,
        lostTotal,
        ...byGroup
      };
    }

    function normalizeIncomingUsers(rawUsers) {
      const dedup = new Map();
      for (const u of (rawUsers || [])) {
        if (!u || (!u.username && !u.pk)) continue;
        const uname = cleanUsernameDisplay(u.username || (u.pk ? `user_${u.pk}` : ''));
        const unameLower = uname.toLowerCase();
        const pk = u.pk || u.id ? String(u.pk || u.id).trim() : '';
        const key = pk ? `pk:${pk}` : `u:${unameLower}`;

        const followsViewer = typeof u.followsViewer === 'boolean'
          ? u.followsViewer
          : (u.relationship === 'mutual' || u.relationship === 'fan');
        const followedByViewer = typeof u.followedByViewer === 'boolean'
          ? u.followedByViewer
          : (u.relationship === 'mutual' || u.relationship === 'not_following_back');

        if (!dedup.has(key)) {
          dedup.set(key, {
            pk,
            username: uname,
            usernameLower: unameLower,
            fullName: String(u.fullName || ''),
            isPrivate: !!u.isPrivate,
            isVerified: !!u.isVerified,
            profilePicUrl: String(u.profilePicUrl || ''),
            hasAnonymousProfilePicture: !!u.hasAnonymousProfilePicture,
            latestReelMedia: Number(u.latestReelMedia || 0),
            followerCount: typeof u.followerCount === 'number' ? u.followerCount : -1,
            followingCount: typeof u.followingCount === 'number' ? u.followingCount : -1,
            followsViewer: !!followsViewer,
            followedByViewer: !!followedByViewer
          });
        } else {
          const ex = dedup.get(key);
          if (followsViewer) ex.followsViewer = true;
          if (followedByViewer) ex.followedByViewer = true;
          if (u.fullName && !ex.fullName) ex.fullName = u.fullName;
          if (u.profilePicUrl && !ex.profilePicUrl) ex.profilePicUrl = u.profilePicUrl;
          if (typeof u.followerCount === 'number' && u.followerCount >= 0) ex.followerCount = u.followerCount;
          if (typeof u.followingCount === 'number' && u.followingCount >= 0) ex.followingCount = u.followingCount;
        }
      }
      return Array.from(dedup.values());
    }

    /**
     * Ingests a snapshot for an account, updates follower memory in IndexedDB,
     * preserves `trackingStartedAt`, and diffs against prior state.
     */
    async function ingestSnapshot(dataset, options = {}) {
      return serialized(async () => {
        const db = await ensureAdapter();
        if (!dataset || !Array.isArray(dataset.users)) {
          throw new Error('Dataset must contain a users array.');
        }

        const allAccounts = await db.getAll(STORES.ACCOUNTS);
        const rawAcct = dataset.account || {};
        const match = resolveAccountMatch(rawAcct, allAccounts);
        const accountKey = match.accountKey;
        const existingAccount = match.existing;

        const now = options.capturedAt || dataset.capturedAt || new Date().toISOString();
        const auditRunId = options.auditRunId || dataset.auditRunId || '';
        const source = options.source || (match.isDemo ? 'demo_seed' : 'live_auditor');

        const existingSnapshots = await db.getByAccount(STORES.SNAPSHOTS, accountKey);
        existingSnapshots.sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt));
        const latestSnapshot = existingSnapshots.length > 0 ? existingSnapshots[existingSnapshots.length - 1] : null;

        const fingerprint = computeDatasetFingerprint(accountKey, dataset);

        // Idempotency checks: prevent double-ingest from window.name + postMessage or page refresh
        if (!options.force && latestSnapshot) {
          if (auditRunId && latestSnapshot.auditRunId && latestSnapshot.auditRunId === auditRunId) {
            const mems = await db.getByAccount(STORES.MEMORY, accountKey);
            const evts = await db.getByAccount(STORES.EVENTS, accountKey);
            return {
              deduplicated: true,
              reason: 'same_run_id',
              account: existingAccount,
              snapshot: latestSnapshot,
              memory: mems,
              events: evts,
              summary: buildAccountSummary(mems, evts)
            };
          }
          if (!auditRunId && !options.recordEvenIfUnchanged && latestSnapshot.datasetFingerprint === fingerprint) {
            const mems = await db.getByAccount(STORES.MEMORY, accountKey);
            const evts = await db.getByAccount(STORES.EVENTS, accountKey);
            return {
              deduplicated: true,
              reason: 'unchanged_reload',
              account: existingAccount,
              snapshot: latestSnapshot,
              memory: mems,
              events: evts,
              summary: buildAccountSummary(mems, evts)
            };
          }
        }

        const users = normalizeIncomingUsers(dataset.users);
        const deactivatedHints = Array.isArray(dataset.deactivatedGroupUsers)
          ? dataset.deactivatedGroupUsers
          : [];
        const hintByPk = new Map();
        const hintByUname = new Map();
        for (const h of deactivatedHints) {
          if (!h) continue;
          const hPk = h.pk ? String(h.pk).trim() : '';
          const hUn = normalizeUsername(h.username);
          if (hPk) hintByPk.set(hPk, h);
          if (hUn) hintByUname.set(hUn, h);
        }

        const existingMemory = await db.getByAccount(STORES.MEMORY, accountKey);
        const existingEvents = await db.getByAccount(STORES.EVENTS, accountKey);

        const inByPk = new Map();
        const inByUsername = new Map();
        for (const u of users) {
          if (u.pk) inByPk.set(u.pk, u);
          if (u.usernameLower) inByUsername.set(u.usernameLower, u);
        }

        const isBaseline = existingSnapshots.length === 0;
        const snapshotId = generateId('snap');
        const memoryUpdates = [];
        const memoryDeletes = [];
        const newEvents = [];
        const eventUpdates = [];
        const matchedIncomingTokens = new Set();

        const diffStats = {
          lost: 0,
          gained: 0,
          renamed: 0,
          returned: 0,
          unfollowedMutual: 0,
          disabledFromHints: 0,
          needsDiagnosis: 0
        };

        const trackingStartedAt = existingAccount && existingAccount.trackingStartedAt
          ? (new Date(now) < new Date(existingAccount.trackingStartedAt) ? now : existingAccount.trackingStartedAt)
          : now;

        for (const mem of existingMemory) {
          let incoming = null;
          if (mem.pk && inByPk.has(mem.pk)) {
            incoming = inByPk.get(mem.pk);
          } else if (!mem.pk && inByUsername.has(mem.usernameLower)) {
            incoming = inByUsername.get(mem.usernameLower);
          } else if (mem.pk && !inByPk.has(mem.pk) && inByUsername.has(mem.usernameLower)) {
            // Only treat as match if incoming has NO pk; if incoming has a DIFFERENT pk, it's a different person!
            const candidate = inByUsername.get(mem.usernameLower);
            if (!candidate.pk) {
              incoming = candidate;
            }
          }

          if (incoming) {
            matchedIncomingTokens.add(getUserIdentityToken(incoming));

            // Backfill PK if memory didn't have one before
            if (!mem.pk && incoming.pk) {
              const oldKey = mem.memoryKey;
              const migratedKey = makeMemoryKey(accountKey, incoming.pk, incoming.usernameLower);
              if (oldKey !== migratedKey) {
                memoryDeletes.push(oldKey);
                mem.memoryKey = migratedKey;
              }
              mem.pk = incoming.pk;
            }

            // Detect username change (same PK!)
            if (mem.usernameLower && incoming.usernameLower && mem.usernameLower !== incoming.usernameLower) {
              const prevUname = mem.username;
              mem.previousUsernames = Array.isArray(mem.previousUsernames) ? mem.previousUsernames : [];
              mem.previousUsernames.push({ username: prevUname, changedAt: now });
              mem.username = incoming.username;
              mem.usernameLower = incoming.usernameLower;
              mem.usernameChangedAt = now;
              diffStats.renamed++;
              newEvents.push({
                eventId: generateId('evt'),
                accountKey,
                snapshotId,
                memoryKey: mem.memoryKey,
                pk: mem.pk,
                username: incoming.username,
                previousUsername: prevUname,
                fullName: incoming.fullName || mem.fullName || '',
                profilePicUrl: incoming.profilePicUrl || mem.profilePicUrl || '',
                eventType: 'username_changed',
                classification: 'username_changed',
                detectedAt: now,
                verifiedAt: now,
                trackedSince: mem.firstSeenFollowerAt || trackingStartedAt,
                wasFollowingBefore: !!mem.currentlyFollowedByViewer,
                stillFollowingNow: !!incoming.followedByViewer,
                evidence: {
                  pkMatched: true,
                  previousUsername: prevUname,
                  newUsername: incoming.username,
                  stillFollowsYou: !!incoming.followsViewer,
                  reasonSummary: `Same Instagram account ID (PK ${mem.pk || 'matched'}) renamed from @${prevUname} to @${incoming.username}.`
                },
                resolved: !!incoming.followsViewer
              });
            } else {
              mem.username = incoming.username;
              mem.usernameLower = incoming.usernameLower;
            }

            // Update profile metadata
            if (incoming.fullName) mem.fullName = incoming.fullName;
            if (incoming.profilePicUrl) mem.profilePicUrl = incoming.profilePicUrl;
            mem.isPrivate = incoming.isPrivate;
            mem.isVerified = incoming.isVerified;
            if (incoming.followerCount >= 0) mem.followerCount = incoming.followerCount;
            if (incoming.followingCount >= 0) mem.followingCount = incoming.followingCount;

            const wasFollowerNow = !!mem.currentlyFollowsViewer;
            const wasFollowingNow = !!mem.currentlyFollowedByViewer;

            if (wasFollowerNow && incoming.followsViewer) {
              // Still following
              mem.lastSeenFollowerAt = now;
              mem.currentlyFollowsViewer = true;
              mem.currentlyFollowedByViewer = !!incoming.followedByViewer;
              if (incoming.followedByViewer) {
                mem.wasEverFollowing = true;
                mem.firstSeenFollowingAt = mem.firstSeenFollowingAt || now;
                mem.lastSeenFollowingAt = now;
              }
              mem.status = 'active_follower';
            } else if (wasFollowerNow && !incoming.followsViewer) {
              // Was follower, now present ONLY in following -> Active unfollow!
              const hint = (mem.pk && hintByPk.get(mem.pk)) || hintByUname.get(mem.usernameLower);
              const classification = hint ? 'disabled_deactivated' : 'unfollowed_mutual';
              const reasonSummary = hint
                ? `Flagged in Instagram deactivated group (${hint.groupTitle || 'Deactivated'}) while no longer in active followers.`
                : 'Removed from your followers list while still appearing in your Following list (account is active and has not blocked you).';

              if (classification === 'disabled_deactivated') diffStats.disabledFromHints++;
              else diffStats.unfollowedMutual++;
              diffStats.lost++;

              mem.currentlyFollowsViewer = false;
              mem.currentlyFollowedByViewer = !!incoming.followedByViewer;
              if (incoming.followedByViewer) {
                mem.wasEverFollowing = true;
                mem.firstSeenFollowingAt = mem.firstSeenFollowingAt || now;
                mem.lastSeenFollowingAt = now;
              }
              mem.status = classification;
              mem.lossDetectedAt = now;
              mem.lossVerifiedAt = now;
              mem.userOverride = null;
              mem.diagnosticEvidence = {
                authLookup: 'active_in_following',
                wasFollowingBefore: wasFollowingNow,
                nowFollowing: !!incoming.followedByViewer,
                inDeactivatedGroup: !!hint,
                partialSnapshotCaveat: dataset.isCompleteFollowers === false,
                confidence: dataset.isCompleteFollowers === false ? 'medium' : 'high',
                reasonSummary,
                checkedAt: now
              };

              newEvents.push({
                eventId: generateId('evt'),
                accountKey,
                snapshotId,
                memoryKey: mem.memoryKey,
                pk: mem.pk,
                username: mem.username,
                previousUsername: mem.previousUsernames?.length ? mem.previousUsernames[mem.previousUsernames.length - 1].username : '',
                fullName: mem.fullName,
                profilePicUrl: mem.profilePicUrl,
                isPrivate: mem.isPrivate,
                isVerified: mem.isVerified,
                followerCount: mem.followerCount,
                followingCount: mem.followingCount,
                eventType: 'lost_follower',
                classification,
                detectedAt: now,
                verifiedAt: now,
                trackedSince: mem.firstSeenFollowerAt || trackingStartedAt,
                wasFollowingBefore: wasFollowingNow,
                stillFollowingNow: !!incoming.followedByViewer,
                evidence: mem.diagnosticEvidence,
                resolved: false
              });
            } else if (!wasFollowerNow && incoming.followsViewer) {
              // Returned or new follower
              const hadLostBefore = !!mem.wasEverFollower;
              const prevStatus = mem.status;
              mem.wasEverFollower = true;
              mem.firstSeenFollowerAt = mem.firstSeenFollowerAt || now;
              mem.lastSeenFollowerAt = now;
              mem.currentlyFollowsViewer = true;
              mem.currentlyFollowedByViewer = !!incoming.followedByViewer;
              if (incoming.followedByViewer) {
                mem.wasEverFollowing = true;
                mem.firstSeenFollowingAt = mem.firstSeenFollowingAt || now;
                mem.lastSeenFollowingAt = now;
              }
              mem.status = 'active_follower';
              mem.reFollowedAt = now;

              if (hadLostBefore) {
                diffStats.returned++;
                const isReactivation = prevStatus === 'disabled_deactivated' || prevStatus === 'deleted_suspended' || prevStatus === 'blocked_or_disabled';
                const returnCls = isReactivation ? 'reactivated_returned' : 'refollowed';
                newEvents.push({
                  eventId: generateId('evt'),
                  accountKey,
                  snapshotId,
                  memoryKey: mem.memoryKey,
                  pk: mem.pk,
                  username: mem.username,
                  fullName: mem.fullName,
                  profilePicUrl: mem.profilePicUrl,
                  isPrivate: mem.isPrivate,
                  isVerified: mem.isVerified,
                  followerCount: mem.followerCount,
                  followingCount: mem.followingCount,
                  eventType: 'returned_follower',
                  classification: returnCls,
                  detectedAt: now,
                  verifiedAt: now,
                  trackedSince: mem.firstSeenFollowerAt || trackingStartedAt,
                  wasFollowingBefore: wasFollowingNow,
                  stillFollowingNow: !!incoming.followedByViewer,
                  evidence: {
                    previousStatus: prevStatus,
                    reasonSummary: isReactivation
                      ? 'Account was previously deactivated/unavailable and has reactivated back into your followers.'
                      : 'Previously unfollowed you and has now re-followed your account.'
                  },
                  resolved: true
                });
              } else if (!isBaseline) {
                diffStats.gained++;
                newEvents.push({
                  eventId: generateId('evt'),
                  accountKey,
                  snapshotId,
                  memoryKey: mem.memoryKey,
                  pk: mem.pk,
                  username: mem.username,
                  fullName: mem.fullName,
                  profilePicUrl: mem.profilePicUrl,
                  isPrivate: mem.isPrivate,
                  isVerified: mem.isVerified,
                  followerCount: mem.followerCount,
                  followingCount: mem.followingCount,
                  eventType: 'new_follower',
                  classification: 'new_follower',
                  detectedAt: now,
                  verifiedAt: now,
                  trackedSince: now,
                  wasFollowingBefore: wasFollowingNow,
                  stillFollowingNow: !!incoming.followedByViewer,
                  evidence: { reasonSummary: 'New follower detected in snapshot.' },
                  resolved: false
                });
              }
            } else {
              // Still following-only
              mem.currentlyFollowedByViewer = !!incoming.followedByViewer;
              if (incoming.followedByViewer) {
                mem.wasEverFollowing = true;
                mem.firstSeenFollowingAt = mem.firstSeenFollowingAt || now;
                mem.lastSeenFollowingAt = now;
              }
            }

            memoryUpdates.push(mem);
          } else {
            // NOT matched in incoming followers OR following!
            if (mem.currentlyFollowsViewer) {
              const wasFollowingNow = !!mem.currentlyFollowedByViewer;
              const hint = (mem.pk && hintByPk.get(mem.pk)) || hintByUname.get(mem.usernameLower);

              let classification = 'needs_diagnosis';
              let confidence = 'pending';
              let reasonSummary = wasFollowingNow
                ? 'Disappeared from BOTH your followers and following lists. Run live diagnosis to check if they Blocked You, Disabled/Deleted their account, or Soft-Blocked.'
                : 'Disappeared from your followers list. Run live diagnosis to check if they Unfollowed, Blocked You, or Disabled/Deleted their account.';

              if (hint) {
                classification = 'disabled_deactivated';
                confidence = 'high';
                reasonSummary = `Flagged in Instagram deactivated accounts group (${hint.groupTitle || 'Deactivated'}).`;
                diffStats.disabledFromHints++;
              } else {
                diffStats.needsDiagnosis++;
              }
              diffStats.lost++;

              mem.currentlyFollowsViewer = false;
              mem.currentlyFollowedByViewer = false;
              mem.status = classification;
              mem.lossDetectedAt = now;
              mem.lossVerifiedAt = hint ? now : null;
              mem.userOverride = null;
              mem.diagnosticEvidence = {
                authLookup: hint ? 'deactivated_group_hint' : 'not_tested_yet',
                wasFollowingBefore: wasFollowingNow,
                nowFollowing: false,
                inDeactivatedGroup: !!hint,
                partialSnapshotCaveat: dataset.isCompleteFollowers === false,
                confidence,
                reasonSummary,
                checkedAt: hint ? now : null
              };

              newEvents.push({
                eventId: generateId('evt'),
                accountKey,
                snapshotId,
                memoryKey: mem.memoryKey,
                pk: mem.pk,
                username: mem.username,
                previousUsername: mem.previousUsernames?.length ? mem.previousUsernames[mem.previousUsernames.length - 1].username : '',
                fullName: mem.fullName,
                profilePicUrl: mem.profilePicUrl,
                isPrivate: mem.isPrivate,
                isVerified: mem.isVerified,
                followerCount: mem.followerCount,
                followingCount: mem.followingCount,
                eventType: 'lost_follower',
                classification,
                detectedAt: now,
                verifiedAt: hint ? now : null,
                trackedSince: mem.firstSeenFollowerAt || trackingStartedAt,
                wasFollowingBefore: wasFollowingNow,
                stillFollowingNow: false,
                evidence: mem.diagnosticEvidence,
                resolved: false
              });
              memoryUpdates.push(mem);
            } else if (mem.currentlyFollowedByViewer) {
              // Following-only user vanished from following
              mem.currentlyFollowedByViewer = false;
              if (!LOSS_CODES.has(mem.status)) {
                mem.status = 'following_lost';
              }
              memoryUpdates.push(mem);
            }
          }
        }

        // Add completely new incoming users
        for (const u of users) {
          const tok = getUserIdentityToken(u);
          if (matchedIncomingTokens.has(tok)) continue;

          const memKey = makeMemoryKey(accountKey, u.pk, u.usernameLower);
          const mem = {
            memoryKey: memKey,
            accountKey,
            pk: u.pk,
            username: u.username,
            usernameLower: u.usernameLower,
            previousUsernames: [],
            fullName: u.fullName,
            profilePicUrl: u.profilePicUrl,
            isPrivate: u.isPrivate,
            isVerified: u.isVerified,
            followerCount: u.followerCount,
            followingCount: u.followingCount,
            wasEverFollower: !!u.followsViewer,
            firstSeenFollowerAt: u.followsViewer ? now : null,
            lastSeenFollowerAt: u.followsViewer ? now : null,
            currentlyFollowsViewer: !!u.followsViewer,
            wasEverFollowing: !!u.followedByViewer,
            firstSeenFollowingAt: u.followedByViewer ? now : null,
            lastSeenFollowingAt: u.followedByViewer ? now : null,
            currentlyFollowedByViewer: !!u.followedByViewer,
            status: u.followsViewer ? 'active_follower' : 'following_only',
            lossDetectedAt: null,
            lossVerifiedAt: null,
            reFollowedAt: null,
            usernameChangedAt: null,
            diagnosticEvidence: null,
            userOverride: null
          };
          memoryUpdates.push(mem);

          if (!isBaseline && u.followsViewer) {
            diffStats.gained++;
            newEvents.push({
              eventId: generateId('evt'),
              accountKey,
              snapshotId,
              memoryKey: memKey,
              pk: u.pk,
              username: u.username,
              fullName: u.fullName,
              profilePicUrl: u.profilePicUrl,
              isPrivate: u.isPrivate,
              isVerified: u.isVerified,
              followerCount: u.followerCount,
              followingCount: u.followingCount,
              eventType: 'new_follower',
              classification: 'new_follower',
              detectedAt: now,
              verifiedAt: now,
              trackedSince: now,
              wasFollowingBefore: false,
              stillFollowingNow: !!u.followedByViewer,
              evidence: { reasonSummary: 'Started following your account since the last snapshot.' },
              resolved: false
            });
          }
        }

        // Persist deletions, memory updates, snapshot, events, account record
        for (const delKey of memoryDeletes) {
          await db.delete(STORES.MEMORY, delKey);
        }
        await db.putBatch(STORES.MEMORY, memoryUpdates);
        if (newEvents.length > 0 || eventUpdates.length > 0) {
          await db.putBatch(STORES.EVENTS, [...eventUpdates, ...newEvents]);
        }

        const followersOnly = users.filter(u => u.followsViewer);
        const followingOnly = users.filter(u => u.followedByViewer);
        const mutualsCount = users.filter(u => u.followsViewer && u.followedByViewer).length;

        const snapshotRecord = {
          snapshotId,
          accountKey,
          capturedAt: now,
          auditRunId,
          source,
          datasetFingerprint: fingerprint,
          isCompleteFollowers: dataset.isCompleteFollowers !== false,
          isCompleteFollowing: dataset.isCompleteFollowing !== false,
          safetyLimit: Number(rawAcct.safetyLimit || dataset.safetyLimit || 0),
          stats: {
            followers: followersOnly.length,
            following: followingOnly.length,
            mutuals: mutualsCount,
            fans: Math.max(0, followersOnly.length - mutualsCount),
            notFollowingBack: Math.max(0, followingOnly.length - mutualsCount)
          },
          diffStats,
          usersCompact: users.map(u => ({
            pk: u.pk,
            username: u.username,
            fullName: u.fullName,
            followsViewer: u.followsViewer,
            followedByViewer: u.followedByViewer
          })),
          deactivatedHintsCount: deactivatedHints.length
        };
        await db.put(STORES.SNAPSHOTS, snapshotRecord);

        const allMemoryNow = await db.getByAccount(STORES.MEMORY, accountKey);
        const allEventsNow = await db.getByAccount(STORES.EVENTS, accountKey);
        const summary = buildAccountSummary(allMemoryNow, allEventsNow);

        const accountRecord = {
          accountKey,
          username: cleanUsernameDisplay(rawAcct.username || match.username),
          pk: match.pk || (existingAccount ? existingAccount.pk : ''),
          fullName: rawAcct.fullName || (existingAccount ? existingAccount.fullName : ''),
          profilePicUrl: rawAcct.profilePicUrl || (existingAccount ? existingAccount.profilePicUrl : ''),
          isSampleDemo: match.isDemo,
          isTargetAudit: match.isTarget,
          trackingStartedAt,
          lastSyncedAt: now,
          snapshotCount: existingSnapshots.length + 1,
          latestSnapshotId: snapshotId,
          latestSummary: summary
        };
        await db.put(STORES.ACCOUNTS, accountRecord);

        return {
          deduplicated: false,
          isBaseline,
          account: accountRecord,
          snapshot: snapshotRecord,
          diffStats,
          newEvents,
          memory: allMemoryNow,
          events: allEventsNow,
          summary
        };
      });
    }

    /**
     * Classifies a missing follower given live probe signals from Instagram.
     */
    function classifyProbeResult(probe, memRecord) {
      const now = new Date().toISOString();
      const wasFollowingBefore = !!(
        memRecord?.diagnosticEvidence?.wasFollowingBefore ??
        memRecord?.wasEverFollowing ??
        memRecord?.currentlyFollowedByViewer
      );
      const oldUsername = memRecord?.username || '';
      const resolvedUsername = probe.resolvedUsername ? cleanUsernameDisplay(probe.resolvedUsername) : '';
      const renamed = !!(
        resolvedUsername &&
        oldUsername &&
        resolvedUsername.toLowerCase() !== oldUsername.toLowerCase()
      );

      if (probe.rateLimited) {
        return {
          retryableError: true,
          error: 'Rate limited by Instagram (HTTP 429)'
        };
      }
      if (probe.authError) {
        return {
          retryableError: true,
          error: 'Instagram session expired or unauthorized'
        };
      }

      const fs = probe.friendshipStatus || null;

      // 1. False alarm / Re-followed / Missed in partial fetch
      if (fs && fs.found && fs.followed_by === true) {
        return {
          restoredAsFollower: true,
          classification: renamed ? 'username_changed' : 'active_follower',
          resolvedUsername: resolvedUsername || oldUsername,
          resolvedPk: probe.resolvedPk || probe.pk || memRecord?.pk || '',
          stillFollowingNow: !!fs.following,
          renamed,
          confidence: 'high',
          reasonSummary: renamed
            ? `Account renamed from @${oldUsername} to @${resolvedUsername} and IS still following you.`
            : 'Live verification confirmed this user IS still following you (possible partial fetch or re-follow).',
          checkedAt: now
        };
      }

      // 2. You blocked them
      if (fs && fs.found && fs.blocking === true) {
        return {
          classification: 'you_blocked',
          resolvedUsername: resolvedUsername || oldUsername,
          resolvedPk: probe.resolvedPk || probe.pk || memRecord?.pk || '',
          stillFollowingNow: false,
          renamed,
          confidence: 'high',
          reasonSummary: 'Your Instagram account is currently blocking this user (blocking removes mutual follows).',
          checkedAt: now
        };
      }

      // 3. Authenticated lookup succeeded -> Profile is ACTIVE and reachable from your account!
      const authActive = !!(probe.authWebProfileFound || probe.authPkInfoFound || (fs && fs.found) || probe.topsearchFound);
      if (authActive) {
        const nowFollowing = fs && typeof fs.following === 'boolean'
          ? fs.following
          : !!memRecord?.currentlyFollowedByViewer;

        let classification;
        let reasonSummary;

        if (nowFollowing) {
          classification = 'unfollowed_mutual';
          reasonSummary = renamed
            ? `Changed username (@${oldUsername} → @${resolvedUsername}) and unfollowed you while you still follow them.`
            : 'Account is active and visible; friendships check confirms they do not follow you while you still follow them.';
        } else if (wasFollowingBefore) {
          classification = 'removed_and_unfollowed';
          reasonSummary = renamed
            ? `Changed username (@${oldUsername} → @${resolvedUsername}) and severed mutual follow (soft-blocked / removed you as follower and unfollowed).`
            : 'Previously mutual: both follow links were broken without you unfollowing, yet their profile is still active & did not hard-block you (Soft-Block or Removed Follower).';
        } else {
          classification = 'unfollowed_fan';
          reasonSummary = renamed
            ? `Changed username (@${oldUsername} → @${resolvedUsername}) and stopped following you.`
            : 'Account is active and reachable; they stopped following you (were a fan).';
        }

        return {
          classification,
          resolvedUsername: resolvedUsername || oldUsername,
          resolvedPk: probe.resolvedPk || probe.pk || memRecord?.pk || '',
          stillFollowingNow: nowFollowing,
          renamed,
          confidence: 'high',
          reasonSummary,
          checkedAt: now
        };
      }

      // 4. Authenticated lookup returned NOT FOUND / Inaccessible -> Block vs Disabled vs Deleted!
      const anon = probe.anonCheckStatus || 'skipped';
      if (anon === 'exists') {
        return {
          classification: 'blocked_you',
          resolvedUsername: oldUsername,
          resolvedPk: memRecord?.pk || '',
          stillFollowingNow: false,
          renamed: false,
          confidence: 'high',
          reasonSummary: wasFollowingBefore
            ? 'Hidden/404 from your logged-in session and severed from your Following list, while unauthenticated public check confirms the profile still exists on Instagram.'
            : 'Hidden/404 from your logged-in session, while unauthenticated public check confirms the profile still exists on Instagram.',
          checkedAt: now
        };
      }

      if (anon === 'not_found') {
        return {
          classification: 'disabled_deactivated',
          resolvedUsername: oldUsername,
          resolvedPk: memRecord?.pk || '',
          stillFollowingNow: false,
          renamed: false,
          confidence: 'high',
          reasonSummary: 'Unavailable both in your logged-in session and publicly ("Page isn\'t available"). Account is temporarily deactivated/disabled or permanently deleted.',
          checkedAt: now
        };
      }

      // Anonymous check hit a login wall or could not run cleanly
      return {
        classification: 'blocked_or_disabled',
        resolvedUsername: oldUsername,
        resolvedPk: memRecord?.pk || '',
        stillFollowingNow: false,
        renamed: false,
        confidence: 'medium',
        reasonSummary: `Hidden/404 from your logged-in session${wasFollowingBefore ? ' (and removed from your Following list)' : ''}, while public anonymous check ${anon === 'login_wall' ? 'hit Instagram\'s login wall' : 'was inconclusive'}. Open profile in Incognito to confirm Block vs Disabled.`,
        checkedAt: now
      };
    }

    /**
     * Applies a live Instagram probe result to memory & latest event in IndexedDB.
     */
    async function applyDiagnosisResult(accountKey, probeResult) {
      return serialized(async () => {
        const db = await ensureAdapter();
        const mems = await db.getByAccount(STORES.MEMORY, accountKey);
        const evts = await db.getByAccount(STORES.EVENTS, accountKey);
        const acct = await db.get(STORES.ACCOUNTS, accountKey);
        if (!acct) return null;

        const targetPk = probeResult.pk ? String(probeResult.pk).trim() : '';
        const targetUname = normalizeUsername(probeResult.requestedUsername || probeResult.username);

        const mem = mems.find(m =>
          (targetPk && m.pk && String(m.pk) === targetPk) ||
          (targetUname && m.usernameLower === targetUname) ||
          (targetUname && Array.isArray(m.previousUsernames) && m.previousUsernames.some(p => normalizeUsername(p.username) === targetUname))
        );

        if (!mem) return { updated: false, reason: 'memory_record_not_found' };

        const verdict = classifyProbeResult(probeResult, mem);
        if (verdict.retryableError) {
          return { updated: false, retryableError: true, error: verdict.error };
        }

        const now = verdict.checkedAt;
        const oldUsername = mem.username;
        if (verdict.renamed && verdict.resolvedUsername) {
          mem.previousUsernames = Array.isArray(mem.previousUsernames) ? mem.previousUsernames : [];
          if (!mem.previousUsernames.some(p => normalizeUsername(p.username) === normalizeUsername(oldUsername))) {
            mem.previousUsernames.push({ username: oldUsername, changedAt: now });
          }
          mem.username = verdict.resolvedUsername;
          mem.usernameLower = normalizeUsername(verdict.resolvedUsername);
          mem.usernameChangedAt = now;
        }
        if (verdict.resolvedPk && !mem.pk) {
          mem.pk = verdict.resolvedPk;
        }

        const evidence = {
          authWebProfileFound: !!probeResult.authWebProfileFound,
          authWebProfileStatus: probeResult.authWebProfileStatus || 0,
          authPkInfoFound: !!probeResult.authPkInfoFound,
          authPkInfoStatus: probeResult.authPkInfoStatus || 0,
          friendshipStatus: probeResult.friendshipStatus || null,
          topsearchFound: !!probeResult.topsearchFound,
          anonCheckStatus: probeResult.anonCheckStatus || 'skipped',
          anonCheckDetail: probeResult.anonCheckDetail || '',
          wasFollowingBefore: !!(mem.diagnosticEvidence?.wasFollowingBefore ?? mem.wasEverFollowing),
          nowFollowing: !!verdict.stillFollowingNow,
          confidence: verdict.confidence,
          reasonSummary: verdict.reasonSummary,
          checkedAt: now
        };

        mem.diagnosticEvidence = evidence;
        mem.lossVerifiedAt = now;

        const matchingEvents = evts
          .filter(e => e.memoryKey === mem.memoryKey && e.eventType === 'lost_follower')
          .sort((a, b) => new Date(b.detectedAt) - new Date(a.detectedAt));
        const latestLostEvt = matchingEvents[0] || null;

        if (verdict.restoredAsFollower) {
          mem.currentlyFollowsViewer = true;
          mem.currentlyFollowedByViewer = !!verdict.stillFollowingNow;
          mem.status = 'active_follower';
          mem.lastSeenFollowerAt = now;

          if (latestLostEvt) {
            latestLostEvt.resolved = true;
            latestLostEvt.falseAlarmRestored = true;
            latestLostEvt.verifiedAt = now;
            latestLostEvt.evidence = evidence;
            await db.put(STORES.EVENTS, latestLostEvt);
          }

          if (verdict.renamed) {
            await db.put(STORES.EVENTS, {
              eventId: generateId('evt'),
              accountKey,
              snapshotId: acct.latestSnapshotId,
              memoryKey: mem.memoryKey,
              pk: mem.pk,
              username: mem.username,
              previousUsername: oldUsername,
              fullName: mem.fullName,
              profilePicUrl: mem.profilePicUrl,
              eventType: 'username_changed',
              classification: 'username_changed',
              detectedAt: now,
              verifiedAt: now,
              trackedSince: mem.firstSeenFollowerAt || acct.trackingStartedAt,
              wasFollowingBefore: !!verdict.stillFollowingNow,
              stillFollowingNow: !!verdict.stillFollowingNow,
              evidence,
              resolved: true
            });
          }
        } else {
          mem.status = verdict.classification;
          mem.currentlyFollowsViewer = false;
          mem.currentlyFollowedByViewer = !!verdict.stillFollowingNow;
          if (latestLostEvt) {
            latestLostEvt.classification = verdict.classification;
            latestLostEvt.username = mem.username;
            if (verdict.renamed) latestLostEvt.previousUsername = oldUsername;
            latestLostEvt.verifiedAt = now;
            latestLostEvt.stillFollowingNow = !!verdict.stillFollowingNow;
            latestLostEvt.evidence = evidence;
            await db.put(STORES.EVENTS, latestLostEvt);
          }
        }

        await db.put(STORES.MEMORY, mem);
        const allMems = await db.getByAccount(STORES.MEMORY, accountKey);
        const allEvts = await db.getByAccount(STORES.EVENTS, accountKey);
        const summary = buildAccountSummary(allMems, allEvts);
        acct.latestSummary = summary;
        await db.put(STORES.ACCOUNTS, acct);

        return {
          updated: true,
          verdict,
          memory: mem,
          summary,
          account: acct
        };
      });
    }

    /**
     * Allows user to manually confirm or re-classify a lost follower (e.g. after checking in Incognito).
     */
    async function overrideClassification(accountKey, memoryKey, newClassification, note) {
      return serialized(async () => {
        const db = await ensureAdapter();
        const mem = await db.get(STORES.MEMORY, memoryKey);
        const acct = await db.get(STORES.ACCOUNTS, accountKey);
        if (!mem || !acct) return null;

        const now = new Date().toISOString();
        mem.status = newClassification;
        mem.lossVerifiedAt = now;
        mem.userOverride = {
          status: newClassification,
          note: String(note || ''),
          updatedAt: now
        };
        mem.diagnosticEvidence = {
          ...(mem.diagnosticEvidence || {}),
          confidence: 'user_verified',
          reasonSummary: note
            ? String(note)
            : `Confirmed by user as: ${(CLASSIFICATION_META[newClassification] || {}).label || newClassification}.`,
          checkedAt: now
        };
        await db.put(STORES.MEMORY, mem);

        const evts = await db.getByAccount(STORES.EVENTS, accountKey);
        const matching = evts
          .filter(e => e.memoryKey === memoryKey && e.eventType === 'lost_follower')
          .sort((a, b) => new Date(b.detectedAt) - new Date(a.detectedAt));
        if (matching[0]) {
          matching[0].classification = newClassification;
          matching[0].verifiedAt = now;
          matching[0].evidence = mem.diagnosticEvidence;
          await db.put(STORES.EVENTS, matching[0]);
        }

        const allMems = await db.getByAccount(STORES.MEMORY, accountKey);
        const allEvts = await db.getByAccount(STORES.EVENTS, accountKey);
        const summary = buildAccountSummary(allMems, allEvts);
        acct.latestSummary = summary;
        await db.put(STORES.ACCOUNTS, acct);
        return { memory: mem, summary, account: acct };
      });
    }

    async function getAccountState(accountKey) {
      const db = await ensureAdapter();
      const account = await db.get(STORES.ACCOUNTS, accountKey);
      if (!account) return null;
      const snapshots = await db.getByAccount(STORES.SNAPSHOTS, accountKey);
      snapshots.sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt));
      const memory = await db.getByAccount(STORES.MEMORY, accountKey);
      const events = await db.getByAccount(STORES.EVENTS, accountKey);
      events.sort((a, b) => new Date(b.detectedAt) - new Date(a.detectedAt));
      return {
        engineName: db.engineName,
        account,
        snapshots,
        memory,
        events,
        summary: buildAccountSummary(memory, events)
      };
    }

    async function listTrackedAccounts() {
      const db = await ensureAdapter();
      const accounts = await db.getAll(STORES.ACCOUNTS);
      accounts.sort((a, b) => new Date(b.lastSyncedAt || 0) - new Date(a.lastSyncedAt || 0));
      return accounts;
    }

    async function deleteAccountHistory(accountKey) {
      return serialized(async () => {
        const db = await ensureAdapter();
        await db.deleteByAccount(STORES.EVENTS, accountKey);
        await db.deleteByAccount(STORES.MEMORY, accountKey);
        await db.deleteByAccount(STORES.SNAPSHOTS, accountKey);
        await db.deleteByAccount(STORES.ACCOUNTS, accountKey);
        return true;
      });
    }

    async function exportAccountBundle(accountKey) {
      const state = await getAccountState(accountKey);
      if (!state) return null;
      return {
        format: 'instaextract_tracker_backup_v1',
        exportedAt: new Date().toISOString(),
        account: state.account,
        snapshots: state.snapshots,
        memory: state.memory,
        events: state.events
      };
    }

    async function importAccountBundle(bundle) {
      return serialized(async () => {
        const db = await ensureAdapter();
        if (!bundle || bundle.format !== 'instaextract_tracker_backup_v1' || !bundle.account?.accountKey) {
          throw new Error('Invalid InstaExtract tracker backup format.');
        }
        const accountKey = bundle.account.accountKey;
        await db.put(STORES.ACCOUNTS, bundle.account);
        if (Array.isArray(bundle.snapshots)) await db.putBatch(STORES.SNAPSHOTS, bundle.snapshots);
        if (Array.isArray(bundle.memory)) await db.putBatch(STORES.MEMORY, bundle.memory);
        if (Array.isArray(bundle.events)) await db.putBatch(STORES.EVENTS, bundle.events);
        return getAccountState(accountKey);
      });
    }

    /**
     * Compares any two saved snapshots for the same account cleanly.
     */
    function compareTwoSnapshots(olderSnap, newerSnap) {
      if (!olderSnap || !newerSnap) return null;
      const oldFollowers = (olderSnap.usersCompact || []).filter(u => u.followsViewer);
      const newFollowers = (newerSnap.usersCompact || []).filter(u => u.followsViewer);
      const oldFollowing = (olderSnap.usersCompact || []).filter(u => u.followedByViewer);
      const newFollowing = (newerSnap.usersCompact || []).filter(u => u.followedByViewer);

      const oldFollowingSet = new Set(oldFollowing.map(getUserIdentityToken));
      const newFollowersByPk = new Map();
      const newFollowersByUname = new Map();
      for (const u of newFollowers) {
        if (u.pk) newFollowersByPk.set(String(u.pk), u);
        newFollowersByUname.set(normalizeUsername(u.username), u);
      }

      const newFollowingTokens = new Set(newFollowing.map(getUserIdentityToken));

      const lost = [];
      const renamed = [];
      const gained = [];

      const matchedOldTokens = new Set();
      for (const oldU of oldFollowers) {
        const oldPk = oldU.pk ? String(oldU.pk) : '';
        const oldUname = normalizeUsername(oldU.username);
        const byPk = oldPk ? newFollowersByPk.get(oldPk) : null;
        const byUname = newFollowersByUname.get(oldUname);

        if (byPk) {
          matchedOldTokens.add(getUserIdentityToken(byPk));
          if (normalizeUsername(byPk.username) !== oldUname) {
            renamed.push({ oldUsername: oldU.username, newUsername: byPk.username, pk: oldPk });
          }
        } else if (byUname && (!oldPk || !byUname.pk || String(byUname.pk) === oldPk)) {
          matchedOldTokens.add(getUserIdentityToken(byUname));
        } else {
          const tok = getUserIdentityToken(oldU);
          const wasMutual = oldFollowingSet.has(tok);
          const stillFollowsThem = newFollowingTokens.has(tok);
          lost.push({
            ...oldU,
            wasMutual,
            stillFollowingNow: stillFollowsThem,
            likelyHint: stillFollowsThem
              ? 'unfollowed_mutual'
              : (wasMutual ? 'blocked_or_disabled_or_softblocked' : 'unfollowed_or_blocked_or_disabled')
          });
        }
      }

      for (const newU of newFollowers) {
        const tok = getUserIdentityToken(newU);
        if (!matchedOldTokens.has(tok)) gained.push(newU);
      }

      return {
        olderCapturedAt: olderSnap.capturedAt,
        newerCapturedAt: newerSnap.capturedAt,
        lost,
        gained,
        renamed
      };
    }

    /**
     * Seeds realistic demonstration tracking history ONLY for demo:impushps
     * using clearly labeled synthetic demo event profiles so real followers in demo_data.json
     * are never falsely labeled as blockers or unfollowers.
     */
    async function seedDemoTrackerHistoryIfEmpty(demoDataset) {
      return serialized(async () => {
        const db = await ensureAdapter();
        const demoKey = 'demo:impushps';
        const existing = await db.get(STORES.ACCOUNTS, demoKey);
        if (existing && existing.snapshotCount >= 2) {
          return getAccountState(demoKey);
        }

        // Clear partial demo state if any
        await db.deleteByAccount(STORES.EVENTS, demoKey);
        await db.deleteByAccount(STORES.MEMORY, demoKey);
        await db.deleteByAccount(STORES.SNAPSHOTS, demoKey);
        await db.deleteByAccount(STORES.ACCOUNTS, demoKey);

        const nowMs = Date.now();
        const dayMs = 24 * 60 * 60 * 1000;
        const t0 = new Date(nowMs - 21 * dayMs).toISOString();
        const t1 = new Date(nowMs - 7 * dayMs).toISOString();
        const t2 = new Date(nowMs - 15 * 60 * 1000).toISOString();

        const baseUsers = normalizeIncomingUsers((demoDataset && demoDataset.users) || []);
        const snap1Users = baseUsers.slice();
        const snap2Users = baseUsers.slice();

        // Synthetic demonstration profiles showing every variation clearly
        const syntheticHistoryProfiles = [
          {
            pk: '9900001001',
            username: 'demo_alex_unfollow',
            fullName: 'Alex Mercer (Demo)',
            isPrivate: false,
            isVerified: false,
            followerCount: 1240,
            followingCount: 980,
            inSnap1: { followsViewer: true, followedByViewer: true },
            inSnap2: { followsViewer: false, followedByViewer: true },
            inSnap3: { followsViewer: false, followedByViewer: true },
            finalStatus: 'unfollowed_mutual',
            detectedAt: t1,
            verifiedAt: t1,
            evidence: {
              authWebProfileFound: true,
              friendshipStatus: { found: true, following: true, followed_by: false, blocking: false },
              wasFollowingBefore: true,
              nowFollowing: true,
              confidence: 'high',
              reasonSummary: 'Account is active and reachable; removed you from followers while you still follow them.'
            }
          },
          {
            pk: '9900001002',
            username: 'demo_taylor_blocked',
            fullName: 'Taylor Vance (Demo)',
            isPrivate: true,
            isVerified: false,
            followerCount: 642,
            followingCount: 410,
            inSnap1: { followsViewer: true, followedByViewer: true },
            inSnap2: null,
            inSnap3: null,
            finalStatus: 'blocked_you',
            detectedAt: t1,
            verifiedAt: t1,
            evidence: {
              authWebProfileFound: false,
              authWebProfileStatus: 404,
              authPkInfoFound: false,
              authPkInfoStatus: 404,
              anonCheckStatus: 'exists',
              anonCheckDetail: 'Public profile loaded anonymously (200 OK)',
              wasFollowingBefore: true,
              nowFollowing: false,
              confidence: 'high',
              reasonSummary: 'Hidden/404 from your logged-in session and severed from your Following list, while unauthenticated public check confirms @demo_taylor_blocked still exists on Instagram.'
            }
          },
          {
            pk: '9900001003',
            username: 'demo_sam_disabled',
            fullName: 'Sam Rivera (Demo)',
            isPrivate: false,
            isVerified: false,
            followerCount: 415,
            followingCount: 390,
            inSnap1: { followsViewer: true, followedByViewer: true },
            inSnap2: null,
            inSnap3: null,
            finalStatus: 'disabled_deactivated',
            detectedAt: t1,
            verifiedAt: t1,
            evidence: {
              authWebProfileFound: false,
              authWebProfileStatus: 404,
              authPkInfoFound: false,
              authPkInfoStatus: 404,
              anonCheckStatus: 'not_found',
              anonCheckDetail: 'Anonymous check returned Page Isn\'t Available (404)',
              wasFollowingBefore: true,
              nowFollowing: false,
              confidence: 'high',
              reasonSummary: 'Unavailable both in your logged-in session and publicly ("Page isn\'t available"). Account is temporarily deactivated/disabled.'
            }
          },
          {
            pk: '9900001004',
            username: 'demo_riley_softblock',
            fullName: 'Riley Chen (Demo)',
            isPrivate: false,
            isVerified: false,
            followerCount: 2180,
            followingCount: 640,
            inSnap1: { followsViewer: true, followedByViewer: true },
            inSnap2: null,
            inSnap3: null,
            finalStatus: 'removed_and_unfollowed',
            detectedAt: t2,
            verifiedAt: t2,
            evidence: {
              authWebProfileFound: true,
              friendshipStatus: { found: true, following: false, followed_by: false, blocking: false },
              wasFollowingBefore: true,
              nowFollowing: false,
              confidence: 'high',
              reasonSummary: 'Previously mutual: both follow links were broken without you unfollowing, yet their profile is still active & did not hard-block you (Soft-Block or Removed Follower).'
            }
          },
          {
            pk: '9900001005',
            username: 'demo_casey_deleted',
            fullName: 'Casey Brooks (Demo)',
            isPrivate: false,
            isVerified: false,
            followerCount: 189,
            followingCount: 210,
            inSnap1: { followsViewer: true, followedByViewer: false },
            inSnap2: null,
            inSnap3: null,
            finalStatus: 'deleted_suspended',
            detectedAt: t1,
            verifiedAt: t2,
            evidence: {
              authWebProfileFound: false,
              authPkInfoFound: false,
              anonCheckStatus: 'not_found',
              wasFollowingBefore: false,
              nowFollowing: false,
              confidence: 'user_verified',
              reasonSummary: 'Confirmed permanently deleted/suspended across consecutive checks.'
            }
          },
          {
            pk: '9900001006',
            username: 'demo_morgan_verify',
            fullName: 'Morgan Patel (Demo)',
            isPrivate: true,
            isVerified: false,
            followerCount: 530,
            followingCount: 495,
            inSnap1: { followsViewer: true, followedByViewer: true },
            inSnap2: null,
            inSnap3: null,
            finalStatus: 'blocked_or_disabled',
            detectedAt: t2,
            verifiedAt: t2,
            evidence: {
              authWebProfileFound: false,
              authWebProfileStatus: 404,
              anonCheckStatus: 'login_wall',
              wasFollowingBefore: true,
              nowFollowing: false,
              confidence: 'medium',
              reasonSummary: 'Hidden/404 from your logged-in session (and removed from your Following list), while public anonymous check hit Instagram\'s login wall. Open profile in Incognito to confirm Block vs Disabled.'
            }
          },
          {
            pk: '9900001007',
            username: 'demo_jordan_new',
            previousUsername: 'demo_jordan_old',
            fullName: 'Jordan Lee (Demo)',
            isPrivate: false,
            isVerified: false,
            followerCount: 890,
            followingCount: 512,
            finalStatus: 'active_follower',
            isRenameDemo: true,
            detectedAt: t2
          },
          {
            pk: '9900001008',
            username: 'demo_maya_returned',
            fullName: 'Maya Lin (Demo)',
            isPrivate: false,
            isVerified: true,
            followerCount: 4320,
            followingCount: 710,
            finalStatus: 'active_follower',
            isReturnedDemo: true,
            detectedAt: t2
          },
          {
            pk: '9900001009',
            username: 'demo_leo_newfan',
            fullName: 'Leo Kapoor (Demo)',
            isPrivate: false,
            isVerified: false,
            followerCount: 740,
            followingCount: 620,
            finalStatus: 'active_follower',
            isNewFollowerDemo: true,
            detectedAt: t2
          }
        ];

        const memBatch = [];
        const evtBatch = [];

        // Base real demo users remembered cleanly as active since t0
        for (const u of baseUsers) {
          const memKey = makeMemoryKey(demoKey, u.pk, u.usernameLower);
          memBatch.push({
            memoryKey: memKey,
            accountKey: demoKey,
            pk: u.pk,
            username: u.username,
            usernameLower: u.usernameLower,
            previousUsernames: [],
            fullName: u.fullName,
            profilePicUrl: u.profilePicUrl,
            isPrivate: u.isPrivate,
            isVerified: u.isVerified,
            followerCount: u.followerCount,
            followingCount: u.followingCount,
            wasEverFollower: !!u.followsViewer,
            firstSeenFollowerAt: u.followsViewer ? t0 : null,
            lastSeenFollowerAt: u.followsViewer ? t2 : null,
            currentlyFollowsViewer: !!u.followsViewer,
            wasEverFollowing: !!u.followedByViewer,
            firstSeenFollowingAt: u.followedByViewer ? t0 : null,
            lastSeenFollowingAt: u.followedByViewer ? t2 : null,
            currentlyFollowedByViewer: !!u.followedByViewer,
            status: u.followsViewer ? 'active_follower' : 'following_only',
            lossDetectedAt: null,
            lossVerifiedAt: null,
            reFollowedAt: null,
            usernameChangedAt: null,
            diagnosticEvidence: null,
            userOverride: null
          });
        }

        const snap2Id = generateId('snap');
        const snap3Id = generateId('snap');

        for (const s of syntheticHistoryProfiles) {
          const memKey = makeMemoryKey(demoKey, s.pk, s.username.toLowerCase());
          if (s.isRenameDemo) {
            memBatch.push({
              memoryKey: memKey,
              accountKey: demoKey,
              pk: s.pk,
              username: s.username,
              usernameLower: s.username.toLowerCase(),
              previousUsernames: [{ username: s.previousUsername, changedAt: t2 }],
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              wasEverFollower: true,
              firstSeenFollowerAt: t0,
              lastSeenFollowerAt: t2,
              currentlyFollowsViewer: true,
              wasEverFollowing: true,
              firstSeenFollowingAt: t0,
              lastSeenFollowingAt: t2,
              currentlyFollowedByViewer: true,
              status: 'active_follower',
              usernameChangedAt: t2,
              diagnosticEvidence: null,
              userOverride: null
            });
            evtBatch.push({
              eventId: generateId('evt'),
              accountKey: demoKey,
              snapshotId: snap3Id,
              memoryKey: memKey,
              pk: s.pk,
              username: s.username,
              previousUsername: s.previousUsername,
              fullName: s.fullName,
              profilePicUrl: '',
              eventType: 'username_changed',
              classification: 'username_changed',
              detectedAt: t2,
              verifiedAt: t2,
              trackedSince: t0,
              wasFollowingBefore: true,
              stillFollowingNow: true,
              evidence: {
                pkMatched: true,
                previousUsername: s.previousUsername,
                newUsername: s.username,
                stillFollowsYou: true,
                reasonSummary: `Same Instagram account ID (PK ${s.pk}) renamed from @${s.previousUsername} to @${s.username}. Prevented a false unfollow alert!`
              },
              resolved: true
            });
          } else if (s.isReturnedDemo) {
            memBatch.push({
              memoryKey: memKey,
              accountKey: demoKey,
              pk: s.pk,
              username: s.username,
              usernameLower: s.username.toLowerCase(),
              previousUsernames: [],
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              wasEverFollower: true,
              firstSeenFollowerAt: t0,
              lastSeenFollowerAt: t2,
              currentlyFollowsViewer: true,
              wasEverFollowing: true,
              firstSeenFollowingAt: t0,
              lastSeenFollowingAt: t2,
              currentlyFollowedByViewer: true,
              status: 'active_follower',
              reFollowedAt: t2,
              diagnosticEvidence: null,
              userOverride: null
            });
            evtBatch.push({
              eventId: generateId('evt'),
              accountKey: demoKey,
              snapshotId: snap3Id,
              memoryKey: memKey,
              pk: s.pk,
              username: s.username,
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              eventType: 'returned_follower',
              classification: 'reactivated_returned',
              detectedAt: t2,
              verifiedAt: t2,
              trackedSince: t0,
              wasFollowingBefore: true,
              stillFollowingNow: true,
              evidence: {
                previousStatus: 'disabled_deactivated',
                reasonSummary: 'Account was temporarily deactivated in the previous snapshot and has now reactivated back into your followers.'
              },
              resolved: true
            });
          } else if (s.isNewFollowerDemo) {
            memBatch.push({
              memoryKey: memKey,
              accountKey: demoKey,
              pk: s.pk,
              username: s.username,
              usernameLower: s.username.toLowerCase(),
              previousUsernames: [],
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              wasEverFollower: true,
              firstSeenFollowerAt: t2,
              lastSeenFollowerAt: t2,
              currentlyFollowsViewer: true,
              wasEverFollowing: false,
              firstSeenFollowingAt: null,
              lastSeenFollowingAt: null,
              currentlyFollowedByViewer: false,
              status: 'active_follower',
              diagnosticEvidence: null,
              userOverride: null
            });
            evtBatch.push({
              eventId: generateId('evt'),
              accountKey: demoKey,
              snapshotId: snap3Id,
              memoryKey: memKey,
              pk: s.pk,
              username: s.username,
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              eventType: 'new_follower',
              classification: 'new_follower',
              detectedAt: t2,
              verifiedAt: t2,
              trackedSince: t2,
              wasFollowingBefore: false,
              stillFollowingNow: false,
              evidence: { reasonSummary: 'New follower gained since previous snapshot.' },
              resolved: false
            });
          } else {
            memBatch.push({
              memoryKey: memKey,
              accountKey: demoKey,
              pk: s.pk,
              username: s.username,
              usernameLower: s.username.toLowerCase(),
              previousUsernames: [],
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              wasEverFollower: true,
              firstSeenFollowerAt: t0,
              lastSeenFollowerAt: t0,
              currentlyFollowsViewer: false,
              wasEverFollowing: !!s.inSnap1.followedByViewer,
              firstSeenFollowingAt: s.inSnap1.followedByViewer ? t0 : null,
              lastSeenFollowingAt: s.inSnap3?.followedByViewer ? t2 : t0,
              currentlyFollowedByViewer: !!(s.inSnap3 && s.inSnap3.followedByViewer),
              status: s.finalStatus,
              lossDetectedAt: s.detectedAt,
              lossVerifiedAt: s.verifiedAt,
              reFollowedAt: null,
              usernameChangedAt: null,
              diagnosticEvidence: s.evidence,
              userOverride: s.evidence?.confidence === 'user_verified'
                ? { status: s.finalStatus, note: s.evidence.reasonSummary, updatedAt: t2 }
                : null
            });
            evtBatch.push({
              eventId: generateId('evt'),
              accountKey: demoKey,
              snapshotId: s.detectedAt === t1 ? snap2Id : snap3Id,
              memoryKey: memKey,
              pk: s.pk,
              username: s.username,
              fullName: s.fullName,
              profilePicUrl: '',
              isPrivate: s.isPrivate,
              isVerified: s.isVerified,
              followerCount: s.followerCount,
              followingCount: s.followingCount,
              eventType: 'lost_follower',
              classification: s.finalStatus,
              detectedAt: s.detectedAt,
              verifiedAt: s.verifiedAt,
              trackedSince: t0,
              wasFollowingBefore: !!s.inSnap1.followedByViewer,
              stillFollowingNow: !!(s.inSnap3 && s.inSnap3.followedByViewer),
              evidence: s.evidence,
              resolved: false
            });
          }
        }

        const snap1Id = generateId('snap');
        const snapshots = [
          {
            snapshotId: snap1Id,
            accountKey: demoKey,
            capturedAt: t0,
            source: 'demo_seed',
            datasetFingerprint: 'demo_snap_1',
            isCompleteFollowers: true,
            isCompleteFollowing: true,
            safetyLimit: 2500,
            stats: { followers: 700, following: 451, mutuals: 401, fans: 299, notFollowingBack: 50 },
            diffStats: { lost: 0, gained: 0, renamed: 0, returned: 0 },
            usersCompact: snap1Users.slice(0, 60).map(u => ({
              pk: u.pk, username: u.username, fullName: u.fullName, followsViewer: u.followsViewer, followedByViewer: u.followedByViewer
            }))
          },
          {
            snapshotId: snap2Id,
            accountKey: demoKey,
            capturedAt: t1,
            source: 'demo_seed',
            datasetFingerprint: 'demo_snap_2',
            isCompleteFollowers: true,
            isCompleteFollowing: true,
            safetyLimit: 2500,
            stats: { followers: 695, following: 447, mutuals: 397, fans: 298, notFollowingBack: 50 },
            diffStats: { lost: 5, gained: 0, renamed: 0, returned: 0 },
            usersCompact: snap2Users.slice(0, 60).map(u => ({
              pk: u.pk, username: u.username, fullName: u.fullName, followsViewer: u.followsViewer, followedByViewer: u.followedByViewer
            }))
          },
          {
            snapshotId: snap3Id,
            accountKey: demoKey,
            capturedAt: t2,
            source: 'demo_seed',
            datasetFingerprint: computeDatasetFingerprint(demoKey, demoDataset || { users: baseUsers }),
            isCompleteFollowers: true,
            isCompleteFollowing: true,
            safetyLimit: 2500,
            stats: (demoDataset && demoDataset.stats) || { followers: 694, following: 445, mutuals: 396, fans: 298, notFollowingBack: 49 },
            diffStats: { lost: 2, gained: 1, renamed: 1, returned: 1 },
            usersCompact: baseUsers.slice(0, 60).map(u => ({
              pk: u.pk, username: u.username, fullName: u.fullName, followsViewer: u.followsViewer, followedByViewer: u.followedByViewer
            }))
          }
        ];

        await db.putBatch(STORES.SNAPSHOTS, snapshots);
        await db.putBatch(STORES.MEMORY, memBatch);
        await db.putBatch(STORES.EVENTS, evtBatch);

        const summary = buildAccountSummary(memBatch, evtBatch);
        const acctRecord = {
          accountKey: demoKey,
          username: 'impushps',
          pk: '',
          fullName: 'Pushp Sood',
          profilePicUrl: '',
          isSampleDemo: true,
          isTargetAudit: false,
          trackingStartedAt: t0,
          lastSyncedAt: t2,
          snapshotCount: snapshots.length,
          latestSnapshotId: snap3Id,
          latestSummary: summary
        };
        await db.put(STORES.ACCOUNTS, acctRecord);

        return getAccountState(demoKey);
      });
    }

    return {
      DB_NAME,
      DB_VERSION,
      STORES,
      CLASSIFICATION_META,
      LOSS_CODES,
      normalizeUsername,
      computeDatasetFingerprint,
      classifyProbeResult,
      compareTwoSnapshots,
      ingestSnapshot,
      applyDiagnosisResult,
      overrideClassification,
      getAccountState,
      listTrackedAccounts,
      deleteAccountHistory,
      exportAccountBundle,
      importAccountBundle,
      seedDemoTrackerHistoryIfEmpty,
      createMemoryAdapter
    };
  }

  const defaultInstance = createTrackerInstance();
  defaultInstance.createTrackerInstance = createTrackerInstance;
  return defaultInstance;
}));
