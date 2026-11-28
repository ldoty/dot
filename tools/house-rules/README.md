# House rules

`https://house-rules.dot-y.co/` · permission group **`family_house_rules`** · table `family-house-rules`

Bastion’s and Tempi’s star jars, for the house rules on the fridge. Each day earns a star on its own at
midnight (home time) unless an admin marks **No star today** (with an optional note saying why). **Star now**
puts today’s star in early (it’s still one a day) and floats down from the top of the screen in a bubble, shedding
glitter, and bursts into the jar. **Spend stars** takes some out for what the note says (the Star Shop).
**Remove a star** takes one out, and **Edit count** sets the jar to any number: both are corrections.
**Undo today** clears today’s mark. Below the jars, a month calendar shows each kid’s days, the notes, what
was spent and on what, edits, and how the month compares with the one before.

Everyone in `family_house_rules` is an admin (Luke, Amber, Amanda). A view-only group can come later.

## Rows

One row per kid, `pk = TOOL`, `sk = JAR#<kid>`: `{ kid, name, start, days, notes, removedOn, adjustOn, spentOn, rev, updatedAt, updatedBy }`.
`days` maps a date to `"star"` or `"none"` (unmarked days have no entry), `notes` maps a held-back date to its note,
`removedOn` a date to how many stars came out that day, `adjustOn` a date to the net change from edits, and
`spentOn` a date to `[{ count, note }]`. Nothing writes stars on a schedule: the count is every day from `start`
to yesterday not marked `"none"`, plus today if `"star"`, minus what was removed and spent, plus edits (floored at 0). So the
one-a-day limit holds by construction and a missed run can’t cost a star. A jar starts (`start`) the first time
anyone opens the page. Writes carry the row’s `rev`; a stale one gets 409 with the current jar. The kids are
`KIDS` in `api/api.mjs`.

| Folder | What |
|---|---|
| `web/` | The page. Plain HTML, signs in with `family-auth.js` |
| `api/` | Lambda handler. `verify-token.mjs` links to `platform/api/` and is bundled at deploy |
| `infra/` | OpenTofu root (state key `tools/house-rules/terraform.tfstate`) |
| `scripts/` | Seeds, migrations, one-offs for this tool |
| `tests/` | `*.test.mjs` run in `npm test`; `*.live.mjs` run in `npm run test:live` |

## Deploy

```sh
cd tools/house-rules/infra && tofu init && tofu apply
cd ../../../platform/core && tofu apply          # picks up this tool's home page tile (and its jar icon)
aws cognito-idp admin-add-user-to-group --profile ldoty --user-pool-id <pool> --username <sub> --group-name family_house_rules
npm run test:live
```

Access is checked four times: Cognito won't issue a token unless the user is in `family_house_rules`,
API Gateway only accepts this tool's tokens, the Lambda re-verifies the token itself, and its
IAM role can only reach this tool's table.
