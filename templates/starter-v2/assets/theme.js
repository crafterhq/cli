/*
 * Crafter Starter v2 — small, dependency-free JS.
 * Cart, money display, language / currency selection, section refresh and checkout go through the Crafter SDK (#447):
 * the storefront adds the SDK to every page via content_for_header and initialises it as window.Crafter. If the SDK has
 * not loaded yet, actions wait for the crafter:ready event; forms and links also work without JS.
 * Writes no text of its own: all user-facing strings come from locales/ files and are read from the layout's
 * <script type="application/json" id="theme-strings"> block (or from form-specific data-* attributes).
 * Events are delegated on document, so sections re-rendered via the section rendering endpoint need no extra setup.
 */
(function () {
  'use strict';

  var SCHEME_KEY = 'crafter-color-scheme';
  var COOKIE_KEY = 'crafter-cookie-consent';
  var root = document.documentElement;

  function storage(kind) {
    try {
      var store = window[kind];
      var probe = '__crafter__';
      store.setItem(probe, probe);
      store.removeItem(probe);
      return store;
    } catch (e) {
      return null;
    }
  }
  var local = storage('localStorage');
  var session = storage('sessionStorage');

  /* UI strings: layout/theme.liquid → #theme-strings ({{ 'key' | t }} values) */
  var strings = (function () {
    try {
      var el = document.getElementById('theme-strings');
      return (el && JSON.parse(el.textContent)) || {};
    } catch (e) {
      return {};
    }
  })();
  function t(key) {
    return typeof strings[key] === 'string' ? strings[key] : '';
  }
  /* Fills {{ name }} placeholders in a string (the t filter outputs JS strings without variables) */
  function fill(text, vars) {
    return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, function (match, name) {
      return Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match;
    });
  }

  /* Crafter SDK: loaded and initialised by the storefront (window.Crafter). If not loaded yet, wait for crafter:ready. */
  function sdk() {
    var crafter = window.Crafter;
    return crafter && typeof crafter === 'object' && crafter.cart ? crafter : null;
  }
  function withSdk(fn) {
    var crafter = sdk();
    if (crafter) return fn(crafter);
    document.addEventListener('crafter:ready', function () {
      if (sdk()) fn(sdk());
    }, { once: true });
  }

  /*
   * Cart (Crafter.cart): amounts are in the store currency; Crafter.money.format converts them to the customer's currency
   * and formats them in the page language. This is display only; the final amount is set on the server at checkout.
   */
  function renderCartCount(cart) {
    document.querySelectorAll('[data-cart-count]').forEach(function (el) {
      el.textContent = String(cart.itemCount);
      el.hidden = cart.itemCount === 0;
    });
  }
  function renderCart(cart) {
    var box = document.querySelector('[data-cart]');
    var crafter = sdk();
    if (!box || !crafter) return;
    var list = box.querySelector('[data-cart-lines]');
    var template = box.querySelector('[data-cart-line-template]');
    box.querySelector('[data-cart-empty]').hidden = cart.items.length > 0;
    box.querySelector('[data-cart-content]').hidden = cart.items.length === 0;
    list.textContent = '';
    cart.items.forEach(function (item) {
      var line = template.content.firstElementChild.cloneNode(true);
      // Lines with product variables (#689) are separate lines of one product: they are changed by their key
      line.setAttribute('data-line-id', item.key || item.id);
      line.setAttribute('data-line-quantity-value', String(item.quantity));
      line.querySelector('[data-line-name]').textContent = item.name || '';
      line.querySelector('[data-line-quantity]').textContent = String(item.quantity);
      line.querySelector('[data-line-total]').textContent = crafter.money.format(item.lineTotal);
      renderLineUpgrade(line, item, crafter);
      if (item.image) {
        var img = line.querySelector('[data-line-image]');
        img.src = item.image;
        img.hidden = false;
      }
      renderLineVariables(line, item);
      line.querySelector('[data-line-decrease]').setAttribute('aria-label', t('cartDecrease'));
      line.querySelector('[data-line-increase]').setAttribute('aria-label', t('cartIncrease'));
      list.appendChild(line);
    });
    box.querySelector('[data-cart-subtotal]').textContent = crafter.money.format(cart.subtotal);
    renderCoupon(box, cart, crafter);
  }
  /* Product variables of a cart line (#689): chosen values and, if the store changed the rules, the problems */
  function renderLineVariables(line, item) {
    var list = line.querySelector('[data-line-variables]');
    var values = Array.isArray(item.variables) ? item.variables : [];
    if (list) {
      list.textContent = '';
      values.forEach(function (variable) {
        var checked = variable.type === 'checkbox';
        if (checked ? variable.value !== 'true' : !variable.display) return;
        var row = document.createElement('div');
        var term = document.createElement('dt');
        var value = document.createElement('dd');
        term.textContent = (variable.label || variable.key) + ':';
        value.textContent = checked ? t('variableYes') : variable.display;
        row.appendChild(term);
        row.appendChild(document.createTextNode(' '));
        row.appendChild(value);
        list.appendChild(row);
      });
      list.hidden = !list.childElementCount;
    }
    var issuesBox = line.querySelector('[data-line-issues]');
    var issues = Array.isArray(item.variableIssues) ? item.variableIssues : [];
    if (issuesBox) {
      issuesBox.textContent = '';
      issues.forEach(function (issue) {
        var label = issue.key;
        values.forEach(function (variable) { if (variable.key === issue.key && variable.label) label = variable.label; });
        var entry = document.createElement('li');
        entry.textContent = label + ': ' + variableErrorText(issue.reason);
        issuesBox.appendChild(entry);
      });
      if (issues.length) {
        var hint = document.createElement('li');
        hint.textContent = t('variableIssueHint');
        issuesBox.appendChild(hint);
      }
      issuesBox.hidden = !issues.length;
    }
  }

  /*
   * Product variables (#689): the product page's [data-variable] fields are checked with the server's rules before the
   * item is added (the server checks again and is authoritative). Text: one word of letters, digits, _ . - (max 64),
   * optional merchant pattern and length; number: optional whole number and min/max; dropdown: one of the options.
   */
  function variableErrorText(reason) {
    var messages = strings.variableErrors && typeof strings.variableErrors === 'object' ? strings.variableErrors : {};
    return typeof messages[reason] === 'string' ? messages[reason] : (messages.type || '');
  }
  var SAFE_VALUE = (function () {
    try { return new RegExp('^[\\p{L}\\p{N}_][\\p{L}\\p{N}_.-]*$', 'u'); } catch (e) { return null; }
  })();
  function numberAttr(field, name) {
    var raw = field.getAttribute(name);
    return raw === null || raw === '' || !isFinite(Number(raw)) ? null : Number(raw);
  }
  function variableReason(field, type, value) {
    if (type === 'checkbox') return '';
    if (!value) return field.hasAttribute('data-required') ? 'required' : '';
    if (type === 'select') {
      var select = field.querySelector('[data-variable-input]');
      var found = false;
      for (var i = 0; i < select.options.length; i++) if (select.options[i].value && select.options[i].value === value) found = true;
      return found ? '' : 'option';
    }
    if (type === 'number') {
      if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(value)) return 'type';
      var number = Number(value);
      if (field.hasAttribute('data-integer') && Math.floor(number) !== number) return 'type';
      var min = numberAttr(field, 'data-min');
      var max = numberAttr(field, 'data-max');
      if (min !== null && number < min) return 'too_small';
      if (max !== null && number > max) return 'too_large';
      return '';
    }
    var length = Array.from ? Array.from(value).length : value.length;
    var maxLength = numberAttr(field, 'data-max-length');
    var minLength = numberAttr(field, 'data-min-length');
    if (length > 64 || (maxLength !== null && length > maxLength)) return 'too_long';
    if (minLength !== null && length < minLength) return 'too_short';
    if (SAFE_VALUE && !SAFE_VALUE.test(value)) return 'unsafe';
    var pattern = field.getAttribute('data-pattern');
    if (pattern) {
      try {
        if (!new RegExp('^(?:' + pattern + ')$', 'u').test(value)) return 'pattern';
      } catch (e) {
        // A pattern this browser cannot compile is left to the server
      }
    }
    return '';
  }
  function showVariableError(field, reason) {
    var input = field.querySelector('[data-variable-input]');
    var error = field.querySelector('[data-variable-error]');
    if (error) error.textContent = reason ? variableErrorText(reason) : '';
    if (input) {
      if (reason) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }
  /* Values of the button's variables form as { key: value }; null (and the first wrong field focused) when invalid */
  function collectVariables(button) {
    var formId = button.getAttribute('data-variables-form');
    var form = formId ? document.getElementById(formId) : null;
    if (!form) return {};
    var values = {};
    var firstInvalid = null;
    form.querySelectorAll('[data-variable]').forEach(function (field) {
      var key = field.getAttribute('data-variable');
      var type = field.getAttribute('data-variable-type');
      var input = field.querySelector('[data-variable-input]');
      if (!key || !input) return;
      var value = type === 'checkbox' ? (input.checked ? 'true' : 'false') : String(input.value || '').trim();
      var reason = variableReason(field, type, value);
      showVariableError(field, reason);
      if (reason && !firstInvalid) firstInvalid = input;
      if (value !== '') values[key] = value;
    });
    if (firstInvalid) {
      firstInvalid.focus();
      return null;
    }
    return values;
  }
  /* A 422 product_variable_value_invalid from the cart: the server's reasons under the fields it names */
  function showServerVariableIssues(button, error) {
    var formId = button.getAttribute('data-variables-form');
    var form = formId ? document.getElementById(formId) : null;
    var issues = error && error.details && Array.isArray(error.details.issues) ? error.details.issues : [];
    if (!form || !issues.length) return false;
    var first = null;
    issues.forEach(function (issue) {
      form.querySelectorAll('[data-variable]').forEach(function (field) {
        if (field.getAttribute('data-variable') !== issue.key) return;
        showVariableError(field, issue.reason);
        if (!first) first = field.querySelector('[data-variable-input]');
      });
    });
    if (first) first.focus();
    return true;
  }

  /*
   * Live price (#689): the product page price ([data-live-price="<product id>"], snippets/price.liquid) follows the
   * chosen options of the variables fieldset with the same data-product-id. Display only, in the server's order: unit
   * (discounted or sale price) + deltas, clamped at 0 and rounded; then the tier upgrade credit (#688). The struck-through
   * price gets the same deltas, like the cart line's price. Amounts are store currency; Crafter.money.format converts
   * and formats them like the Liquid money filter. Without the SDK the server-rendered price stays.
   */
  function roundMoney(value) {
    return Math.round(value * 100) / 100;
  }
  function chosenDelta(form) {
    var total = 0;
    form.querySelectorAll('[data-variable]').forEach(function (field) {
      var input = field.querySelector('[data-variable-input]');
      if (!input) return;
      var source = null;
      if (input.type === 'checkbox') source = input.checked ? input : null;
      else if (input.tagName === 'SELECT') source = input.options[input.selectedIndex] || null;
      var delta = source ? Number(source.getAttribute('data-price-delta')) : 0;
      if (isFinite(delta)) total += delta;
    });
    return roundMoney(total);
  }
  function setMoney(el, text) {
    if (!el) return;
    var money = el.querySelector('.money') || el;
    if (!el.hasAttribute('data-price-server')) el.setAttribute('data-price-server', money.textContent);
    money.textContent = text === null ? el.getAttribute('data-price-server') : text;
  }
  function updateLivePrice(form, crafter) {
    var productId = form.getAttribute('data-product-id');
    if (!productId) return;
    var delta = chosenDelta(form);
    document.querySelectorAll('[data-live-price]').forEach(function (price) {
      if (price.getAttribute('data-live-price') !== productId) return;
      var base = Number(price.getAttribute('data-price'));
      if (!isFinite(base)) return;
      var unit = roundMoney(Math.max(0, base + delta));
      var credit = Number(price.getAttribute('data-upgrade-credit')) || 0;
      var shown = credit > 0 ? roundMoney(Math.max(0, unit - credit)) : unit;
      var was = credit > 0 ? unit : null;
      var compareRaw = price.getAttribute('data-price-compare');
      if (credit <= 0 && compareRaw !== null && isFinite(Number(compareRaw))) {
        was = roundMoney(Math.max(0, Number(compareRaw) + delta));
      }
      var changed = delta !== 0;
      setMoney(price.querySelector('[data-price-current]'), changed ? crafter.money.format(shown) : null);
      setMoney(price.querySelector('[data-price-was]'), changed && was !== null ? crafter.money.format(was) : null);
      var box = price.parentNode;
      var options = box && box.querySelector('[data-price-options]');
      if (options) {
        var amount = crafter.money.format(Math.abs(delta));
        options.textContent = changed
          ? fill(t('variablePriceOptions'), { amount: fill(t(delta > 0 ? 'variablePriceUp' : 'variablePriceDown'), { amount: amount }) })
          : '';
      }
      // Announce only real changes (not the first sync on load) and only when the amount differs from the last one
      var status = box && box.querySelector('[data-price-status]');
      var key = String(shown);
      if (status && price.hasAttribute('data-price-shown') && price.getAttribute('data-price-shown') !== key) {
        var current = price.querySelector('[data-price-current]');
        status.textContent = fill(t('variablePriceNow'), { amount: current ? current.textContent.trim() : crafter.money.format(shown) });
      }
      price.setAttribute('data-price-shown', key);
    });
  }
  function syncLivePrices() {
    if (!document.querySelector('[data-live-price]')) return;
    withSdk(function (crafter) {
      document.querySelectorAll('[data-product-variables][data-product-id]').forEach(function (form) {
        updateLivePrice(form, crafter);
      });
    });
  }

  /*
   * Tier upgrade (#688): a signed-in buyer's line priced as an upgrade from an owned lower tier. The server already
   * subtracted the credit from lineTotal; this only explains it ("Upgrade from VIP", "Tier credit: X").
   */
  function renderLineUpgrade(line, item, crafter) {
    var box = line.querySelector('[data-line-upgrade]');
    if (!box) return;
    var upgrade = item.upgrade;
    box.hidden = !(upgrade && upgrade.credit > 0);
    if (box.hidden) return;
    box.querySelector('[data-line-upgrade-from]').textContent = upgrade.fromProductName
      ? fill(t('upgradeFrom'), { tier: upgrade.fromProductName })
      : t('upgradeGeneric');
    box.querySelector('[data-line-upgrade-credit]').textContent = fill(t('upgradeCredit'), { amount: crafter.money.format(upgrade.credit) });
  }
  function showCart(cart) {
    renderCartCount(cart);
    renderCart(cart);
  }
  /* Note under a buy button (#690): purchase-rule reason or a refused add; empty text hides it */
  function buyNote(button, text) {
    var note = button.parentNode && button.parentNode.querySelector('[data-buy-note]');
    if (!note) return;
    note.textContent = text || '';
    note.hidden = !text;
  }
  function addToCart(button) {
    buyNote(button, '');
    // Product variables (#689): values go to the cart line's options; nothing is added while a field is wrong
    var options = collectVariables(button);
    if (options === null) {
      buyNote(button, t('variablesInvalid'));
      return;
    }
    withSdk(function (crafter) {
      var result = crafter.cart.add({
        id: button.getAttribute('data-product-id'),
        name: button.getAttribute('data-product-name'),
        price: button.getAttribute('data-product-price'),
        discountType: button.getAttribute('data-discount-type') || null,
        discountValue: button.getAttribute('data-discount-value') || null,
        image: button.getAttribute('data-product-image') || null,
        options: options
      });
      // Purchase limit / required products (#690) and other refusals: the server message is in the page language
      if (result && typeof result.catch === 'function') {
        result.catch(function (error) {
          if (error && error.type === 'product_variable_value_invalid' && showServerVariableIssues(button, error)) {
            buyNote(button, t('variablesInvalid'));
            return;
          }
          var status = error ? Number(error.statusCode) : 0;
          buyNote(button, error && error.isCrafterError && status >= 400 && status < 500 && error.message ? error.message : t('addError'));
        });
      }
    });
    var label = t('added');
    if (label) {
      var original = button.textContent;
      button.textContent = label;
      setTimeout(function () { button.textContent = original; }, 1600);
    }
  }
  function updateLine(line, delta) {
    var id = line.getAttribute('data-line-id');
    var quantity = Number(line.getAttribute('data-line-quantity-value')) || 1;
    withSdk(function (crafter) {
      if (delta === 0) crafter.cart.remove(id);
      else crafter.cart.update(id, quantity + delta);
    });
  }

  /*
   * Coupon (#476): Crafter.cart.setCoupon(code) is validated on the server immediately; an invalid code is rejected
   * (CrafterError: type, message in the page language, details) and the cart does not change. Removal is removeCoupon()
   * in SDK 1.5.1 and setCoupon(null) in 1.5.0. SDK 1.5.1 returns discount / total / couponDetails / couponRemoved on the
   * cart; 1.5.0 does not, so with a coupon the discount and total are unknown in JS and the cart section is re-rendered
   * by the server (Liquid knows the discount). The render's cart signature is in data-cart-state; if it is unchanged no
   * request is made, and since re-rendering does not emit crafter:cart:updated there is no loop.
   */
  function cartState(cart) {
    return (cart.coupon || '') + '|' + cart.items.map(function (item) { return (item.key || item.id) + ':' + item.quantity + ','; }).join('');
  }
  function visible(el) {
    return !!el && !el.closest('[hidden]');
  }
  function couponMessage(coupon, text, tone) {
    var el = coupon && coupon.querySelector('[data-coupon-message]');
    if (!el) return;
    el.textContent = text || '';
    if (tone) el.setAttribute('data-tone', tone);
    else el.removeAttribute('data-tone');
  }
  /* The form is shown only when JS/SDK is ready and no coupon is applied (Liquid renders it hidden) */
  function prepareCoupon(box) {
    var form = box.querySelector('[data-coupon-form]');
    var applied = box.querySelector('[data-coupon-applied]');
    if (form && applied) form.hidden = !applied.hidden;
  }
  /* Focus moves to the tag when a coupon is applied and to the code field when removed (so focus is not lost on a hidden button) */
  function focusCoupon() {
    var applied = document.querySelector('[data-coupon-applied]');
    var input = document.querySelector('[data-coupon-input]');
    if (visible(applied)) applied.focus();
    else if (visible(input)) input.focus();
  }
  function renderCoupon(box, cart, crafter) {
    var coupon = box.querySelector('[data-coupon]');
    if (!coupon) return;
    var code = cart.coupon || '';
    var details = cart.couponDetails;
    coupon.querySelector('[data-coupon-applied]').hidden = !code;
    coupon.querySelector('[data-coupon-code]').textContent = code;
    coupon.querySelector('[data-coupon-remove]').setAttribute('aria-label', fill(t('couponRemove'), { code: code }));
    coupon.querySelector('[data-coupon-free]').hidden = !(code && details && details.type === 'free_product');
    prepareCoupon(box);
    // Notify once if the server found the stored coupon invalid and dropped it
    if (cart.couponRemoved && cart.couponRemoved.code) {
      couponMessage(coupon, fill(t('couponRemoved'), { code: cart.couponRemoved.code }), 'info');
    }
    var discountRow = box.querySelector('[data-cart-discount-row]');
    var total = box.querySelector('[data-cart-total]');
    if (typeof cart.discount === 'number') {
      discountRow.hidden = !(cart.discount > 0);
      box.querySelector('[data-cart-discount-label]').textContent = fill(t('couponDiscount'), { code: code });
      box.querySelector('[data-cart-discount]').textContent = cart.discount > 0 ? '\u2212' + crafter.money.format(cart.discount) : '';
      total.textContent = crafter.money.format(typeof cart.total === 'number' ? cart.total : Math.max(0, cart.subtotal - cart.discount));
    } else if (!code) {
      discountRow.hidden = true;
      total.textContent = crafter.money.format(cart.subtotal);
    } else if (cartState(cart) !== box.getAttribute('data-cart-state')) {
      refreshCart(box);
    }
  }
  var refreshTimer = null;
  var refreshing = false;
  var refreshAgain = false;
  function refreshCart(box) {
    var wrapper = box.closest('[id^="crafter-section-"]');
    if (!wrapper) return;
    var totals = box.querySelector('[data-cart-totals]');
    if (totals) totals.setAttribute('aria-busy', 'true');
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      runCartRefresh(wrapper.id.slice('crafter-section-'.length));
    }, 300);
  }
  function runCartRefresh(sectionId) {
    var crafter = sdk();
    if (!crafter || !crafter.sections) return;
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    refreshing = true;
    var wrapper = document.getElementById('crafter-section-' + sectionId);
    var active = document.activeElement;
    var hadFocus = !!(wrapper && active && active.closest && active.closest('[data-coupon]') && wrapper.contains(active));
    crafter.sections.render([sectionId])
      .then(function () {
        var box = document.querySelector('[data-cart]');
        if (box) prepareCoupon(box);
        if (hadFocus) focusCoupon();
      })
      .catch(function () {
        // Ignore silently: amounts are finalised on the server at checkout
        var totals = document.querySelector('[data-cart-totals]');
        if (totals) totals.removeAttribute('aria-busy');
      })
      .then(function () {
        refreshing = false;
        if (refreshAgain) {
          refreshAgain = false;
          runCartRefresh(sectionId);
        }
      });
  }
  function couponErrorText(error, crafter) {
    var type = error && typeof error.type === 'string' ? error.type : '';
    var messages = strings.couponErrors && typeof strings.couponErrors === 'object' ? strings.couponErrors : {};
    var text = typeof messages[type] === 'string' ? messages[type] : '';
    if (text && type === 'coupon_cart_total_below_minimum') {
      var min = error.details ? error.details.minCartValue : null;
      text = min !== null && min !== undefined && min !== '' && isFinite(Number(min))
        ? fill(text, { amount: crafter.money.format(Number(min)) })
        : '';
    }
    if (text) return text;
    // The server message is in the page language; show it only when the request was rejected (4xx), never network error text
    var status = error ? Number(error.statusCode) : 0;
    if (error && error.isCrafterError && status >= 400 && status < 500 && error.message) return error.message;
    return t('couponError');
  }
  function applyCoupon(form) {
    var coupon = form.closest('[data-coupon]');
    var input = form.querySelector('[data-coupon-input]');
    var button = form.querySelector('[type="submit"]');
    var code = input.value.trim();
    if (!code) {
      input.focus();
      return;
    }
    couponMessage(coupon, '');
    withSdk(function (crafter) {
      if (button) button.disabled = true;
      crafter.cart.setCoupon(code)
        .then(function () {
          input.value = '';
          input.removeAttribute('aria-invalid');
          focusCoupon();
        })
        .catch(function (error) {
          couponMessage(coupon, couponErrorText(error, crafter), 'error');
          input.setAttribute('aria-invalid', 'true');
          input.focus();
        })
        .then(function () {
          if (button) button.disabled = false;
        });
    });
  }
  function removeCoupon(button) {
    var coupon = button.closest('[data-coupon]');
    couponMessage(coupon, '');
    withSdk(function (crafter) {
      button.disabled = true;
      var pending = typeof crafter.cart.removeCoupon === 'function' ? crafter.cart.removeCoupon() : crafter.cart.setCoupon(null);
      pending
        .then(focusCoupon)
        .catch(function () {
          couponMessage(coupon, t('couponRemoveError'), 'error');
        })
        .then(function () {
          button.disabled = false;
        });
    });
  }

  /* Filter forms: the section is refreshed in place with Crafter.sections.render; otherwise the page is loaded */
  function sectionUrl(form) {
    var params = new URLSearchParams(window.location.search);
    new FormData(form).forEach(function (value, key) {
      if (value === '' || value === 'default') params.delete(key);
      else params.set(key, value);
    });
    var query = params.toString();
    return window.location.pathname + (query ? '?' + query : '');
  }
  function renderSection(sectionId, url) {
    var current = document.getElementById('crafter-section-' + sectionId);
    var crafter = sdk();
    if (!current || !crafter) {
      window.location.href = url;
      return;
    }
    current.setAttribute('data-section-loading', '');
    crafter.sections.render([sectionId], { url: url })
      .then(function (result) {
        if (!result[sectionId]) throw new Error('empty');
        window.history.replaceState(null, '', url);
      })
      .catch(function () {
        window.location.href = url;
      });
  }

  /* Language and currency: without JS the form posts to /localization; with the SDK, Crafter.localization.set uses the same endpoint */
  function submitLocalization(form, submitter) {
    var crafter = sdk();
    if (!crafter || !submitter || !submitter.name) return false;
    var change = {};
    change[submitter.name] = submitter.value;
    form.setAttribute('aria-busy', 'true');
    crafter.localization.set(change).catch(function () {
      // If the SDK request fails, submit the plain form (submit() does not carry the button value, so a hidden field is added)
      var field = document.createElement('input');
      field.type = 'hidden';
      field.name = submitter.name;
      field.value = submitter.value;
      form.appendChild(field);
      form.submit();
    });
    return true;
  }

  /* Sign-in, sign-up and password forms */
  function safePath(value) {
    if (!value || value.charAt(0) !== '/' || value.indexOf('//') === 0 || value.indexOf('/\\') === 0) return '/';
    return value;
  }
  /*
   * Sign-in challenges (TASK-946): the backend answers 200 without tokens when a second step is needed, either
   * { requires2FA, methods, primaryMethod, tempToken } or { requiresEmailVerification, tempToken, maskedEmail }.
   * The credential fields are hidden and a one-time code step takes their place; the verified response carries the
   * tokens and the storefront proxy sets the session cookies, then the page follows data-redirect as usual.
   */
  function isAuthChallenge(data) {
    return !!(data && (data.requires2FA || data.requiresEmailVerification) && (data.tempToken || data.emailToken));
  }
  function startAuthChallenge(form, data) {
    var isEmail = !!data.requiresEmailVerification;
    var method = isEmail ? 'email' : (data.primaryMethod || (data.methods && data.methods[0]) || 'authenticator');
    form.setAttribute('data-challenge', isEmail ? 'email' : '2fa');
    form.setAttribute('data-challenge-method', method);
    form.setAttribute('data-challenge-token', data.tempToken || data.emailToken);
    Array.prototype.forEach.call(form.querySelectorAll('label, input, .cf-turnstile, button[type="submit"]'), function (el) {
      if (!el.hidden) {
        el.hidden = true;
        el.setAttribute('data-challenge-hidden', '');
      }
    });
    var box = document.createElement('div');
    box.setAttribute('data-auth-challenge', '');
    var title = document.createElement('p');
    var strong = document.createElement('strong');
    strong.textContent = isEmail ? t('challengeEmailTitle') : t('challengeTwoFactorTitle');
    title.appendChild(strong);
    var hint = document.createElement('p');
    if (isEmail) {
      hint.textContent = data.isTempEmail ? t('challengeEmailTempHint') : fill(t('challengeEmailHint'), { email: data.maskedEmail || '' });
    } else if (method === 'email') {
      hint.textContent = t('challengeTwoFactorEmailHint');
    } else if (method === 'discord') {
      hint.textContent = t('challengeTwoFactorDiscordHint');
    } else {
      hint.textContent = t('challengeTwoFactorHint') + ' ' + t('challengeRecovery');
    }
    var label = document.createElement('label');
    label.setAttribute('for', 'auth-challenge-code');
    label.textContent = t('challengeCodeLabel');
    var input = document.createElement('input');
    input.id = 'auth-challenge-code';
    input.name = 'code';
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('autocomplete', 'one-time-code');
    input.maxLength = 32;
    input.required = true;
    var submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = t('challengeSubmit');
    var links = document.createElement('p');
    if (isEmail ? !data.isTempEmail : method === 'email' || method === 'discord') {
      var resend = document.createElement('a');
      resend.href = '#';
      resend.setAttribute('data-challenge-resend', '');
      resend.textContent = t('challengeResend');
      links.appendChild(resend);
      links.appendChild(document.createTextNode(' · '));
    }
    var back = document.createElement('a');
    back.href = '#';
    back.setAttribute('data-challenge-back', '');
    back.textContent = t('challengeBack');
    links.appendChild(back);
    box.appendChild(title);
    box.appendChild(hint);
    box.appendChild(label);
    box.appendChild(input);
    box.appendChild(submit);
    box.appendChild(links);
    var error = form.querySelector('[data-form-error]');
    form.insertBefore(box, error || null);
    if (isEmail && data.isTempEmail) {
      input.hidden = true;
      label.hidden = true;
      submit.hidden = true;
    } else {
      input.focus();
    }
  }
  function endAuthChallenge(form) {
    var box = form.querySelector('[data-auth-challenge]');
    if (box) box.parentNode.removeChild(box);
    Array.prototype.forEach.call(form.querySelectorAll('[data-challenge-hidden]'), function (el) {
      el.hidden = false;
      el.removeAttribute('data-challenge-hidden');
    });
    form.removeAttribute('data-challenge');
    form.removeAttribute('data-challenge-method');
    form.removeAttribute('data-challenge-token');
    var password = form.querySelector('input[type="password"]');
    if (password) password.value = '';
    var turnstileBox = form.querySelector('.cf-turnstile');
    if (turnstileBox && window.turnstile) window.turnstile.reset(turnstileBox);
  }
  function postChallenge(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!(response.ok && data.success !== false)) throw data;
        return data;
      });
    });
  }
  function submitAuthChallenge(form) {
    var kind = form.getAttribute('data-challenge');
    var token = form.getAttribute('data-challenge-token');
    var method = form.getAttribute('data-challenge-method');
    var input = form.querySelector('#auth-challenge-code');
    var error = form.querySelector('[data-form-error]');
    var button = form.querySelector('[data-auth-challenge] button');
    if (error) error.hidden = true;
    var code = input ? String(input.value || '').trim() : '';
    if (!code) {
      if (input) input.focus();
      return;
    }
    if (button) button.disabled = true;
    var url = kind === 'email' ? '/api/storefront/v2/auth/verify-email' : '/api/storefront/v2/auth/2fa/verify';
    var body = kind === 'email'
      ? { tempToken: token, emailToken: token, code: code }
      : { tempToken: token, code: code, method: code.replace(/[-\s]/g, '').length > 6 ? 'recovery_code' : method };
    postChallenge(url, body)
      .then(function () {
        window.location.href = safePath(form.getAttribute('data-redirect'));
      })
      .catch(function (data) {
        if (error) {
          error.textContent = (data && data.message) || t('errorGeneric');
          error.hidden = false;
        }
        if (input) input.select();
      })
      .then(function () {
        if (button) button.disabled = false;
      });
  }
  function resendAuthChallenge(form) {
    var kind = form.getAttribute('data-challenge');
    var token = form.getAttribute('data-challenge-token');
    var method = form.getAttribute('data-challenge-method');
    var error = form.querySelector('[data-form-error]');
    var success = form.querySelector('[data-form-success]');
    var url = kind === 'email'
      ? '/api/storefront/v2/auth/resend-email'
      : method === 'discord' ? '/api/storefront/v2/auth/2fa/send-discord-code' : '/api/storefront/v2/auth/2fa/send-email-code';
    postChallenge(url, { tempToken: token, emailToken: token })
      .then(function () {
        if (success) {
          success.textContent = t('challengeResent');
          success.hidden = false;
        }
      })
      .catch(function (data) {
        if (error) {
          error.textContent = (data && data.message) || t('errorGeneric');
          error.hidden = false;
        }
      });
  }
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-challenge-resend], [data-challenge-back]') : null;
    if (!link) return;
    var form = link.closest('form[data-auth-form]');
    if (!form) return;
    event.preventDefault();
    if (link.hasAttribute('data-challenge-back')) endAuthChallenge(form);
    else resendAuthChallenge(form);
  });

  function submitAuthForm(form) {
    if (form.getAttribute('data-challenge')) return submitAuthChallenge(form);
    var error = form.querySelector('[data-form-error]');
    var success = form.querySelector('[data-form-success]');
    var button = form.querySelector('[type="submit"]');
    if (error) error.hidden = true;
    if (success) success.hidden = true;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    var body = {};
    new FormData(form).forEach(function (value, key) { body[key] = value; });
    if (button) button.disabled = true;
    fetch(form.getAttribute('action'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          return { ok: response.ok && data.success !== false, data: data };
        });
      })
      .then(function (result) {
        if (!result.ok) throw result.data;
        if (isAuthChallenge(result.data)) {
          startAuthChallenge(form, result.data);
          return;
        }
        var redirect = form.getAttribute('data-redirect');
        var message = form.getAttribute('data-success');
        if (message && success) {
          success.textContent = message;
          success.hidden = false;
          if (redirect) setTimeout(function () { window.location.href = safePath(redirect); }, 1500);
          return;
        }
        window.location.href = safePath(redirect);
      })
      .catch(function (data) {
        if (error) {
          error.textContent = (data && data.message) || t('errorGeneric');
          error.hidden = false;
        }
        // Turnstile tokens are single-use: get a new challenge after an error (snippets/turnstile.liquid)
        var turnstileBox = form.querySelector('.cf-turnstile');
        if (turnstileBox && window.turnstile) window.turnstile.reset(turnstileBox);
      })
      .then(function () {
        if (button) button.disabled = false;
      });
  }

  /* Copy button: data-copy="<text>"; the button shows data-copied (a translated label from Liquid) for a moment */
  function copyText(button) {
    var value = button.getAttribute('data-copy');
    if (!value || !navigator.clipboard) return;
    navigator.clipboard.writeText(value).then(function () {
      var label = button.getAttribute('data-copied');
      if (!label) return;
      var previous = button.textContent;
      button.textContent = label;
      setTimeout(function () { button.textContent = previous; }, 1500);
    }).catch(function () {});
  }

  /*
   * Order result (/order/complete, sections/main-order-complete.liquid): while the payment or the delivery is pending,
   * the poll endpoint (same signed parameters, no personal data) is checked; the page reloads when the status changes.
   */
  function pollOrder(box) {
    var url = box.getAttribute('data-poll-url');
    if (!url) return;
    var interval = Number(box.getAttribute('data-poll-interval')) || 3000;
    var deadline = Date.now() + (Number(box.getAttribute('data-poll-timeout')) || 120000);
    var status = box.getAttribute('data-status');
    var delivery = box.getAttribute('data-delivery') || '';
    function tick() {
      if (Date.now() > deadline) return;
      fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (response) { return response.ok ? response.json() : null; })
        .then(function (data) {
          if (data && data.valid && (data.status !== status || (data.delivery_status || '') !== delivery)) {
            window.location.reload();
            return;
          }
          setTimeout(tick, interval);
        })
        .catch(function () { setTimeout(tick, interval); });
    }
    setTimeout(tick, interval);
  }

  /*
   * Support tickets (#675): create and reply forms (sections/main-support-new, main-support-ticket) and close / reopen.
   * Files are uploaded one by one first (POST /api/storefront/v2/tickets/attachments, multipart field `file`); the
   * message is then sent as Lexical JSON with the upload ids: { title, categoryId, message, attachments: [{ id }] } or
   * { message, attachments }. The storefront proxy forwards the buyer's session; the backend rejects unknown keys.
   */
  var TICKET_FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
  var TICKET_FILE_MAX_BYTES = 10 * 1024 * 1024;
  var TICKET_FILES_MAX = 5;

  function lexicalOf(text) {
    var paragraphs = String(text || '').replace(/\r\n?/g, '\n').split('\n').map(function (line) {
      return {
        type: 'paragraph', format: '', indent: 0, version: 1, direction: null, textFormat: 0,
        children: line ? [{ type: 'text', text: line, format: 0, detail: 0, mode: 'normal', style: '', version: 1 }] : []
      };
    });
    return { root: { type: 'root', format: '', indent: 0, version: 1, direction: null, children: paragraphs } };
  }
  /* '' when the files are acceptable, else the strings key of the problem */
  function ticketFilesProblem(files) {
    if (files.length > TICKET_FILES_MAX) return 'ticketTooMany';
    for (var i = 0; i < files.length; i++) {
      if (TICKET_FILE_TYPES.indexOf(files[i].type) === -1) return 'ticketFileType';
      if (files[i].size > TICKET_FILE_MAX_BYTES) return 'ticketFileSize';
    }
    return '';
  }
  function ticketJson(response) {
    return response.json().catch(function () { return {}; }).then(function (data) {
      if (!response.ok || data.success === false) throw data;
      return data && data.data ? data.data : data;
    });
  }
  function uploadTicketFiles(files) {
    var ids = [];
    return files.reduce(function (chain, file) {
      return chain.then(function () {
        var body = new FormData();
        body.append('file', file, file.name);
        return fetch('/api/storefront/v2/tickets/attachments', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          body: body
        })
          .then(ticketJson)
          .then(function (uploaded) {
            if (!uploaded || !uploaded.id) throw { message: t('ticketUploadFailed') };
            ids.push({ id: uploaded.id });
          }, function (data) {
            throw { message: (data && data.message) || t('ticketUploadFailed') };
          });
      });
    }, Promise.resolve()).then(function () { return ids; });
  }
  function postTicket(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    }).then(ticketJson);
  }
  function showTicketError(box, data) {
    var error = box.querySelector('[data-form-error]');
    if (!error) return;
    error.textContent = (data && data.message) || t('errorGeneric');
    error.hidden = false;
  }
  function submitTicketForm(form) {
    var error = form.querySelector('[data-form-error]');
    var button = form.querySelector('[type="submit"]');
    var fileInput = form.querySelector('[data-ticket-files]');
    if (error) error.hidden = true;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    var files = fileInput && fileInput.files ? Array.prototype.slice.call(fileInput.files) : [];
    var problem = ticketFilesProblem(files);
    if (problem) {
      showTicketError(form, { message: t(problem) });
      if (fileInput) fileInput.focus();
      return;
    }
    var create = form.getAttribute('data-ticket-form') === 'create';
    var data = new FormData(form);
    if (button) button.disabled = true;
    uploadTicketFiles(files)
      .then(function (attachments) {
        var body = { message: lexicalOf(data.get('message')) };
        if (create) {
          body.title = String(data.get('title') || '').trim();
          body.categoryId = String(data.get('categoryId') || '');
        }
        if (attachments.length) body.attachments = attachments;
        return postTicket(form.getAttribute('action'), body);
      })
      .then(function (ticket) {
        if (create && ticket && ticket.id) {
          var base = form.getAttribute('data-redirect') || '/support/';
          window.location.href = safePath(base.replace(/\/?$/, '/') + encodeURIComponent(ticket.id));
        } else {
          window.location.reload();
        }
      })
      .catch(function (data) {
        showTicketError(form, data);
        if (button) button.disabled = false;
      });
  }
  function ticketAction(button) {
    var box = button.parentNode;
    var error = box.querySelector('[data-form-error]');
    if (error) error.hidden = true;
    button.disabled = true;
    var action = button.getAttribute('data-ticket-action') === 'reopen' ? 'reopen' : 'close';
    postTicket('/api/storefront/v2/tickets/' + encodeURIComponent(button.getAttribute('data-ticket-id')) + '/' + action, {})
      .then(function () { window.location.reload(); })
      .catch(function (data) {
        showTicketError(box, data);
        button.disabled = false;
      });
  }

  /*
   * Content forms (data-content-form): staff applications, forum topics and replies, redeem codes. Each one is a JSON POST
   * through the storefront proxy with the buyer's session; the backend validates everything again.
   *   application  POST /api/storefront/v1/staff-forms/<id>/apply      { values: [{ inputId, value }] }
   *   forum-topic  POST /api/storefront/v1/forum/category/<id>/topic   { title, content: <Lexical JSON> }
   *   forum-reply  POST /api/storefront/v1/forum/topic/<id>/message    { content: <Lexical JSON> }
   *   redeem       POST /api/storefront/v1/redeem-codes/use            { code }
   */
  function submitContentForm(form) {
    var kind = form.getAttribute('data-content-form');
    var error = form.querySelector('[data-form-error]');
    var success = form.querySelector('[data-form-success]');
    var button = form.querySelector('[type="submit"]');
    if (error) error.hidden = true;
    if (success) success.hidden = true;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    var data = new FormData(form);
    var url = form.getAttribute('action');
    var body;
    if (kind === 'application') {
      var values = [];
      Array.prototype.forEach.call(form.querySelectorAll('[data-input-name]'), function (field) {
        var value = field.getAttribute('data-input-type') === 'checkbox' ? (field.checked ? 'true' : 'false') : String(field.value || '').trim();
        values.push({ inputId: field.getAttribute('data-input-name'), value: value });
      });
      body = { values: values };
    } else if (kind === 'forum-topic') {
      url = url + '/' + encodeURIComponent(String(data.get('categoryId') || '')) + '/topic';
      body = { title: String(data.get('title') || '').trim(), content: lexicalOf(data.get('message')) };
    } else if (kind === 'forum-reply') {
      body = { content: lexicalOf(data.get('message')) };
    } else if (kind === 'redeem') {
      body = { code: String(data.get('code') || '').trim() };
    } else {
      return;
    }
    function done(message, then) {
      if (message && success) {
        success.textContent = message;
        success.hidden = false;
        setTimeout(then, 1500);
      } else {
        then();
      }
    }
    if (button) button.disabled = true;
    postTicket(url, body)
      .then(function (result) {
        var redirect = form.getAttribute('data-redirect');
        if (kind === 'forum-topic') {
          var base = (redirect || '/forum').replace(/\/?$/, '/');
          if (result && (result.moderationStatus === 'pending' || result.isPublished === false)) {
            done(form.getAttribute('data-pending'), function () { window.location.href = safePath(base); });
          } else {
            window.location.href = safePath(base + encodeURIComponent(String(data.get('categoryId'))) + '/' + encodeURIComponent(String((result && result.id) || '')));
          }
        } else if (kind === 'application') {
          done(form.getAttribute('data-success'), function () { window.location.href = safePath(redirect || '/applications'); });
        } else {
          done(form.getAttribute('data-success'), function () { window.location.reload(); });
        }
      })
      .catch(function (failure) {
        showTicketError(form, failure);
        if (button) button.disabled = false;
      });
  }

  /* Light/dark theme: the global "Color mode" setting is the default; the visitor's choice is stored in the browser */
  function resolvedScheme() {
    var scheme = root.getAttribute('data-color-scheme');
    if (scheme === 'light' || scheme === 'dark') return scheme;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function syncScheme() {
    root.setAttribute('data-theme-resolved', resolvedScheme());
  }

  document.addEventListener('click', function (event) {
    var target = event.target.closest('button, a');
    if (!target) return;
    if (target.hasAttribute('data-add-to-cart')) {
      addToCart(target);
    } else if (target.hasAttribute('data-line-remove') || target.hasAttribute('data-line-increase') || target.hasAttribute('data-line-decrease')) {
      updateLine(target.closest('[data-line-id]'), target.hasAttribute('data-line-remove') ? 0 : target.hasAttribute('data-line-increase') ? 1 : -1);
    } else if (target.hasAttribute('data-coupon-remove')) {
      removeCoupon(target);
    } else if (target.hasAttribute('data-checkout')) {
      // Crafter.checkout(): /checkout?purpose=cart (with preview parameters); without the SDK the link opens as is.
      // data-checkout="balance" opens the wallet top-up (/checkout?purpose=balance, store currency).
      var crafter = sdk();
      if (crafter) {
        event.preventDefault();
        crafter.checkout({ purpose: target.getAttribute('data-checkout') === 'balance' ? 'balance' : 'cart' });
      }
    } else if (target.hasAttribute('data-gallery-thumb')) {
      // Product gallery: show the chosen image in the main slot
      var gallery = target.closest('.product__gallery');
      var main = gallery && gallery.querySelector('[data-gallery-main]');
      if (main && target.getAttribute('data-src')) {
        main.src = target.getAttribute('data-src');
        Array.prototype.forEach.call(gallery.querySelectorAll('[data-gallery-thumb]'), function (thumb) {
          if (thumb === target) thumb.setAttribute('aria-current', 'true');
          else thumb.removeAttribute('aria-current');
        });
      }
    } else if (target.hasAttribute('data-ticket-action')) {
      ticketAction(target);
    } else if (target.hasAttribute('data-copy')) {
      copyText(target);
    } else if (target.hasAttribute('data-theme-toggle')) {
      var next = resolvedScheme() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-color-scheme', next);
      if (local) local.setItem(SCHEME_KEY, next);
      syncScheme();
    } else if (target.hasAttribute('data-menu-toggle')) {
      var header = target.closest('[data-header]');
      var open = !header.classList.contains('is-menu-open');
      header.classList.toggle('is-menu-open', open);
      target.setAttribute('aria-expanded', String(open));
    } else if (target.hasAttribute('data-dismiss')) {
      var bar = target.closest('[data-announcement]');
      bar.hidden = true;
      if (session) session.setItem('crafter-announcement-' + bar.getAttribute('data-announcement'), '1');
    } else if (target.hasAttribute('data-cookie-accept')) {
      if (local) local.setItem(COOKIE_KEY, '1');
      target.closest('[data-cookie-banner]').hidden = true;
    } else if (target.hasAttribute('data-logout')) {
      fetch('/api/storefront/v2/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(function () {
        window.location.href = '/';
      });
    }
  });

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (form.hasAttribute('data-auth-form')) {
      event.preventDefault();
      submitAuthForm(form);
    } else if (form.hasAttribute('data-ticket-form')) {
      event.preventDefault();
      submitTicketForm(form);
    } else if (form.hasAttribute('data-content-form')) {
      event.preventDefault();
      submitContentForm(form);
    } else if (form.hasAttribute('data-coupon-form')) {
      event.preventDefault();
      applyCoupon(form);
    } else if (form.hasAttribute('data-section-filter')) {
      event.preventDefault();
      renderSection(form.getAttribute('data-section-filter'), sectionUrl(form));
    } else if (form.hasAttribute('data-localization')) {
      if (submitLocalization(form, event.submitter)) event.preventDefault();
    }
  });

  document.addEventListener('change', function (event) {
    var form = event.target.form;
    if (form && form.hasAttribute('data-section-filter') && event.target.tagName === 'SELECT') {
      renderSection(form.getAttribute('data-section-filter'), sectionUrl(form));
    }
    var variables = event.target.closest && event.target.closest('[data-product-variables][data-product-id]');
    if (variables && document.querySelector('[data-live-price]')) {
      withSdk(function (crafter) { updateLivePrice(variables, crafter); });
    }
  });

  /*
   * Language and currency selector (snippets/localization-form.liquid): <details data-disclosure>.
   * It opens and its options submit the form without JS; this only adds enhancements:
   * aria-expanded, arrow/Home/End navigation, Esc to close and return to the button, closing on outside
   * click or focus leaving, one open list at a time and search in long currency lists.
   */
  var disclosureByKeyboard = false;
  var finePointer = window.matchMedia ? window.matchMedia('(pointer: fine)') : null;

  function prepareDisclosure(details) {
    var toggle = details.querySelector('summary');
    if (toggle) toggle.setAttribute('aria-expanded', String(details.open));
    var search = details.querySelector('[data-disclosure-search]');
    if (search && search.hidden) {
      search.hidden = false;
      search.querySelector('input').disabled = false;
    }
  }
  function disclosureOptions(details) {
    return Array.prototype.filter.call(details.querySelectorAll('.disclosure__list button'), function (button) {
      return !button.closest('li').hidden;
    });
  }
  function focusDisclosureOption(details, which) {
    var options = disclosureOptions(details);
    if (!options.length) return;
    var index = options.indexOf(document.activeElement);
    var next = 0;
    if (which === 'last') next = options.length - 1;
    else if (which === 'next') next = index < 0 ? 0 : Math.min(index + 1, options.length - 1);
    else if (which === 'prev') next = index <= 0 ? 0 : index - 1;
    else if (which === 'current') {
      for (var i = 0; i < options.length; i++) {
        if (options[i].getAttribute('aria-current') === 'true') next = i;
      }
    }
    options[next].focus();
  }
  function filterDisclosure(details, query) {
    var q = String(query || '').trim().toLocaleLowerCase();
    var visible = 0;
    details.querySelectorAll('.disclosure__list li').forEach(function (item) {
      var match = !q || item.textContent.toLocaleLowerCase().indexOf(q) !== -1;
      item.hidden = !match;
      if (match) visible++;
    });
    var empty = details.querySelector('[data-disclosure-empty]');
    if (empty) empty.hidden = visible > 0;
  }
  function closeDisclosure(details, returnFocus) {
    if (!details.open) return;
    details.open = false;
    if (returnFocus) details.querySelector('summary').focus();
  }

  document.addEventListener('toggle', function (event) {
    var details = event.target;
    if (!details.matches || !details.matches('[data-disclosure]')) return;
    prepareDisclosure(details);
    var byKeyboard = disclosureByKeyboard;
    disclosureByKeyboard = false;
    if (!details.open) return;
    document.querySelectorAll('[data-disclosure][open]').forEach(function (other) {
      if (other !== details) other.open = false;
    });
    var input = details.querySelector('.disclosure__search-input:not([disabled])');
    if (input) {
      input.value = '';
      filterDisclosure(details, '');
    }
    var current = details.querySelector('.disclosure__list [aria-current="true"]');
    if (current && current.scrollIntoView) current.scrollIntoView({ block: 'nearest' });
    if (input && (byKeyboard || (finePointer && finePointer.matches))) input.focus();
    else if (byKeyboard) focusDisclosureOption(details, 'current');
  }, true);

  document.addEventListener('keydown', function (event) {
    var details = event.target.closest && event.target.closest('[data-disclosure]');
    if (!details) return;
    var key = event.key;
    if (key === 'Escape') {
      if (details.open) {
        event.preventDefault();
        closeDisclosure(details, true);
      }
      return;
    }
    if (event.target.tagName === 'SUMMARY') {
      if (key === 'Enter' || key === ' ') {
        disclosureByKeyboard = !details.open;
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        if (details.open) {
          focusDisclosureOption(details, key === 'ArrowUp' ? 'last' : 'current');
        } else {
          disclosureByKeyboard = true;
          details.open = true;
        }
      }
      return;
    }
    if (event.target.classList.contains('disclosure__search-input')) {
      if (key === 'ArrowDown') {
        event.preventDefault();
        focusDisclosureOption(details, 'first');
      } else if (key === 'Enter') {
        // Enter in the search box must not submit the form with the first option; it selects the only remaining result
        event.preventDefault();
        var matches = disclosureOptions(details);
        if (matches.length === 1) matches[0].click();
      }
      return;
    }
    if (!details.open) return;
    var moves = { ArrowDown: 'next', ArrowUp: 'prev', Home: 'first', End: 'last' };
    if (!moves[key]) return;
    event.preventDefault();
    var search = details.querySelector('.disclosure__search-input:not([disabled])');
    var options = disclosureOptions(details);
    if (key === 'ArrowUp' && search && options.indexOf(document.activeElement) === 0) search.focus();
    else focusDisclosureOption(details, moves[key]);
  });

  document.addEventListener('input', function (event) {
    if (event.target.classList && event.target.classList.contains('disclosure__search-input')) {
      filterDisclosure(event.target.closest('[data-disclosure]'), event.target.value);
    } else if (event.target.hasAttribute && event.target.hasAttribute('data-coupon-input') && event.target.hasAttribute('aria-invalid')) {
      // Clear the previous error when the code changes
      event.target.removeAttribute('aria-invalid');
      couponMessage(event.target.closest('[data-coupon]'), '');
    }
  });

  document.addEventListener('click', function (event) {
    document.querySelectorAll('[data-disclosure][open]').forEach(function (details) {
      if (!details.contains(event.target)) details.open = false;
    });
  });

  document.addEventListener('focusout', function (event) {
    var details = event.target.closest && event.target.closest('[data-disclosure][open]');
    if (details && event.relatedTarget && !details.contains(event.relatedTarget)) details.open = false;
  });

  /* When the cart changes (on this page or in another tab) the SDK emits crafter:cart:updated */
  document.addEventListener('crafter:cart:updated', function (event) {
    if (event.detail) showCart(event.detail);
  });

  /*
   * Wallet top-up button (sections/main-profile.liquid). Launch decision (04.12): buyer balance top-up is off, so the
   * button is hidden in the markup and shown only when Crafter.payments.getTopUpPolicy() says top-ups are enabled
   * (the backend flag CRAFTER_BALANCE_TOPUP_ENABLED). A failed request keeps it hidden. An existing balance is shown
   * whenever it is above zero (see data-balance-stat); it stays spendable.
   */
  function prepareTopUp(crafter) {
    var buttons = document.querySelectorAll('[data-top-up]');
    if (!buttons.length || !crafter.payments || typeof crafter.payments.getTopUpPolicy !== 'function') return;
    crafter.payments.getTopUpPolicy()
      .then(function (policy) {
        if (!policy || policy.enabled !== true) return;
        buttons.forEach(function (button) { button.hidden = false; });
        document.querySelectorAll('[data-balance-stat]').forEach(function (stat) { stat.hidden = false; });
      })
      .catch(function () {});
  }

  /*
   * Purchase rules (#690): buttons marked data-check-eligibility (signed-in customer, product with a per-buyer limit or
   * required products) ask the store whether one more can be bought. When not, the button is disabled and the reason
   * shown. Display only: the cart and the checkout enforce the same rules on the server.
   */
  function eligibilityText(item) {
    if (item.reason === 'purchase_limit_reached') return t('limitReached');
    if (item.reason === 'required_products_missing') {
      var names = (item.missingProducts || []).map(function (product) { return product.name; }).filter(Boolean).join(', ');
      var mode = item.requiredProducts && item.requiredProducts.mode;
      return fill(t(mode === 'any' ? 'requiresAnyProduct' : 'requiresProducts'), { products: names });
    }
    return '';
  }
  function checkEligibility() {
    var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-add-to-cart][data-check-eligibility]'));
    if (!buttons.length || typeof window.fetch !== 'function') return;
    var ids = buttons.map(function (button) { return button.getAttribute('data-product-id'); })
      .filter(function (id, index, list) { return id && list.indexOf(id) === index; })
      .slice(0, 100);
    window.fetch('/api/storefront/v2/cart/eligibility?productIds=' + encodeURIComponent(ids.join(',')), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Crafter-Locale': root.getAttribute('lang') || '' }
    })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var data = body && body.data ? body.data : body;
        var items = data && Array.isArray(data.items) ? data.items : [];
        items.forEach(function (item) {
          if (!item || item.purchasable !== false) return;
          buttons.forEach(function (button) {
            if (button.getAttribute('data-product-id') !== item.productId) return;
            button.disabled = true;
            button.classList.remove('button--primary');
            button.classList.add('button--secondary');
            buyNote(button, eligibilityText(item));
          });
        });
      })
      .catch(function () {});
  }

  /*
   * Scheduled sales (#692): [data-countdown="<ISO end>"] shows the time left ("Ends in 2d 4h", "Ends in 03:12:45") and
   * [data-sale-banner] is filled from the store's active sales. Display only: the server prices every cart and checkout,
   * so a sale that ends while the page is open is no longer charged.
   */
  function pad(value) {
    return (value < 10 ? '0' : '') + value;
  }
  function countdownText(end) {
    var left = Math.floor((end - Date.now()) / 1000);
    if (!(left > 0)) return t('saleEnded');
    var days = Math.floor(left / 86400);
    var hours = Math.floor((left % 86400) / 3600);
    var minutes = Math.floor((left % 3600) / 60);
    var seconds = left % 60;
    if (days > 0) return fill(t('saleEndsInDays'), { days: days, hours: hours });
    return fill(t('saleEndsIn'), { time: pad(hours) + ':' + pad(minutes) + ':' + pad(seconds) });
  }
  var countdownTimer = null;
  function tickCountdowns() {
    var any = false;
    document.querySelectorAll('[data-countdown]').forEach(function (el) {
      var end = Date.parse(el.getAttribute('data-countdown') || '');
      if (!isFinite(end)) return;
      any = true;
      el.textContent = countdownText(end);
      el.hidden = false;
    });
    if (!any && countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }
  function startCountdowns() {
    tickCountdowns();
    if (!countdownTimer && document.querySelector('[data-countdown]')) countdownTimer = setInterval(tickCountdowns, 1000);
  }
  function fillSaleBanner(banner, crafter) {
    if (typeof window.fetch !== 'function') return;
    window.fetch('/api/storefront/v1/sales/active', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var data = body && body.data ? body.data : body;
        var sales = data && Array.isArray(data.items) ? data.items : [];
        if (banner.hasAttribute('data-store-wide-only')) sales = sales.filter(function (sale) { return sale.scope === 'store'; });
        sales.sort(function (a, b) { return Date.parse(a.endsAt) - Date.parse(b.endsAt); });
        var sale = sales[0];
        if (!sale) return;
        banner.querySelector('[data-sale-name]').textContent = sale.name || '';
        var discount = banner.querySelector('[data-sale-discount]');
        if (discount) {
          var amount = sale.discountType === 'percentage' ? sale.discountValue + '%' : (crafter ? crafter.money.format(Number(sale.discountValue)) : String(sale.discountValue));
          discount.textContent = fill(t('saleOff'), { amount: amount });
        }
        banner.querySelector('[data-countdown]').setAttribute('data-countdown', sale.endsAt);
        banner.hidden = false;
        startCountdowns();
      })
      .catch(function () {});
  }

  function init() {
    syncScheme();
    document.querySelectorAll('[data-disclosure]').forEach(prepareDisclosure);
    startCountdowns();
    document.querySelectorAll('[data-sale-banner]').forEach(function (banner) {
      if (sdk()) fillSaleBanner(banner, sdk());
      else withSdk(function (crafter) { fillSaleBanner(banner, crafter); });
    });
    checkEligibility();
    // Options restored by the browser (back/forward) are priced on load without an announcement
    syncLivePrices();
    withSdk(function (crafter) {
      document.querySelectorAll('[data-cart]').forEach(prepareCoupon);
      crafter.cart.get().then(showCart);
      prepareTopUp(crafter);
    });
    document.querySelectorAll('[data-announcement][data-dismissible]').forEach(function (bar) {
      if (session && session.getItem('crafter-announcement-' + bar.getAttribute('data-announcement'))) bar.hidden = true;
    });
    document.querySelectorAll('[data-order-result][data-poll-url]').forEach(pollOrder);
    var banner = document.querySelector('[data-cookie-banner]');
    if (banner && !(local && local.getItem(COOKIE_KEY))) banner.hidden = false;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
