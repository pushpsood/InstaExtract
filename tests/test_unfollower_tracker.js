const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const TrackerDB = require('../web/tracker_db.js');

function makeUser(pk, username, followsViewer, followedByViewer, extra = {}) {
  const relationship = (followsViewer && followedByViewer)
    ? 'mutual'
    : (followedByViewer ? 'not_following_back' : (followsViewer ? 'fan' : 'none'));
  return {
    pk: String(pk),
    username,
    fullName: extra.fullName || username,
    isPrivate: !!extra.isPrivate,
    isVerified: !!extra.isVerified,
    profilePicUrl: '',
    hasAnonymousProfilePicture: false,
    latestReelMedia: 0,
    followerCount: extra.followerCount ?? 150,
    followingCount: extra.followingCount ?? 120,
    followsViewer,
    followedByViewer,
    relationship
  };
}

test('Baseline snapshot sets trackingStartedAt and is idempotent on duplicate run/reload', async () => {
  const db = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter());
  const t1 = '2026-12-01T10:00:00.000Z';
  const dataset = {
    auditRunId: 'run_1',
    capturedAt: t1,
    account: { pk: '100', username: 'alice_main', fullName: 'Alice', isSampleDemo: false },
    users: [
      makeUser('1', 'friend_one', true, true),
      makeUser('2', 'fan_two', true, false),
      makeUser('3', 'celeb_three', false, true)
    ]
  };

  const r1 = await db.ingestSnapshot(dataset);
  assert.equal(r1.deduplicated, false);
  assert.equal(r1.isBaseline, true);
  assert.equal(r1.account.trackingStartedAt, t1);
  assert.equal(r1.account.snapshotCount, 1);
  assert.equal(r1.newEvents.length, 0);
  assert.equal(r1.summary.activeFollowers, 2);
  assert.equal(r1.summary.lostTotal, 0);

  // Duplicate postMessage / window.name pulse with same auditRunId
  const rDupRun = await db.ingestSnapshot(dataset);
  assert.equal(rDupRun.deduplicated, true);
  assert.equal(rDupRun.reason, 'same_run_id');

  // Reload from sessionStorage without auditRunId but identical dataset
  const reloadDataset = { ...dataset };
  delete reloadDataset.auditRunId;
  const rDupFp = await db.ingestSnapshot(reloadDataset);
  assert.equal(rDupFp.deduplicated, true);
  assert.equal(rDupFp.reason, 'unchanged_reload');
});

