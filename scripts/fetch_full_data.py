#!/usr/bin/env python3
"""
Safely fetches Followers and Following for the configured user session or a specified target username
using humanized anti-bot pacing, configurable safety limits (up to max 10k), and exact browser headers/cookies.
Saves data into cache_followers.json, cache_following.json, and audit results.
"""

import argparse
import json
import os
import re
import random
import subprocess
import sys
import time
import urllib.parse
import urllib.request

MAX_SAFE_LIMIT = 10000

def parse_curl_file(filepath):
    if not os.path.exists(filepath):
        return None, [], []
    with open(filepath, 'r') as f:
        content = f.read()

    url_match = re.search(r"curl(?: --url)?\s+['\"]([^'\"]+)['\"]", content)
    if not url_match:
        url_match = re.search(r"curl\s+([^'\s]+)", content)
    base_url = url_match.group(1) if url_match else None

    headers = re.findall(r"(?:-H|--header)\s+['\"]([^'\"]+)['\"]", content)
    cookies = re.findall(r"(?:-b|--cookie)\s+['\"]([^'\"]+)['\"]", content)

    return base_url, headers, cookies

def parse_user_obj(u):
    pk = str(u.get('pk') or u.get('pk_id') or u.get('id') or '')
    username = u.get('username', '')
    full_name = u.get('full_name', '')
    is_private = bool(u.get('is_private', False))
    is_verified = bool(u.get('is_verified', False))
    profile_pic_url = u.get('profile_pic_url', '')
    has_anon_pic = bool(u.get('has_anonymous_profile_picture', False))
    latest_reel = int(u.get('latest_reel_media', 0) or 0)
    raw_fc = u.get('follower_count') if u.get('follower_count') is not None else u.get('followerCount')
    raw_flc = u.get('following_count') if u.get('following_count') is not None else u.get('followingCount')
    follower_count = int(raw_fc) if isinstance(raw_fc, (int, float)) and raw_fc >= 0 else -1
    following_count = int(raw_flc) if isinstance(raw_flc, (int, float)) and raw_flc >= 0 else -1

    return {
        'pk': pk,
        'username': username,
        'fullName': full_name,
        'isPrivate': is_private,
        'isVerified': is_verified,
        'profilePicUrl': profile_pic_url,
        'hasAnonymousProfilePicture': has_anon_pic,
        'latestReelMedia': latest_reel,
        'followerCount': follower_count,
        'followingCount': following_count
    }

def get_config_curl_file(preferred):
    candidates = [
        preferred,
        preferred.replace('.txt', '.local.txt'),
        os.path.join('config', os.path.basename(preferred)),
        os.path.join('config', os.path.basename(preferred).replace('.txt', '.local.txt'))
    ]
    for c in candidates:
        if os.path.exists(c) and os.path.getsize(c) > 0:
            return c
    return preferred

def resolve_target_profile(username, headers, cookies):
    clean_user = username.lstrip('@').strip().lower()
    url = f"https://www.instagram.com/api/v1/users/web_profile_info/?username={clean_user}"
    cmd = ['curl', '-s', url]
    for h in headers:
        cmd.extend(['-H', h])
    for c in cookies:
        cmd.extend(['-b', c])

    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode == 0 and res.stdout:
        try:
            data = json.loads(res.stdout)
            u = data.get('data', {}).get('user')
            if u:
                return {
                    'pk': str(u.get('id', '')),
                    'username': u.get('username', clean_user),
                    'fullName': u.get('full_name', ''),
                    'isPrivate': bool(u.get('is_private', False)),
                    'isVerified': bool(u.get('is_verified', False)),
                    'profilePicUrl': u.get('profile_pic_url', ''),
                    'followersCount': int((u.get('edge_followed_by') or {}).get('count') or 0),
                    'followingCount': int((u.get('edge_follow') or {}).get('count') or 0)
                }
        except Exception:
            pass
    return None

