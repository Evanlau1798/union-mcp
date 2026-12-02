# On-Demand Skill Reading and Refresh

#### Selection and Sources

The skill catalog exposes only stable ID, name, description, source, scope, locator, and revision. When the user specifies a skill or the task genuinely matches its description, read the complete `SKILL.md` first, then read only the references listed in it that apply to the current task. Seeing a keyword match does not mean every candidate must be read; never inject hundreds of skill bodies into every context.

Stable IDs include source-distinguishing identity. When names collide, show both sources and the precedence rule rather than treating same-name skills as the same file. Resolve relative references from that skill's own root; never guess local paths from a cloud HOME or the current `cwd`. If a revision or hash mismatches, refresh the original file rather than filling the gap with a same-name body from another source.

The new host implements its own thin metadata, frontmatter, and native filesystem loader while preserving existing `SKILL.md` format, sources, on-demand body reading, and refresh capabilities. PI's skill design serves as a reference only; do not depend on its `loadSkills()`, `loadSkillsFromDir()`, context helpers, package manager, or executable extensions. Index refresh reads only files and metadata within authorized scope without installing packages or executing extensions. The fact that PI's `DefaultResourceLoader.reload` also loads packages and extensions is precisely why the full loader is not adopted here.[P4][] [P5][]

#### Full Bodies and Dynamic Updates

Read every required document continuously from its initial cursor to EOF; if a revision changes mid-pagination, invalidate existing coverage for that document and read the complete new revision. Refreshing skill metadata, loading skill bodies, and installing skills are three distinct operations.

Adding or removing skills may rebuild the catalog. Changes to unused skills should not invalidate unrelated work; changes to a selected skill, its required references, applicable project rules, or capability guides make the affected readiness stale so the updated body must be read before starting new operations. Implementations must not rely on `mtime` alone to assume content is unchanged.

`refresh` never executes skill scripts, installs dependencies, edits `SKILL.md`, or appends "learned lessons." Ordinary task completion requires no learning-review tool and enforces no mandatory skill-maintenance step. If the user separately asks to author or edit a skill, treat that as a distinct file task with an explicit target; this guide never implicitly authorizes it.

[P4]: https://github.com/earendil-works/pi/blob/de5344be516d160ba7d54ecb79abe37bd55cc8dc/packages/coding-agent/docs/skills.md
[P5]: https://github.com/earendil-works/pi/blob/de5344be516d160ba7d54ecb79abe37bd55cc8dc/packages/coding-agent/src/core/resource-loader.ts
