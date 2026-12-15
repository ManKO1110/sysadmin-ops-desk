# SysAdmin Ops Desk — Agent Entry Instructions

This file is automatically loaded by Local Agents and Cloud Agents.

1. **Before starting work in any new session**, read:
   - `.agent/rules/project-rules.md` (mandatory technical & security constraints)
   - `docs/CONVERSATION_CONTEXT.md` (full architecture, user preferences, settled/rejected decisions, and release history)
2. **After every project update**, always:
   - Run `node tests/smoke-test.js` and ensure all checks pass (`exit code 0`).
   - Update `docs/CONVERSATION_CONTEXT.md` (and `README.md` if modules/layout changed).
   - Commit locally (and tag if version bumped) and push to GitHub (`git push origin master --tags`), unless the user explicitly asks not to push.
