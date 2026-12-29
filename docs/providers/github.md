# GitHub Provider

Use GitHub for the **Building** card when you want the least extra setup.

## Public Repos

Use `mode: "public"` to show the latest public repo owned by `username`.
Forks and archived repos are skipped by default.

```ts
githubSource({
  username: "deveshsangwan",
  ...(process.env.GITHUB_TOKEN && { token: process.env.GITHUB_TOKEN }),
  mode: "public",
  excludeRepos: ["old-demo", "deveshsangwan/test-repo"],
  includeForks: false,
  includeArchived: false
});
```

Public mode calls GitHub's owner repo listing and only considers public repos
owned by `username`. It does not include organization, member, or collaborator
repos.

## Allowlisted Repos

Use the default allowlist mode when you want to choose exactly which repos can
appear, or when you want to safely display a private repo with a public label.
Use `"repo"` for a repo under `username` or `"owner/repo"` for a different owner.
Empty segments and extra slashes cause a configuration error.
For public allowlisted repositories, the card's `repo` keeps the configured
owner and name across GitHub redirects. The default title and link follow the
renamed repository. This lets the same allowlist reuse the card during an outage.

```ts
githubSource({
  username: "deveshsangwan",
  ...(process.env.GITHUB_TOKEN && { token: process.env.GITHUB_TOKEN }),
  repos: [
    "portfolio-presence",
    {
      name: "investment-sync",
      label: "Investment Sync"
    }
  ]
});
```

## Privacy

Public mode only considers public repos owned by `username`. Allowlist mode
only considers repos listed in `repos`. Private repos are skipped unless
`allowPrivate: true` is set in allowlist mode. Private cards omit the repository
name, GitHub URL and description. Their title defaults to `Private project`.
Supply a public `label` and optional `href` to customize the card.

When GitHub reports that a previously public allowlisted repository is
private, the refresh retires its public recovery card even if another
request fails or optional fields are malformed. A 404 also retires the
matching public card because GitHub can hide private repositories from
unauthorized callers. Public mode retires recovery when a completed listing
has no eligible repository. A failed request alone still permits recovery.

A delayed public response cannot republish a retired card. A cache hit does
not contact GitHub. Clear the cache after changing visibility if the update
must take effect immediately.

GitHub must report the repository's visibility. Public mode skips malformed
rows. Allowlist mode treats a malformed response as a failed request and
continues with other usable repositories.

## Recommended Cache

GitHub activity does not need to be fetched on every request. A snapshot TTL of
15 to 60 minutes is usually enough for a portfolio.
