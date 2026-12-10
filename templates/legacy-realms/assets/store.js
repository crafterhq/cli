(function () {
  var GAMES = {
    minecraft: 'Minecraft',
    fivem: 'FiveM',
    rust: 'Rust',
    gmod: "Garry's Mod",
    cs2: 'CS2',
    ark: 'ARK',
    dayz: 'DayZ',
    empyrion: 'Empyrion',
    mtasa: 'MTA:SA',
    samp: 'SA-MP',
    forest: 'The Forest',
    unturned: 'Unturned',
    valheim: 'Valheim'
  };

  var TYPES = Object.assign({
    in_game: 'Oyuna teslim',
    digital: 'Dijital kod',
    downloadable: 'İndirilebilir'
  }, window.CRAFTER_TYPE_LABELS || {});

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function productType(product) {
    return product && product.type ? product.type : 'in_game';
  }

  function typeLabel(type) {
    return TYPES[type] || TYPES.in_game;
  }

  function gameLabel(game) {
    return GAMES[game] || GAMES.minecraft;
  }

  function salePrice(product) {
    var price = Number(product.price) || 0;
    var discount = Number(product.discountValue) || 0;
    if (discount <= 0) return price;
    if (product.discountType === 'percentage') return Math.max(0, price - (price * discount) / 100);
    return Math.max(0, price - discount);
  }

  function productImage(product) {
    if (product.images && product.images.length) return product.images[0];
    return product.image || '';
  }

  function productHref(product) {
    var slug = product.slug || product.id;
    var category = product.categorySlug || product.category_slug;
    var server = product.serverSlug || product.server_slug;
    if (!slug) return '/store';
    if (server && category && productType(product) === 'in_game') {
      return '/store/' + encodeURIComponent(server) + '/' + encodeURIComponent(category) + '/' + encodeURIComponent(slug);
    }
    if (category) {
      return '/store/shop/' + encodeURIComponent(category) + '/' + encodeURIComponent(slug);
    }
    return '/store';
  }

  function inStock(product) {
    if (product.available === false) return false;
    var stock = product.stock;
    if (productType(product) === 'in_game') return true;
    if (stock == null || Number(stock) <= 0) return false;
    return true;
  }

  function deliveryText(product) {
    var type = productType(product);
    if (type === 'digital') return 'Kod, satın alan hesabın lisanslarında görünür.';
    if (type === 'downloadable') {
      return product.hasFile ? 'Dosya, lisanstan kısa süreli bağlantıyla indirilir.' : 'Bu ürüne henüz dosya eklenmemiş.';
    }
    var servers = product.serverIds || [];
    if (servers.length > 1) return servers.length + ' sunucuya teslim edilir.';
    return typeLabel('in_game') + '.';
  }

  function money(value) {
    return (Number(value) || 0).toFixed(2) + ' ₺';
  }

  function snapshot(product, quantity) {
    return {
      id: product.id || product._id,
      name: product.name || 'Ürün',
      price: Number(product.price) || 0,
      image: productImage(product),
      quantity: quantity || 1,
      type: productType(product),
      discountType: product.discountType || null,
      discountValue: Number(product.discountValue) || 0,
      slug: product.slug || '',
      serverSlug: product.serverSlug || product.server_slug || '',
      categorySlug: product.categorySlug || product.category_slug || '',
      hasFile: !!product.hasFile
    };
  }

  function card(product) {
    var type = productType(product);
    var price = Number(product.price) || 0;
    var current = salePrice(product);
    var image = productImage(product);
    var href = productHref(product);
    var soldOut = !inStock(product);
    var priceHtml = current < price
      ? '<span class="text-[11px] text-slate-500 line-through font-mono">' + money(price) + '</span><span class="text-base font-black text-amber-400 font-mono">' + money(current) + '</span>'
      : '<span class="text-base font-black text-amber-400 font-mono">' + money(price) + '</span>';
    var media = image
      ? '<img src="' + esc(image) + '" alt="' + esc(product.name) + '" class="max-w-[80%] max-h-[80%] object-contain ' + (soldOut ? 'opacity-40' : 'group-hover:scale-105') + ' transition-transform duration-500">'
      : '<i class="fa-solid fa-cube text-4xl text-slate-600"></i>';
    return (
      '<article class="realm-card p-4 group flex flex-col h-full hover:border-indigo-500/40">' +
        '<a href="' + esc(href) + '" class="relative block aspect-[5/4] rounded-2xl bg-white/[0.02] border border-white/5 flex items-center justify-center overflow-hidden mb-3">' +
          '<span class="absolute top-2.5 left-2.5 z-10 px-2 py-0.5 rounded-md bg-black/55 text-gray-200 text-[10px] font-mono font-bold">' + esc(typeLabel(type)) + '</span>' +
          (soldOut ? '<span class="absolute top-2.5 right-2.5 z-10 px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 text-[10px] font-mono font-bold">Tükendi</span>' : '') +
          media +
        '</a>' +
        '<a href="' + esc(href) + '" class="text-sm font-extrabold text-white group-hover:text-indigo-300 transition-colors line-clamp-2 leading-snug">' + esc(product.name) + '</a>' +
        '<p class="text-[11px] text-gray-500 line-clamp-1 mt-1 font-mono">' + esc(deliveryText(product)) + '</p>' +
        '<div class="mt-auto pt-3 flex items-center justify-between gap-2">' +
          '<div class="flex flex-col leading-none">' + priceHtml + '</div>' +
          (soldOut
            ? '<span class="text-[11px] font-mono text-gray-600">Stok yok</span>'
            : '<button type="button" class="store-add shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px] font-mono" data-id="' + esc(product.id) + '"><i class="fa-solid fa-basket-shopping text-[10px]"></i>Ekle</button>') +
        '</div>' +
      '</article>'
    );
  }

  function bindAddButtons(root, products) {
    var byId = {};
    products.forEach(function (product) { byId[product.id] = product; });
    root.querySelectorAll('.store-add').forEach(function (button) {
      button.addEventListener('click', function () {
        var product = byId[button.getAttribute('data-id')];
        if (product && window.addToCart) window.addToCart(snapshot(product), 1);
      });
    });
  }

  function selectedValues(form, name) {
    return Array.prototype.map.call(form.querySelectorAll('input[name="' + name + '"]:checked'), function (input) {
      return input.value;
    });
  }

  function renderFilterGroup(group) {
    if (!group || group.id === 'price' || group.id === 'available' || group.id === 'type') return '';
    var values = group.values || [];
    if (!values.length) return '';
    var rows = values.map(function (item) {
      return '<label class="filter-row">' +
        '<input type="checkbox" name="' + esc(group.id) + '" value="' + esc(item.id) + '">' +
        '<span>' + esc(item.label) + '</span>' +
        '<em>' + esc(item.count) + '</em></label>';
    }).join('');
    return '<section class="space-y-1.5 pt-4 border-t border-white/10">' +
      '<h3 class="text-[10px] font-mono font-bold uppercase tracking-wider text-gray-500 px-1">' + esc(group.label || group.id) + '</h3>' +
      '<div class="space-y-1">' + rows + '</div></section>';
  }

  var knownTypes = null;

  function typesIn(products) {
    var seen = {};
    products.forEach(function (product) { seen[productType(product)] = true; });
    return ['in_game', 'digital', 'downloadable'].filter(function (type) { return seen[type]; });
  }

  function paintTypeRow(types) {
    var row = document.getElementById('store-type-row');
    if (!row || row.getAttribute('data-ready') === 'true') return;
    if (!types || !types.length) {
      row.className = 'hidden';
      row.innerHTML = '';
      return;
    }
    row.setAttribute('data-ready', 'true');
    row.className = 'flex flex-wrap gap-1.5';
    var on = 'px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border bg-indigo-600/20 text-indigo-200 border-indigo-500/40';
    var off = 'px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border text-gray-300 border-white/10 hover:text-white hover:bg-white/5';
    var all = types.length > 1
      ? '<button type="button" data-store-type="" class="store-type-btn ' + on + '">Tümü</button>'
      : '';
    row.innerHTML = all + types.map(function (type) {
      var selected = types.length === 1 ? on : off;
      return '<button type="button" data-store-type="' + esc(type) + '" class="store-type-btn ' + selected + '">' + esc(typeLabel(type)) + '</button>';
    }).join('');
  }

  function lockedCategory(options) {
    if (!options) return [];
    return [options.category, options.categorySlug].filter(Boolean);
  }

  function inCategory(product, locked) {
    if (!locked.length) return true;
    var values = [product.category, product.categoryId, product.category_id, product.categorySlug, product.category_slug].filter(Boolean);
    return locked.some(function (value) { return values.indexOf(value) !== -1; });
  }

  async function mountCatalog(options) {
    var grid = document.getElementById('store-grid');
    var form = document.getElementById('store-filter-form');
    if (!grid || !window.crafter || !window.crafter.store) return;
    var requestId = 0;
    try {
      var payload = await window.crafter.store.getFilters();
      var groups = payload.filters || (payload.data && payload.data.filters) || [];
      var priceGroup = groups.filter(function (group) { return group.id === 'price'; })[0] || {};
      if (form) {
        var filterHost = form.querySelector('[data-filter-groups]');
        if (filterHost) {
          filterHost.innerHTML = groups.filter(function (group) {
            return !(lockedCategory(options).length && group.id === 'category');
          }).map(renderFilterGroup).join('');
        }
        var min = form.querySelector('[name="priceMin"]');
        var max = form.querySelector('[name="priceMax"]');
        if (min && priceGroup.min != null) min.placeholder = String(priceGroup.min);
        if (max && priceGroup.max != null) max.placeholder = String(priceGroup.max);
      }
    } catch (error) {}

    async function load() {
      var current = ++requestId;
      if (grid.querySelector('article')) grid.classList.add('is-refreshing');
      var filter = {};
      if (form) {
        ['type', 'server', 'category', 'tag'].forEach(function (key) {
          var values = selectedValues(form, key);
          if (values.length) filter[key] = values;
        });
        if (form.available && form.available.checked) filter.available = true;
        if (form.q && form.q.value.trim()) filter.q = form.q.value.trim();
        if (form.priceMin && form.priceMin.value !== '') filter.priceMin = Number(form.priceMin.value);
        if (form.priceMax && form.priceMax.value !== '') filter.priceMax = Number(form.priceMax.value);
      }
      if (!filter.type && options && options.type) filter.type = options.type;
      var locked = lockedCategory(options);
      if (locked.length) filter.category = locked;
      try {
        var products = await window.crafter.store.getProducts(filter);
        if (current !== requestId) return;
        products = Array.isArray(products) ? products : (products && products.data) || [];
        products = products.filter(function (product) { return inCategory(product, locked); });
        if (!knownTypes && !filter.type) knownTypes = typesIn(products);
        paintTypeRow(knownTypes || typesIn(products));
        grid.classList.remove('is-refreshing');
        var countEl = document.getElementById('store-result-count');
        if (countEl) countEl.textContent = products.length ? products.length + ' ürün' : '';
        grid.innerHTML = products.length
          ? products.map(card).join('')
          : '<div class="col-span-full realm-card p-10 text-center border-white/10"><h2 class="text-lg font-black text-white font-heading uppercase tracking-wide">Bu süzgeçte ürün yok</h2><p class="text-xs text-gray-400 mt-2 font-mono">Aramayı veya fiyatı gevşetip yeniden deneyin.</p></div>';
        bindAddButtons(grid, products);
      } catch (error) {
        if (current !== requestId) return;
        grid.classList.remove('is-refreshing');
        grid.innerHTML = '<div class="col-span-full text-sm font-bold text-rose-400">Katalog yüklenemedi.</div>';
      }
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        load();
      });
      form.addEventListener('change', load);
      form.addEventListener('reset', function () {
        delete options.type;
        var typeRow = document.getElementById('store-type-row');
        if (typeRow) {
          var on = ['bg-indigo-600/20', 'text-indigo-200', 'border-indigo-500/40'];
          var off = ['text-gray-300', 'hover:text-white', 'hover:bg-white/5', 'border-white/10'];
          typeRow.querySelectorAll('[data-store-type]').forEach(function (item) {
            on.forEach(function (name) { item.classList.remove(name); });
            off.forEach(function (name) { item.classList.add(name); });
          });
          var allBtn = typeRow.querySelector('[data-store-type=""]');
          if (allBtn) {
            off.forEach(function (name) { allBtn.classList.remove(name); });
            on.forEach(function (name) { allBtn.classList.add(name); });
          }
        }
        setTimeout(load, 0);
      });
    }
    var search = document.getElementById('store-search');
    if (search) {
      var timer;
      search.addEventListener('input', function () {
        if (form && form.q) form.q.value = search.value;
        clearTimeout(timer);
        timer = setTimeout(load, 250);
      });
    }
    var typeRow = document.getElementById('store-type-row');
    if (typeRow) {
      typeRow.addEventListener('click', function (event) {
        var button = event.target.closest('[data-store-type]');
        if (!button || !typeRow.contains(button)) return;
        var on = ['bg-indigo-600/20', 'text-indigo-200', 'border-indigo-500/40'];
        var off = ['text-gray-300', 'hover:text-white', 'hover:bg-white/5', 'border-white/10'];
        typeRow.querySelectorAll('[data-store-type]').forEach(function (item) {
          on.forEach(function (name) { item.classList.remove(name); });
          off.forEach(function (name) { item.classList.add(name); });
        });
        off.forEach(function (name) { button.classList.remove(name); });
        on.forEach(function (name) { button.classList.add(name); });
        var value = button.getAttribute('data-store-type');
        options = Object.assign({}, options, { type: value || undefined });
        if (!value) delete options.type;
        load();
      });
    }
    load();
  }

  async function purchaseItems(items, coupon) {
    return window.crafter.cart.purchase({
      items: items,
      coupon: coupon || undefined
    });
  }

  function goToCardCheckout(product, qty, signedIn) {
    if (product && window.addToCart) window.addToCart(snapshot(product, qty), qty);
    var target = '/checkout?purpose=cart';
    if (!signedIn) {
      window.location.href = '/auth/sign-in?return=' + encodeURIComponent(target);
      return;
    }
    window.location.href = target;
  }

  function bindProduct(product, options) {
    var qtyInput = document.getElementById('buy-qty');
    function quantity() {
      var qty = parseInt(qtyInput && qtyInput.value, 10);
      return qty > 0 ? qty : 1;
    }
    var add = document.getElementById('buy-add');
    if (add) {
      add.addEventListener('click', function () {
        window.addToCart(snapshot(product, quantity()), quantity());
      });
    }
    var balance = document.getElementById('buy-balance');
    if (balance) {
      balance.addEventListener('click', async function () {
        if (!options.signedIn) {
          window.location.href = '/auth/sign-in?return=' + encodeURIComponent(window.location.pathname);
          return;
        }
        balance.disabled = true;
        try {
          await purchaseItems([{ productId: product.id, quantity: quantity() }]);
          window.showToast && window.showToast('Satın alma tamamlandı.', 'success');
          window.location.href = productType(product) === 'in_game' ? '/chest' : '/licenses';
        } catch (error) {
          window.showToast && window.showToast(error.message || 'Satın alma tamamlanamadı.', 'error');
          balance.disabled = false;
        }
      });
    }
    var cardButton = document.getElementById('buy-card');
    if (cardButton) {
      cardButton.addEventListener('click', function () {
        goToCardCheckout(product, quantity(), options.signedIn);
      });
    }
  }

  window.CrafterStore = {
    productType: productType,
    typeLabel: typeLabel,
    gameLabel: gameLabel,
    salePrice: salePrice,
    productHref: productHref,
    inStock: inStock,
    deliveryText: deliveryText,
    snapshot: snapshot,
    card: card,
    mountCatalog: mountCatalog,
    purchaseItems: purchaseItems,
    goToCardCheckout: goToCardCheckout,
    bindProduct: bindProduct,
    esc: esc
  };
})();
