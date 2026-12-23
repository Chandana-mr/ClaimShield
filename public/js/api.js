/* API Client & UI Helpers */
(function () {
  async function request(url, options = {}) {
    const headers = {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };

    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers,
    });

    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }

    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function ensureToastContainer() {
    let el = document.querySelector('.toast-container');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast-container';
      document.body.appendChild(el);
    }
    return el;
  }

  function toast(message, type = 'info') {
    const container = ensureToastContainer();
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    container.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transform = 'translateY(8px)';
      div.style.transition = 'opacity 220ms ease, transform 220ms ease';
      setTimeout(() => div.remove(), 240);
    }, 3400);
  }

  function formatCurrency(val) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    }).format(Number(val) || 0);
  }

  function formatCurrencyExact(val) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(val) || 0);
  }

  function formatDate(str) {
    if (!str) return '—';
    const d = new Date(str.includes('T') || str.includes(' ') ? str.replace(' ', 'T') : `${str}T00:00:00`);
    if (Number.isNaN(d.getTime())) return str;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function slugify(val) {
    return String(val || '').toLowerCase().replaceAll(' ', '-');
  }

  function riskColor(levelOrScore) {
    if (typeof levelOrScore === 'number') {
      if (levelOrScore >= 75) return '#ef4444';
      if (levelOrScore >= 55) return '#f97316';
      if (levelOrScore >= 30) return '#f59e0b';
      return '#10b981';
    }
    const key = String(levelOrScore || '').toLowerCase();
    if (key === 'critical') return '#ef4444';
    if (key === 'high') return '#f97316';
    if (key === 'medium') return '#f59e0b';
    return '#10b981';
  }

  window.ClaimShieldAPI = {
    get: (url) => request(url, { method: 'GET' }),
    post: (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) }),
    patch: (url, body) => request(url, { method: 'PATCH', body: JSON.stringify(body) }),
    delete: (url) => request(url, { method: 'DELETE' }),
    toast,
    formatCurrency,
    formatCurrencyExact,
    formatDate,
    escapeHtml,
    slugify,
    riskColor,
  };
})();
