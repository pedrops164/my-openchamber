# Claude quota

## Ownership

This folder owns Claude credential discovery, OAuth usage parsing and the
credential-scoped rate-limit cache. `limit-resets.ts` shapes the account's
limit resets from the reset list payload and holds the Claude Code client name
that only the reset list read and the claim send; the VS Code extension host
imports it too. `limit-reset-claim.ts` reads that list for the `limit-resets`
route and spends one reset for the `limit-reset/use` route. The usage read in
`index.ts` never sends the Claude Code name. The quota registry and shared formatters
belong to the parent module. Its Claude semantics are documented in
`../../DOCUMENTATION.md`.

## Invariants

- Nothing is read until OpenCode has an active `anthropic`, `claude`,
  `claude-agent` or `claude-code` credential or environment key. Without one
  the provider is not configured, for the default and an explicit home alike.
- Without an explicit Claude home, credential discovery checks the macOS
  Keychain, the Claude Code credentials file, OpenCode credentials and the
  environment in that order. An explicit home checks only that home's Keychain
  entry and credentials file.
- Every Claude Code home the OpenCode Claude Agent provider is configured with
  (`providers.claude-agent.settings.configDir`, a path or a list, then each
  model's own `settings.configDir`) is read as its own account, in that order
  and without repeats. A leading `~/` expands to the home directory and each
  path is resolved, as OpenCode does, so the Keychain service suffix matches the
  one Claude Code wrote. The default `~/.claude` reads as no explicit home, as
  OpenCode drops it, and takes its account name from `~/.claude.json`. With
  configured homes the `CLAUDE_CONFIG_DIR` setting is not read, because Claude
  Agent sets that variable from its own config. Without any, the single-home
  behaviour below is unchanged.
- With two or more homes the result lists `accounts`, one reading per home with
  its account name (the `oauthAccount.emailAddress` in the home's
  `.claude.json`, else the path), plan and whether it is the active one. The
  active account and the top-level reading are the home OpenCode last ran Claude
  Agent on (its `last-account` record, read from the OpenCode database
  read-only) when that reading succeeded, else the first home that answered,
  else that same home or the first one; the top-level `ok`, `usage` and error
  always come from one reading. Each home keeps its own
  cached reading and rate-limit cooldown, so one account's expiry or 429 never
  shows on, or hides, another.
- With two or more homes, the account whose credential is the one the limit
  reset list and claim use (`readClaudeCredentialContext`, the same lookup as
  `limit-reset-claim.ts`) carries `limitResets: true`, matched by credential
  fingerprint. Work Status offers resets only under that account, so a reset
  button never sits on one account while spending another's. When no home
  holds that credential, no account carries it and no reset is offered.
- Credentials are read-only. Expiry is epoch milliseconds when reported, and
  absent refresh tokens, expiry and subscription labels remain null.
- Keychain and file JSON are unchecked external values. Object checks accept
  arrays, matching the shared `asObject` helper. Individual fields still pass
  through the shared string and timestamp validators.
- The Keychain wins over the credentials file because Claude Code leaves stale
  credentials files on macOS.
- The expanded account reader accepts a direct stored OAuth token. It never
  invokes credential discovery or selects a Claude Code home on behalf of a row.

## Decisions

### Why usage fields remain unknown until read

The HTTP response is unchecked JSON. The object parser accepts arrays and
leaves every field unknown, matching the shared object check without promising
an API schema. The limits parser checks only that the value is an array;
individual entries and fields are validated when read.

### Why cached usage belongs to a credential fingerprint

The last successful payload survives Anthropic rate limiting, but a hash of
both tokens keeps another account from receiving those values. The cooldown
belongs to the access token and is shared with the expanded account read
(`../../utils/cooldown.js`), so refreshed credentials can be tried immediately.

Only the selected OpenCode credential carries its stored account label. Local
Claude Code credentials and environment tokens name their source without
borrowing the active OpenCode account label or making a separate profile read.

### Why a denied usage request differs from expiry

A valid `claude setup-token` token lacks `user:profile` and receives 403 from
`https://api.anthropic.com/api/oauth/usage`. Signing in again cannot add that
scope to a setup token, so the error names Claude Code's `/login` instead.

### Why one Claude result with accounts and not one provider per account

The provider list, the user's selection of providers, logos and the VS Code
bridge all key on the provider id. Accounts inside the one `claude` result keep
every one of those unchanged; clients that do not read `accounts` see the first
home exactly as before, and the compact usage list draws one group per account.

### Why OpenCode's `last-account` and not the first configured home

Claude Agent starts on the first home but moves a session to the next one when a
limit is reached and remembers the winner, so the first home can be the one no
session is using. The record is OpenCode's own state, read-only; when it cannot
be read the first account that answered stands in. The key is the plugin
storage key OpenCode 2.4 writes (`plugin:` plus the UTF-16 hex of
`opencode.provider.claude-agent`, then `:last-account`).
