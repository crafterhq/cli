# AGENTS.md: Crafter Game Server Starter

Instructions for AI coding agents and people working on this theme. Read this file before you change anything.

This is a Crafter theme v2 for game server stores (Minecraft, Rust, FiveM, Roblox and other games): player sign-in,
server list, ranks and cosmetics, chest, vote, punishments, forum and Discord. It is built on the shared Crafter
starter core, so the layout, cart, product pages, account, order result and language/currency selectors work the
same way as in every Crafter starter.

Docs: https://docs.crafter.net.tr/en/developers/themes (theme v2), https://docs.crafter.net.tr/en/developers/themes/cli (CLI),
https://docs.crafter.net.tr/en/developers/sdk (browser SDK). A short link list is in `llms.txt`.

## Commands

```bash
crafter theme check                  # must pass with 0 errors and 0 warnings before every push
crafter theme dev --open             # live preview of your private development theme on your store
crafter theme push --theme development
crafter theme publish --theme <id>   # make a theme live on your store (needs the themes:publish scope)
crafter publish                      # submit a new version to the Crafter marketplace (when your CLI supports it)
```

Run `crafter theme check --fail-level warning` in CI.

## Structure

```
layout/theme.liquid          page shell: header group, {{ content_for_layout }}, footer group (do not remove
                             {{ content_for_header }}: it adds SEO tags and the Crafter SDK)
templates/*.json             pages built from sections (index, store, cart, chest, vote, punishments, profile …)
templates/order-complete.json   /order/complete, the page buyers return to after payment
sections/*.liquid            sections: Liquid + {% schema %} (settings, blocks, presets)
sections/header-group.json   header and footer section groups (menu links live here)
sections/footer-group.json
snippets/*.liquid            shared pieces: money, price, date, product-card, buy-button, icon, auth-providers …
assets/theme.css, theme.js   shared core styles and behaviour; assets/games.js: chest, vote, Minecraft account
config/settings_schema.json  global settings (colors, fonts, spacing) and theme_info (name, version)
locales/en.default.json      storefront texts, English is the default and must stay complete
locales/<lang>.json          the same keys in 20 more languages (tr, de, fr, es, it, pt-BR, nl, pl, ru, uk, ar,
                             ja, ko, zh-CN, sv, cs, ro, id, vi, az)
locales/*.schema.json        texts of the theme editor (section names, setting labels)
schemas/                     JSON Schema for {% schema %}, templates/section groups and settings_schema.json
listing/                     marketplace listing (Markdown + screenshots), CHANGELOG.md: release notes
```

