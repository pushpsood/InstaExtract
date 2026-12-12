#include "HtmlReportGenerator.h"
#include "../nlohmann/json.hpp"
#include <fstream>
#include <iostream>
#include <cstdlib>
#include <unordered_map>
#include <algorithm>

using json = nlohmann::json;

bool HtmlReportGenerator::generateReport(const AuditDataset& dataset,
                                        const std::string& outputPath) {
    json root;
    root["stats"] = {
        {"notFollowingBack", dataset.notFollowingBack.size()},
        {"fans", dataset.fans.size()},
        {"mutuals", dataset.mutuals.size()},
        {"following", dataset.allFollowing.size()},
        {"followers", dataset.allFollowers.size()}
    };

    std::unordered_map<std::string, json> uniqueUsersMap;

    auto addUsers = [&](const std::vector<InstagramUser>& users, const std::string& defaultRel) {
        for (const auto& u : users) {
            std::string lower = u.username;
            std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
            
            json j;
            if (uniqueUsersMap.find(lower) != uniqueUsersMap.end()) {
                j = uniqueUsersMap[lower];
            } else {
                j["pk"] = u.pk;
                j["username"] = u.username;
                j["fullName"] = u.fullName;
                j["isPrivate"] = u.isPrivate;
                j["isVerified"] = u.isVerified;
                j["profilePicUrl"] = u.profilePicUrl;
                j["hasAnonymousProfilePicture"] = u.hasAnonymousProfilePicture;
                j["latestReelMedia"] = u.latestReelMedia;
                j["followedByViewer"] = u.followedByViewer;
                j["followsViewer"] = u.followsViewer;
                j["relationship"] = u.relationship.empty() ? defaultRel : u.relationship;
                j["followerCount"] = u.followerCount;
                j["followingCount"] = u.followingCount;
            }

            if (u.followedByViewer) j["followedByViewer"] = true;
            if (u.followsViewer) j["followsViewer"] = true;
            if (u.followerCount >= 0) j["followerCount"] = u.followerCount;
            if (u.followingCount >= 0) j["followingCount"] = u.followingCount;
            if (!u.relationship.empty() && u.relationship != "unknown") {
                j["relationship"] = u.relationship;
            } else if (j["relationship"] == "unknown") {
                j["relationship"] = defaultRel;
            }

            uniqueUsersMap[lower] = j;
        }
    };

    addUsers(dataset.allFollowing, "following");
    addUsers(dataset.allFollowers, "follower");
    addUsers(dataset.notFollowingBack, "not_following_back");
    addUsers(dataset.fans, "fan");
    addUsers(dataset.mutuals, "mutual");

    json usersArray = json::array();
    for (auto& pair : uniqueUsersMap) {
        json& j = pair.second;
        bool fBy = j.value("followedByViewer", false);
        bool fMe = j.value("followsViewer", false);
        if (fBy && fMe) {
            j["relationship"] = "mutual";
        } else if (fBy && !fMe) {
            j["relationship"] = "not_following_back";
        } else if (!fBy && fMe) {
            j["relationship"] = "fan";
        }
        usersArray.push_back(j);
    }
    root["users"] = usersArray;

    std::string dataJson = root.dump();

    std::string html = R"RAW(<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>InstaExtract - Instagram Audit & Review</title>
  <style>
    :root {
      --bg: #0d1117;
      --card-bg: #161b22;
      --card-border: #30363d;
      --accent: #e1306c;
      --accent-gradient: linear-gradient(45deg, #f09433 0%, #e6683c 25%, #dc2743 50%, #cc2366 75%, #bc1888 100%);
      --text: #f0f6fc;
      --text-muted: #8b949e;
      --public-bg: rgba(46, 160, 67, 0.15);
      --public-color: #3fb950;
      --public-border: rgba(46, 160, 67, 0.4);
      --private-bg: rgba(210, 153, 34, 0.15);
      --private-color: #d29922;
      --private-border: rgba(210, 153, 34, 0.4);
      --verified-color: #3897f0;
      --story-border: #e1306c;
      --tag-fan: #a371f7;
      --tag-mutual: #58a6ff;
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      margin: 0;
      padding: 20px 16px;
    }
    .container {
      max-width: 1100px;
      margin: 0 auto;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
      flex-wrap: wrap;
      gap: 16px;
      border-bottom: 1px solid var(--card-border);
      padding-bottom: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-size: 1.7rem;
      letter-spacing: -0.5px;
      background: var(--accent-gradient);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .stats-summary {
      display: flex;
      gap: 16px;
      align-items: center;
    }
    .progress-box {
      text-align: right;
    }
    .progress-text {
      color: var(--text-muted);
      font-size: 0.88rem;
      display: block;
      margin-bottom: 4px;
    }
    .progress-track {
      width: 160px;
      height: 6px;
      background: var(--card-border);
      border-radius: 99px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      background: var(--public-color);
      width: 0%;
      transition: width 0.3s ease;
    }
    /* Popup Blocker Warning Banner */
    .popup-alert {
      display: none;
      background: rgba(248, 81, 73, 0.15);
      border: 1px solid #f85149;
      color: #ff7b72;
      border-radius: 8px;
      padding: 12px 16px;
      margin-bottom: 16px;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 0.92rem;
    }
    .popup-alert strong { color: white; }
    .popup-close {
      background: none;
      border: none;
      color: #ff7b72;
      font-size: 1.2rem;
      cursor: pointer;
    }
    /* Primary Category Tabs */
    .category-tabs {
      display: flex;
      gap: 8px;
      margin-bottom: 14px;
      overflow-x: auto;
      padding-bottom: 4px;
    }
    .cat-btn {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      color: var(--text-muted);
      padding: 10px 18px;
      border-radius: 8px;
      cursor: pointer;
      font-weight: 600;
      font-size: 0.92rem;
      transition: all 0.2s;
      white-space: nowrap;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .cat-btn:hover {
      background: #21262d;
      color: var(--text);
    }
    .cat-btn.active {
      background: var(--accent);
      color: white;
      border-color: var(--accent);
    }
    .pill-count {
      background: rgba(255, 255, 255, 0.2);
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 0.78rem;
    }
    .cat-btn.active .pill-count {
      background: rgba(0, 0, 0, 0.3);
    }
    /* Filter & Controls Panel */
    .controls-panel {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 10px;
      padding: 16px;
      margin-bottom: 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .filter-chips-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .filter-chip-label {
      font-size: 0.85rem;
      color: var(--text-muted);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-right: 4px;
    }
    .chip {
      background: #21262d;
      border: 1px solid var(--card-border);
      color: var(--text-muted);
      padding: 5px 12px;
      border-radius: 20px;
      cursor: pointer;
      font-size: 0.85rem;
      font-weight: 500;
      transition: all 0.15s;
      user-select: none;
    }
    .chip:hover {
      background: #30363d;
      color: var(--text);
    }
    .chip.active {
      background: rgba(225, 48, 108, 0.2);
      border-color: var(--accent);
      color: #ff7b72;
      font-weight: 600;
    }
    .filter-metrics-panel {
      background: #0d1117;
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 10px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .metric-filter-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .metric-filter-label {
      font-weight: 700;
      font-size: 0.82rem;
      min-width: 105px;
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .chip-metric {
      font-size: 0.78rem;
      padding: 3px 9px;
      cursor: pointer;
      border-radius: 99px;
      background: #161b22;
      border: 1px solid var(--card-border);
      color: var(--text-muted);
      transition: all 0.15s ease;
    }
    .chip-metric:hover {
      border-color: #58a6ff;
      color: #f0f6fc;
    }
    .chip-metric.active {
      background: rgba(88, 166, 255, 0.18);
      border-color: #58a6ff;
      color: #58a6ff;
      font-weight: 700;
    }
    .range-num-input {
      width: 76px;
      background: #161b22;
      color: #f0f6fc;
      border: 1px solid var(--card-border);
      border-radius: 5px;
      padding: 4px 8px;
      font-size: 0.82rem;
      outline: none;
    }
    .range-num-input:focus {
      border-color: var(--accent);
    }
    .badge-stat {
      background: rgba(139, 148, 158, 0.12);
      color: #c9d1d9;
      border: 1px solid rgba(139, 148, 158, 0.3);
      font-size: 0.72rem;
      font-weight: 600;
    }
    .actions-row {
      display: flex;
      gap: 10px;
      align-items: center;
      flex-wrap: wrap;
    }
    .search-box {
      background: #0d1117;
      border: 1px solid var(--card-border);
      color: var(--text);
      padding: 9px 14px;
      border-radius: 6px;
      flex-grow: 1;
      min-width: 220px;
      font-size: 0.9rem;
    }
    .search-box:focus {
      outline: none;
      border-color: var(--accent);
    }
    .sort-select {
      background: #0d1117;
      border: 1px solid var(--card-border);
      color: var(--text);
      padding: 9px 12px;
      border-radius: 6px;
      font-size: 0.88rem;
      cursor: pointer;
    }
    .btn {
      background: var(--accent-gradient);
      color: white;
      border: none;
      padding: 9px 16px;
      border-radius: 6px;
      cursor: pointer;
      font-weight: 600;
      font-size: 0.88rem;
      transition: opacity 0.2s;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
    }
    .btn:hover { opacity: 0.9; }
    .btn-secondary {
      background: #21262d;
      color: var(--text);
      border: 1px solid var(--card-border);
    }
    .btn-secondary:hover { background: #30363d; }
    .btn-danger {
      background: rgba(248, 81, 73, 0.15);
      border: 1px solid rgba(248, 81, 73, 0.4);
      color: #ff7b72;
    }
    .btn-danger:hover { background: rgba(248, 81, 73, 0.3); }

    /* Review Mode Banner */
    .quick-review-bar {
      background: linear-gradient(90deg, rgba(225, 48, 108, 0.12), rgba(88, 166, 255, 0.12));
      border: 1px solid rgba(225, 48, 108, 0.3);
      border-radius: 8px;
      padding: 10px 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      margin-bottom: 20px;
    }
    .quick-review-info {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 0.92rem;
    }

    /* Grid */
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
      gap: 16px;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      transition: border-color 0.15s, transform 0.15s;
    }
    .card:hover {
      border-color: rgba(225, 48, 108, 0.6);
      transform: translateY(-2px);
    }
    .card.reviewed {
      opacity: 0.45;
      background: #0d1117;
    }
    .card-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .profile-info {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      flex: 1;
    }
    .chk-custom {
      cursor: pointer;
      width: 18px;
      height: 18px;
      accent-color: var(--accent);
      flex-shrink: 0;
    }
    .avatar-wrap {
      position: relative;
      width: 46px;
      height: 46px;
      flex-shrink: 0;
    }
    .avatar {
      width: 100%;
      height: 100%;
      border-radius: 50%;
      object-fit: cover;
      background: #21262d;
      border: 2px solid transparent;
    }
    .avatar.has-story {
      border: 2px solid var(--story-border);
      padding: 2px;
      background: var(--accent-gradient);
    }
    .user-details {
      display: flex;
      flex-direction: column;
      min-width: 0;
      flex: 1;
    }
    .user-row {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .username {
      color: #58a6ff;
      text-decoration: none;
      font-weight: 600;
      font-size: 0.98rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .username:hover { text-decoration: underline; }
    .verified-icon {
      color: var(--verified-color);
      font-size: 0.85rem;
      font-weight: bold;
      flex-shrink: 0;
    }
    .full-name {
      color: #c9d1d9;
      font-size: 0.84rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
      margin-top: 3px;
      display: block;
    }
    .card-bottom {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding-top: 10px;
      border-top: 1px solid rgba(48, 54, 61, 0.4);
      flex-wrap: wrap;
    }
    .tags-row {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
    }
    .badge {
      font-size: 0.7rem;
      padding: 2px 7px;
      border-radius: 4px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .badge.public {
      background: var(--public-bg);
      color: var(--public-color);
      border: 1px solid var(--public-border);
    }
    .badge.private {
      background: var(--private-bg);
      color: var(--private-color);
      border: 1px solid var(--private-border);
    }
    .badge.story {
      background: rgba(225, 48, 108, 0.2);
      color: #ff7b72;
      border: 1px solid rgba(225, 48, 108, 0.4);
    }
    .badge.rel-mutual {
      background: rgba(88, 166, 255, 0.15);
      color: var(--tag-mutual);
      border: 1px solid rgba(88, 166, 255, 0.4);
    }
    .badge.rel-fan {
      background: rgba(163, 113, 247, 0.15);
      color: var(--tag-fan);
      border: 1px solid rgba(163, 113, 247, 0.4);
    }
    .badge.rel-not-following {
      background: rgba(248, 81, 73, 0.15);
      color: #ff7b72;
      border: 1px solid rgba(248, 81, 73, 0.4);
    }
    .category-desc-bar {
      background: rgba(22, 27, 34, 0.9);
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 11px 16px;
      margin-bottom: 16px;
      font-size: 0.92rem;
      color: var(--text-muted);
      line-height: 1.5;
    }
    .category-desc-bar strong { color: #f0f6fc; }
    .category-desc-bar em { color: #ff7b72; font-style: normal; font-weight: 600; }
    .open-btn {
      background: #21262d;
      border: 1px solid var(--card-border);
      color: var(--text-muted);
      border-radius: 5px;
      padding: 4px 10px;
      cursor: pointer;
      font-size: 0.8rem;
      font-weight: 600;
      transition: all 0.15s;
    }
    .open-btn:hover {
      background: var(--accent);
      color: white;
      border-color: var(--accent);
    }
    .empty-msg {
      grid-column: 1 / -1;
      text-align: center;
      padding: 50px 20px;
      color: var(--text-muted);
      font-size: 1.1rem;
    }
    /* Toast */
    .toast {
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: #21262d;
      color: var(--text);
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 12px 20px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.4);
      font-size: 0.9rem;
      display: none;
      z-index: 1000;
    }
    /* Modal Styles */
    .modal-overlay {
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0, 0, 0, 0.75);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 2000;
      padding: 16px;
    }
    .modal-card {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 12px;
      max-width: 600px;
      width: 100%;
      box-shadow: 0 12px 36px rgba(0,0,0,0.6);
      padding: 22px;
    }
    .modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 14px;
    }
    .modal-header h2 { margin: 0; font-size: 1.25rem; }
    .modal-close {
      background: none; border: none; color: #8b949e; font-size: 1.5rem; cursor: pointer;
    }
    .modal-close:hover { color: var(--text); }
    .mark-open-toggle {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 7px 12px;
      border-radius: 6px;
      background: rgba(46, 160, 67, 0.14);
      border: 1px solid rgba(63, 185, 80, 0.45);
      color: #3fb950;
      font-size: 0.83rem;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
      transition: all 0.15s ease;
      white-space: nowrap;
    }
    .mark-open-toggle input[type="checkbox"] {
      width: 15px;
      height: 15px;
      accent-color: #3fb950;
      cursor: pointer;
      margin: 0;
    }
    .mark-open-toggle.off {
      background: #161b22;
      border-color: var(--card-border);
      color: var(--text-muted);
    }
    .selection-summary-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
      background: #0d1117;
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 0.84rem;
      color: var(--text-muted);
    }
    .selection-summary-bar strong { color: var(--text); }
    .dm-scope-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-bottom: 12px;
    }
    .dm-scope-option {
      background: #0d1117;
      border: 1px solid var(--card-border);
      border-radius: 8px;
      padding: 10px 12px;
      cursor: pointer;
      text-align: left;
      color: var(--text-muted);
      transition: all 0.15s ease;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .dm-scope-option:hover { border-color: #58a6ff; color: var(--text); }
    .dm-scope-option.active {
      background: rgba(88, 166, 255, 0.14);
      border-color: #58a6ff;
      color: #f0f6fc;
    }
    .dm-scope-title {
      font-size: 0.88rem;
      font-weight: 700;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
    }
    .dm-scope-sub { font-size: 0.76rem; color: var(--text-muted); }
    .dm-token-chip {
      background: #21262d;
      border: 1px solid var(--card-border);
      color: #58a6ff;
      border-radius: 4px;
      padding: 2px 7px;
      font-size: 0.74rem;
      font-family: monospace;
      cursor: pointer;
    }
    .dm-token-chip:hover {
      background: rgba(88, 166, 255, 0.2);
      border-color: #58a6ff;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <h1>InstaExtract</h1>
      </div>
      <div class="stats-summary">
        <div class="progress-box">
          <span class="progress-text" id="progressText">0 / 0 reviewed (0%)</span>
          <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
        </div>
      </div>
    </header>

    <!-- Popup Warning Banner -->
    <div class="popup-alert" id="popupWarning">
      <div>
        <strong>⚠️ Pop-ups were blocked by your browser!</strong><br>
        Your browser only allowed 1 tab to open. To open 5 or 10 tabs at once: Click the <em>pop-up icon</em> in your browser address bar (top right) and select <strong>"Always allow pop-ups for this site"</strong>.
      </div>
      <button class="popup-close" onclick="dismissPopupWarning()">&times;</button>
    </div>

    <!-- Category Tabs -->
    <div class="category-tabs">
      <button class="cat-btn active" id="catNotFollowingBack" onclick="setCategory('not_following_back')" title="Accounts you follow that do not follow you back">
        🚫 Don't Follow Back <span class="pill-count" id="countNotFollowingBack">0</span>
      </button>
      <button class="cat-btn" id="catFans" onclick="setCategory('fans')" title="Accounts that follow you, but you don't follow back">
        ⭐ Fans (Not Followed Back) <span class="pill-count" id="countFans">0</span>
      </button>
      <button class="cat-btn" id="catMutuals" onclick="setCategory('mutuals')" title="Accounts where both of you follow each other">
        🤝 Mutual Friends <span class="pill-count" id="countMutuals">0</span>
      </button>
      <button class="cat-btn" id="catFollowers" onclick="setCategory('followers')" title="All accounts following you (Mutual Friends + Fans)">
        📥 All Followers <span class="pill-count" id="countFollowers">0</span>
      </button>
      <button class="cat-btn" id="catFollowing" onclick="setCategory('following')" title="All accounts you follow (Mutual Friends + Don't Follow Back)">
        📤 All Following <span class="pill-count" id="countFollowing">0</span>
      </button>
    </div>

    <!-- Active Category Context Banner -->
    <div class="category-desc-bar" id="categoryDescBar">
      <span>🚫 <strong>Don't Follow Back:</strong> Showing accounts that <em>you follow</em>, but who <em>do not follow you back</em>. These are your prime unfollow candidates.</span>
    </div>

    <!-- Quick Reviewer (Immune to Popup Blockers) -->
    <div class="quick-review-bar">
      <div class="quick-review-info">
        <span>⚡ <strong>Quick Reviewer:</strong> Open next pending profile (never blocked by popup blockers).</span>
      </div>
      <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
        <label class="mark-open-toggle" id="markOnOpenLabel" title="When checked, opening a profile automatically ticks its checkbox as reviewed. Turn off to inspect profiles without ticking them.">
          <input type="checkbox" id="markOnOpenToggle" checked onchange="toggleMarkOnOpen(this.checked)">
          <span>✓ Tick profile on open</span>
        </label>
        <button class="btn" id="quickNextBtn" onclick="openNextSingle()">➡️ Open Next Pending (@...)</button>
        <button class="btn btn-secondary" onclick="markNextSingleReviewed()">✓ Mark Next Reviewed</button>
      </div>
    </div>

    <!-- Controls Panel -->
    <div class="controls-panel">
      <!-- Multi-Filter Chips -->
      <div class="filter-chips-row">
        <span class="filter-chip-label">Account Filters:</span>
        <span class="chip" id="chipPublic" onclick="toggleChip('public')">🌐 Public</span>
        <span class="chip" id="chipPrivate" onclick="toggleChip('private')">🔒 Private</span>
        <span class="chip" id="chipVerified" onclick="toggleChip('verified')">✓ Verified</span>
        <span class="chip" id="chipStory" onclick="toggleChip('story')">⭕ Has Story</span>
        <span class="chip" id="chipCustomAvatar" onclick="toggleChip('customAvatar')">🖼️ Has Avatar</span>
        <span class="chip" id="chipPending" onclick="toggleChip('pending')">⏳ Pending</span>
        <span class="chip" id="chipReviewed" onclick="toggleChip('reviewed')">✓ Reviewed</span>
      </div>

      <!-- Followers & Following Metrics Filters -->
      <div class="filter-metrics-panel">
        <!-- Followers Filter Row -->
        <div class="metric-filter-row">
          <span class="metric-filter-label" style="color:#58a6ff;">
            👥 Followers:
          </span>
          <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
            <span class="chip-metric active" id="chipFollAll" onclick="setFollowerRangePreset('all')">All</span>
            <span class="chip-metric" id="chipFollUnder500" onclick="setFollowerRangePreset('under500')">&lt; 500</span>
            <span class="chip-metric" id="chipFoll500To2k" onclick="setFollowerRangePreset('500to2k')">500 – 2k</span>
            <span class="chip-metric" id="chipFoll2kTo10k" onclick="setFollowerRangePreset('2kto10k')">2k – 10k</span>
            <span class="chip-metric" id="chipFollOver10k" onclick="setFollowerRangePreset('over10k')">10k+</span>
          </div>
          <div style="display:flex; align-items:center; gap:6px; margin-left:auto;">
            <input type="number" id="minFollowersInput" class="range-num-input" placeholder="Min" min="0" oninput="onCustomMetricRangeInput()">
            <span style="color:var(--text-muted); font-size:0.8rem;">to</span>
            <input type="number" id="maxFollowersInput" class="range-num-input" placeholder="Max" min="0" oninput="onCustomMetricRangeInput()">
          </div>
        </div>

        <!-- Following Filter Row -->
        <div class="metric-filter-row">
          <span class="metric-filter-label" style="color:#bc1888;">
            📤 Following:
          </span>
          <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
            <span class="chip-metric active" id="chipFollgAll" onclick="setFollowingRangePreset('all')">All</span>
            <span class="chip-metric" id="chipFollgUnder250" onclick="setFollowingRangePreset('under250')">&lt; 250</span>
            <span class="chip-metric" id="chipFollg250To1k" onclick="setFollowingRangePreset('250to1k')">250 – 1k</span>
            <span class="chip-metric" id="chipFollg1kTo5k" onclick="setFollowingRangePreset('1kto5k')">1k – 5k</span>
            <span class="chip-metric" id="chipFollgOver5k" onclick="setFollowingRangePreset('over5k')">5k+</span>
          </div>
          <div style="display:flex; align-items:center; gap:6px; margin-left:auto;">
            <input type="number" id="minFollowingInput" class="range-num-input" placeholder="Min" min="0" oninput="onCustomMetricRangeInput()">
            <span style="color:var(--text-muted); font-size:0.8rem;">to</span>
            <input type="number" id="maxFollowingInput" class="range-num-input" placeholder="Max" min="0" oninput="onCustomMetricRangeInput()">
            <button class="btn btn-secondary" onclick="resetMetricFilters()" style="padding:4px 9px; font-size:0.75rem;" title="Reset follower and following filters">Reset Counts</button>
          </div>
        </div>
      </div>

      <!-- Action Toolbar -->
      <div class="actions-row">
        <input type="text" class="search-box" id="searchBox" placeholder="Search by username or full name..." oninput="renderCards()">
        
        <select class="sort-select" id="sortSelect" onchange="renderCards()">
          <option value="user_asc">Sort: Username (A → Z)</option>
          <option value="user_desc">Sort: Username (Z → A)</option>
          <option value="name_asc">Sort: Full Name (A → Z)</option>
          <option value="followers_desc">Sort: Most Followers (High → Low)</option>
          <option value="followers_asc">Sort: Fewest Followers (Low → High)</option>
          <option value="following_desc">Sort: Most Following (High → Low)</option>
          <option value="following_asc">Sort: Fewest Following (Low → High)</option>
          <option value="verified_first">Sort: Verified First</option>
          <option value="story_first">Sort: Active Story First</option>
          <option value="private_first">Sort: Private First</option>
          <option value="public_first">Sort: Public First</option>
        </select>

        <button class="btn" onclick="openNextBatch(5)">Open Next 5 Tabs</button>
        <button class="btn btn-secondary" onclick="openNextBatch(10)">Open Next 10</button>
        <button class="btn btn-secondary" onclick="checkAllVisible()" title="Check all profiles currently visible on screen">☑️ Check All</button>
        <button class="btn btn-secondary" onclick="uncheckAllVisible()" title="Uncheck all profiles currently visible on screen">☐ Uncheck All</button>
        <button class="btn" style="background:linear-gradient(45deg,#3897f0,#833ab4); font-weight:600;" onclick="openBulkMessageModal()" title="Send a message or generate DM script for visible / checked profiles on screen">💬 Send Message</button>
        <button class="btn btn-secondary" onclick="exportToCsv()">📥 Export CSV</button>
        <button class="btn btn-danger" onclick="openUnfollowModal()">🎯 Export Unfollow Queue</button>
        <button class="btn btn-secondary" onclick="resetProgress()" title="Clear all checkmarks across all tabs and filters">🔄 Reset Progress</button>
      </div>

      <!-- Selection Summary Strip -->
      <div class="selection-summary-bar" id="selectionSummaryBar">
        <span id="selectionSummaryText">Showing <strong>0</strong> on screen · <strong style="color:#3fb950;">0</strong> checked on screen · <span>0 checked total</span></span>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <button class="btn btn-secondary" style="padding:4px 10px; font-size:0.78rem;" onclick="openBulkMessageModal('checked')" id="quickMsgCheckedBtn">💬 Message Checked (0)</button>
          <button class="btn btn-secondary" style="padding:4px 10px; font-size:0.78rem;" onclick="openBulkMessageModal('all_visible')" id="quickMsgVisibleBtn">🖥️ Message All on Screen (0)</button>
        </div>
      </div>
    </div>

    <!-- Grid -->
    <div class="grid" id="profileGrid"></div>
  </div>

  <!-- Unfollow Target Confirmation Modal -->
  <div id="unfollowModal" class="modal-overlay" style="display:none;">
    <div class="modal-card">
      <div class="modal-header">
        <h2>🎯 Unfollow Target Queue Confirmation</h2>
        <button class="modal-close" onclick="closeUnfollowModal()">&times;</button>
      </div>
      <div class="modal-body">
        <div class="alert-box" style="background:rgba(46,160,67,0.15); border:1px solid #3fb950; color:#3fb950; padding:12px 14px; border-radius:6px; margin-bottom:12px; font-size:0.9rem;">
          🛡️ <strong>Safety Guarantee:</strong>
          <span id="keepCountText">0 accounts</span> are CHECKED and will be <strong>KEPT (PROTECTED)</strong>. Mutual friends and fans are strictly excluded.
        </div>
        <p style="margin-bottom:8px; font-size:0.95rem;">
          The following <strong id="unfollowCountText" style="color:#ff7b72;">0 accounts</strong> are UNCHECKED in "Not Following Back" and will be queued for unfollowing:
        </p>
        <div id="unfollowPreviewList" style="max-height:220px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:10px 14px; font-family:monospace; font-size:0.85rem; margin-bottom:14px; color:#c9d1d9;">
        </div>
        <div style="background:#21262d; border:1px solid #30363d; border-radius:6px; padding:12px 14px; margin-bottom:14px; font-size:0.88rem; color:#8b949e; line-height:1.5;">
          <strong style="color:#f0f6fc;">🌐 Option 1 — Entirely in Browser (No terminal needed):</strong><br>
          Click <em>"🚀 Copy In-Browser Automation Script"</em> below, switch to your <strong style="color:#f0f6fc;">Instagram tab</strong>, open Console (<kbd>Cmd + Option + J</kbd> on Mac or <kbd>F12</kbd>), and press <kbd>Enter</kbd> to paste. A sleek floating control panel will appear right on Instagram with Start/Pause controls and humanized pacing!
          <hr style="border:none; border-top:1px solid #30363d; margin:10px 0;">
          <strong style="color:#f0f6fc;">💻 Option 2 — Terminal Runner:</strong><br>
          Click <em>"💾 Download unfollow_targets.json"</em> into this project folder and run:
          <code style="color:#f0f6fc; display:block; margin-top:4px; font-family:monospace;">./unfollow_runner.py</code>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <button class="btn btn-secondary" onclick="copyUnfollowList()">📋 Copy Usernames</button>
          <button class="btn btn-secondary" onclick="downloadUnfollowJson()">💾 Download JSON</button>
          <button class="btn" style="background:linear-gradient(45deg, #f09433, #dc2743, #bc1888);" onclick="copyInBrowserScript()">🚀 Copy In-Browser Script</button>
        </div>
      </div>
    </div>
  </div>

  <!-- Bulk Message / DM Modal -->
  <div id="bulkMessageModal" class="modal-overlay" style="display:none;">
    <div class="modal-card" style="max-width:620px; max-height:92vh; overflow-y:auto;">
      <div class="modal-header">
        <div style="display:flex; align-items:center; gap:8px;">
          <span style="font-size:1.3rem;">💬</span>
          <h2>Send Message / Bulk DM Script</h2>
        </div>
        <button class="modal-close" onclick="closeBulkMessageModal()">&times;</button>
      </div>
      <div class="modal-body">
        <label style="display:block; font-size:0.84rem; font-weight:700; color:#58a6ff; margin-bottom:6px;">
          1. Select Recipients (From Current Screen View):
        </label>
        <div class="dm-scope-grid">
          <button type="button" class="dm-scope-option active" id="bmScopeCheckedBtn" onclick="setBulkMessageScope('checked')">
            <div class="dm-scope-title">
              <span>☑️ Checked on Screen</span>
              <span class="pill-count" id="bmCheckedCount">0</span>
            </div>
            <span class="dm-scope-sub">Only profiles currently visible &amp; ticked</span>
          </button>
          <button type="button" class="dm-scope-option" id="bmScopeAllBtn" onclick="setBulkMessageScope('all_visible')">
            <div class="dm-scope-title">
              <span>🖥️ All Visible on Screen</span>
              <span class="pill-count" id="bmVisibleCount">0</span>
            </div>
            <span class="dm-scope-sub">Every profile currently matching filters</span>
          </button>
        </div>

        <div id="bmTargetPreviewList" style="max-height:110px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:8px 12px; font-family:monospace; font-size:0.8rem; margin-bottom:14px; color:#c9d1d9;">
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; flex-wrap:wrap; gap:6px;">
          <label for="bulkMessageTextarea" style="font-size:0.84rem; font-weight:700; color:#58a6ff;">
            2. Message Text:
          </label>
          <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
            <span style="font-size:0.75rem; color:#8b949e;">Insert tag:</span>
            <button type="button" class="dm-token-chip" onclick="insertMessageToken('{name}')">{name}</button>
            <button type="button" class="dm-token-chip" onclick="insertMessageToken('{username}')">{username}</button>
            <button type="button" class="dm-token-chip" onclick="insertMessageToken('{fullname}')">{fullname}</button>
            <button type="button" class="btn btn-secondary" style="font-size:0.74rem; padding:2px 8px;" onclick="copyBulkMessageText()">📋 Copy Text</button>
          </div>
        </div>

        <textarea id="bulkMessageTextarea" rows="4" class="search-box" style="width:100%; font-size:0.88rem; line-height:1.5; margin-bottom:6px; resize:vertical;" placeholder="Hey {name}, thanks for connecting on Instagram!" oninput="updateBulkMessagePreview()"></textarea>

        <div id="bmLivePreview" style="background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:8px 10px; font-size:0.8rem; color:#8b949e; margin-bottom:12px; white-space:pre-wrap; word-break:break-word;">
          Preview will appear here once you enter a message.
        </div>

        <div style="background:#0d1117; border:1px solid #30363d; border-radius:8px; padding:10px 12px; margin-bottom:12px; display:flex; flex-direction:column; gap:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <span style="font-size:0.84rem; font-weight:600; color:#f0f6fc;">Delivery Engine:</span>
            <select id="bulkMessageMode" class="sort-select" style="font-size:0.8rem; padding:4px 8px;" onchange="updateBulkMessageScriptPreviewIfVisible()">
              <option value="smart" selected>⚡ Smart Auto (Direct API + DM Window Fallback)</option>
              <option value="dom">🪟 Visual DM Window (UI Clicker on instagram.com)</option>
            </select>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <span style="font-size:0.84rem; font-weight:600; color:#f0f6fc;">Humanized Anti-Bot Pacing:</span>
            <select id="bulkMessageSpeed" class="sort-select" style="font-size:0.8rem; padding:4px 8px;" onchange="updateBulkMessageScriptPreviewIfVisible()">
              <option value="safe">🛡️ Safe (25s – 45s randomized delay)</option>
              <option value="normal" selected>🚶 Normal (15s – 25s randomized delay)</option>
              <option value="fast">⚡ Fast (8s – 14s randomized delay)</option>
            </select>
          </div>
        </div>

        <div id="bmScriptPreviewWrap" style="display:none; margin-bottom:12px;">
          <label style="display:block; font-size:0.78rem; font-weight:600; color:#8b949e; margin-bottom:4px;">Generated Console Script (Ready to Paste):</label>
          <textarea id="bmScriptPreviewTextarea" rows="5" readonly class="search-box" style="width:100%; font-family:monospace; font-size:0.75rem; color:#58a6ff;" onclick="this.select()"></textarea>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <button type="button" class="btn btn-secondary" onclick="copyBulkMessageUsernames()">📋 Copy Usernames</button>
          <button type="button" class="btn btn-secondary" onclick="toggleBulkMessageScriptPreview()" id="bmToggleScriptBtn">👁️ Show Script</button>
          <button type="button" class="btn" style="background:linear-gradient(45deg,#3897f0,#833ab4,#e1306c); font-weight:700;" onclick="copyBulkMessageScript()" id="copyBulkMessageScriptBtn">
            🚀 Copy In-Browser DM Script
          </button>
        </div>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const data = )RAW" + dataJson + R"RAW(;
    const allUsers = data.users || [];

    // Initialize Category Counts
    document.getElementById('countNotFollowingBack').innerText = data.stats.notFollowingBack || 0;
    document.getElementById('countFans').innerText = data.stats.fans || 0;
    document.getElementById('countMutuals').innerText = data.stats.mutuals || 0;
    document.getElementById('countFollowing').innerText = data.stats.following || 0;
    document.getElementById('countFollowers').innerText = data.stats.followers || 0;

    let currentCategory = 'not_following_back';
    let activeChips = {
      public: false,
      private: false,
      verified: false,
      story: false,
      customAvatar: false,
      pending: false,
      reviewed: false
    };

    let reviewed = JSON.parse(localStorage.getItem('instaextract_reviewed_v4') || '{}');
    let markOnOpen = localStorage.getItem('instaextract_mark_on_open_v1') !== 'false';
    let sessionOpened = {};

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function syncMarkOnOpenUI() {
      const chk = document.getElementById('markOnOpenToggle');
      const label = document.getElementById('markOnOpenLabel');
      if (chk) chk.checked = markOnOpen;
      if (label) label.classList.toggle('off', !markOnOpen);
    }

    function toggleMarkOnOpen(checked) {
      markOnOpen = !!checked;
      localStorage.setItem('instaextract_mark_on_open_v1', markOnOpen ? 'true' : 'false');
      syncMarkOnOpenUI();
      showToast(markOnOpen
        ? 'Auto-tick ON: Opening profiles will mark them ticked.'
        : 'Auto-tick OFF: Opening profiles will keep them unticked.');
      updateQuickNextButton();
    }

    const categoryDescriptions = {
      not_following_back: "🚫 <strong>Don't Follow Back:</strong> Showing accounts that <em>you follow</em>, but who <em>do not follow you back</em>. These are your prime unfollow candidates.",
      fans: "⭐ <strong>Fans (Not Followed Back):</strong> Showing accounts that <em>follow you</em>, but whom <em>you do not follow back</em>. These are your dedicated followers/fans.",
      mutuals: "🤝 <strong>Mutual Friends:</strong> Showing accounts where <em>both you and they follow each other</em>.",
      followers: "📥 <strong>All Followers:</strong> Showing <em>everyone who follows you</em> — both Mutual Friends and Fans.",
      following: "📤 <strong>All Following:</strong> Showing <em>everyone you follow</em> — both Mutual Friends and Non-followers."
    };

    function setCategory(cat) {
      currentCategory = cat;
      document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
      if (cat === 'not_following_back') document.getElementById('catNotFollowingBack').classList.add('active');
      if (cat === 'fans') document.getElementById('catFans').classList.add('active');
      if (cat === 'mutuals') document.getElementById('catMutuals').classList.add('active');
      if (cat === 'following') document.getElementById('catFollowing').classList.add('active');
      if (cat === 'followers') document.getElementById('catFollowers').classList.add('active');

      const descEl = document.getElementById('categoryDescBar');
      if (descEl && categoryDescriptions[cat]) {
        descEl.innerHTML = categoryDescriptions[cat];
      }
      renderCards();
    }

    function toggleChip(chipName) {
      activeChips[chipName] = !activeChips[chipName];
      const chipEl = document.getElementById('chip' + chipName.charAt(0).toUpperCase() + chipName.slice(1));
      if (chipEl) {
        if (activeChips[chipName]) chipEl.classList.add('active');
        else chipEl.classList.remove('active');
      }
      renderCards();
    }

    // Followers & Following Metrics Filter State
    let minFollowersFilter = null;
    let maxFollowersFilter = null;
    let minFollowingFilter = null;
    let maxFollowingFilter = null;
    let followerPresetActive = 'all';
    let followingPresetActive = 'all';

    function setFollowerRangePreset(preset) {
      followerPresetActive = preset;
      document.querySelectorAll('#chipFollAll, #chipFollUnder500, #chipFoll500To2k, #chipFoll2kTo10k, #chipFollOver10k').forEach(c => c.classList.remove('active'));
      const chipEl = document.getElementById('chipFoll' + preset.charAt(0).toUpperCase() + preset.slice(1));
      if (chipEl) chipEl.classList.add('active');

      const minIn = document.getElementById('minFollowersInput');
      const maxIn = document.getElementById('maxFollowersInput');

      if (preset === 'all') { minFollowersFilter = null; maxFollowersFilter = null; if (minIn) minIn.value = ''; if (maxIn) maxIn.value = ''; }
      else if (preset === 'under500') { minFollowersFilter = 0; maxFollowersFilter = 499; if (minIn) minIn.value = '0'; if (maxIn) maxIn.value = '499'; }
      else if (preset === '500to2k') { minFollowersFilter = 500; maxFollowersFilter = 2000; if (minIn) minIn.value = '500'; if (maxIn) maxIn.value = '2000'; }
      else if (preset === '2kto10k') { minFollowersFilter = 2000; maxFollowersFilter = 10000; if (minIn) minIn.value = '2000'; if (maxIn) maxIn.value = '10000'; }
      else if (preset === 'over10k') { minFollowersFilter = 10000; maxFollowersFilter = null; if (minIn) minIn.value = '10000'; if (maxIn) maxIn.value = ''; }
      renderCards();
    }

    function setFollowingRangePreset(preset) {
      followingPresetActive = preset;
      document.querySelectorAll('#chipFollgAll, #chipFollgUnder250, #chipFollg250To1k, #chipFollg1kTo5k, #chipFollgOver5k').forEach(c => c.classList.remove('active'));
      const chipEl = document.getElementById('chipFollg' + preset.charAt(0).toUpperCase() + preset.slice(1));
      if (chipEl) chipEl.classList.add('active');

      const minIn = document.getElementById('minFollowingInput');
      const maxIn = document.getElementById('maxFollowingInput');

      if (preset === 'all') { minFollowingFilter = null; maxFollowingFilter = null; if (minIn) minIn.value = ''; if (maxIn) maxIn.value = ''; }
      else if (preset === 'under250') { minFollowingFilter = 0; maxFollowingFilter = 249; if (minIn) minIn.value = '0'; if (maxIn) maxIn.value = '249'; }
      else if (preset === '250to1k') { minFollowingFilter = 250; maxFollowingFilter = 1000; if (minIn) minIn.value = '250'; if (maxIn) maxIn.value = '1000'; }
      else if (preset === '1kto5k') { minFollowingFilter = 1000; maxFollowingFilter = 5000; if (minIn) minIn.value = '1000'; if (maxIn) maxIn.value = '5000'; }
      else if (preset === 'over5k') { minFollowingFilter = 5000; maxFollowingFilter = null; if (minIn) minIn.value = '5000'; if (maxIn) maxIn.value = ''; }
      renderCards();
    }

    function onCustomMetricRangeInput() {
      const minF = document.getElementById('minFollowersInput').value.trim();
      const maxF = document.getElementById('maxFollowersInput').value.trim();
      const minFl = document.getElementById('minFollowingInput').value.trim();
      const maxFl = document.getElementById('maxFollowingInput').value.trim();

      minFollowersFilter = minF !== '' ? parseInt(minF, 10) : null;
      maxFollowersFilter = maxF !== '' ? parseInt(maxF, 10) : null;
      minFollowingFilter = minFl !== '' ? parseInt(minFl, 10) : null;
      maxFollowingFilter = maxFl !== '' ? parseInt(maxFl, 10) : null;

      document.querySelectorAll('.chip-metric').forEach(c => c.classList.remove('active'));
      if (minFollowersFilter === null && maxFollowersFilter === null) {
        const c = document.getElementById('chipFollAll'); if (c) c.classList.add('active');
      }
      if (minFollowingFilter === null && maxFollowingFilter === null) {
        const c = document.getElementById('chipFollgAll'); if (c) c.classList.add('active');
      }
      renderCards();
    }

    function resetMetricFilters() {
      setFollowerRangePreset('all');
      setFollowingRangePreset('all');
      showToast('Reset follower and following filters');
    }

    function formatCompactNumber(n) {
      if (n === null || n === undefined || n < 0) return '?';
      if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
      return Number(n).toLocaleString();
    }

    function getFilteredAndSortedUsers() {
      const q = document.getElementById('searchBox').value.trim().toLowerCase();
      const sortMode = document.getElementById('sortSelect').value;

      let list = allUsers.filter(u => {
        // Category Filter
        if (currentCategory === 'not_following_back' && !(u.followedByViewer && !u.followsViewer)) return false;
        if (currentCategory === 'fans' && !(!u.followedByViewer && u.followsViewer)) return false;
        if (currentCategory === 'mutuals' && !(u.followedByViewer && u.followsViewer)) return false;
        if (currentCategory === 'following' && !u.followedByViewer) return false;
        if (currentCategory === 'followers' && !u.followsViewer) return false;

        // Multi-Chips
        const isRev = !!reviewed[u.username];
        if (activeChips.public && u.isPrivate) return false;
        if (activeChips.private && !u.isPrivate) return false;
        if (activeChips.verified && !u.isVerified) return false;
        if (activeChips.story && !(u.latestReelMedia > 0)) return false;
        if (activeChips.customAvatar && u.hasAnonymousProfilePicture) return false;
        if (activeChips.pending && isRev) return false;
        if (activeChips.reviewed && !isRev) return false;

        // Followers filter
        if (minFollowersFilter !== null || maxFollowersFilter !== null) {
          const f = (u.followerCount !== undefined && u.followerCount !== null && u.followerCount >= 0) ? u.followerCount : null;
          if (f !== null) {
            if (minFollowersFilter !== null && f < minFollowersFilter) return false;
            if (maxFollowersFilter !== null && f > maxFollowersFilter) return false;
          }
        }

        // Following filter
        if (minFollowingFilter !== null || maxFollowingFilter !== null) {
          const fl = (u.followingCount !== undefined && u.followingCount !== null && u.followingCount >= 0) ? u.followingCount : null;
          if (fl !== null) {
            if (minFollowingFilter !== null && fl < minFollowingFilter) return false;
            if (maxFollowingFilter !== null && fl > maxFollowingFilter) return false;
          }
        }

        // Search text
        if (q) {
          const matchUser = u.username.toLowerCase().includes(q);
          const matchName = u.fullName ? u.fullName.toLowerCase().includes(q) : false;
          if (!matchUser && !matchName) return false;
        }

        return true;
      });

      // Sorting
      list.sort((a, b) => {
        if (sortMode === 'user_asc') return a.username.localeCompare(b.username);
        if (sortMode === 'user_desc') return b.username.localeCompare(a.username);
        if (sortMode === 'name_asc') return (a.fullName || a.username).localeCompare(b.fullName || b.username);
        if (sortMode === 'followers_desc') return (b.followerCount || 0) - (a.followerCount || 0);
        if (sortMode === 'followers_asc') return (a.followerCount || 0) - (b.followerCount || 0);
        if (sortMode === 'following_desc') return (b.followingCount || 0) - (a.followingCount || 0);
        if (sortMode === 'following_asc') return (a.followingCount || 0) - (b.followingCount || 0);
        if (sortMode === 'verified_first') return (b.isVerified ? 1 : 0) - (a.isVerified ? 1 : 0);
        if (sortMode === 'story_first') return (b.latestReelMedia > 0 ? 1 : 0) - (a.latestReelMedia > 0 ? 1 : 0);
        if (sortMode === 'private_first') return (b.isPrivate ? 1 : 0) - (a.isPrivate ? 1 : 0);
        if (sortMode === 'public_first') return (a.isPrivate ? 1 : 0) - (b.isPrivate ? 1 : 0);
        return 0;
      });

      return list;
    }

    function renderCards() {
      const grid = document.getElementById('profileGrid');
      grid.innerHTML = '';
      const filtered = getFilteredAndSortedUsers();

      updateQuickNextButton(filtered);
      updateSelectionSummary(filtered);

      if (filtered.length === 0) {
        grid.innerHTML = '<div class="empty-msg">No profiles match the current filter or search criteria.</div>';
        updateProgress();
        return;
      }

      filtered.forEach(p => {
        const isRev = !!reviewed[p.username];
        const card = document.createElement('div');
        card.className = 'card' + (isRev ? ' reviewed' : '');

        const hasStory = (p.latestReelMedia > 0);
        const avatarUrl = p.profilePicUrl && !p.hasAnonymousProfilePicture
          ? p.profilePicUrl
          : `https://ui-avatars.com/api/?name=${encodeURIComponent(p.username)}&background=21262d&color=8b949e`;

        let relBadge = '';
        if (p.relationship === 'mutual' || (p.followedByViewer && p.followsViewer)) {
          relBadge = '<span class="badge rel-mutual" title="Mutual: You and this account follow each other">🤝 Mutual Friend</span>';
        } else if (p.relationship === 'fan' || (!p.followedByViewer && p.followsViewer)) {
          relBadge = '<span class="badge rel-fan" title="Fan: Follows you, but you do not follow back">⭐ Fan (Not Followed)</span>';
        } else if (p.relationship === 'not_following_back' || (p.followedByViewer && !p.followsViewer)) {
          relBadge = '<span class="badge rel-not-following" title="You follow, but this account does not follow you back">🚫 Doesn\'t Follow Back</span>';
        }

        const displayName = p.fullName && p.fullName.trim().length > 0 ? p.fullName : '';
        const safeDisplayName = escapeHtml(displayName);

        const fCount = (p.followerCount !== undefined && p.followerCount !== null && p.followerCount >= 0) ? p.followerCount : -1;
        const flCount = (p.followingCount !== undefined && p.followingCount !== null && p.followingCount >= 0) ? p.followingCount : -1;

        let statsBadges = '';
        if (fCount >= 0 || flCount >= 0) {
          statsBadges = `
            <span class="badge badge-stat" title="Followers: ${fCount.toLocaleString()}">👥 ${formatCompactNumber(fCount)}</span>
            <span class="badge badge-stat" title="Following: ${flCount.toLocaleString()}">📤 ${formatCompactNumber(flCount)}</span>
          `;
        }

        card.innerHTML = `
          <div class="card-top">
            <div class="profile-info">
              <input type="checkbox" class="chk-custom" ${isRev ? 'checked' : ''} onchange="toggleReviewed('${p.username}', this.checked)">
              <div class="avatar-wrap">
                <img class="avatar ${hasStory ? 'has-story' : ''}" src="${avatarUrl}" alt="${p.username}" onerror="this.src='https://ui-avatars.com/api/?name=${p.username}&background=21262d&color=8b949e'">
              </div>
              <div class="user-details">
                <div class="user-row">
                  <a class="username" href="https://www.instagram.com/${p.username}/" target="_blank" onclick="onProfileLinkClick('${p.username}')" title="@${p.username}">@${p.username}</a>
                  ${p.isVerified ? '<span class="verified-icon" title="Verified Account">✓</span>' : ''}
                </div>
                ${displayName ? `<span class="full-name" title="${safeDisplayName}">${safeDisplayName}</span>` : `<span class="full-name" style="opacity:0.45; font-style:italic;">No display name</span>`}
              </div>
            </div>
            <button class="open-btn" onclick="openProfile('${p.username}')">Open ↗</button>
          </div>
          <div class="card-bottom">
            <div class="tags-row">
              ${relBadge}
              ${statsBadges}
              ${hasStory ? '<span class="badge story">⭕ Story</span>' : ''}
              <span class="badge ${p.isPrivate ? 'private' : 'public'}">${p.isPrivate ? '🔒 Private' : '🌐 Public'}</span>
            </div>
          </div>
        `;
        grid.appendChild(card);
      });

      updateProgress();
    }

    function getNextPendingToOpen(filteredList) {
      const filtered = filteredList || getFilteredAndSortedUsers();
      const pending = filtered.filter(u => !reviewed[u.username]);
      if (pending.length === 0) return { pending: [], next: null, wrapped: false };
      if (!markOnOpen) {
        const unopened = pending.find(u => !sessionOpened[u.username]);
        if (unopened) return { pending, next: unopened, wrapped: false };
        return { pending, next: pending[0], wrapped: true };
      }
      return { pending, next: pending[0], wrapped: false };
    }

    function updateQuickNextButton(filteredList) {
      const nextBtn = document.getElementById('quickNextBtn');
      if (!nextBtn) return;
      const { next } = getNextPendingToOpen(filteredList);
      if (next) {
        nextBtn.innerText = `➡️ Open Next Pending (@${next.username})`;
        nextBtn.disabled = false;
      } else {
        nextBtn.innerText = `✓ All Pending Reviewed in Filter`;
        nextBtn.disabled = true;
      }
    }

    function updateSelectionSummary(filteredList) {
      const filtered = filteredList || getFilteredAndSortedUsers();
      const visibleCount = filtered.length;
      const checkedVisibleCount = filtered.filter(u => !!reviewed[u.username]).length;
      const totalCheckedCount = Object.keys(reviewed).filter(k => !!reviewed[k]).length;

      const summaryText = document.getElementById('selectionSummaryText');
      if (summaryText) {
        summaryText.innerHTML = `Showing <strong>${visibleCount}</strong> on screen · <strong style="color:#3fb950;">${checkedVisibleCount}</strong> checked on screen · <span>${totalCheckedCount} checked total</span>`;
      }
      const msgCheckedBtn = document.getElementById('quickMsgCheckedBtn');
      if (msgCheckedBtn) msgCheckedBtn.innerText = `💬 Message Checked (${checkedVisibleCount})`;
      const msgVisibleBtn = document.getElementById('quickMsgVisibleBtn');
      if (msgVisibleBtn) msgVisibleBtn.innerText = `🖥️ Message All on Screen (${visibleCount})`;
    }

    function toggleReviewed(name, state) {
      if (state) reviewed[name] = true;
      else {
        delete reviewed[name];
        delete sessionOpened[name];
      }
      saveAndRefresh();
    }

    function markReviewed(name) {
      reviewed[name] = true;
      saveAndRefresh();
    }

    function onProfileLinkClick(name) {
      sessionOpened[name] = true;
      if (markOnOpen) markReviewed(name);
      else updateQuickNextButton();
    }

    function openProfile(name) {
      window.open(`https://www.instagram.com/${name}/`, '_blank');
      sessionOpened[name] = true;
      if (markOnOpen) markReviewed(name);
      else updateQuickNextButton();
    }

    // Single profile review (never blocked by browser)
    function openNextSingle() {
      const { pending, next, wrapped } = getNextPendingToOpen();
      if (!next) {
        showToast('No pending profiles to open!');
        return;
      }
      if (wrapped) {
        pending.forEach(u => { delete sessionOpened[u.username]; });
      }
      window.open(`https://www.instagram.com/${next.username}/`, '_blank');
      sessionOpened[next.username] = true;
      if (markOnOpen) {
        reviewed[next.username] = true;
        saveAndRefresh();
        showToast(`Opened @${next.username} (marked ticked)`);
      } else {
        updateQuickNextButton();
        showToast(`Opened @${next.username} (kept unticked)`);
      }
    }

    function markNextSingleReviewed() {
      const pending = getFilteredAndSortedUsers().filter(u => !reviewed[u.username]);
      if (pending.length === 0) {
        showToast('No pending profiles to mark!');
        return;
      }
      reviewed[pending[0].username] = true;
      saveAndRefresh();
      showToast(`Marked @${pending[0].username} as reviewed`);
    }

    // Batch profile opener with popup blocker detection
    function openNextBatch(count) {
      const pending = getFilteredAndSortedUsers().filter(u => !reviewed[u.username]);
      if (pending.length === 0) {
        showToast('No pending profiles to open in this filter!');
        return;
      }

      let candidates = markOnOpen ? pending : pending.filter(u => !sessionOpened[u.username]);
      if (!markOnOpen && candidates.length === 0) {
        pending.forEach(u => { delete sessionOpened[u.username]; });
        candidates = pending;
      }

      let opened = 0;
      let blocked = 0;
      const toOpen = candidates.slice(0, count);

      toOpen.forEach(p => {
        const w = window.open(`https://www.instagram.com/${p.username}/`, '_blank');
        if (!w || w.closed || typeof w.closed === 'undefined') {
          blocked++;
        } else {
          opened++;
          sessionOpened[p.username] = true;
          if (markOnOpen) reviewed[p.username] = true;
        }
      });

      if (markOnOpen) saveAndRefresh();
      else updateQuickNextButton();

      if (blocked > 0) {
        document.getElementById('popupWarning').style.display = 'flex';
        showToast(`Opened ${opened} tab(s). ${blocked} blocked by browser popup blocker.`);
      } else {
        document.getElementById('popupWarning').style.display = 'none';
        showToast(`Opened ${opened} profile tab(s)${markOnOpen ? '' : ' (kept unticked)'}!`);
      }
    }

    function dismissPopupWarning() {
      document.getElementById('popupWarning').style.display = 'none';
    }

    function checkAllVisible() {
      const visible = getFilteredAndSortedUsers();
      if (visible.length === 0) {
        showToast('No profiles visible on screen to check.');
        return;
      }
      visible.forEach(p => { reviewed[p.username] = true; });
      saveAndRefresh();
      showToast(`Checked all ${visible.length} visible profile(s) on screen.`);
    }

    function uncheckAllVisible() {
      const visible = getFilteredAndSortedUsers();
      let uncheckedCount = 0;
      visible.forEach(p => {
        if (reviewed[p.username]) {
          delete reviewed[p.username];
          uncheckedCount++;
        }
        delete sessionOpened[p.username];
      });

      const remainingTotal = Object.keys(reviewed).filter(k => !!reviewed[k]).length;

      if (uncheckedCount > 0) {
        saveAndRefresh();
        if (remainingTotal > 0) {
          showToast(`Unchecked ${uncheckedCount} visible profile(s) (${remainingTotal} still checked in other tabs/filters).`);
        } else {
          showToast(`Unchecked all ${uncheckedCount} visible profile(s).`);
        }
        return;
      }

      if (remainingTotal > 0) {
        if (confirm(`No visible profiles are checked, but ${remainingTotal} profile(s) are checked in other tabs/filters. Uncheck all ${remainingTotal} across the dashboard?`)) {
          reviewed = {};
          sessionOpened = {};
          saveAndRefresh();
          showToast(`Unchecked all ${remainingTotal} profile(s) across the dashboard.`);
        }
        return;
      }

      showToast('All profiles are already unchecked.');
    }

    function markAllVisibleReviewed() {
      checkAllVisible();
    }

    function resetProgress() {
      const count = Object.keys(reviewed).length;
      if (count === 0) {
        showToast('No reviewed items to reset.');
        return;
      }
      if (confirm(`Are you sure you want to reset reviewed progress for all ${count} profile(s)?`)) {
        reviewed = {};
        sessionOpened = {};
        localStorage.removeItem('instaextract_reviewed_v4');
        saveAndRefresh();
        showToast('All reviewed progress reset!');
      }
    }

    function exportToCsv() {
      const users = getFilteredAndSortedUsers();
      if (users.length === 0) {
        showToast('No profiles to export in current filter!');
        return;
      }

      const headers = ['Username', 'Full Name', 'Relationship', 'Privacy', 'Verified', 'Has Active Story', 'Profile URL'];
      const rows = users.map(u => [
        u.username,
        `"${(u.fullName || '').replace(/"/g, '""')}"`,
        u.relationship || 'unknown',
        u.isPrivate ? 'Private' : 'Public',
        u.isVerified ? 'Yes' : 'No',
        u.latestReelMedia > 0 ? 'Yes' : 'No',
        `https://www.instagram.com/${u.username}/`
      ]);

      const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
      const encodedUri = encodeURI(csvContent);
      const link = document.createElement('a');
      link.setAttribute('href', encodedUri);
      link.setAttribute('download', `instaextract_${currentCategory}_${new Date().toISOString().slice(0,10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast(`Exported ${users.length} profiles to CSV!`);
    }

    function saveAndRefresh() {
      localStorage.setItem('instaextract_reviewed_v4', JSON.stringify(reviewed));
      renderCards();
    }

    function updateProgress() {
      const usersInCat = allUsers.filter(u => {
        if (currentCategory === 'not_following_back') return (u.followedByViewer && !u.followsViewer);
        if (currentCategory === 'fans') return (!u.followedByViewer && u.followsViewer);
        if (currentCategory === 'mutuals') return (u.followedByViewer && u.followsViewer);
        if (currentCategory === 'following') return u.followedByViewer;
        if (currentCategory === 'followers') return u.followsViewer;
        return true;
      });

      const total = usersInCat.length;
      let revCount = 0;
      usersInCat.forEach(u => {
        if (reviewed[u.username]) revCount++;
      });

      const pct = total > 0 ? Math.round((revCount / total) * 100) : 0;
      document.getElementById('progressText').innerText = `${revCount} / ${total} reviewed (${pct}%)`;
      document.getElementById('progressFill').style.width = `${pct}%`;
    }

    function showToast(msg) {
      const t = document.getElementById('toast');
      t.innerText = msg;
      t.style.display = 'block';
      setTimeout(() => { t.style.display = 'none'; }, 3200);
    }

    let currentUnfollowTargets = [];

    function openUnfollowModal() {
      const notFollowingBack = allUsers.filter(u => u.followedByViewer && !u.followsViewer);
      const toKeep = notFollowingBack.filter(u => !!reviewed[u.username]);
      const toUnfollow = notFollowingBack.filter(u => !reviewed[u.username]);

      currentUnfollowTargets = toUnfollow;

      document.getElementById('keepCountText').innerText = `${toKeep.length} account(s)`;
      document.getElementById('unfollowCountText').innerText = `${toUnfollow.length} account(s)`;

      const listEl = document.getElementById('unfollowPreviewList');
      if (toUnfollow.length === 0) {
        listEl.innerHTML = '<div style="color:#8b949e; padding:10px;">All accounts in "Not Following Back" are checked to KEEP. None to unfollow!</div>';
      } else {
        listEl.innerHTML = toUnfollow.map((u, i) => `<div>${i + 1}. @${u.username} ${u.fullName ? '(' + u.fullName + ')' : ''} [${u.isPrivate ? 'Private' : 'Public'}]</div>`).join('');
      }

      document.getElementById('unfollowModal').style.display = 'flex';
    }

    function closeUnfollowModal() {
      document.getElementById('unfollowModal').style.display = 'none';
    }

    function copyUnfollowList() {
      if (currentUnfollowTargets.length === 0) {
        showToast('No accounts to copy!');
        return;
      }
      const text = currentUnfollowTargets.map(u => u.username).join('\n');
      navigator.clipboard.writeText(text).then(() => {
        showToast(`Copied ${currentUnfollowTargets.length} usernames to clipboard!`);
      }).catch(() => {
        showToast('Clipboard copy failed. Please download JSON.');
      });
    }

    function downloadUnfollowJson() {
      if (currentUnfollowTargets.length === 0) {
        showToast('No accounts to export!');
        return;
      }

      const payload = {
        exported_at: new Date().toISOString(),
        total_to_unfollow: currentUnfollowTargets.length,
        targets: currentUnfollowTargets.map(u => ({
          username: u.username,
          pk: u.pk || '',
          fullName: u.fullName || '',
          isPrivate: !!u.isPrivate
        }))
      };

      const str = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(payload, null, 2));
      const a = document.createElement('a');
      a.setAttribute('href', str);
      a.setAttribute('download', 'unfollow_targets.json');
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast(`Downloaded unfollow_targets.json (${currentUnfollowTargets.length} accounts)!`);
    }

    function copyInBrowserScript() {
      if (currentUnfollowTargets.length === 0) {
        showToast('No accounts queued to unfollow!');
        return;
      }

      const targetsJson = JSON.stringify(currentUnfollowTargets.map(u => ({ username: u.username, pk: u.pk || '' })));
      const script = `(function() {
  const targets = ${targetsJson};
  let isRunning = false;
  let isPaused = false;
  let currentIndex = 0;
  let processedCount = 0;
  const batchLimit = 25;

  const old = document.getElementById('ie-floating-panel');
  if (old) old.remove();

  const panel = document.createElement('div');
  panel.id = 'ie-floating-panel';
  panel.style.cssText = 'position:fixed; top:24px; right:24px; width:360px; background:#161b22; color:#f0f6fc; border:1px solid #30363d; border-radius:12px; padding:18px; box-shadow:0 12px 36px rgba(0,0,0,0.6); z-index:9999999; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; font-size:13px;';

  panel.innerHTML = \`
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; border-bottom:1px solid #30363d; padding-bottom:8px;">
      <h3 style="margin:0; font-size:14px; color:#ff7b72;">🎯 InstaExtract In-Browser Unfollower</h3>
      <button id="ie-close" style="background:none; border:none; color:#8b949e; font-size:20px; cursor:pointer;">&times;</button>
    </div>
    <div style="font-size:12px; color:#8b949e; margin-bottom:10px;">
      Queue: <strong id="ie-count" style="color:#f0f6fc;">\${targets.length}</strong> accounts remaining.<br>
      Checked accounts & mutuals are protected.
    </div>
    <div id="ie-status" style="background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:10px; margin-bottom:12px; font-family:monospace; font-size:11px; min-height:48px; color:#c9d1d9; white-space:pre-line;">
      Ready. Click "Start" to begin human-paced unfollowing.
    </div>
    <div style="display:flex; gap:8px;">
      <button id="ie-start" style="flex:1; background:#238636; color:white; border:none; padding:9px 12px; border-radius:6px; font-weight:600; cursor:pointer;">▶️ Start</button>
      <button id="ie-pause" style="flex:1; background:#30363d; color:#f0f6fc; border:none; padding:9px 12px; border-radius:6px; font-weight:600; cursor:pointer; display:none;">⏸️ Pause</button>
      <button id="ie-stop" style="background:#da3633; color:white; border:none; padding:9px 12px; border-radius:6px; font-weight:600; cursor:pointer; display:none;">⏹️ Stop</button>
    </div>
    <div style="margin-top:10px; font-size:11px; color:#8b949e; text-align:center;">
      Pacing: 20–35s random delay per account to avoid action blocks.
    </div>
  \`;

  document.body.appendChild(panel);

  const startBtn = document.getElementById('ie-start');
  const pauseBtn = document.getElementById('ie-pause');
  const stopBtn = document.getElementById('ie-stop');
  const closeBtn = document.getElementById('ie-close');
  const statusEl = document.getElementById('ie-status');
  const countEl = document.getElementById('ie-count');

  closeBtn.onclick = () => { isRunning = false; panel.remove(); };

  startBtn.onclick = () => {
    isRunning = true;
    isPaused = false;
    startBtn.style.display = 'none';
    pauseBtn.style.display = 'inline-block';
    stopBtn.style.display = 'inline-block';
    runNext();
  };

  pauseBtn.onclick = () => {
    isPaused = !isPaused;
    pauseBtn.innerText = isPaused ? '▶️ Resume' : '⏸️ Pause';
    statusEl.innerText = isPaused ? 'Paused. Click Resume.' : 'Resuming...';
    if (!isPaused) runNext();
  };

  stopBtn.onclick = () => {
    isRunning = false;
    startBtn.style.display = 'inline-block';
    pauseBtn.style.display = 'none';
    stopBtn.style.display = 'none';
    statusEl.innerText = 'Stopped.';
  };

  async function resolvePk(username) {
    try {
      const r = await fetch('/api/v1/users/web_profile_info/?username=' + username, {
        headers: { 'x-ig-app-id': '936619743392459', 'x-asbd-id': '129477' }
      });
      const d = await r.json();
      return d.data?.user?.id;
    } catch (e) { return null; }
  }

  async function runNext() {
    if (!isRunning || isPaused) return;
    if (currentIndex >= targets.length || processedCount >= batchLimit) {
      statusEl.innerText = processedCount >= batchLimit
        ? 'Batch limit reached (25). Take a break to protect your account!'
        : 'All targets unfollowed successfully!';
      startBtn.style.display = 'inline-block';
      pauseBtn.style.display = 'none';
      stopBtn.style.display = 'none';
      return;
    }

    const t = targets[currentIndex];
    statusEl.innerText = '[' + (processedCount + 1) + '/' + batchLimit + '] Unfollowing @' + t.username + '...';

    let pk = t.pk;
    if (!pk) {
      statusEl.innerText = 'Resolving ID for @' + t.username + '...';
      pk = await resolvePk(t.username);
      if (!pk) {
        statusEl.innerText = 'Could not resolve @' + t.username + '. Skipping.';
        currentIndex++;
        runNext();
        return;
      }
    }

    const csrf = document.cookie.match(/csrftoken=([^;]+)/)?.[1] || '';
    try {
      const res = await fetch('/api/v1/friendships/destroy/' + pk + '/', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-csrftoken': csrf,
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          'x-requested-with': 'XMLHttpRequest'
        },
        body: 'user_id=' + pk
      });

      const json = await res.json();
      if (res.ok && json.status === 'ok') {
        processedCount++;
        currentIndex++;
        countEl.innerText = targets.length - currentIndex;

        if (currentIndex < targets.length && processedCount < batchLimit) {
          const delaySec = Math.floor(Math.random() * 15) + 20;
          let left = delaySec;
          statusEl.innerText = '✓ Unfollowed @' + t.username + '.\\nNext in ' + left + 's (safe pacing)...';

          const timer = setInterval(() => {
            if (!isRunning || isPaused) { clearInterval(timer); return; }
            left--;
            if (left <= 0) {
              clearInterval(timer);
              runNext();
            } else {
              statusEl.innerText = '✓ Unfollowed @' + t.username + '.\\nNext in ' + left + 's (safe pacing)...';
            }
          }, 1000);
        } else {
          runNext();
        }
      } else {
        statusEl.innerText = '[!] Action Blocked or Error: ' + (json.message || 'Limit reached') + '. Halting.';
        stopBtn.click();
      }
    } catch (err) {
      statusEl.innerText = 'Network error: ' + err.message + '. Halting.';
      stopBtn.click();
    }
  }
})();`;

      navigator.clipboard.writeText(script).then(() => {
        showToast('🚀 In-Browser Script Copied! Paste into Console on instagram.com tab.');
      }).catch(() => {
        showToast('Clipboard permission denied.');
      });
    }

    // Bulk Message / DM Modal Handlers
    let bulkMessageScope = 'checked';

    function openBulkMessageModal(preferredScope) {
      const visible = getFilteredAndSortedUsers();
      const checkedVisible = visible.filter(u => !!reviewed[u.username]);
      if (preferredScope === 'checked' || preferredScope === 'all_visible') {
        bulkMessageScope = preferredScope;
      } else {
        bulkMessageScope = checkedVisible.length > 0 ? 'checked' : 'all_visible';
      }
      const modal = document.getElementById('bulkMessageModal');
      if (modal) modal.style.display = 'flex';
      refreshBulkMessageTargetsUI();
      updateBulkMessagePreview();
    }

    function closeBulkMessageModal() {
      const modal = document.getElementById('bulkMessageModal');
      if (modal) modal.style.display = 'none';
    }

    function setBulkMessageScope(scope) {
      bulkMessageScope = scope === 'all_visible' ? 'all_visible' : 'checked';
      refreshBulkMessageTargetsUI();
      updateBulkMessagePreview();
      updateBulkMessageScriptPreviewIfVisible();
    }

    function getBulkMessageTargets() {
      const visible = getFilteredAndSortedUsers();
      return bulkMessageScope === 'checked' ? visible.filter(u => !!reviewed[u.username]) : visible;
    }

    function refreshBulkMessageTargetsUI() {
      const visible = getFilteredAndSortedUsers();
      const checkedVisible = visible.filter(u => !!reviewed[u.username]);
      const targets = bulkMessageScope === 'checked' ? checkedVisible : visible;

      const chkCountEl = document.getElementById('bmCheckedCount');
      const visCountEl = document.getElementById('bmVisibleCount');
      if (chkCountEl) chkCountEl.innerText = checkedVisible.length;
      if (visCountEl) visCountEl.innerText = visible.length;

      const chkBtn = document.getElementById('bmScopeCheckedBtn');
      const allBtn = document.getElementById('bmScopeAllBtn');
      if (chkBtn) chkBtn.classList.toggle('active', bulkMessageScope === 'checked');
      if (allBtn) allBtn.classList.toggle('active', bulkMessageScope === 'all_visible');

      const previewList = document.getElementById('bmTargetPreviewList');
      if (previewList) {
        if (targets.length === 0) {
          previewList.innerHTML = bulkMessageScope === 'checked'
            ? '<span style="color:#ff7b72;">No checked profiles currently visible on screen. Tick profiles on the dashboard, click "☑️ Check All", or switch to "All Visible on Screen".</span>'
            : '<span style="color:#ff7b72;">No profiles match your current screen filters.</span>';
        } else {
          previewList.innerHTML = targets
            .map((u, i) => `${i + 1}. @${escapeHtml(u.username)}${u.fullName ? ` (${escapeHtml(u.fullName)})` : ''}`)
            .join('<br>');
        }
      }
    }

    function insertMessageToken(token) {
      const ta = document.getElementById('bulkMessageTextarea');
      if (!ta) return;
      const start = ta.selectionStart || 0;
      const end = ta.selectionEnd || 0;
      const val = ta.value;
      ta.value = val.slice(0, start) + token + val.slice(end);
      ta.focus();
      const nextPos = start + token.length;
      ta.setSelectionRange(nextPos, nextPos);
      updateBulkMessagePreview();
    }

    function renderMessagePreviewText(template, target) {
      const uname = target ? String(target.username || '') : 'username';
      const full = target ? String(target.fullName || '').trim() : 'Alex Doe';
      const first = full ? full.split(' ').filter(Boolean)[0] : uname;
      let msg = String(template || '');
      if (msg.indexOf('{username}') !== -1) msg = msg.split('{username}').join(uname);
      if (msg.indexOf('{fullname}') !== -1) msg = msg.split('{fullname}').join(full || uname);
      if (msg.indexOf('{name}') !== -1) msg = msg.split('{name}').join(first);
      return msg;
    }

    function updateBulkMessagePreview() {
      const ta = document.getElementById('bulkMessageTextarea');
      const prevEl = document.getElementById('bmLivePreview');
      if (!ta || !prevEl) return;
      const raw = ta.value;
      if (!raw.trim()) {
        prevEl.innerText = 'Preview will appear here once you enter a message.';
        prevEl.style.color = '#8b949e';
      } else {
        const targets = getBulkMessageTargets();
        const sample = targets[0] || { username: 'example_user', fullName: 'Sample User' };
        prevEl.innerText = `Preview for @${sample.username}: "${renderMessagePreviewText(raw, sample)}"`;
        prevEl.style.color = '#c9d1d9';
      }
      updateBulkMessageScriptPreviewIfVisible();
    }

    function generateBulkMessageScript(targets, messageTemplate, speed, mode) {
      const normalizedTargets = (targets || []).map(t => ({
        username: String(t.username || ''),
        pk: String(t.pk || ''),
        fullName: String(t.fullName || '')
      })).filter(t => t.username);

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
    '<div id="iedm-log" style="height:95px; overflow-y:auto; background:#0d1117; border:1px solid #30363d; border-radius:6px; padding:6px 8px; font-family:monospace; font-size:11px; color:#8b949e; margin-bottom:10px; line-height:1.45; word-break:break-word;"></div>',
    '<div style="display:flex; gap:8px;">',
      '<button id="iedm-toggle-btn" style="flex:1; background:linear-gradient(45deg,#3897f0,#833ab4,#e1306c); color:white; border:none; border-radius:6px; padding:9px; font-weight:700; cursor:pointer; font-size:12px;">▶ Start DM Auto-Pilot</button>',
      '<button id="iedm-stop-btn" style="background:#21262d; color:#ff7b72; border:1px solid #30363d; border-radius:6px; padding:9px 14px; cursor:pointer; font-size:12px;">Stop</button>',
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

  if (previewEl) previewEl.innerText = 'Message: "' + messageTemplate + '"';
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
    try { return sessionStorage.getItem('www-claim-v2') || localStorage.getItem('www-claim-v2') || '0'; } catch(e) { return '0'; }
  }
  function getRolloutHash() {
    try {
      const html = document.documentElement.innerHTML;
      const m = html.match(/"rollout_hash":"([^"]+)"/) || html.match(/"rev":([0-9]+)/);
      return m ? m[1] : '1';
    } catch(e) { return '1'; }
  }
  function getDtsgToken() {
    try {
      const el = document.querySelector('input[name="fb_dtsg"]');
      if (el && el.value) return el.value;
      const html = document.documentElement.innerHTML;
      const idx = html.indexOf('DTSGInitialData');
      if (idx !== -1) {
        const m = html.slice(idx, idx + 220).match(/"token":"([^"]+)"/);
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
      countsText.innerText = sentCount + ' sent · ' + skippedCount + ' skipped (' + currentIndex + '/' + targets.length + ')';
    }
  }
  async function resolveUserPk(username, csrf) {
    const clean = stripAt(username).toLowerCase();
    if (!clean) return '';
    try {
      const res = await fetch('/api/v1/users/web_profile_info/?username=' + encodeURIComponent(clean), {
        credentials: 'include',
        headers: { 'x-csrftoken': csrf, 'x-ig-app-id': '936619743392459', 'x-asbd-id': '129477', 'x-requested-with': 'XMLHttpRequest' }
      });
      if (res.ok) {
        const d = await res.json();
        const u = d.data && d.data.user;
        if (u && (u.id || u.pk)) return String(u.id || u.pk);
      }
    } catch(e) {}
    return '';
  }
  async function sendDmViaApi(target, text, csrf) {
    const pk = target.pk || await resolveUserPk(target.username, csrf);
    if (!pk) return { fallbackToDom: true };
    target.pk = pk;
    const dtsg = getDtsgToken();
    const jazoest = getJazoest(dtsg || csrf);
    const clientCtx = String(Date.now()) + String(Math.floor(Math.random() * 900000 + 100000));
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
        headers: {
          'x-csrftoken': csrf,
          'x-instagram-ajax': getRolloutHash(),
          'x-ig-app-id': '936619743392459',
          'x-asbd-id': '129477',
          'x-ig-www-claim': getWwwClaim(),
          'x-requested-with': 'XMLHttpRequest',
          'content-type': 'application/x-www-form-urlencoded'
        },
        body: body.toString()
      });
      let raw = await res.text();
      if (raw.startsWith('for (;;);')) raw = raw.substring(9).trim();
      let data = null;
      try { data = JSON.parse(raw); } catch(e) {}
      if (res.status === 429 || (data && (data.message === 'feedback_required' || data.spam))) return { rateLimited: true };
      if (res.ok && data && data.status === 'ok' && (data.payload || data.item_id || data.thread_id)) return { success: true, via: 'api' };
      return { fallbackToDom: true };
    } catch(e) { return { fallbackToDom: true }; }
  }
  function openOrReuseDmWindow(initialUrl) {
    if (dmWin && !dmWin.closed) return dmWin;
    dmWin = window.open(initialUrl || 'https://www.instagram.com/direct/inbox/', 'ie_dm_worker', 'width=540,height=720,top=60,left=60');
    return dmWin;
  }
  function dismissDmPopups(doc) {
    if (!doc) return;
    try {
      for (const dlg of doc.querySelectorAll('div[role="dialog"]')) {
        if ((dlg.innerText || '').toLowerCase().includes('notification')) {
          const notNow = Array.from(dlg.querySelectorAll('button, div[role="button"]')).find(b => (b.innerText || '').trim().toLowerCase() === 'not now');
          if (notNow) notNow.click();
        }
      }
    } catch(e) {}
  }
  function findDmComposer(doc) {
    if (!doc) return null;
    return doc.querySelector('div[role="textbox"][contenteditable="true"][aria-label*="Message" i]') ||
           doc.querySelector('div[role="textbox"][contenteditable="true"][data-lexical-editor="true"]') ||
           doc.querySelector('div[role="textbox"][contenteditable="true"]') ||
           doc.querySelector('textarea[placeholder*="Message" i]');
  }
  function getComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return (el.value || '').trim();
    const zwsp = String.fromCharCode(8203);
    return (el.innerText || el.textContent || '').split(zwsp).join('').trim();
  }
  async function insertComposerText(win, doc, composer, value) {
    if (!composer) return false;
    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      composer.focus();
      composer.select();
      try { doc.execCommand('insertText', false, value); } catch(e) {}
      await sleep(80);
      if (composer.value !== value) {
        if (composer._valueTracker) composer._valueTracker.setValue('');
        const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value');
        if (setter && setter.set) setter.set.call(composer, value);
        else composer.value = value;
        composer.dispatchEvent(new win.InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: value }));
      }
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
        if (sel) { sel.removeAllRanges(); sel.addRange(clearRange); }
        try { doc.execCommand('delete', false, null); } catch(e) {}
        await sleep(80);
      }
      const range = doc.createRange();
      range.selectNodeContents(composer);
      range.collapse(false);
      if (sel) { sel.removeAllRanges(); sel.addRange(range); }
      try { doc.execCommand('insertText', false, value); } catch(e) {}
      await sleep(180);
      if (getComposerText(composer).length > 0) return true;
      composer.dispatchEvent(new win.InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: value }));
      await sleep(180);
      if (getComposerText(composer).length > 0) return true;
      try {
        const dt = new win.DataTransfer();
        dt.setData('text/plain', value);
        composer.dispatchEvent(new win.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
        await sleep(180);
      } catch(e) {}
      if (getComposerText(composer).length > 0) return true;
      composer.textContent = value;
      composer.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
      await sleep(100);
      return (getComposerText(composer).length > 0);
    } catch(e) { return false; }
  }
  async function sendDmViaDom(target, text) {
    const cleanUser = stripAt(target.username);
    const targetUrl = 'https://www.instagram.com/' + encodeURIComponent(cleanUser) + '/';
    const win = openOrReuseDmWindow(targetUrl);
    if (!win) return { needsWindow: true };
    try {
      if (!win.location.href.toLowerCase().includes('/' + cleanUser.toLowerCase())) win.location.href = targetUrl;
    } catch(e) { return { needsWindow: true }; }
    await sleep(1200);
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
          if (Date.now() - profileLoadedAt > 1200 && bodyTxt.includes("page isn't available")) return { skipped: true, message: 'Profile unavailable' };
          msgBtn = Array.from(doc.querySelectorAll('button, div[role="button"], a[role="link"]')).find(b => {
            if (b.closest('nav')) return false;
            const t = (b.innerText || '').trim().toLowerCase();
            return t === 'message' || t === 'send message';
          });
          if (msgBtn || Date.now() - profileLoadedAt > 3500) break;
        }
      } catch(e) {}
      await sleep(350);
    }
    if (!msgBtn) return { skipped: true, message: 'No Message button on profile' };
    msgBtn.click();
    const compStart = Date.now();
    let composer = null;
    while (Date.now() - compStart < 10000) {
      if (isPaused || isStopped) return { paused: true };
      if (win.closed) return { needsWindow: true };
      try {
        dismissDmPopups(win.document);
        composer = findDmComposer(win.document);
        if (composer) break;
      } catch(e) {}
      await sleep(300);
    }
    if (!composer) return { skipped: true, message: 'DM box did not open' };
    const doc = win.document;
    const inserted = await insertComposerText(win, doc, composer, text);
    if (!inserted) return { failed: true, message: 'Could not insert message text' };
    await sleep(500);
    const sendBtn = Array.from(doc.querySelectorAll('button, div[role="button"]')).find(el => {
      if (el.closest('nav') || el.getAttribute('aria-disabled') === 'true' || el.disabled) return false;
      const t = (el.innerText || '').trim().toLowerCase();
      return t === 'send' || (el.getAttribute('aria-label') || '').trim().toLowerCase() === 'send';
    });
    if (sendBtn) sendBtn.click();
    else composer.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    const vStart = Date.now();
    while (Date.now() - vStart < 4500) {
      if (getComposerText(composer) === '') return { success: true, via: 'dom' };
      await sleep(250);
    }
    return { failed: true, message: 'Could not confirm DM send' };
  }
  async function processNext() {
    if (isProcessing || isPaused || isStopped || currentIndex >= targets.length) return;
    isProcessing = true;
    try {
      const t = targets[currentIndex];
      const cleanUser = stripAt(t.username);
      const csrf = getCsrfToken();
      if (!csrf) { statusText.innerText = '❌ Please log in to instagram.com'; return; }
      const msgToSend = renderMessageForTarget(t);
      const activeMode = modeSelect ? modeSelect.value : deliveryMode;
      statusText.innerText = 'Messaging @' + cleanUser + ' (' + (currentIndex + 1) + '/' + targets.length + ')...';
      let res = activeMode === 'smart' ? await sendDmViaApi(t, msgToSend, csrf) : await sendDmViaDom(t, msgToSend);
      if (activeMode === 'smart' && res && res.fallbackToDom) res = await sendDmViaDom(t, msgToSend);
      if (res && res.paused) return;
      if (res && res.needsWindow) {
        isPaused = true;
        toggleBtn.innerText = '▶ Resume';
        guideMsg.style.display = 'block';
        statusText.innerText = '🪟 Click Open DM Helper Window above';
        return;
      }
      if (res && res.rateLimited) {
        statusText.innerText = '⚠️ Rate limited — cooling down 60s...';
        await sleep(60000);
        if (!isPaused && !isStopped) { isProcessing = false; processNext(); }
        return;
      }
      if (res && res.success) { sentCount++; sentList.push(cleanUser); guideMsg.style.display = 'none'; log('✓ @' + cleanUser + ': sent', '#3fb950'); }
      else if (res && res.skipped) { skippedCount++; skippedList.push(cleanUser); log('⏭ @' + cleanUser + ': ' + res.message, '#e3b341'); }
      else { failedCount++; failedList.push(cleanUser); log('✗ @' + cleanUser + ': ' + ((res && res.message) || 'failed'), '#ff7b72'); }
      currentIndex++;
      updateCounts();
      progBar.style.width = Math.round((currentIndex / targets.length) * 100) + '%';
      if (currentIndex < targets.length) {
        let remaining = Math.round(getDelay() / 1000);
        const timer = setInterval(() => {
          if (isPaused || isStopped) { clearInterval(timer); return; }
          remaining--;
          if (remaining > 0) substatusText.innerText = 'Next message in ' + remaining + 's...';
          else { clearInterval(timer); processNext(); }
        }, 1000);
      } else {
        statusText.innerText = '🎉 DM Queue Complete!';
        substatusText.innerText = sentCount + ' sent · ' + skippedCount + ' skipped · ' + failedCount + ' failed';
        toggleBtn.disabled = true;
      }
    } finally {
      isProcessing = false;
    }
  }
  if (openWinBtn) openWinBtn.onclick = () => {
    const firstUser = targets[currentIndex] ? stripAt(targets[currentIndex].username) : '';
    const w = openOrReuseDmWindow(firstUser ? ('https://www.instagram.com/' + encodeURIComponent(firstUser) + '/') : 'https://www.instagram.com/direct/inbox/');
    if (w) { guideMsg.style.display = 'none'; isPaused = false; toggleBtn.innerText = '⏸ Pause'; processNext(); }
  };
  toggleBtn.onclick = () => {
    if (toggleBtn.disabled) return;
    if (!hasStarted || isPaused) {
      hasStarted = true;
      isPaused = false;
      toggleBtn.innerText = '⏸ Pause';
      if ((modeSelect ? modeSelect.value : deliveryMode) === 'dom') {
        const firstUser = targets[currentIndex] ? stripAt(targets[currentIndex].username) : '';
        openOrReuseDmWindow(firstUser ? ('https://www.instagram.com/' + encodeURIComponent(firstUser) + '/') : 'https://www.instagram.com/direct/inbox/');
      }
      processNext();
    } else {
      isPaused = true;
      toggleBtn.innerText = '▶ Resume';
    }
  };
  stopBtn.onclick = () => { isStopped = true; isPaused = true; statusText.innerText = '🛑 Stopped'; toggleBtn.disabled = true; };
  closeBtn.onclick = () => { isStopped = true; isPaused = true; panel.remove(); };
})();`;
    }

    function buildCurrentBulkMessageScript() {
      const targets = getBulkMessageTargets();
      const ta = document.getElementById('bulkMessageTextarea');
      const msg = ta ? ta.value : '';
      const speed = document.getElementById('bulkMessageSpeed') ? document.getElementById('bulkMessageSpeed').value : 'normal';
      const mode = document.getElementById('bulkMessageMode') ? document.getElementById('bulkMessageMode').value : 'smart';
      return { targets, msg, script: generateBulkMessageScript(targets, msg, speed, mode) };
    }

    function updateBulkMessageScriptPreviewIfVisible() {
      const wrap = document.getElementById('bmScriptPreviewWrap');
      const previewTa = document.getElementById('bmScriptPreviewTextarea');
      if (!wrap || !previewTa || wrap.style.display === 'none') return;
      const { targets, msg, script } = buildCurrentBulkMessageScript();
      if (targets.length === 0) previewTa.value = '// Select at least 1 target profile first.';
      else if (!msg.trim()) previewTa.value = '// Enter a message in the text field above to generate the script.';
      else previewTa.value = script;
    }

    function toggleBulkMessageScriptPreview() {
      const wrap = document.getElementById('bmScriptPreviewWrap');
      const btn = document.getElementById('bmToggleScriptBtn');
      if (!wrap) return;
      const isHidden = wrap.style.display === 'none' || !wrap.style.display;
      wrap.style.display = isHidden ? 'block' : 'none';
      if (btn) btn.innerText = isHidden ? '🙈 Hide Script' : '👁️ Show Script';
      if (isHidden) updateBulkMessageScriptPreviewIfVisible();
    }

    function copyBulkMessageText() {
      const ta = document.getElementById('bulkMessageTextarea');
      const msg = ta ? ta.value : '';
      if (!msg.trim()) { alert('Please enter a message first.'); return; }
      navigator.clipboard.writeText(msg).then(() => showToast('Copied message text to clipboard!'));
    }

    function copyBulkMessageUsernames() {
      const targets = getBulkMessageTargets();
      if (targets.length === 0) { alert('No target profiles selected.'); return; }
      navigator.clipboard.writeText(targets.map(u => u.username).join('\n')).then(() => {
        showToast(`Copied ${targets.length} username(s) to clipboard!`);
      });
    }

    function copyBulkMessageScript() {
      const { targets, msg, script } = buildCurrentBulkMessageScript();
      if (targets.length === 0) {
        alert('No target profiles selected. Check at least one profile on screen or switch to "All Visible on Screen".');
        return;
      }
      if (!msg.trim()) {
        alert('Please enter the message you want to send in the text field.');
        const ta = document.getElementById('bulkMessageTextarea');
        if (ta) ta.focus();
        return;
      }
      navigator.clipboard.writeText(script).then(() => {
        showToast(`DM Auto-Pilot script copied for ${targets.length} profile(s)!`);
      }).catch(() => {
        const wrap = document.getElementById('bmScriptPreviewWrap');
        if (wrap) { wrap.style.display = 'block'; updateBulkMessageScriptPreviewIfVisible(); }
        prompt('Copy the DM Auto-Pilot script below:', script);
      });
    }

    // Keyboard shortcut: Spacebar opens next pending profile
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT' && document.activeElement.tagName !== 'TEXTAREA') {
        e.preventDefault();
        openNextSingle();
      }
    });

    syncMarkOnOpenUI();
    renderCards();
  </script>
</body>
</html>)RAW";

    // Write to target output path
    std::ofstream out(outputPath);
    if (!out.is_open()) {
        std::cerr << "Failed to write HTML report to " << outputPath << std::endl;
        return false;
    }
    out << html;
    out.close();

    // Also write to ../outputPath if running inside build subdirectory
    std::ofstream parentOut("../" + outputPath);
    if (parentOut.is_open()) {
        parentOut << html;
        parentOut.close();
    }

    return true;
}

bool HtmlReportGenerator::generateReport(const std::vector<InstagramUser>& nonFollowers,
                                        const std::string& outputPath) {
    AuditDataset dataset;
    dataset.notFollowingBack = nonFollowers;
    dataset.allFollowing = nonFollowers;
    return generateReport(dataset, outputPath);
}

void HtmlReportGenerator::openInBrowser(const std::string& filePath) {
#if defined(_WIN32)
    std::string cmd = "start \"\" \"" + filePath + "\"";
#elif defined(__APPLE__)
    std::string cmd = "open \"" + filePath + "\"";
#else
    std::string cmd = "xdg-open \"" + filePath + "\" 2>/dev/null &";
#endif
    std::cout << "Opening report in browser..." << std::endl;
    int res = std::system(cmd.c_str());
    (void)res;
}
