# Getting started: everything you need to use the website-cms skill

## 1. What you need before starting

### Accounts (all have free tiers)
| Account | Why | Notes |
|---|---|---|
| Cloudflare | Hosts the site, database (D1), photo storage (R2), image processing, editor login (Access) | R2 asks for a payment method even on the free tier: confirm with the site owner |
| GitHub | Stores the code; deploys automatically on every push to `main` | |
| Domain name | The public address (e.g. `example.com`) | Move its DNS to Cloudflare (free) |

### On your computer (or the AI agent's environment)
- Node.js 22.5 or newer (`node --version`)
- Git
- Wrangler, the Cloudflare CLI, installed per project: `npm i -D wrangler`
- An AI coding agent: Claude Code, Codex, Cursor, Gemini CLI, Copilot, or similar

### Information to collect from the site owner (the agent will ask for these)
- [ ] Emails of the people allowed to edit (owner plus one backup)
- [ ] Languages of the site, and which one is the main one
- [ ] The domain, and whether `www.` should redirect to it
- [ ] Optional: an editor-only address such as `app.example.com`
- [ ] What the owner must be able to change (texts, photos, prices, pages, menu, colours...)
- [ ] Whether the current design must stay exactly as it is (usually yes)
- [ ] Agreement on Cloudflare billing for R2 (free tier, card on file)

## 2. Install the skill

| Tool | How |
|---|---|
| Claude app (claude.ai / desktop) | Settings → Capabilities → Skills → upload `website-cms.skill` |
| Claude Code, one project | Unzip into `<project>/.claude/skills/website-cms/` |
| Claude Code, all projects | Unzip into `~/.claude/skills/website-cms/` |
| Codex | Unzip into the project, then add the line below to `AGENTS.md` |
| Cursor | Unzip into the project, then add the line below to `.cursor/rules/cms.mdc` |
| Gemini CLI | Unzip into the project, then add the line below to `GEMINI.md` |
| GitHub Copilot | Unzip into the project, then add the line below to `.github/copilot-instructions.md` |

The line to add for non-Claude agents:

> For any CMS, admin, editor or editable-content work, follow `.claude/skills/website-cms/SKILL.md` and the files it links to.

`website-cms.skill` is an ordinary zip file. Rename it to `.zip` if your system will not open it.

## 3. Start the work: paste this to your agent

> Use the website-cms skill to add a CMS to this website.
> Owner/editor emails: ___ . Languages: ___ (main: ___). Domain: ___ .
> Editable: all texts, photos, prices, SEO, menu/footer, page sections and new pages.
> Keep the current design exactly as it is.
> Start with Phase 0 (inventory and coverage matrix) and show it to me before writing code.
> Work phase by phase, run the tests at each gate, and tell me plainly what is verified and what is not.

## 4. Cloudflare setup the agent will walk you through

Some steps need you in the Cloudflare dashboard. The agent cannot do these unless it has API access:

1. **API token** (My Profile → API Tokens → Create): permissions *Workers Scripts: Edit*, *D1: Edit*,
   *Workers R2 Storage: Edit*, *Account Settings: Read*. Save it as the GitHub secret
   `CLOUDFLARE_API_TOKEN`. Save your account ID as `CLOUDFLARE_ACCOUNT_ID`.
2. **Create the resources**. The agent runs:
   `npx wrangler d1 create <site>-cms` and `npx wrangler r2 bucket create <site>-cms-media`
   (plus `-preview` copies of both).
3. **Zero Trust → Access → Applications → Add (self-hosted)**:
   - Protect `example.com/admin*` and `example.com/api/admin*`, plus the same paths on every
     other hostname you use (www, `app.`, workers.dev).
   - Policy: *Allow*, include the editor emails, login method *One-time PIN* (email code).
   - Copy the **Application Audience (AUD) tag** and the team domain into `wrangler.toml`.
4. **Workers → your Worker → Settings → Domains**: attach the domain once everything is
   verified.

## 5. Day-to-day use for the owner (give them this)

1. Open `https://example.com/admin` and enter your email. Type the code you receive.
2. Choose a page, click a section in the preview, and edit it. Use the language tabs for translations.
3. **Save draft**: private, visitors don't see it.
4. **Publish**: check the "what changed" list, then confirm. The site updates right away.
5. Made a mistake? **History** → pick an earlier version → **Restore**.
6. Photos: **Upload**, add a description (alt text) in each language, then choose the photo.

## 6. What is in the package

```
website-cms/
├── GETTING-STARTED.md   this file
├── README.md            overview and how each AI agent loads the skill
├── SKILL.md             the agent's playbook (phases, gates, rules)
├── references/          15 detailed chapters
├── templates/           code to copy (server, database, schema, SEO, editor helpers, tests, CI, config)
└── checklists/          security and go-live checklists
```

## 7. Honest limits

- The templates typecheck and their 8 tests pass. They have not been deployed as a standalone
  package: each new site still needs the local and production checks in `references/12` and
  `references/13`.
- The visual page renderer and the editor screens are built per site from `references/07` and
  `references/09`, not copied, because they depend on the design.
- Bookings, payments and contact-form submissions are out of scope. Use a separate service.