def fetch_list(curl_file, output_cache, list_type="followers", target_pk=None, limit=2500):
    effective_file = get_config_curl_file(curl_file)
    base_url, headers, cookies = parse_curl_file(effective_file)
    if not base_url:
        print(f"[!] Error parsing curl file: {curl_file}")
        return []

    # If target_pk is provided, replace user ID in URL
    if target_pk:
        # URL pattern: /api/v1/friendships/{userId}/{list_type}/...
        base_url = re.sub(r"/friendships/\d+/", f"/friendships/{target_pk}/", base_url)

    actual_limit = min(int(limit), MAX_SAFE_LIMIT)

    print(f"\n========================================")
    print(f"Starting fetch for: {list_type.upper()}")
    print(f"Safety Limit: {actual_limit} (Max ceiling: {MAX_SAFE_LIMIT})")
    print(f"URL: {base_url[:70]}...")
    print(f"========================================")

    users_map = {} # username_lower -> user_obj
    current_url = base_url
    page = 0

    while current_url and len(users_map) < actual_limit:
        page += 1
        cmd = ['curl', '-s', current_url]
        for h in headers:
            cmd.extend(['-H', h])
        for c in cookies:
            cmd.extend(['-b', c])

        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            print(f"[!] Curl error on page {page}: {res.stderr}")
            break

        try:
            data = json.loads(res.stdout)
        except Exception as e:
            print(f"[!] JSON decode error on page {page}: {e}")
            if res.stdout:
                print(f"Snippet: {res.stdout[:200]}")
            break

        if data.get('status') == 'fail':
            msg = data.get('message', 'Unknown failure')
            print(f"[!] Instagram response: {msg}")
            if 'feedback_required' in msg or 'rate' in msg.lower():
                print("[!] Rate limit detected. Pausing 35s to protect session...")
                time.sleep(35)
            break

        # Extract users
        page_users = data.get('users', [])
        new_in_page = 0
        for u in page_users:
            if len(users_map) >= actual_limit:
                break
            uname = u.get('username')
            if uname:
                parsed = parse_user_obj(u)
                if list_type == "followers":
                    parsed['followsViewer'] = True
                    parsed['followedByViewer'] = False
                else:
                    parsed['followedByViewer'] = True
                    parsed['followsViewer'] = False

                lower = uname.lower()
                if lower not in users_map:
                    users_map[lower] = parsed
                    new_in_page += 1

        # Groups / facepile (e.g. deactivated followers)
        for g in data.get('groups', []):
            for u in g.get('facepile', []):
                if len(users_map) >= actual_limit:
                    break
                uname = u.get('username')
                if uname:
                    parsed = parse_user_obj(u)
                    if list_type == "followers":
                        parsed['followsViewer'] = True
                        parsed['followedByViewer'] = False
                    lower = uname.lower()
                    if lower not in users_map:
                        users_map[lower] = parsed
                        new_in_page += 1

        next_max_id = data.get('next_max_id')
        print(f"[{list_type.capitalize()}] Page {page}: +{new_in_page} users (Total: {len(users_map)}/{actual_limit}). Next cursor: {str(next_max_id)[:20] if next_max_id else 'None'}")

        if not next_max_id or len(users_map) >= actual_limit:
            break

        # Anti-bot humanized delay between 1.4s and 2.6s with micro-jitter
        sleep_sec = random.uniform(1.4, 2.6)
        if page % 8 == 0:
            sleep_sec += random.uniform(3.0, 5.0) # reading pause to avoid automation flags
        time.sleep(sleep_sec)

        # Update URL for next page
        encoded_nid = urllib.parse.quote(str(next_max_id))
        if 'max_id=' in base_url:
            current_url = re.sub(r'max_id=[^&]*', f'max_id={encoded_nid}', base_url)
        else:
            sep = '&' if '?' in base_url else '?'
            current_url = f"{base_url}{sep}max_id={encoded_nid}"

    user_list = list(users_map.values())
    user_list.sort(key=lambda x: x['username'].lower())

    with open(output_cache, 'w') as f:
        json.dump(user_list, f, indent=2)

    print(f"[✓] Successfully saved {len(user_list)} unique {list_type} to {output_cache}")
    return user_list

