#!/usr/bin/env python3
"""Deploy this repo to the SAME Cloudflare Pages project (direct upload).

Used by .github/workflows/deploy.yml on every push to main. It deploys
index.html as / and reader.html as /reader to the existing project
`inec-election-documentary` (custom domain stelix.com.ng) — no new Pages
project is created and the domain is untouched.

Requires two repository secrets (GitHub repo Settings > Secrets):
  CLOUDFLARE_API_TOKEN   — an API token with Account > Cloudflare Pages > Edit
  CLOUDFLARE_ACCOUNT_ID  — the Cloudflare account id

Flow (proven 5-step direct upload):
 1. GET  /accounts/{id}/pages/projects/{project}/upload-token -> JWT
 2. POST /pages/assets/check-missing {"hashes": [...]}
 3. POST /pages/assets/upload [{key, value: base64, metadata:{contentType}, base64:true}]
 4. POST /pages/assets/upsert-hashes {"hashes": [...]}
 5. POST /accounts/{id}/pages/projects/{project}/deployments (multipart manifest + branch)

Hash: blake3(base64(file bytes) + extension-no-dot).hex()[:32]
"""
import base64, json, mimetypes, os, sys, urllib.request, urllib.error, uuid

import blake3

API = "https://api.cloudflare.com/client/v4"
ACCT = os.environ["CLOUDFLARE_ACCOUNT_ID"]
TOKEN = os.environ["CLOUDFLARE_API_TOKEN"]
PROJECT = "inec-election-documentary"
ROOT = os.path.dirname(os.path.abspath(__file__))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a):
        raise RuntimeError("redirect refused")


def call_api(path, method="GET", data=None, token=None):
    body = json.dumps(data).encode() if data is not None else None
    req = urllib.request.Request(API + path, data=body, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(req, timeout=180) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        try:
            d = json.loads(e.read().decode(errors="replace"))
        except Exception:
            d = {"error": "http error"}
        return e.code, d


def cf_hash(data: bytes, rel_path: str) -> str:
    ext = os.path.splitext(rel_path)[1][1:]
    b64 = base64.b64encode(data)
    return blake3.blake3(b64 + ext.encode("ascii")).hexdigest()[:32]


def main():
    files = []
    for rel, full in [("/index.html", os.path.join(ROOT, "index.html")),
                      ("/reader.html", os.path.join(ROOT, "reader.html"))]:
        data = open(full, "rb").read()
        files.append((rel, cf_hash(data, rel), data))
    print(f"files: {len(files)}")
    for rel, h, data in files:
        print(f"  {rel} {h} {len(data)}b")

    s, d = call_api(f"/accounts/{ACCT}/pages/projects/{PROJECT}/upload-token", "GET", token=TOKEN)
    if s != 200:
        s, d = call_api(f"/accounts/{ACCT}/pages/projects/{PROJECT}/upload-token", "POST", {}, token=TOKEN)
    jwt = (d.get("result") or {}).get("jwt")
    if not jwt:
        raise SystemExit(f"no JWT from upload-token: {s} {json.dumps(d)[:300]}")

    hashes = [h for _, h, _ in files]
    s, d = call_api("/pages/assets/check-missing", "POST", {"hashes": hashes}, token=jwt)
    print("check-missing:", s, json.dumps(d)[:300])
    missing = set(d.get("result", hashes) if s == 200 else hashes)
    by_hash = {h: (rel, data) for rel, h, data in files}
    payload = []
    for h in missing:
        rel, data = by_hash[h]
        ctype, _ = mimetypes.guess_type(rel)
        payload.append({"key": h, "value": base64.b64encode(data).decode(),
                        "metadata": {"contentType": ctype or "application/octet-stream"},
                        "base64": True})
    if payload:
        s, d = call_api("/pages/assets/upload", "POST", payload, token=jwt)
        print("upload:", s, json.dumps(d)[:500])
        if s not in (200, 201):
            raise SystemExit("asset upload failed")
    else:
        print("upload: nothing missing")
    s, d = call_api("/pages/assets/upsert-hashes", "POST", {"hashes": hashes}, token=jwt)
    print("upsert-hashes:", s, json.dumps(d)[:300])

    manifest = {rel: h for rel, h, _ in files}
    boundary = "----stelixdoc" + uuid.uuid4().hex
    parts = []
    parts.append(b"--" + boundary.encode() +
                 b'\r\nContent-Disposition: form-data; name="manifest"\r\nContent-Type: application/json\r\n\r\n' +
                 json.dumps(manifest).encode() + b"\r\n")
    parts.append(b"--" + boundary.encode() +
                 b'\r\nContent-Disposition: form-data; name="branch"\r\n\r\nmain\r\n')
    parts.append(b"--" + boundary.encode() + b"--\r\n")
    req = urllib.request.Request(API + f"/accounts/{ACCT}/pages/projects/{PROJECT}/deployments",
                                 data=b"".join(parts), method="POST")
    req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
    req.add_header("Authorization", "Bearer " + TOKEN)
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(req, timeout=180) as resp:
            s, d = resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        s = e.code
        try:
            d = json.loads(e.read().decode(errors="replace"))
        except Exception:
            d = {"error": "http error"}
    print("deployment:", s, json.dumps(d)[:500])
    res = d.get("result") or {}
    print("url:", res.get("url"), "| id:", res.get("id"))
    if s not in (200, 201) or not res.get("url"):
        raise SystemExit("deployment create failed")
    print("DONE", res.get("url"))


if __name__ == "__main__":
    main()
