# Stelix Documentary — The Scrutiny Dossier

**Nigeria's Elections. The Evidence. The Truth.**

An investigative documentary on Nigeria's electoral process: the controversies of
the 2023 presidential election and the challenges facing the 2027 general
elections. Live at **https://stelix.com.ng/** (also
https://inec-election-documentary.pages.dev/).

## What's in this repo

- `index.html` — the documentary site (Stelix Documentary / The Scrutiny
  Dossier). Chapters cover the 2023 election, BVAS and IReV, the rigging record,
  Tinubu's promises vs delivery, the voter register, governors, violence, the
  Playbook, decentralisation, the forensic annexes and the tribunal judgments.
  Every chapter ends with a "Sources & proof" list. Proven, alleged and
  unverified claims are kept strictly separate.
- `reader.html` — the Election Result Reader, served at `/reader`. Photograph a
  Form EC8A, check the figures against the photo, and add the polling unit to
  the live tally. Manual entry is primary; an AI image scan (via the backend
  vision model) is optional and always labelled AI-read. A polling unit cannot
  be entered twice.
- `worker/` — reference copy of the backend Cloudflare Worker
  (`scrutiny-api`) and its `wrangler.toml`. The Worker serves the site
  settings, the hidden admin, the free-model list, AI analysis, the vision
  scan and the shared tally, backed by a Cloudflare D1 database.

## Hosting

The Pages project is connected to this GitHub repo: **every push to `main` auto-deploys** to the live site.

> How auto-deploy works here: Cloudflare does not allow a Direct Upload
> Pages project to be converted to a Git-connected project in place, so this
> repo deploys the *same* project via GitHub Actions instead. `deploy.py`
> (in this repo) runs the proven direct-upload flow against the existing
> project `inec-election-documentary` — no new Pages project is created and
> the custom domain `stelix.com.ng` is untouched.
>
> One-time setup (2 steps, in the GitHub web UI):
> 1. Move `workflows/deploy.yml` to `.github/workflows/deploy.yml`
>    (the API used to upload files cannot write into `.github/workflows`
>    directly, so the file is stored at `workflows/deploy.yml` — move it
>    once and it will run on every push).
> 2. Add two repository secrets (Settings > Secrets and variables >
>    Actions): `CLOUDFLARE_API_TOKEN` (an API token with Account >
>    Cloudflare Pages > Edit — create it at
>    https://dash.cloudflare.com/profile/api-tokens) and
>    `CLOUDFLARE_ACCOUNT_ID` (your Cloudflare account id).
>
> After that, every push to `main` deploys automatically.

## Backend — no secrets in this repo

The backend is the `scrutiny-api` Cloudflare Worker plus a D1 database
(`scrutiny-db`). The OpenRouter API key lives **only as a Worker secret**
(`OPENROUTER_API_KEY`) set server-side in Cloudflare — it is never in this
repo, never in the frontend code, and never sent to a browser. The frontend
calls the Worker; the Worker calls OpenRouter.

To deploy the Worker yourself:

```bash
cd worker
npx wrangler deploy
# then set the secret (never commit it):
npx wrangler secret put OPENROUTER_API_KEY
```

## Admin

The admin portal is hidden: it is not linked anywhere on the public site. It
opens only at `/#admin` on the live site, with a password set by the owner on
first setup. It manages site settings, the OpenRouter model choices, AI
analysis, content sections, security, and a realtime visitors page.