test('Detects active unfollow, username change (same PK), new follower, block, soft-block, disabled, and reactivation', async () => {
  const db = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter());
  const t1 = '2026-12-01T10:00:00.000Z';
  const t2 = '2026-12-10T10:00:00.000Z';
  const t3 = '2026-12-20T10:00:00.000Z';

  await db.ingestSnapshot({
    auditRunId: 'run_1',
    capturedAt: t1,
    account: { pk: '100', username: 'viewer_acct', isSampleDemo: false },
    users: [
      makeUser('1', 'unfollower_bob', true, true),       // Will unfollow while viewer still follows
      makeUser('2', 'blocker_claire', true, true),       // Will block viewer (vanishes from both)
      makeUser('3', 'disabled_dan', true, true),         // Will disable account (vanishes from both)
      makeUser('4', 'softblock_eve', true, true),        // Will soft-block (vanishes from both, but active)
      makeUser('5', 'renamer_old', true, false),         // Will rename -> renamer_new (same PK, still follows!)
      makeUser('6', 'hint_deact', true, false),          // Will appear in deactivatedGroupUsers hint
      makeUser('7', 'loyal_mutual', true, true)          // Stays loyal
    ]
  });

  const snap2 = await db.ingestSnapshot({
    auditRunId: 'run_2',
    capturedAt: t2,
    account: { pk: '100', username: 'viewer_acct', isSampleDemo: false },
    deactivatedGroupUsers: [
      { pk: '6', username: 'hint_deact', groupTitle: 'Deactivated accounts' }
    ],
    users: [
      makeUser('1', 'unfollower_bob', false, true),      // Unfollowed, viewer still follows -> unfollowed_mutual immediately!
      // 2, 3, 4 missing completely -> needs_diagnosis
      makeUser('5', 'renamer_new', true, false),         // Same PK 5, new username -> NOT an unfollow!
      makeUser('7', 'loyal_mutual', true, true),
      makeUser('8', 'new_follower_zoe', true, false)     // Gained new follower
    ]
  });

  assert.equal(snap2.account.trackingStartedAt, t1);
  assert.equal(snap2.account.snapshotCount, 2);
  assert.equal(snap2.diffStats.renamed, 1);
  assert.equal(snap2.diffStats.gained, 1);
  assert.equal(snap2.diffStats.unfollowedMutual, 1);
  assert.equal(snap2.diffStats.disabledFromHints, 1);
  assert.equal(snap2.diffStats.needsDiagnosis, 3);
  assert.equal(snap2.summary.lostTotal, 5); // bob, claire, dan, eve, hint_deact (NOT renamer!)

  // Apply live diagnosis probes for the 3 pending missing accounts
  // 2: blocker_claire -> hidden in session, exists publicly => blocked_you
  const diagClaire = await db.applyDiagnosisResult(snap2.account.accountKey, {
    username: 'blocker_claire',
    pk: '2',
    authWebProfileFound: false,
    authWebProfileStatus: 404,
    authPkInfoFound: false,
    authPkInfoStatus: 404,
    friendshipStatus: null,
    topsearchFound: false,
    anonCheckStatus: 'exists',
    anonCheckDetail: 'Loaded publicly'
  });
  assert.equal(diagClaire.verdict.classification, 'blocked_you');

  // 3: disabled_dan -> hidden in session, not found publicly => disabled_deactivated
  const diagDan = await db.applyDiagnosisResult(snap2.account.accountKey, {
    username: 'disabled_dan',
    pk: '3',
    authWebProfileFound: false,
    authWebProfileStatus: 404,
    authPkInfoFound: false,
    authPkInfoStatus: 404,
    friendshipStatus: null,
    topsearchFound: false,
    anonCheckStatus: 'not_found',
    anonCheckDetail: 'Page not found publicly'
  });
  assert.equal(diagDan.verdict.classification, 'disabled_deactivated');

  // 4: softblock_eve -> active publicly & in session, neither follows now even though was mutual => removed_and_unfollowed
  const diagEve = await db.applyDiagnosisResult(snap2.account.accountKey, {
    username: 'softblock_eve',
    pk: '4',
    authWebProfileFound: true,
    authWebProfileStatus: 200,
    authPkInfoFound: true,
    authPkInfoStatus: 200,
    friendshipStatus: { found: true, following: false, followed_by: false, blocking: false },
    topsearchFound: true,
    anonCheckStatus: 'skipped'
  });
  assert.equal(diagEve.verdict.classification, 'removed_and_unfollowed');

  const stateAfterDiag = await db.getAccountState(snap2.account.accountKey);
  assert.equal(stateAfterDiag.summary.blocked, 1);
  assert.equal(stateAfterDiag.summary.disabled, 2); // disabled_dan + hint_deact
  assert.equal(stateAfterDiag.summary.soft_blocked, 1);
  assert.equal(stateAfterDiag.summary.unfollowed, 1);
  assert.equal(stateAfterDiag.summary.renamed, 1);
  assert.equal(stateAfterDiag.summary.gained, 1);

  // Snap 3: disabled_dan reactivates and unfollower_bob refollows!
  const snap3 = await db.ingestSnapshot({
    auditRunId: 'run_3',
    capturedAt: t3,
    account: { pk: '100', username: 'viewer_acct', isSampleDemo: false },
    users: [
      makeUser('1', 'unfollower_bob', true, true),       // Refollowed!
      makeUser('3', 'disabled_dan', true, true),         // Reactivated!
      makeUser('5', 'renamer_new', true, false),
      makeUser('7', 'loyal_mutual', true, true),
      makeUser('8', 'new_follower_zoe', true, false)
    ]
  });

  assert.equal(snap3.diffStats.returned, 2);
  assert.equal(snap3.summary.lostTotal, 3); // claire (blocked), eve (soft-blocked), hint_deact (disabled)
  const danReturnEvt = snap3.newEvents.find(e => e.username === 'disabled_dan');
  const bobReturnEvt = snap3.newEvents.find(e => e.username === 'unfollower_bob');
  assert.equal(danReturnEvt.classification, 'reactivated_returned');
  assert.equal(bobReturnEvt.classification, 'refollowed');
});

test('Differentiates blocked_or_disabled when anonymous check hits login wall, and supports manual user verdict override', async () => {
  const db = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter());
  await db.ingestSnapshot({
    auditRunId: 'r1',
    capturedAt: '2026-12-01T00:00:00.000Z',
    account: { pk: '200', username: 'test_u', isSampleDemo: false },
    users: [makeUser('55', 'mystery_person', true, true)]
  });
  const s2 = await db.ingestSnapshot({
    auditRunId: 'r2',
    capturedAt: '2026-12-05T00:00:00.000Z',
    account: { pk: '200', username: 'test_u', isSampleDemo: false },
    users: []
  });

  const diag = await db.applyDiagnosisResult(s2.account.accountKey, {
    username: 'mystery_person',
    pk: '55',
    authWebProfileFound: false,
    authPkInfoFound: false,
    friendshipStatus: null,
    topsearchFound: false,
    anonCheckStatus: 'login_wall'
  });
  assert.equal(diag.verdict.classification, 'blocked_or_disabled');

  const overridden = await db.overrideClassification(
    s2.account.accountKey,
    diag.memory.memoryKey,
    'deleted_suspended',
    'Verified in incognito: page gone permanently'
  );
  assert.equal(overridden.memory.status, 'deleted_suspended');
  assert.equal(overridden.summary.deleted, 1);
  assert.equal(overridden.summary.unverified, 0);
});

