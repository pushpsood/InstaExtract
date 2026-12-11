#!/usr/bin/env python3
"""
Builds web/auditor.min.js, web/bookmarklet.txt, and web/auditor_bundle.js from web/auditor.js.
"""

import os
import subprocess
import urllib.parse
import json

def main():
    auditor_js = os.path.join('web', 'auditor.js')
    auditor_min = os.path.join('web', 'auditor.min.js')
    bookmarklet_txt = os.path.join('web', 'bookmarklet.txt')
    bundle_js = os.path.join('web', 'auditor_bundle.js')

    print("[*] Minifying auditor.js with terser...")
    res = subprocess.run(['npx', '--yes', 'terser', auditor_js, '-c', '-m', '--output', auditor_min], capture_output=True, text=True)
    if res.returncode != 0:
        print(f"[!] Terser error: {res.stderr}")
        return

    with open(auditor_min, 'r') as f:
        minified_code = f.read().strip()

    print(f"[✓] Minified auditor.min.js size: {len(minified_code):,} bytes")

    # Bookmarklet URL
    bookmarklet_url = "javascript:" + urllib.parse.quote(minified_code)
    with open(bookmarklet_txt, 'w') as f:
        f.write(bookmarklet_url)
    print(f"[✓] Generated bookmarklet.txt: {len(bookmarklet_url):,} bytes")

    # Generate bundle.js
    escaped_min = json.dumps(minified_code)
    escaped_bm = json.dumps(bookmarklet_url)

    bundle_content = f"""// Generated InstaExtract Auditor Bundle
window.INSTA_AUDITOR_SCRIPT = {escaped_min};
window.INSTA_BOOKMARKLET_URL = {escaped_bm};

/**
 * Generate a standalone in-browser console script tailored to audit a specific profile on request
 * with anti-bot safety limits (max 10k).
 */
window.generateCustomProfileAuditScript = function(targetUsername, limit) {{
  const cleanUser = String(targetUsername || '').replace(/^@+/, '').trim();
  const safeLimit = Math.min(Math.max(parseInt(limit || 2500, 10), 100), 10000);
  const config = JSON.stringify({{ targetUser: cleanUser, limit: safeLimit }});
  return `window.INSTA_AUDIT_CONFIG = ${{config}};\\n` + window.INSTA_AUDITOR_SCRIPT;
}};

/**
 * Generate an on-demand bookmarklet URL tailored to audit a specific profile.
 */
window.generateCustomProfileBookmarklet = function(targetUsername, limit) {{
  const script = window.generateCustomProfileAuditScript(targetUsername, limit);
  return 'javascript:' + encodeURIComponent(script);
}};
"""

    with open(bundle_js, 'w') as f:
        f.write(bundle_content)
    print(f"[✓] Generated auditor_bundle.js: {len(bundle_content):,} bytes")

if __name__ == '__main__':
    main()
