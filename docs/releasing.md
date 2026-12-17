# Releasing

A release is a `vX.Y.Z` GitHub release on `main`; publishing it deploys
production (README → **Deployment**). The About window links each build to its
release page, so the notes are what users read: write them for people using
the explorer, not for developers.

## Version number

- **Patch** (`v2.1.1`): fixes and maintenance only.
- **Minor** (`v2.2.0`): anything a user can see or do that they couldn't before.
- **Major** (`v3.0.0`): a rebuild, or a change that breaks existing share
  links, API queries or download requests.

## Steps

1. Merge `development-v2` into `main` with a `Release: …` PR and wait for the
   staging deployment of the merge commit to succeed.
2. Generate the change list from merged PRs:

   ```bash
   PREV=v2.2.0 NEXT=v2.3.0
   gh api repos/cioos-siooc/explore-cioos/releases/generate-notes \
     -f tag_name=$NEXT -f target_commitish=main -f previous_tag_name=$PREV \
     --jq .body > changes.md
   ```

3. Write `notes.md` from the template below, pasting `changes.md` inside the
   `<details>` block.
4. Publish:

   ```bash
   gh release create $NEXT --target main --title $NEXT --notes-file notes.md
   ```

## Template

```markdown
# CIOOS Data Explorer vX.Y.Z

<!-- Major releases only: one paragraph on what the release is. -->

## Highlights

### <Area>

- <What a user now sees or can do, in one or two sentences.>

### Maintenance

- <Deployment, dependency and reliability work, one line each.>

<details>
<summary>All changes</summary>

<generated change list>

</details>
```

A patch release replaces `## Highlights` and its `###` areas with `## Fixes`
and `## Maintenance`.

## Writing the highlights

- Group by what the user touches (Map, Sharing, Downloads, Data sources, Data
  preview, Reliability), most visible first; `Maintenance` comes last.
- Describe the behaviour, not the code: "Share links are much shorter", not
  "refactor URL serialization". No PR numbers, commit types or file names.
- Fixes say what works now: "Opening a dataset … now shows an empty record
  list instead of an error."
- Leave out changes users can't notice unless they affect operators
  (deployment, harvesting, configuration); those go under `Maintenance`.
- Keep the `Release: …` merge PRs in the generated list; don't hand-edit it.