test('Isolates demo account from real personal account and target profile audits, and supports backup/restore', async () => {
  const db = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter());
  const demoRes = await db.seedDemoTrackerHistoryIfEmpty({
    account: { username: 'impushps', fullName: 'Pushp Sood', isSampleDemo: true },
    stats: { followers: 1, following: 1, mutuals: 1, fans: 0, notFollowingBack: 0 },
    users: [makeUser('10', 'real_friend', true, true)]
  });

  const realRes = await db.ingestSnapshot({
    auditRunId: 'real_1',
    capturedAt: '2026-12-12T00:00:00.000Z',
    account: { pk: '777', username: 'impushps', isSampleDemo: false },
    users: [makeUser('20', 'personal_friend', true, true)]
  });

  const targetRes = await db.ingestSnapshot({
    auditRunId: 'target_1',
    capturedAt: '2026-12-12T00:00:00.000Z',
    account: { pk: '888', username: 'celebrity', isSampleDemo: false, isTargetAudit: true },
    users: [makeUser('30', 'celeb_fan', true, false)]
  });

  assert.notEqual(demoRes.account.accountKey, realRes.account.accountKey);
  assert.notEqual(realRes.account.accountKey, targetRes.account.accountKey);

  const accounts = await db.listTrackedAccounts();
  assert.equal(accounts.length, 3);

  const bundle = await db.exportAccountBundle(realRes.account.accountKey);
  await db.deleteAccountHistory(realRes.account.accountKey);
  assert.equal(await db.getAccountState(realRes.account.accountKey), null);

  const restored = await db.importAccountBundle(bundle);
  assert.equal(restored.account.username, 'impushps');
  assert.equal(restored.memory.length, 1);
});

test('Generated scripts and inline HTML scripts parse cleanly without syntax errors', () => {
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  const bundleSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'auditor_bundle.js'), 'utf8');

  const ctx = { window: {}, globalThis: {} };
  vm.runInNewContext(appSrc, ctx);
  vm.runInNewContext(bundleSrc, ctx);

  const diagScript = ctx.generateUnfollowerDiagnosisScript(
    [{ username: 'alex', pk: '123' }],
    { dashboardUrl: 'https://instaextract.in/dashboard.html', accountKey: 'acct:pk:1' }
  );
  assert.ok(diagScript.includes('InstaExtract Unfollower Classifier'));
  assert.doesNotThrow(() => new Function(diagScript));

  const customAudit = ctx.window.generateCustomProfileAuditScript('natgeo', 2500);
  assert.doesNotThrow(() => new Function(customAudit));

  // Verify inline <script> blocks in dashboard.html and index.html parse cleanly
  for (const htmlName of ['dashboard.html', 'index.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'web', htmlName), 'utf8');
    const matches = [...html.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.ok(matches.length > 0, `Expected inline scripts in ${htmlName}`);
    for (const m of matches) {
      assert.doesNotThrow(() => new Function(m[1]), `Inline script syntax error in ${htmlName}`);
    }
  }
});

