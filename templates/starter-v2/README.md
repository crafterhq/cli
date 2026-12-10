# Crafter Starter v2

A neutral starter theme that uses every feature of the theme v2 engine (#225) and the theme editor (#226) at least once. It has two goals:

1. The team tests the engine and the editor end to end with this theme.
2. New themes (#227, #264, #265) start from this theme: `crafter theme init <folder> --v2`.

The theme will be updated continuously. When a new v2 feature is added, use it in this theme and add it to the list below.

## Quick start

```bash
crafter theme init my-theme --v2         # copies this template
cd my-theme
crafter theme check                      # checks Liquid, schemas, JSON templates and locale files
crafter login
crafter theme dev --store <store> --open    # live preview on a hidden development theme (http://127.0.0.1:9292)
```

To push to a development store:

```bash
crafter theme push --theme development   # development theme visible only to you
crafter theme open --theme development   # open in the editor (section/block editing)
```

Pushing to the live theme (`--allow-live`) is not needed for this theme. To pull changes made in the editor back into code: `crafter theme pull --theme development --only "templates/*.json" --only "sections/*.json"`.

`README.md` is not pushed (`.crafterignore`).

## Feature list

| v2 feature | Where |
|---|---|
| Theme identity (`theme_info`: name, version, author, support address) | First block of `config/settings_schema.json` (same as Shopify) |
| Section-based theme (v2) | Inferred from the template files: sections if `templates/*.json` exist, otherwise `.liquid`. `crafter-manifest.json` is optional; its `themeVersion` is kept only for compatibility with the current engine |
| Output escaping on, `\| raw` only for store-owner HTML | `sections/rich-text.liquid`, `custom-html.liquid`, `main-page.liquid`; customer data (username, forum) is escaped: `main-profile.liquid`, `main-forum-topic.liquid` |
| Trusted engine HTML (`content_for_header`, `content_for_layout`, `block.crafter_attributes`, `lexical_html`) | `layout/theme.liquid`, block loops, `main-article.liquid` |
| `{% sections 'group' %}` section groups | `layout/theme.liquid` → `sections/header-group.json`, `sections/footer-group.json` |
| `{% section 'type' %}` static section (data: section group with the same name → first preset → defaults) | `layout/theme.liquid` → `sections/cookie-banner.liquid` |
| `{% schema %}`: `name`, `settings`, `blocks`, `max_blocks`, `limit`, `presets`, `tag`, `class` | `sections/header.liquid` (tag, class, limit, block limit), `hero.liquid` (tag, class, max_blocks, preset settings + blocks), `footer.liquid` (4 block types, per-type limit), `main-product.liquid` (limit: 1 blocks) |
| All setting types | text, textarea, number, range, checkbox, select, radio, color, url, image_picker, video_url, richtext, inline_richtext, html, font, product, category, server, page, header, paragraph. Examples: `hero.liquid` (font, inline_richtext, radio, color, image_picker, range), `video.liquid` (video_url), `custom-html.liquid` (html, number, paragraph), `featured-products.liquid` (product, category), `main-store.liquid` (server), `footer.liquid` (page, header, richtext) |
| Blocks and `block.crafter_attributes` | `hero`, `header`, `footer`, `multicolumn`, `faq`, `main-product` |
| Disabled section and disabled block (`disabled: true`) | `templates/index.json` (`trailer`, `faq.q3`), `sections/header-group.json` (`discord`) |
| Pickers as data objects (#433): `product`, `category`, `server`, `page` (the engine also resolves `product_list`, `post`, `category_picker`); `category.products`, `product.url`, `category.url`, `page.url` | `featured-products.liquid` (selected category + highlighted product), `main-store.liquid` (featured server), `footer.liquid` (`page_link` block) |
| `catalog` (the store's product, category, server, page and post lists; loaded when read) | `main-store.liquid` (categories in a store without servers), `featured-products.liquid` and `latest-posts.liquid` (fallback list) |
| Server-side search (`search.terms`, `search.performed`, `search.results_count`, `search.products`, `search.posts`) | `main-search.liquid` (no JS needed) |
| Turnstile (`website.turnstile_site_key`) | `snippets/turnstile.liquid` → `main-auth.liquid`, `main-password.liquid` |
| Real statistics (`stats.totalMembers`, `stats.serverCount`; values without data are hidden) | `stats.liquid` |
| Community data (#691): `community.goals[]` (`title`, `description`, `period`, `target_amount`, `progress`, `remaining`, `percent`, `reached`, `reached_at`, `cycle_start`, `cycle_end`), `community.top_donators[]` (`rank`, `name`, `anonymous`, `amount`), `community.recent_payments[]` (`name`, `anonymous`, `amount`, `items[]`, `at`), `community.currency`, `community.available`; loaded when read, amounts in the store currency (`\| money` converts), `amount` nil unless the store shows amounts, `name` nil = anonymous | `community-goal.liquid` (progress bar with `role="progressbar"`), `top-donators.liquid`, `recent-payments.liquid` (relative time) |
| Community privacy link (`customer.community_settings_url`, /profile/community: hide my name from top donators and recent payments) | `main-profile.liquid` |
| `section.index`, `section.id`, `section.location` | `hero.liquid` (`h1` and priority image when it is the first section), `announcement-bar.liquid` (dismiss by id), `header.liquid` (sticky only inside a group) |
| JSON templates | `templates/*.json` (table below) |
| `.liquid` template (when there is no JSON in v2) | `templates/errors/500.liquid` |
| `page.<suffix>` template | `templates/page.contact.json`, `page.wide.json`, `page.faq.json` (page template suffixes `contact`, `wide`, `faq`; chosen per page in the panel, #679) |
| Same section, different settings in two templates | `main-password` → `templates/auth/password/forgot.json`, `reset.json` |
| Section rendering endpoint (`?section_id=`) | `main-category.liquid` filter + `assets/theme.js` (`renderSection`) |
| Locale files (default en + 20 languages), `\| t` | `locales/en.default.json`, `locales/<lang>.json` (en, tr, de, fr, es, it, pt-BR, nl, pl, ru, uk, ar, ja, ko, zh-CN, sv, cs, ro, id, vi, az); all UI text (no hardcoded text in Liquid, `crafter theme check` → `hardcoded_text`) |
| JS strings | `layout/theme.liquid` → `<script type="application/json" id="theme-strings">`; `assets/theme.js` writes no text of its own and reads it from here |
| Default content translations (`"t:content.…"` setting values, #442) | `templates/*.json`, `sections/*-group.json`, presets and schema `default`s; strings in `locales/<lang>.json` → `content` (21 languages). The storefront resolves them in the visitor's language; text written by the store owner stays as is |
| Schema translations (`t:` keys) | `locales/en.default.schema.json`, `locales/<lang>.schema.json` (same 21 languages); every `{% schema %}` and `config/settings_schema.json` |
| Global settings → design tokens | `config/settings_schema.json` → `snippets/design-tokens.liquid` |
| Light / dark theme | `appearance.color_scheme` setting, `colors_dark.*` tokens, `data-theme-toggle` |
| Money formatting in one place | `snippets/money.liquid` (the theme never writes `₺`; `crafter theme check` warns) |
| `{% crafter_badge %}` | `sections/footer.liquid` |
| Tier upgrades (#688): "Upgrade for X", higher tier owned, tier ladder, cart "Upgrade from" | `snippets/price.liquid`, `snippets/buy-button.liquid`, `snippets/tier-ladder.liquid` (`product.upgrade`, `product.tier_group`), `sections/main-cart.liquid` (`item.upgrade`) |
| App blocks (`@app`, #410, #679) | `sections/apps.liquid` (a section for app blocks on any template), `main-product.liquid` and `main-page.liquid` accept `{ "type": "@app" }`; the loop renders `{% when '@app' %}<div class="app-block" {{ block.crafter_attributes }}>{{ block.content }}</div>` |
| Sign-in / sign-up / password screens | `main-auth.liquid` (social login, #381 Microsoft slot), `main-password.liquid` |
| Staff applications (`/applications`) | `sections/main-applications.liquid`, `main-application.liquid`; sent by `assets/theme.js` (`data-content-form="application"`) to `POST /api/storefront/v1/staff-forms/<id>/apply` |
| Forum posting (new topic, reply) | `sections/main-forum-new.liquid`, `main-forum-topic.liquid`; `data-content-form="forum-topic"` / `"forum-reply"` |
| Redeem a code | `sections/main-profile.liquid` (`show_redeem`), `data-content-form="redeem"` → `POST /api/storefront/v1/redeem-codes/use` |
| Product facts (subscription period, duration, gift card, download, license) | `snippets/product-facts.liquid` (block `facts` of `main-product`), `snippets/price.liquid` (billing period) |
| Plan-gated menu links (`website.features`) | `snippets/feature-key.liquid` → `header.liquid`, `footer.liquid` (`data-crafter-feature`) |
| Product variables (#689) | `snippets/product-variables.liquid` in the buy buttons block of `main-product.liquid`; cart lines in `main-cart.liquid`; see "Product variables" |

### Templates

| Template | Path | Section |
|---|---|---|
| `index` | `/` | hero, stats, community-goal, top-donators, recent-payments (hidden while empty), featured-products, multicolumn, image-with-text, latest-posts, video (disabled), faq |
| `store` | `/store` | main-store, multicolumn |
| `store/server` | `/store/<server>` | main-server |
| `store/category` | `/store/<server>/<category>` | main-category (filter, sort) |
| `store/product` | `/store/<server>/<category>/<product>` | main-product (blocks), faq |
| `cart` | `/cart` → `/checkout` | main-cart |
| `page`, `page.contact`, `page.wide`, `page.faq` | `/<page>` | main-page (+ multicolumn on contact, faq on faq) |
| `profile` | `/profile`, `/profile/<name>` | main-profile |
| `account/orders` | `/account/orders` (`?cursor=` for older orders) | main-account-orders |
| `account/order` | `/account/orders/<id>` | main-account-order |
| `auth` | `/auth`, `/auth/sign-in`, `/auth/sign-up`, `/login`, `/register` | main-auth |
| `auth/password/forgot`, `auth/password/reset` | `/auth/password/...` | main-password |
| `search` | `/search?q=` | main-search |
| `posts`, `posts/post` | `/posts`, `/posts/<slug>` | main-blog, main-article, latest-posts |
| `forum`, `forum/category`, `forum/topic` | `/forum/...` | main-forum, main-forum-category, main-forum-topic |
| `help`, `help/category` | `/help`, `/help/category/<id>` | main-help, rich-text, main-help-category |
| `support`, `support/new`, `support/ticket` | `/support`, `/support/new`, `/support/<id>` | main-support, main-support-new, main-support-ticket |
| `errors/404`, `errors/maintenance` | — | main-message |
| `errors/500` | — | `.liquid` template |

| `applications`, `applications/detail` | `/applications`, `/applications/<form>` | main-applications, main-application (staff application forms, `staff_applications` plan feature) |
| `forum/new` | `/forum/new?category=<id>` | main-forum-new (new topic; replies are on `main-forum-topic`) |

Storefront pages without a template in this core: `vote`, `chest`, `licenses`, `punishments` (provided by the game and digital starters), `gift` (chest gifting needs a recipient lookup the storefront does not expose), `leaderboards` (no public statistics endpoint yet), `vote/provider`, `help/article` (articles are listed inline on `help/category`), `profile/settings`. If there is no file for these paths, the storefront shows the 404 template.

## Product variables (#689)

Store owners can ask the buyer for values on the product page (player name, region, add-ons); the values are placed
into the delivery commands as `%var:<key>%`. The storefront validates them again on the cart and at checkout (it is
authoritative); the theme only renders the inputs, checks them with the same rules for quick feedback and sends them as
the cart line's `options`.

| Object | Fields |
|---|---|
| `product.variables[]` | `key`, `input_name` (the option key to post), `label`, `type` (`text`, `number`, `select`, `checkbox`), `required`, `description`, `pattern`, `min_length`, `max_length` (text), `min`, `max`, `integer`, `step` (number), `options[]` with `value`, `label`, `price_delta` (select), `price_delta` (checkbox) |
| `cart.items[].variables[]` | `key`, `label`, `type`, `value`, `display` (the option label for a dropdown), `price_delta` |
| `cart.items[].variable_issues[]` | `key`, `label`, `reason` (`required`, `unknown`, `type`, `pattern`, `unsafe`, `too_short`, `too_long`, `too_small`, `too_large`, `option`) |

- Price deltas are store-currency amounts added to one unit (`{{ option.price_delta | money }}` converts them); the cart
  prices (`item.final_price`, `item.line_price`) already include them.
- Text values are one word: letters, digits, `_ . -`, no spaces, at most 64 characters (a merchant pattern can only
  narrow it). Checkbox values are `"true"` / `"false"`.
- Lines of one product with different values are separate cart lines with their own `item.key`; change them by key. One
  order can contain only one set of values per product (the checkout refuses two different sets).
- A product with variables shows a "Choose options" link instead of the add button outside the product page
  (`snippets/buy-button.liquid` without `variables_form`).
- Live price: when a product's variables have price deltas, the product page price follows the chosen options.
  `snippets/price.liquid` (size `large`) marks the price with `data-live-price="<product id>"` and the store-currency
  unit it was built from (`data-price`, plus `data-price-compare` for a discount or sale, `data-upgrade-credit` for a
  tier upgrade); `snippets/product-variables.liquid` puts `data-price-delta` on the checkbox and each dropdown option and
  `data-product-id` on the fieldset. On change `theme.js` computes the unit like the server: discounted or sale price +
  deltas (at least 0), then the tier credit (#688) for "Upgrade for X"; the struck-through price gets the same deltas.
  Amounts are formatted with `Crafter.money.format` (the buyer's currency, same as `| money`). The reserved
  `[data-price-options]` line shows "+X for selected options" (`product.variables.price_options`) and the visually
  hidden `[data-price-status]` region (`aria-live="polite"`) announces the new price
  (`product.variables.price_now`). Without JS or the SDK the server-rendered price stays; the cart and checkout price
  the line on the server either way.
- Errors from `Crafter.cart.add`: `CrafterError` with `type: 'product_variable_value_invalid'` and
  `details.issues[]` (`key`, `reason`); `theme.js` shows them under the fields.

## Design tokens

`snippets/design-tokens.liquid` turns the global settings into the CSS variables below. These names are a contract: the theme CSS uses only these, and app blocks (#410) will read them too. Do not rename them; you may add new tokens.

| Variable | Setting |
|---|---|
| `--color-background`, `--color-surface`, `--color-foreground`, `--color-muted`, `--color-border`, `--color-primary`, `--color-contrast`, `--color-accent`, `--color-success`, `--color-danger` | `colors.*` (dark mode: `colors_dark.*`) |
| `--font-body`, `--font-heading`, `--text-base`, `--heading-scale` | `typography.*` |
| `--radius`, `--radius-button` | `shape.*` |
| `--space-section`, `--container`, `--gutter` | `spacing.*` |

Color keys follow `colors.<name>` → `--color-<name>`; the editor's live color preview writes the same names. Fonts come only from Google Fonts and are loaded only when selected.

## Languages (#427)

- The default language is English (like Shopify Dawn): UI strings live in `locales/en.default.json` and `locales/tr.json`; `{{ 'cart.items' | t: count: 3 }}` (one/other plurals). A missing translation falls back in the order page language → store default language → `en`.
- If the store enables more than one language, the default language is served without a prefix and the others with a prefix such as `/en/…`. Links inside the theme use `| locale_url` (`{{ '/store' | locale_url }}`); dynamic links may stay unprefixed, the storefront redirects to the selected language.
- `<html lang>` comes from `request.locale.iso_code`; right-to-left languages (ar, he, fa, ur) get `dir="rtl"`, and the CSS uses logical properties for direction (`margin-inline-start`, `inset-inline`). The language selector works without JS via `localization.available_languages` and `POST /localization` (fields: `language`, `return_to`); details below in "Language and currency selector".

## Currencies (#426)

- Amounts reach the theme in the store currency. `{{ product.price | money }}` converts to the customer currency chosen by the server (selection → country → store currency) and formats it in the page language; `money_with_currency` adds the code (`€15,99 EUR`), `money_without_currency` prints only the number. Amounts that must stay in the store currency (balance) are printed with `store_money`. The theme uses these through `snippets/money.liquid` (`store: true` → `store_money`).
- Objects: `website.currency` (store currency), `localization.currency` and `localization.available_currencies[]` (`iso_code`, `symbol`, `name`, `current`, `rate`), `cart.currency`.
- The currency selector sends the `currency` field to the `POST /localization` form (`crafter_currency` cookie); it is hidden unless the store has enabled customer currencies.
- Amounts calculated in the browser (cart) are converted with `Crafter.money.format` and are display-only (see "SDK"); if the customer uses a different currency, the cart shows an "Estimated amount" note and the final amount is set at checkout.

## SDK (#447)

The Crafter SDK is required in themes. The storefront adds the store context (`window.__CRAFTER_CONTEXT__`) and the SDK's
versioned browser build (`defer`) to every v2 page through `{{ content_for_header }}`; the SDK sets up the `window.Crafter` instance
and dispatches `crafter:ready` on `document`. The theme does not load or initialise the SDK, and writes no cart, money, language or checkout code.
`crafter theme check` enforces this: localStorage `'cart'` access (`sdk_cart_storage`), a `/checkout` link without `purpose`
(`checkout_link_purpose`) and `/checkout | locale_url` (`checkout_locale_url`) are errors; JS navigating to `/checkout`
itself (`checkout_without_sdk`) and money formatting with Intl (`money_reimplemented`) are warnings.

In this theme (`assets/theme.js`):

| Task | SDK |
|---|---|
| Add to cart (`snippets/buy-button.liquid`, `data-add-to-cart` + `data-product-*`) | `Crafter.cart.add({ id, name, price, discountType, discountValue, image, options })`; `options` are the product variable values (#689) |
| Cart page lines, quantity, removal (`sections/main-cart.liquid`) | `Crafter.cart.get()`, `update(key, quantity)`, `remove(key)` with the line key (`line.key`, the product id for lines without options); amounts `Crafter.money.format(line.lineTotal)` / `cart.subtotal` |
| Cart page coupon (`data-coupon`) | `Crafter.cart.setCoupon(code)` (`CrafterError` if invalid: `type`, `message`, `details.minCartValue`); remove with `removeCoupon()` or `setCoupon(null)`; discount / total `cart.discount`, `cart.total` (SDK 1.5.1; otherwise the section is refreshed with `Crafter.sections.render`) |
| Header cart counter (`data-cart-count`) | `crafter:cart:updated` event (`event.detail.itemCount`; includes changes in other tabs) |
| Go to checkout (`data-checkout`) | `Crafter.checkout({ purpose: 'cart' })` → `/checkout?purpose=cart` (checkout has no language prefix) |
| Balance top-up on the account page (`data-checkout="balance"`, `data-top-up`, `sections/main-profile.liquid`) | `Crafter.checkout({ purpose: 'balance' })` → `/checkout?purpose=balance` (store currency); on LLC stores the button hides itself when `Crafter.payments.getTopUpPolicy()` returns `closedLoop: true, enabled: false` |
| Language / currency selector (`data-localization`) | `Crafter.localization.set({ language })` / `({ currency })`; without a request the form is submitted normally |
| Filter forms (`data-section-filter`) | `Crafter.sections.render([section], { url })` |

Progressive enhancement: if the SDK has not loaded yet, cart actions wait for the `crafter:ready` event; the checkout link, language form and
filter forms also work without JS. Events: `crafter:ready`, `crafter:cart:updated`, `crafter:localization:changed`
(on `document`, `event.detail`). The cart is kept in the browser today; the SDK API will not change when the hybrid cart (#434) arrives.

## Language and currency selector

`snippets/localization-form.liquid` is used in the footer and optionally in the header:

```liquid
{% render 'localization-form', id: 'Footer', languages: true, currencies: true, style: 'dropdown', position: 'footer' %}
```

- One form, two separate selectors. Each option is a submit button of the form (`name="language"` / `name="currency"`), so it also works without JS; `return_to` returns to the page in the selected language. The language selector is rendered when the store has more than one language, the currency selector when more than one customer currency is enabled.
- `dropdown` (default): the button shows the current value (language: its name in its own language; currency: code + symbol such as `TRY ₺`) and opens a list built on `<details>`/`<summary>`; it opens even with JS disabled. In the footer the list opens upwards, in the header downwards; on screens below 560px it opens full width at the bottom of the screen.
- `inline`: all options are listed side by side as buttons.
- `assets/theme.js` enhancements: selection goes through `Crafter.localization.set` (same `POST /localization` endpoint); the button has `aria-expanded`/`aria-controls`; Enter/Space/↓ opens, ↑/↓ moves between options, Home/End jump to the start/end, Esc closes and returns focus to the button; clicking outside or moving focus out of the list closes it, and only one list stays open at a time. The selected option is marked with `aria-current="true"` and a check mark. With more than 8 currencies a search box appears at the top of the list (filters by code, symbol or name; Enter selects the result when only one is left).
- Styles use the design tokens (light/dark theme) and logical properties for direction (ar); the opening animation is disabled when `prefers-reduced-motion` is on.
- Settings: footer → `show_language_selector`, `show_currency_selector`, `selector_style` (`dropdown` | `inline`); header → `show_localization` (off by default). String keys: `localization.language`, `localization.currency`, `localization.search_currency`, `localization.no_results`.

## Known engine gaps

The theme does not hide these gaps; it will work correctly without changes as the engine is completed.

- **Schema translations in the section editor.** The global settings form resolves `t:` strings in the panel language; the editor catalog (`GET …/editor/sections`) returns translations in the `schemaLocales` field, and the section editor resolves them.
- **No public data for online players and total sales.** `stats.liquid` hides these statistics until a value is available; the same applies to forum totals (`forumStatistics.totalTopics`).
- The cart lives in the SDK (`Crafter.cart`) and in the browser today; the server-side `cart` object only carries the currency (hybrid cart #434).

Global setting defaults, picker data, static section presets, `section.index`, server-side search and the Turnstile key were added to the engine with #433.

## Maintenance

- New section: `sections/<type>.liquid` + `{% schema %}` (strings as `t:` keys), translations in both `*.schema.json` files, and a `templates/*.json` if needed.
- New UI string: `locales/en.default.json` and every other `locales/<lang>.json` file (a missing key is a `crafter theme check` warning); in Liquid `{{ 'key' | t }}`, and if a fallback is needed, `assign` it first (`{%- assign default_heading = 'store.title' | t -%}` → `{{ s.heading | default: default_heading }}`). Strings needed by JS go into the `theme-strings` block.
- Schema `default` values and content in JSON templates (heading, text, button) are in English; they are store-owner content and are translated by the store translation system (#439). Schema labels (`label`, `info`, `name`) are `t:` keys.
- After every change `crafter theme check` must pass with no errors and no warnings; the CLI tests (`npm test`) check this.
