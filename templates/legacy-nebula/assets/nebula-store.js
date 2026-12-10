(function (window, document) {
  'use strict';

  const store = {};
  let config = {};
  try { config = JSON.parse(document.getElementById('nebula-store-config')?.textContent || '{}'); } catch (_) { /* Keep safe defaults for an invalid configuration. */ }
  const typeLabels = { in_game: 'Oyun içi ürün', digital: 'Dijital kod', downloadable: 'İndirilebilir dosya', ...config.labels };
  const filterKeys = new Set(['type', 'server', 'category', 'tag']);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const money = value => `${Math.max(0, Number(value) || 0).toFixed(2)} ₺`;

  store.escapeHtml = escapeHtml;
  store.typeLabel = type => typeLabels[type] || typeLabels.in_game;
  store.deliveryText = function (product) {
    if (product.type === 'digital') return 'Kod, satın alan hesabın lisanslarında görünür.';
    if (product.type === 'downloadable') return product.hasFile ? 'Dosyanı satın aldıktan sonra lisanslarından indirebilirsin.' : 'Bu ürüne henüz dosya eklenmemiş.';
    const servers = product.serverIds || [];
    return servers.length > 1 ? `${servers.length} sunucuya teslim edilir.` : 'Satın alma sonrasında sandığına teslim edilir.';
  };
  store.salePrice = function (product) {
    const price = Math.max(0, Number(product.price) || 0);
    const discount = Math.max(0, Number(product.discountValue) || 0);
    return Math.max(0, product.discountType === 'percentage' ? price * (1 - discount / 100) : price - discount);
  };
  store.inStock = function (product) {
    if (product.available === false) return false;
    if (!product.type || product.type === 'in_game') return true;
    return product.stock == null || Number(product.stock) < 0 || Number(product.stock) > 0;
  };
  store.productHref = function (product) {
    const slug = product.slug || product.id;
    const category = product.categorySlug || product.category_slug;
    const server = product.serverSlug || product.server_slug;
    if (slug && category) {
      return `/store/${encodeURIComponent(server || 'shop')}/${encodeURIComponent(category)}/${encodeURIComponent(slug)}`;
    }
    return '/store';
  };
  store.snapshot = function (product, quantity = product.quantity ?? 1) {
    const id = String(product.id || product._id || '').trim();
    quantity = Number(quantity);
    if (!id || !Number.isSafeInteger(quantity) || quantity < 1) throw new Error('Ürün adedi pozitif bir tam sayı olmalı.');
    const image = product.images?.[0] || product.image || '';
    return {
      id, quantity, name: product.name || 'Ürün', price: Number(product.price) || 0,
      image: /^https?:\/\//i.test(image) || /^\/(?!\/)/.test(image) ? image : '',
      type: product.type || 'in_game', discountType: product.discountType || null,
      discountValue: Number(product.discountValue) || 0,
      slug: product.slug || '', categorySlug: product.categorySlug || product.category_slug || '',
      serverSlug: product.serverSlug || product.server_slug || ''
    };
  };
  store.readCart = function () {
    try {
      const saved = LegacyCart.read();
      if (!Array.isArray(saved)) return [];
      const items = new Map();
      for (const product of saved) {
        try {
          const item = store.snapshot(product);
          const existing = items.get(item.id);
          if (existing) item.quantity += existing.quantity;
          if (Number.isSafeInteger(item.quantity)) items.set(item.id, item);
        } catch (_) { /* Ignore invalid legacy entries. */ }
      }
      return Array.from(items.values());
    } catch (_) { return []; }
  };
  store.saveCart = function (products) {
    // Only public product metadata is stored; never codes, files or payment details.
    LegacyCart.write(products.map(product => store.snapshot(product)));
  };
  store.addToCart = function (product, quantity = 1) {
    if (!store.inStock(product)) throw new Error('Bu ürün şu anda stokta yok.');
    const item = store.snapshot(product, quantity);
    const cart = store.readCart();
    const index = cart.findIndex(existing => existing.id === item.id);
    if (index >= 0) cart[index] = store.snapshot(item, cart[index].quantity + item.quantity);
    else cart.push(item);
    store.saveCart(cart);
  };
  store.purchaseItems = function (products) {
    return products.map(product => {
      const item = store.snapshot(product);
      return { productId: item.id, quantity: item.quantity };
    });
  };
  store.deliveryTarget = products => products.some(product => product.type === 'digital' || product.type === 'downloadable') ? '/licenses' : '/chest';
  store.openCardCheckout = function (signedIn, coupon) {
    if (!store.readCart().length) return;
    if (coupon) LegacyCart.setCoupon(coupon);
    else LegacyCart.setCoupon(null);
    const target = '/checkout?purpose=cart';
    window.location.href = signedIn ? target : `/auth/sign-in?return=${encodeURIComponent(target)}`;
  };

  function unwrapArray(response) {
    if (response?.success === false) throw new Error(response.message || 'Veriler alınamadı.');
    const data = response?.data ?? response;
    if (!Array.isArray(data)) throw new Error('Sunucudan beklenen liste alınamadı.');
    return data;
  }
  store.getProducts = async function (filter) {
    return unwrapArray(await window.crafter.store.getProducts(filter));
  };
  store.hydrateCart = async function (cart) {
    const products = await store.getProducts();
    const catalog = new Map(products.map(product => [String(product.id || product._id), product]));
    return cart.filter(item => catalog.has(item.id)).map(item => ({ ...catalog.get(item.id), id: item.id, quantity: item.quantity }));
  };

  function mountCatalog(root) {
    const form = root.querySelector('form');
    const filtersRoot = root.querySelector('[data-catalog-filters]');
    const productsRoot = root.querySelector('[data-catalog-products]');
    const status = root.querySelector('[data-catalog-status]');
    const retry = root.querySelector('[data-catalog-retry]');
    const category = root.dataset.category;
    let requestId = 0;
    let timer;

    function readFilters() {
      const values = new window.FormData(form);
      const filter = {};
      for (const key of filterKeys) {
        const selected = values.getAll(key).filter(Boolean);
        if (selected.length) filter[key] = selected;
      }
      // A category page always remains scoped, including after resetting filters.
      if (category) filter.category = [category];
      const query = String(values.get('q') || '').trim();
      if (query) filter.q = query;
      if (values.has('available')) filter.available = true;
      for (const key of ['priceMin', 'priceMax']) {
        const value = String(values.get(key) ?? '').trim();
        if (value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0) filter[key] = Number(value);
      }
      if (filter.priceMin != null && filter.priceMax != null && filter.priceMin > filter.priceMax) {
        throw new Error('En düşük fiyat, en yüksek fiyattan büyük olamaz.');
      }
      return filter;
    }
    async function load() {
      const current = ++requestId;
      retry.hidden = true;
      productsRoot.setAttribute('aria-busy', 'true');
      productsRoot.replaceChildren();
      status.textContent = 'Ürünler yükleniyor…';
      try {
        const filter = readFilters();
        const products = await store.getProducts(Object.keys(filter).length ? filter : undefined);
        if (current !== requestId) return;
        productsRoot.innerHTML = products.map(product => {
          const image = store.snapshot(product).image;
          const id = String(product.id || product._id || '');
          const available = store.inStock(product);
          return `<article class="nb-product-card">
            <a class="nb-product-card__media" href="${escapeHtml(store.productHref(product))}">${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(product.name)}" loading="lazy">` : '<span class="nb-product-card__placeholder"><i class="fa-solid fa-box-open" aria-hidden="true"></i></span>'}</a>
            <div class="nb-product-card__content"><span class="nb-market-eyebrow">${escapeHtml(store.typeLabel(product.type))}</span>
            <a href="${escapeHtml(store.productHref(product))}"><h3>${escapeHtml(product.name)}</h3></a>
            <p>${escapeHtml(store.deliveryText(product))}</p>
            <div class="nb-product-card__footer"><div class="nb-product-card__price"><small>${available ? 'Ürün fiyatı' : 'Stokta yok'}</small><strong>${money(store.salePrice(product))}</strong></div>
            <button type="button" data-catalog-add="${escapeHtml(id)}" aria-label="${escapeHtml(product.name)} ürününü sepete ekle" ${available ? '' : 'disabled'}><i class="fa-solid fa-cart-plus" aria-hidden="true"></i></button></div></div></article>`;
        }).join('');
        productsRoot.querySelectorAll('img').forEach(image => {
          const renderImage = () => { image.style.imageRendering = image.naturalWidth > 0 && image.naturalWidth <= 64 && image.naturalHeight <= 64 ? 'pixelated' : 'auto'; };
          const fallback = () => {
            const placeholder = document.createElement('span');
            placeholder.className = 'nb-product-card__placeholder';
            placeholder.innerHTML = '<i class="fa-solid fa-box-open" aria-hidden="true"></i>';
            image.replaceWith(placeholder);
          };
          if (image.complete) image.naturalWidth > 0 ? renderImage() : fallback();
          else {
            image.addEventListener('load', renderImage, { once: true });
            image.addEventListener('error', fallback, { once: true });
          }
        });
        productsRoot.querySelectorAll('[data-catalog-add]').forEach(button => button.addEventListener('click', () => {
          const product = products.find(item => String(item.id || item._id) === button.dataset.catalogAdd);
          if (product) window.addToCart(product);
        }));
        status.textContent = products.length ? `${products.length} ürün listeleniyor.` : 'Seçtiğiniz filtrelere uygun ürün bulunamadı.';
      } catch (error) {
        if (current !== requestId) return;
        status.textContent = error.message || 'Ürünler yüklenemedi.';
        retry.hidden = false;
      } finally {
        if (current === requestId) productsRoot.setAttribute('aria-busy', 'false');
      }
    }
    async function loadGroups() {
      filtersRoot.textContent = 'Filtreler yükleniyor…';
      try {
        const response = await window.crafter.store.getFilters();
        if (response?.success === false) throw new Error();
        const groups = response?.filters || response?.data?.filters;
        if (!Array.isArray(groups)) throw new Error();
        filtersRoot.innerHTML = groups.map(group => {
          if (category && group.id === 'category') return '';
          if (group.id === 'price') {
            return `<fieldset><legend>${escapeHtml(group.label)}</legend><div class="nb-catalog-price">
            <label>En düşük<input name="priceMin" type="number" min="0" step="0.01" placeholder="${escapeHtml(group.min ?? 0)}"></label>
            <label>En yüksek<input name="priceMax" type="number" min="0" step="0.01" placeholder="${escapeHtml(group.max ?? '')}"></label></div></fieldset>`;
          }
          if (group.id === 'available') {
            return `<fieldset><legend>${escapeHtml(group.label)}</legend><label class="nb-catalog-choice"><input type="checkbox" name="available" value="true"><span>Yalnızca stoktakiler</span></label></fieldset>`;
          }
          if (!filterKeys.has(group.id) || !Array.isArray(group.values)) return '';
          return `<fieldset><legend>${escapeHtml(group.label)}</legend>${group.values.map(value => `<label class="nb-catalog-choice"><input type="checkbox" name="${escapeHtml(group.id)}" value="${escapeHtml(value.id)}"><span>${escapeHtml(group.id === 'type' ? store.typeLabel(value.id) : value.label)}</span><small>${escapeHtml(value.count)}</small></label>`).join('')}</fieldset>`;
        }).join('');
      } catch (_) {
        filtersRoot.textContent = 'Filtreler yüklenemedi. Ürün aramasını kullanabilir veya tekrar deneyebilirsiniz.';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'nb-commerce-button';
        button.textContent = 'Filtreleri tekrar yükle';
        button.addEventListener('click', loadGroups);
        filtersRoot.append(button);
      }
    }
    form.addEventListener('submit', event => { event.preventDefault(); clearTimeout(timer); load(); });
    form.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(load, 250); });
    form.addEventListener('reset', () => { clearTimeout(timer); window.setTimeout(load, 0); });
    retry.addEventListener('click', load);
    loadGroups();
    load();
  }

  function mountBalanceSync() {
    const elements = document.querySelectorAll('[data-nebula-balance]');
    if (!elements.length || typeof window.crafter?.on !== 'function') return;
    let requestId = 0;
    async function refresh() {
      const current = ++requestId;
      try {
        const response = await window.crafter.users.getBalance('me');
        const data = response?.data || response;
        if (current !== requestId || response?.success === false || data?.balance == null || !Number.isFinite(Number(data.balance))) return;
        const text = `${data.balance} ${data.currency || '₺'}`;
        elements.forEach(element => {
          element.textContent = text;
          const badge = element.closest('.nebula-nav-credit');
          if (badge) badge.title = `Kredi bakiyesi: ${text}`;
        });
      } catch (_) { /* Keep the server-rendered balance if refreshing fails. */ }
    }
    ['cart:purchased', 'balance:sent', 'redeem:used'].forEach(event => window.crafter.on(event, refresh));
  }

  function mountLicenses(root) {
    const list = root.querySelector('[data-license-list]');
    const reload = root.querySelector('[data-license-reload]');
    const form = root.querySelector('[data-license-verify]');
    const result = root.querySelector('[data-license-result]');
    async function load() {
      reload.disabled = true;
      list.textContent = 'Lisanslar yükleniyor…';
      try {
        const licenses = unwrapArray(await window.crafter.licenses.list());
        list.innerHTML = licenses.length ? licenses.map(license => `<article class="nb-license-card">
          <header><div><span class="nb-market-eyebrow">${escapeHtml(store.typeLabel(license.type))}</span><h2>${escapeHtml(license.productName || 'Ürün')}</h2></div><span>${escapeHtml(license.status)}</span></header>
          <p>Lisans anahtarı</p><code>${escapeHtml(license.key)}</code>
          ${license.code ? `<p>Dijital kod</p><code>${escapeHtml(license.code)}</code>` : ''}
          ${license.hasDownload ? `<button class="nb-commerce-button" type="button" data-license-download="${escapeHtml(license.id)}">Dosyayı indir <i class="fa-solid fa-download" aria-hidden="true"></i></button>` : ''}</article>`).join('') : '<p>Henüz lisansınız yok. Satın aldığınız dijital kodlar ve dosyalar burada listelenir.</p>';
      } catch (error) {
        list.textContent = error.statusCode === 401 ? 'Lisanslarınızı görmek için giriş yapmalısınız.' : (error.message || 'Lisanslar yüklenemedi. Tekrar deneyin.');
      } finally { reload.disabled = false; }
    }
    if (list) {
      reload.addEventListener('click', load);
      list.addEventListener('click', async event => {
        const button = event.target.closest('[data-license-download]');
        if (!button || button.disabled) return;
        button.disabled = true;
        try {
          // URLs expire quickly. Obtain a fresh URL on every click and never cache it.
          const file = await window.crafter.licenses.download(button.dataset.licenseDownload);
          const url = new URL(file.url);
          if (!['https:', 'http:'].includes(url.protocol)) throw new Error('İndirme bağlantısı geçersiz.');
          window.location.href = url.href;
        } catch (error) {
          window.showToast?.(error.message || 'Dosya indirilemedi.', 'error');
        } finally { button.disabled = false; }
      });
      load();
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const key = form.elements.key.value.trim();
      if (!key) return;
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      result.textContent = 'Lisans doğrulanıyor…';
      try {
        const check = await window.crafter.licenses.verify(key);
        result.textContent = check.valid ? `Geçerli lisans: ${store.typeLabel(check.type)}.${check.downloadable ? ' Dosya indirme desteği var.' : ''}` : 'Lisans anahtarı geçersiz.';
      } catch (error) { result.textContent = error.message || 'Lisans doğrulanamadı.'; }
      finally { button.disabled = false; }
    });
  }

  window.Nebula = window.Nebula || {};
  window.Nebula.store = store;
  document.addEventListener('DOMContentLoaded', () => {
    mountBalanceSync();
    document.querySelectorAll('[data-nebula-catalog]').forEach(mountCatalog);
    document.querySelectorAll('[data-nebula-licenses]').forEach(mountLicenses);
  });
})(window, document);
