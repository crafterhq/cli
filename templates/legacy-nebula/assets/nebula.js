(function (window, document) {
  'use strict';

  const Nebula = window.Nebula || {};
  Nebula.version = '1.0.0';

  Nebula.formatTimeAgo = function (value, options = {}) {
    const timestamp = new Date(value).getTime();
    if (!Number.isFinite(timestamp)) return '';

    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    const units = [
      [31536000, 'yıl'],
      [2592000, 'ay'],
      [86400, 'gün'],
      [3600, 'saat'],
      [60, 'dakika']
    ];

    for (const [duration, label] of units) {
      const amount = Math.floor(seconds / duration);
      if (amount >= 1) return `${amount} ${label} önce`;
    }

    return options.justNow || `${seconds} saniye önce`;
  };

  Nebula.formatDuration = function (start, end) {
    if (end === '-1' || !end) return 'Kalıcı';

    const startTime = new Date(start).getTime();
    const endTime = new Date(end).getTime();
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return 'Bilinmiyor';

    const difference = endTime - startTime;
    if (difference <= 0) return 'Süresi Doldu';

    const days = Math.floor(difference / 86400000);
    const hours = Math.floor((difference % 86400000) / 3600000);
    const minutes = Math.floor((difference % 3600000) / 60000);

    if (days > 0) return `${days} gün`;
    if (hours > 0) return `${hours} saat`;
    return `${minutes} dakika`;
  };

  Nebula.copyText = async function (value, successMessage = 'Panoya kopyalandı!') {
    const text = String(value ?? '').trim();
    if (!text) return false;

    try {
      await navigator.clipboard.writeText(text);
      window.showToast?.(successMessage, 'success');
      return true;
    } catch (error) {
      console.error('[Nebula] Pano erişimi başarısız:', error);
      window.showToast?.('Kopyalama işlemi başarısız oldu.', 'error');
      return false;
    }
  };

  Nebula.fetchMinecraftStatus = async function (serverIp) {
    const ip = String(serverIp || '').trim();
    if (!ip) return null;

    const providers = [
      `https://mcapi.tr/api/v1/status/${encodeURIComponent(ip)}?t=${Date.now()}`,
      `https://mcapi.tr/api/v1/server/${encodeURIComponent(ip)}?t=${Date.now()}`,
    ];

    for (const url of providers) {
      try {
        const response = await fetch(url);
        if (!response.ok) continue;

        const payload = await response.json();
        const data = payload.data || payload.server || payload;
        return {
          online: data.online === true,
          playersOnline: Number.isFinite(Number(data.players?.online)) ? Number(data.players.online) : null,
          data
        };
      } catch (error) {
        console.warn('[Nebula] Sunucu durum sağlayıcısı yanıt vermedi:', error);
      }
    }

    return null;
  };

  document.addEventListener('click', function (event) {
    const trigger = event.target.closest('[data-nebula-copy-text], [data-nebula-copy], [data-nebula-copy-children]');
    if (!trigger) return;

    event.preventDefault();

    let value = trigger.dataset.nebulaCopyText || '';
    if (trigger.dataset.nebulaCopy) {
      value = document.querySelector(trigger.dataset.nebulaCopy)?.textContent || '';
    } else if (trigger.dataset.nebulaCopyChildren) {
      const container = document.querySelector(trigger.dataset.nebulaCopyChildren);
      value = Array.from(container?.children || [], (child) => child.textContent.trim()).filter(Boolean).join('\n');
    }

    if (trigger.dataset.nebulaCopyIgnore === value.trim()) return;
    Nebula.copyText(value, trigger.dataset.nebulaCopyMessage);
  });

  document.addEventListener('click', function (event) {
    document.querySelectorAll('.nb-nav-item[data-nebula-nav][open]').forEach(menu => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    const menu = event.target.closest('details[data-nebula-nav]');
    document.querySelectorAll('details[data-nebula-nav][open]').forEach(item => { item.open = false; });
    if (menu) { menu.querySelector('summary')?.focus(); event.preventDefault(); }
  });

  window.Nebula = Nebula;
})(window, document);
