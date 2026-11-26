## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues (`raytone-lab/codesphere-user`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.

## Engineering boundaries

Before changing behaviour in this repo, read:

- **`GLOSSARY.md`** — glossary (Tenant vs Workspace, Product modes, key domains, verification axes)
- **`docs/adr/`** — hard-to-reverse decisions (runtime plane, billing ownership, tenant scope, keys, catalog, provisioning)
- **`README.md`** — runtime ownership and how to run/build
- **`docs/architecture-and-business-requirements.zh-CN.md`** — broader architecture narrative (cite; do not duplicate into this file)

This monorepo is the **user portal + user API facade** only. Do not add billing DB access, admin plane routes, or gateway inference handlers here.