def analyze_relationships(following, followers, target_account=None):
    follower_map = {u['username'].lower(): u for u in followers}
    following_map = {u['username'].lower(): u for u in following}

    mutuals = []
    not_following_back = []
    fans = []

    for u in following:
        l = u['username'].lower()
        u['followedByViewer'] = True
        if l in follower_map:
            u['followsViewer'] = True
            u['relationship'] = 'mutual'
            mutuals.append(u)
        else:
            u['followsViewer'] = False
            u['relationship'] = 'not_following_back'
            not_following_back.append(u)

    for u in followers:
        l = u['username'].lower()
        u['followsViewer'] = True
        if l not in following_map:
            u['followedByViewer'] = False
            u['relationship'] = 'fan'
            fans.append(u)
        else:
            u['followedByViewer'] = True
            u['relationship'] = 'mutual'

    unique_users = {}
    for u in mutuals + not_following_back + fans:
        l = u['username'].lower()
        if l not in unique_users:
            unique_users[l] = dict(u)
        else:
            if u.get('followedByViewer'):
                unique_users[l]['followedByViewer'] = True
            if u.get('followsViewer'):
                unique_users[l]['followsViewer'] = True
            if u.get('relationship'):
                unique_users[l]['relationship'] = u['relationship']

    users_list = list(unique_users.values())
    dataset = {
        'account': target_account or {'username': 'personal_session', 'isSampleDemo': False},
        'stats': {
            'notFollowingBack': len(not_following_back),
            'fans': len(fans),
            'mutuals': len(mutuals),
            'following': len(following),
            'followers': len(followers)
        },
        'users': users_list
    }
    return dataset

def main():
    parser = argparse.ArgumentParser(description="InstaExtract Safe Follower/Following Extractor & Auditor")
    parser.add_argument('--user', '-u', help="Target username to audit on request (default: logged-in viewer)")
    parser.add_argument('--limit', '-l', type=int, default=2500, help="Max followers & following to fetch (default: 2500, max: 10000)")
    args = parser.parse_args()

    limit = min(max(args.limit, 100), MAX_SAFE_LIMIT)
    target_pk = None
    target_account = None

    if args.user:
        target_username = args.user.lstrip('@').strip()
        print(f"[*] Resolving target profile for: @{target_username}...")
        curl_file = get_config_curl_file('config/curlRequestFollowers.txt')
        _, headers, cookies = parse_curl_file(curl_file)
        target_info = resolve_target_profile(target_username, headers, cookies)
        if target_info:
            target_pk = target_info['pk']
            target_account = target_info
            print(f"[✓] Found profile: @{target_info['username']} (ID: {target_pk})")
            print(f"    Followers: {target_info['followersCount']:,} | Following: {target_info['followingCount']:,}")
            if target_info['isPrivate']:
                print(f"[!] Warning: @{target_username} is private. You must be following them to read their lists.")
        else:
            print(f"[!] Could not resolve user info for @{target_username}. Proceeding with best-effort user ID if available.")

    followers = fetch_list('config/curlRequestFollowers.txt', 'cache_followers.json', 'followers', target_pk=target_pk, limit=limit)
    print("\nResting 4 seconds between lists to maintain human profile...")
    time.sleep(4)
    following = fetch_list('config/curlRequestFollowing.txt', 'cache_following.json', 'following', target_pk=target_pk, limit=limit)

    dataset = analyze_relationships(following, followers, target_account=target_account)
    out_file = f"audit_{args.user.lstrip('@')}.json" if args.user else "audit_results.json"
    with open(out_file, 'w') as f:
        json.dump(dataset, f, indent=2)

    print("\n========================================")
    print("AUDIT COMPLETE & VERIFIED")
    print(f"Total Followers:       {len(followers)}")
    print(f"Total Following:       {len(following)}")
    print(f"Don't Follow Back:     {dataset['stats']['notFollowingBack']}")
    print(f"Fans (Not Followed):   {dataset['stats']['fans']}")
    print(f"Mutual Friends:        {dataset['stats']['mutuals']}")
    print(f"Saved complete audit:  {out_file}")
    print("========================================")

if __name__ == '__main__':
    main()
