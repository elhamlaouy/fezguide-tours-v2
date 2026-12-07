# website-cms: a portable CMS skill for AI coding agents

This skill teaches an AI coding agent how to add a production-grade, owner-friendly CMS
to any website on Cloudflare (Workers + D1 + R2 + Images + Access). It was extracted from
a CMS that runs in production. It is plain Markdown, TypeScript and SQL, with no
agent-specific syntax, so Claude, Codex, Cursor, Gemini, Copilot or any other agent that
can read files can use it.

## Start here

Humans: read **`GETTING-STARTED.md`** first. It lists the accounts, tools and owner information you need, how to install the skill, and the prompt to paste to your agent.

Agents:

1. Read **`SKILL.md`**. It covers the architecture, the decisions to ask the owner, the
   11 phases with their gates, the non-negotiables, and which reference to open when.
2. Before each phase, open the matching file in `references/`.
3. Copy `templates/` into the project and adapt it (`templates/README.md`).
4. Before go-live, read `references/14-pitfalls-and-lessons.md`, then fill in
   `checklists/security.md` and `checklists/go-live.md` with evidence.

## Loading it in different agents

| Agent | How |
|---|---|
| Claude Code | Loaded automatically from `.claude/skills/website-cms/` in this repo. To use it in every project, copy the folder to `~/.claude/skills/website-cms/` |
| Claude.ai / Claude apps | Zip the folder (or use the packaged `.skill` file) and upload it under Settings → Capabilities → Skills |
| Codex / OpenAI agents | Add to the project's `AGENTS.md`: "For any CMS/admin/editable-content work, follow `.claude/skills/website-cms/SKILL.md` and its references." |
| Cursor | Add a rule (`.cursor/rules/cms.mdc`) with the same sentence, or `@`-mention `SKILL.md` in the chat |
| Gemini CLI | Add the sentence to `GEMINI.md`, or pass `SKILL.md` as context |
| GitHub Copilot | Add the sentence to `.github/copilot-instructions.md` |
| Any other agent | Give it `SKILL.md` first; it links everything else by relative path |

## Layout

```
website-cms/
├── SKILL.md                     entry point (workflow, gates, rules, file map)
├── README.md                    this file
├── GETTING-STARTED.md           prerequisites, install, first prompt, Cloudflare setup, owner guide
├── references/                  01–15: one topic each, read when its phase starts
├── templates/                   working code: migration, Worker, schema, SEO, editor client, tests, CI, wrangler.toml
└── checklists/                  security.md, go-live.md (fill in with evidence)
```

## What "done" looks like

The owner can sign in by email code on a phone. They can edit text in every language, swap
photos, change prices, add, hide or reorder sections and pages, preview, save a private
draft, publish, and roll back. Visitors get fast server-rendered pages with correct SEO.
Nothing unpublished is ever public. The free plan cannot be exhausted by accident.

## Verification status of this skill

- The templates typecheck under `tsc --strict`, and `templates/tests/cms-core.test.mjs`
  (8 contract tests) passes. Two of the tests were checked by breaking the guard they
  cover and watching them fail.
- The architecture, numbers and incidents come from a live production site.
- The templates have not been run on real Cloudflare as a standalone package. Run the local
  workerd and production checks in references/12 and references/13 for each new site.
