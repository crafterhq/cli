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
      line.setAttribute('data-line-id', item.id);
      line.setAttribute('data-line-quantity-value', String(item.quantity));
      line.querySelector('[data-line-name]').textContent = item.name || '';
      line.querySelector('[data-line-quantity]').textContent = String(item.quantity);
      line.querySelector('[data-line-total]').textContent = crafter.money.format(item.lineTotal);
      if (item.image) {
        var img = line.querySelector('[data-line-image]');
        img.src = item.image;
        img.hidden = false;
      }
      line.querySelector('[data-line-decrease]').setAttribute('aria-label', t('cartDecrease'));
      line.querySelector('[data-line-increase]').setAttribute('aria-label', t('cartIncrease'));
      list.appendChild(line);
    });
    box.querySelector('[data-cart-subtotal]').textContent = crafter.money.format(cart.subtotal);
    renderCoupon(box, cart, crafter);
  }
  function showCart(cart) {
    renderCartCount(cart);
    renderCart(cart);
  }
  function addToCart(button) {
    withSdk(function (crafter) {
      crafter.cart.add({
        id: button.getAttribute('data-product-id'),
        name: button.getAttribute('data-product-name'),
        price: button.getAttribute('data-product-price'),
        discountType: button.getAttribute('data-discount-type') || null,
        discountValue: button.getAttribute('data-discount-value') || null,
        image: button.getAttribute('data-product-image') || null
      });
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
    return (cart.coupon || '') + '|' + cart.items.map(function (item) { return item.id + ':' + item.quantity + ','; }).join('');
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
  function submitAuthForm(form) {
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
   * Wallet top-up button (sections/main-profile.liquid): on LLC stores balance top-ups follow the closed-loop policy
   * (Crafter.payments.getTopUpPolicy). When the policy says top-ups are off the button is hidden; TR stores (no
   * closed-loop policy) and failed requests keep the button, the checkout page enforces the limits either way.
   */
  function prepareTopUp(crafter) {
    var buttons = document.querySelectorAll('[data-top-up]');
    if (!buttons.length || !crafter.payments || typeof crafter.payments.getTopUpPolicy !== 'function') return;
    crafter.payments.getTopUpPolicy()
      .then(function (policy) {
        if (!policy || !policy.closedLoop || policy.enabled) return;
        buttons.forEach(function (button) { button.hidden = true; });
      })
      .catch(function () {});
  }

  function init() {
    syncScheme();
    document.querySelectorAll('[data-disclosure]').forEach(prepareDisclosure);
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
