# How the knowledge base works

The knowledge base is the project's memory. Claude starts every session knowing nothing about
what was learned last week, so anything worth knowing twice gets written here.

## What goes here, and what does not

| It is ... | It goes in |
|---|---|
| A quirk, a gotcha, a recipe, a reason for odd-looking code | here, `.claude/knowledge/` |
| A hard rule you would reject a change over | `.claude/rules/` (with a `paths:` filter if it is about one area) |
| How we work, the stack, the commands | `CLAUDE.md` |
| Something only true for this one task | the plan file in `.claude/plans/`, nowhere permanent |

Do not write down what the code or git history already says plainly. Write what someone would
otherwise have to rediscover the hard way.

## Folders

- `codebase/` - how a part of the code really behaves, and the traps in it
- `debugging/` - how a problem was found, and how to find the next one faster
- `environment/` - local setup, tools, config, deploy quirks
- `decisions/` - why something was done a certain way, and what was ruled out

Create a folder the first time you need it.

## Entry format

File name: `<folder>/<short-kebab-name>.md`

```markdown
# <Title that says the fact, not the topic>

**When this matters:** <the situation where someone needs this>

<The fact, explained plainly. What happens, why, and what to do about it.>

**How we found out:** <task, bug or date, and how it was confirmed>
```

Then add one line to `INDEX.md` under the matching heading:
`- [Title](folder/file.md) - one sentence saying when this matters.`

## Keeping it healthy

- One fact per entry. Update an existing entry rather than adding a near-duplicate.
- When an entry turns out to be wrong, fix it or delete it, and fix its `INDEX.md` line too.
- When an entry has become a rule everyone must follow, move it to `.claude/rules/` and delete it here.
