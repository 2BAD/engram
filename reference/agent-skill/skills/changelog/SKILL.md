---
name: changelog
description: Add an entry to CHANGELOG.md for a change. Use when the user asks to record, log or note a change in the changelog.
---

# Changelog entries

Edit `CHANGELOG.md` in the project root. Follow these rules exactly:

1. Put every new entry under `## [Unreleased]`. Never create a version heading.
2. Group entries under `### Added`, `### Changed`, `### Fixed` or `### Removed` inside `## [Unreleased]`, in that order.
   Create the heading if it is missing. Bug fixes go under `### Fixed`.
3. One entry is one line: `- ` followed by a lowercase description of what changed for users.
4. When the user mentions an issue number, end the entry with the reference in parentheses, for example `(#41)`.
5. No trailing period.
6. Change nothing else in the file.