`README.md`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`, `llms.txt`, `listing/` and `schemas/` are in `.crafterignore`
and are not uploaded to stores.

### Pages and their data

| Page | Template | Section | Liquid objects |
|---|---|---|---|
| `/` | `index` | hero, server-list, server-status (addable anywhere), rank-tiers (ranks, cosmetics), stats, community-goal, top-donators, recent-payments, latest-posts, discord-widget, faq | `catalog` (`catalog.servers`: `status`, `players`, `max_players`, `map`, `version`, `join_url`, `copy_text`, `show_status`), `website.stats`, `stats`, `community`, `posts` |
| `/store`, `/store/<server>`, `/products/<p>` | `store`, `store/server`, `store/product` | main-store, main-server, main-product | `catalog`, `server`, `categories`, `product` (`product.upgrade`, `product.tier_group`), `product.variables` (#689) |
| `/cart` | `cart` | main-cart | `cart`, `item.upgrade`, `item.variables`, `item.variable_issues` (#689) (checkout is a link to `/checkout?purpose=cart`) |
| `/order/complete` | `order-complete` | main-order-complete | `order_result` |
| `/auth` | `auth` | main-auth (+ snippet auth-providers) | `auth.providers`, `auth.active_providers`, `auth.error`, `auth.status` |
| `/profile` | `profile` | main-profile, player-account | `customer`, `customer.minecraft`, `profileUser` |
| `/chest` | `chest` | main-chest | `chestItems` |
| `/vote` | `vote` | main-vote | `voteProviders` |
| `/punishments` | `punishments` | main-punishments | `punishments.punishments`, `punishments.pagination` |
| `/forum/…`, `/posts/…`, `/help/…` | forum, posts, help templates | core sections | `forumCategories`, `posts`, `helpCenter` … |

Account data export: main-profile shows a "Download your data" link (`account.data_export`) to
`{{ customer.data_export_url }}` (the GDPR export page, `/profile/data-export`) only when the storefront sets it. Keep
the link on the account page and keep the `if`; do not build your own export or print other customer data for it.

Community (#691): the `community-goal`, `top-donators` and `recent-payments` sections read `community.goals`,
`community.top_donators` and `community.recent_payments` (amounts in the store currency through `| money`, `amount` nil
unless the store shows amounts, `name` nil means "Anonymous"). Names, goal titles and item names are buyer or store
text: never `| raw`. main-profile links to `{{ customer.community_settings_url }}` (hide my name) when it is set.

Use only objects the storefront provides (see the theme v2 docs and the comment at the top of each section). Do not
invent objects or fields; if something is missing, leave it out and note it.

## Sections and blocks

- One file per section type: `sections/<type>.liquid`. The `{% schema %}` JSON must validate against
  `schemas/section.schema.json`. Settings are read as `section.settings.<id>`, blocks as `section.blocks`.
- Put `{{ block.crafter_attributes }}` on the root element of every block so the editor can select it.
- Every schema text is a translation key: `"label": "t:sections.<type>.settings.<id>.label"` in
  `locales/en.default.schema.json` (and the other `*.schema.json` files). Reusing an existing label key is fine.
- Default content in templates, presets and schema `default` values is a key from `locales/<lang>.json`:
  `"heading": "t:content.games.ranks_heading"`. The store owner can overwrite it in the editor.
- Picker settings (`product`, `category`, `server`, `page`) arrive as objects: `section.settings.category.products`.
- New page: add `templates/<name>.json` with the storefront's template name. New section: add the file, its schema
  keys in all `*.schema.json` files and, if needed, a template entry.

## Hard rules

1. **No hardcoded text.** Every visible string, `alt`, `aria-label`, `title` and `placeholder` comes from
   `{{ 'key' | t }}`. JavaScript writes no text: it reads strings from `data-*` attributes or the
   `#theme-strings` block in the layout. `crafter theme check` reports `hardcoded_text`.
2. **Keep `locales/en.default.json` complete** and add every new key to all locale files (storefront and schema).
   Never remove a supported language.
3. **Money only through filters.** Print amounts with `{% render 'money', amount: x %}` / `{% render 'price' %}`
   (`money`, `money_with_currency`, `store_money` for balances). Never write currency symbols, `toFixed` or Intl
   formatting.
4. **Dates through `{% render 'date', value: x %}`**: the format comes from the locale (`formats.date`).
5. **Never touch checkout and never collect card data.** The cart links to `/checkout?purpose=cart`; payment happens
   on the hosted checkout. No payment forms, no card fields, no custom checkout JS, no `| locale_url` on `/checkout`.
   The account page's balance top-up button links to `/checkout?purpose=balance` (`data-checkout="balance"`); keep it
   that way. Creator codes and gift cards are entered on the hosted checkout, not in the theme.
6. **Use the Crafter SDK** (`window.Crafter`, added by the storefront) for cart, chest, vote and licenses. Do not
   store the cart in `localStorage` and do not load the SDK yourself.
7. **Output is escaped.** `{{ x }}` escapes HTML. Use `| raw` only for HTML the store owner wrote (richtext/html
   settings) and `| lexical_html` for rich content (`product.description`). Never `| raw` customer data.
8. **No game logos or trademarked artwork.** Use your own images and the icon snippet. Provider buttons use text;
   only the Microsoft sign-in button uses the Microsoft mark, as Microsoft's sign-in guidelines require.
9. Scripts only from Crafter or the allowed CDNs (cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com); no secrets in
   the theme; links are relative (`{{ '/store' | locale_url }}`).
10. Keep the design tokens (`--color-*`, `--font-*`, `--radius*`, `--space-section`) as they are; add new ones if
    needed.

## Before you publish

- `crafter theme check` passes with no errors and no warnings.
- New keys are in every `locales/*.json` and `locales/*.schema.json` file.
- `config/settings_schema.json` → `theme_version` and `CHANGELOG.md` are updated (semantic versioning; a published
  version never changes).
- `listing/en.md` is up to date (and `listing/<lang>.md` if you keep translations); screenshots in
  `listing/screenshots/` (1–8, the first one is the cover).