test('auditor.js bridge INSTA_DIAGNOSE_MISSING_USER differentiates block, disabled, rename, and soft-block with TrackerDB', async () => {
  const auditorSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'auditor.js'), 'utf8');

  function makeMockDoc() {
    const elements = new Map();
    return {
      cookie: 'csrftoken=csrf_tok; ds_user_id=999',
      getElementById: (id) => elements.get(id) || null,
      createElement: () => ({
        id: '',
        style: { cssText: '' },
        innerHTML: '',
        remove: () => {},
        querySelector: () => null
      }),
      querySelectorAll: () => [],
      body: {
        appendChild: (el) => {
          if (el.id) elements.set(el.id, el);
          for (const id of ['ie-close-btn', 'ie-target-input', 'ie-start-btn', 'ie-limit-select', 'ie-limit-badge', 'ie-status', 'ie-substatus', 'ie-progress', 'ie-action-container']) {
            if (!elements.has(id)) elements.set(id, { style: {}, innerText: '', value: '', onchange: null, onclick: null, onkeydown: null });
          }
        }
      }
    };
  }

  function makeResponse({ ok = true, status = 200, url = '', body = '' }) {
    return {
      ok,
      status,
      url,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body)
    };
  }

  async function runProbeWithMockFetch(username, pk, fetchImpl) {
    const doc = makeMockDoc();
    const listeners = {};
    const win = {
      location: { hostname: 'www.instagram.com' },
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      removeEventListener: () => {}
    };
    const ctx = {
      window: win,
      document: doc,
      fetch: fetchImpl,
      console,
      URL,
      Blob,
      Set,
      Map,
      Promise,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      encodeURIComponent,
      JSON,
      Math,
      Date
    };
    vm.runInNewContext(auditorSrc, ctx);
    await new Promise(r => setTimeout(r, 20));

    let reply = null;
    await win.__instaExtractBridgeHandler({
      origin: 'https://instaextract.in',
      source: {
        postMessage: (msg) => { reply = msg; }
      },
      data: {
        type: 'INSTA_DIAGNOSE_MISSING_USER',
        requestId: 'req_test',
        username,
        pk
      }
    });
    return reply;
  }

  // Case 1: Blocked You (404 authenticated, exists anonymously)
  const blockProbe = await runProbeWithMockFetch('blocker_user', '1001', async (url, opts) => {
    if (url.includes('/api/v1/accounts/current_user/')) return makeResponse({ ok: true, status: 200, body: { user: { pk: '999', username: 'viewer' } } });
    if (opts?.credentials === 'omit' && url.includes('web_profile_info')) {
      return makeResponse({ ok: true, status: 200, body: { data: { user: { id: '1001', username: 'blocker_user' } } } });
    }
    return makeResponse({ ok: false, status: 404, body: { message: 'User not found', status: 'fail' } });
  });
  assert.equal(blockProbe.type, 'INSTA_DIAGNOSE_RESULT');
  assert.equal(blockProbe.anonCheckStatus, 'exists');
  const blockVerdict = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter())
    .classifyProbeResult(blockProbe, { username: 'blocker_user', pk: '1001', wasEverFollowing: true });
  assert.equal(blockVerdict.classification, 'blocked_you');

  // Case 2: Disabled / Deactivated (404 authenticated, HTML "Sorry, this page isn't available" anonymously)
  const disabledProbe = await runProbeWithMockFetch('disabled_user', '1002', async (url, opts) => {
    if (url.includes('/api/v1/accounts/current_user/')) return makeResponse({ ok: true, status: 200, body: { user: { pk: '999', username: 'viewer' } } });
    if (opts?.credentials === 'omit' && url.includes('web_profile_info')) {
      return makeResponse({ ok: false, status: 401, body: { require_login: true } });
    }
    if (opts?.credentials === 'omit') {
      return makeResponse({ ok: false, status: 404, url: 'https://www.instagram.com/disabled_user/', body: '<html><body>Sorry, this page isn\'t available.</body></html>' });
    }
    return makeResponse({ ok: false, status: 404, body: { message: 'User not found', status: 'fail' } });
  });
  assert.equal(disabledProbe.anonCheckStatus, 'not_found');
  const disabledVerdict = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter())
    .classifyProbeResult(disabledProbe, { username: 'disabled_user', pk: '1002', wasEverFollowing: true });
  assert.equal(disabledVerdict.classification, 'disabled_deactivated');

  // Case 3: Username changed + unfollowed (old username 404, /users/1003/info/ returns new handle!)
  const renameProbe = await runProbeWithMockFetch('old_handle', '1003', async (url) => {
    if (url.includes('/api/v1/accounts/current_user/')) return makeResponse({ ok: true, status: 200, body: { user: { pk: '999', username: 'viewer' } } });
    if (url.includes('/web_profile_info/?username=old_handle')) return makeResponse({ ok: false, status: 404, body: {} });
    if (url.includes('/api/v1/users/1003/info/')) return makeResponse({ ok: true, status: 200, body: { user: { pk: '1003', username: 'brand_new_handle' } } });
    if (url.includes('/api/v1/friendships/show/1003/')) return makeResponse({ ok: true, status: 200, body: { following: true, followed_by: false, blocking: false } });
    return makeResponse({ ok: false, status: 404, body: {} });
  });
  assert.equal(renameProbe.resolvedUsername, 'brand_new_handle');
  const renameVerdict = TrackerDB.createTrackerInstance(TrackerDB.createMemoryAdapter())
    .classifyProbeResult(renameProbe, { username: 'old_handle', pk: '1003', wasEverFollowing: true });
  assert.equal(renameVerdict.classification, 'unfollowed_mutual');
  assert.equal(renameVerdict.renamed, true);
  assert.equal(renameVerdict.resolvedUsername, 'brand_new_handle');
});
