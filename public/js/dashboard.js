/* ClaimShield Kaggle-Powered Dashboard Controller */
(function () {
  const API = window.ClaimShieldAPI;
  const { escapeHtml, formatCurrency, formatDate, slugify, riskColor, toast } = API;

  const STAFF_ROLES = new Set(['admin', 'adjuster', 'investigator']);
  const VIEW_META = {
    overview: ['Overview', 'Powered by 39,600 real Kaggle health insurance records'],
    claims: ['Claims Registry', 'Search, filter & paginate across 20,100 real Kaggle claims'],
    submit: ['Submit Claim', 'Create a claim with instant Kaggle-calibrated 8-factor risk scoring'],
    simulator: ['Risk Simulator', 'Interactive fraud assessment sandbox (no DB write)'],
    insights: ['Dataset Insights', 'Real model accuracy, confusion matrix & Kaggle fraud drivers'],
    health: ['Health Benchmarks', '15,000 member health profiles & cohort claim cost estimator'],
    alerts: ['Fraud Alerts', 'Triage top automated high-risk & anomaly triggers'],
    providers: ['Providers (1,000)', 'Hospital fraud rates aggregated from Kaggle Hospital_ID'],
    audit: ['Audit Log', 'Chronological activity, dataset imports & adjudication history'],
    profile: ['Profile & Settings', 'Manage your account, appearance & session'],
  };

  const state = {
    user: null,
    isStaff: false,
    providers: [],
    currentView: 'overview',
    claimsPage: 1,
    claimsTotalPages: 1,
    enhPage: 1,
    enhTotalPages: 1,
    hpPage: 1,
    hpTotalPages: 1,
    insightsLoaded: false,
    healthLoaded: false,
  };

  function formatCompact(val) {
    const n = Number(val) || 0;
    if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${Math.round(n)}`;
  }

  function getInitials(name) {
    return String(name || 'CS').trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('');
  }

  function badge(text, extraClass = '') {
    const cls = slugify(text);
    return `<span class="badge badge-${escapeHtml(cls)} ${extraClass}">${escapeHtml(text)}</span>`;
  }

  function truthBadge(val) {
    if (val === true || val === 1) return `<span class="badge badge-critical">Fraud</span>`;
    if (val === false || val === 0) return `<span class="badge badge-low">Legit</span>`;
    return `<span class="badge badge-info badge-no-dot">New</span>`;
  }

  function renderRadialGauge(score, level) {
    const clamped = Math.max(0, Math.min(100, Number(score) || 0));
    const color = riskColor(clamped);
    const radius = 58;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (clamped / 100) * circumference;

    return `
      <svg width="164" height="164" viewBox="0 0 160 160" role="img" aria-label="Fraud risk score ${clamped} out of 100">
        <circle cx="80" cy="80" r="${radius}" fill="none" stroke="var(--border)" stroke-width="14"/>
        <circle cx="80" cy="80" r="${radius}" fill="none" stroke="${color}" stroke-width="14"
          stroke-linecap="round"
          stroke-dasharray="${circumference.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
          transform="rotate(-90 80 80)"
          style="transition: stroke-dashoffset 400ms cubic-bezier(0.22,1,0.36,1), stroke 260ms ease"/>
        <text x="80" y="76" text-anchor="middle" fill="var(--text)" font-size="34" font-weight="800" class="tabular">${clamped}</text>
        <text x="80" y="96" text-anchor="middle" fill="var(--text-muted)" font-size="11" font-weight="600">/ 100 RISK</text>
        <text x="80" y="114" text-anchor="middle" fill="${color}" font-size="12" font-weight="700">${escapeHtml(level)}</text>
      </svg>
    `;
  }

  function renderFactorBars(factors = []) {
    if (!factors.length) return '<p class="cell-sub">No risk factors available.</p>';
    return factors.map((f) => {
      const pct = Math.min(100, Math.round((Number(f.points) / Math.max(1, Number(f.maxPoints))) * 100));
      const color = f.severity === 'critical'
        ? '#ef4444'
        : f.severity === 'high'
          ? '#f97316'
          : f.severity === 'medium'
            ? '#f59e0b'
            : '#10b981';
      return `
        <div class="factor-item">
          <div class="factor-head">
            <span>${escapeHtml(f.label)}</span>
            <span class="tabular" style="color:${f.points > 0 ? color : 'var(--text-muted)'}">+${f.points} / ${f.maxPoints}</span>
          </div>
          <div class="factor-bar"><div class="factor-bar-fill" style="width:${pct}%;background:${color}"></div></div>
          <div class="factor-detail">${escapeHtml(f.detail)}</div>
        </div>
      `;
    }).join('');
  }

  function renderRateBars(containerId, items, valueKey, formatFn, colorFn) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!items || !items.length) {
      el.innerHTML = '<div class="empty-state">No data available.</div>';
      return;
    }
    const maxVal = Math.max(...items.map((x) => Number(x[valueKey]) || 0), 1);
    el.innerHTML = items.map((item) => {
      const val = Number(item[valueKey]) || 0;
      const pct = Math.max(3, Math.round((val / maxVal) * 100));
      const color = colorFn ? colorFn(val, item) : 'linear-gradient(90deg, #0d9488, #3b82f6)';
      return `
        <div class="rate-bar-row">
          <span class="rate-bar-label" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>
          <div class="rate-bar-track"><div class="rate-bar-fill" style="width:${pct}%;background:${color}"></div></div>
          <span class="rate-bar-val">${formatFn(val, item)}</span>
        </div>
      `;
    }).join('');
  }

  function renderTrendChart(yearly = []) {
    const box = document.getElementById('trend-chart');
    if (!box) return;
    if (!yearly.length) {
      box.innerHTML = '<div class="empty-state">No yearly trend data available yet.</div>';
      return;
    }

    const w = 640;
    const h = 230;
    const padL = 62;
    const padR = 20;
    const padT = 24;
    const padB = 38;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxVal = Math.max(...yearly.map((m) => Number(m.billed_total) || 0), 1);
    const niceMax = maxVal * 1.15;

    const barSlot = plotW / Math.max(1, yearly.length);
    const barW = Math.min(54, barSlot * 0.56);

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const y = padT + plotH - t * plotH;
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--chart-grid)" stroke-dasharray="${t === 0 ? '' : '4 4'}"/>
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="var(--text-muted)" font-size="11">${formatCompact(t * niceMax)}</text>
      `;
    }).join('');

    const bars = yearly.map((m, i) => {
      const val = Number(m.billed_total) || 0;
      const bh = Math.max(4, (val / niceMax) * plotH);
      const x = padL + i * barSlot + (barSlot - barW) / 2;
      const y = padT + plotH - bh;
      const fraudCount = Number(m.fraud_count) || 0;
      return `
        <g>
          <rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="8" fill="url(#barMainGrad)">
            <title>${escapeHtml(m.year)}: ${Number(m.claim_count).toLocaleString()} claims, ${fraudCount.toLocaleString()} fraud</title>
          </rect>
          <text x="${x + barW / 2}" y="${y - 6}" text-anchor="middle" fill="var(--text)" font-size="10.5" font-weight="700">${formatCompact(val)}</text>
          <text x="${x + barW / 2}" y="${h - 14}" text-anchor="middle" fill="var(--text-muted)" font-size="11">${escapeHtml(m.year)}</text>
          ${fraudCount > 0 ? `<circle cx="${x + barW - 4}" cy="${y + 6}" r="4.5" fill="#ef4444" stroke="var(--surface-strong)" stroke-width="1.5"><title>${fraudCount.toLocaleString()} labeled fraud claim(s)</title></circle>` : ''}
        </g>
      `;
    }).join('');

    box.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="100%" style="display:block;max-height:250px">
        <defs>
          <linearGradient id="barMainGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#14b8a6" stop-opacity="0.95"/>
            <stop offset="100%" stop-color="#0284c7" stop-opacity="0.58"/>
          </linearGradient>
        </defs>
        ${gridLines}
        ${bars}
      </svg>
    `;
  }

  function renderRiskDonut(dist = []) {
    const box = document.getElementById('risk-donut');
    if (!box) return;
    const levels = ['Low', 'Medium', 'High', 'Critical'];
    const map = Object.fromEntries(dist.map((d) => [d.risk_level, Number(d.count) || 0]));
    const total = levels.reduce((acc, k) => acc + (map[k] || 0), 0);
    if (!total) {
      box.innerHTML = '<div class="empty-state">No claims to visualize yet.</div>';
      return;
    }

    const r = 60;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    const segments = levels.map((lvl) => {
      const count = map[lvl] || 0;
      if (!count) return '';
      const dash = (count / total) * circ;
      const seg = `<circle cx="84" cy="84" r="${r}" fill="none" stroke="${riskColor(lvl)}" stroke-width="22"
        stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}"
        stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 84 84)"/>`;
      offset += dash;
      return seg;
    }).join('');

    const legend = levels.map((lvl) => {
      const count = map[lvl] || 0;
      const pct = Math.round((count / total) * 100);
      return `
        <div class="legend-row">
          <span class="legend-label"><span class="legend-dot" style="background:${riskColor(lvl)}"></span>${lvl}</span>
          <strong class="tabular">${count.toLocaleString()} <span style="color:var(--text-muted);font-weight:500">(${pct}%)</span></strong>
        </div>
      `;
    }).join('');

    box.innerHTML = `
      <svg width="168" height="168" viewBox="0 0 168 168" role="img" aria-label="Risk distribution donut chart">
        <circle cx="84" cy="84" r="${r}" fill="none" stroke="var(--border)" stroke-width="22"/>
        ${segments}
        <text x="84" y="80" text-anchor="middle" fill="var(--text)" font-size="22" font-weight="800" class="tabular">${total.toLocaleString()}</text>
        <text x="84" y="99" text-anchor="middle" fill="var(--text-muted)" font-size="11" font-weight="600">CLAIMS</text>
      </svg>
      <div class="donut-legend">${legend}</div>
    `;
  }

  function switchView(viewName) {
    if (!VIEW_META[viewName]) viewName = 'overview';
    if ((viewName === 'alerts' || viewName === 'audit') && !state.isStaff) viewName = 'overview';
    state.currentView = viewName;

    document.querySelectorAll('.view-panel').forEach((el) => el.classList.remove('active'));
    document.getElementById(`view-${viewName}`)?.classList.add('active');
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-nav') === viewName);
    });

    const [title, sub] = VIEW_META[viewName];
    document.getElementById('topbar-title').textContent = title;
    document.getElementById('topbar-subtitle').textContent = sub;

    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.remove('open');

    if (viewName === 'overview') loadDashboardSummary();
    if (viewName === 'claims') loadClaims();
    if (viewName === 'insights') loadInsights();
    if (viewName === 'health') loadHealthView();
    if (viewName === 'alerts') loadAlerts();
    if (viewName === 'providers') loadProvidersTable();
    if (viewName === 'audit') loadAuditLogs();
    if (viewName === 'simulator') runSimulator();
    if (viewName === 'submit') runSubmitPreview();
  }

  async function loadDashboardSummary() {
    try {
      const data = await API.get('/api/dashboard/summary');
      const { kpi, datasets, modelMetrics, riskDistribution, yearlyTrend, priorityClaims, topProviders } = data;

      document.getElementById('pill-fraud').textContent = Number(datasets.fraud_claims).toLocaleString();
      document.getElementById('pill-enh').textContent = Number(datasets.enhanced_claims).toLocaleString();
      document.getElementById('pill-health').textContent = Number(datasets.health_profiles).toLocaleString();
      document.getElementById('pill-hosp').textContent = Number(datasets.providers).toLocaleString();
      document.getElementById('pill-acc').textContent = modelMetrics ? `${modelMetrics.accuracy}%` : '—';

      document.getElementById('kpi-total-claims').textContent = kpi.total_claims.toLocaleString();
      document.getElementById('kpi-total-claims-sub').textContent = `${kpi.approved_claims.toLocaleString()} auto-approved · ${kpi.pending_claims.toLocaleString()} under review`;
      document.getElementById('kpi-total-billed').textContent = formatCompact(kpi.total_billed);
      document.getElementById('kpi-total-approved-sub').textContent = `Approved payout: ${formatCompact(kpi.total_approved)}`;
      document.getElementById('kpi-flagged-claims').textContent = kpi.flagged_claims.toLocaleString();
      document.getElementById('kpi-exposure-sub').textContent = `Labeled fraud: ${kpi.actual_fraud_claims.toLocaleString()} (${kpi.total_claims ? ((kpi.actual_fraud_claims / kpi.total_claims) * 100).toFixed(1) : '0'}%)`;
      document.getElementById('kpi-avg-risk').textContent = kpi.avg_risk_score;
      document.getElementById('kpi-avg-risk-sub').textContent = modelMetrics ? `Model F1: ${modelMetrics.f1_score}% · Threshold ≥ ${modelMetrics.threshold}` : 'Calibrated 0–100 index';

      const alertBadge = document.getElementById('nav-alert-count');
      if (state.isStaff && kpi.open_alerts > 0) {
        alertBadge.textContent = kpi.open_alerts;
        alertBadge.style.display = 'inline-flex';
      } else {
        alertBadge.style.display = 'none';
      }

      renderTrendChart(yearlyTrend);
      renderRiskDonut(riskDistribution);

      const pBody = document.getElementById('priority-claims-body');
      if (!priorityClaims.length) {
        pBody.innerHTML = '<tr><td colspan="5" class="empty-state">No claims found. Submit a claim to get started.</td></tr>';
      } else {
        pBody.innerHTML = priorityClaims.map((c) => `
          <tr class="clickable" data-open-claim="${c.id}">
            <td><div class="cell-main">${escapeHtml(c.claim_number)}</div><div class="cell-sub tabular">${escapeHtml(c.policy_number)}</div></td>
            <td><div>${escapeHtml(c.provider_specialty)}</div><div class="cell-sub">${escapeHtml(c.provider_type)}</div></td>
            <td class="tabular" style="font-weight:600">${formatCompact(c.billed_amount)}</td>
            <td>
              <div class="score-chip" style="color:${riskColor(c.risk_score)}">
                <span>${c.risk_score}</span>
                <div class="mini-bar"><div class="mini-bar-fill" style="width:${c.risk_score}%;background:${riskColor(c.risk_score)}"></div></div>
              </div>
            </td>
            <td>${truthBadge(c.is_fraudulent)}</td>
          </tr>
        `).join('');
      }

      const provBox = document.getElementById('top-providers-list');
      provBox.innerHTML = topProviders.map((p) => `
        <div class="provider-item">
          <div>
            <div class="cell-main">${escapeHtml(p.name)}</div>
            <div class="cell-sub">${escapeHtml(p.specialty)} · ${escapeHtml(p.network_status)}</div>
          </div>
          <div class="provider-rate">
            <div class="tabular" style="color:${p.risk_tier === 'High' ? 'var(--critical-text)' : p.risk_tier === 'Medium' ? 'var(--medium-text)' : 'var(--low-text)'}">${Number(p.historical_flag_rate).toFixed(1)}%</div>
            <div class="cell-sub">${p.fraud_dataset_claims}/${p.claim_count} fraud</div>
          </div>
        </div>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadClaims() {
    const params = new URLSearchParams({
      search: document.getElementById('filter-search').value.trim(),
      provider_type: document.getElementById('filter-prov-type').value,
      specialty: document.getElementById('filter-specialty').value,
      risk_level: document.getElementById('filter-risk').value,
      fraud_label: document.getElementById('filter-fraud-label').value,
      status: document.getElementById('filter-status').value,
      sort: document.getElementById('filter-sort').value,
      page: String(state.claimsPage),
      pageSize: '25',
    });

    try {
      const { claims, total, page, pageSize, totalPages } = await API.get(`/api/claims?${params.toString()}`);
      state.claimsPage = page;
      state.claimsTotalPages = totalPages;

      const start = total ? (page - 1) * pageSize + 1 : 0;
      const end = Math.min(total, page * pageSize);
      document.getElementById('claims-page-info').textContent = `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()} claims`;
      document.getElementById('claims-page-num').textContent = `${page} / ${totalPages}`;
      document.getElementById('claims-prev').disabled = page <= 1;
      document.getElementById('claims-next').disabled = page >= totalPages;

      const tbody = document.getElementById('claims-table-body');
      if (!claims.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty-state">No matching claims found.</td></tr>';
        return;
      }
      tbody.innerHTML = claims.map((c) => `
        <tr class="clickable" data-open-claim="${c.id}">
          <td><div class="cell-main">${escapeHtml(c.claim_number)}</div><div class="cell-sub tabular">${escapeHtml(c.policy_number)}</div></td>
          <td><div class="cell-main">HSP-${escapeHtml(c.hospital_id || '—')}</div><div class="cell-sub">${escapeHtml(c.provider_type)}</div></td>
          <td><div>${escapeHtml(c.provider_specialty)}</div><div class="cell-sub">${escapeHtml(c.claim_type)} · ${escapeHtml(c.diagnosis_code)}</div></td>
          <td class="tabular">${c.num_procedures} proc<div class="cell-sub">${Math.round(Number(c.distance_miles) || 0)} mi</div></td>
          <td class="tabular" style="font-weight:700">${formatCompact(c.billed_amount)}</td>
          <td>
            <div class="score-chip" style="color:${riskColor(c.risk_score)}">
              <span>${c.risk_score}</span>
              <div class="mini-bar"><div class="mini-bar-fill" style="width:${c.risk_score}%;background:${riskColor(c.risk_score)}"></div></div>
            </div>
            <div class="cell-sub">${escapeHtml(c.risk_level)}</div>
          </td>
          <td>${truthBadge(c.is_fraudulent)}</td>
          <td>${badge(c.status)}</td>
        </tr>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadInsights() {
    try {
      const data = await API.get('/api/insights/datasets');
      const { modelMetrics: m, fraudInsights: fi, enhancedInsights: ei } = data;

      if (m) {
        document.getElementById('model-metric-strip').innerHTML = `
          <div class="metric-mini"><strong>${m.accuracy}%</strong><span>Accuracy</span></div>
          <div class="metric-mini"><strong>${m.precision_score}%</strong><span>Precision</span></div>
          <div class="metric-mini"><strong>${m.recall_score}%</strong><span>Recall</span></div>
          <div class="metric-mini"><strong>${m.f1_score}%</strong><span>F1 Score</span></div>
        `;
        document.getElementById('confusion-matrix').innerHTML = `
          <div class="matrix-cell tp"><strong>${m.true_positives.toLocaleString()}</strong><span>True Positives (Fraud caught)</span></div>
          <div class="matrix-cell fp"><strong>${m.false_positives.toLocaleString()}</strong><span>False Positives (Legit flagged)</span></div>
          <div class="matrix-cell fn"><strong>${m.false_negatives.toLocaleString()}</strong><span>False Negatives (Fraud missed)</span></div>
          <div class="matrix-cell tn"><strong>${m.true_negatives.toLocaleString()}</strong><span>True Negatives (Legit cleared)</span></div>
        `;
      }

      const rateColor = (v) => v >= 40 ? '#ef4444' : v >= 28 ? '#f97316' : v >= 20 ? '#f59e0b' : '#10b981';
      renderRateBars('chart-prov-type', fi.byProviderType, 'fraud_rate', (v) => `${v}%`, rateColor);
      renderRateBars('chart-specialty', fi.bySpecialty, 'fraud_rate', (v) => `${v}%`, rateColor);
      renderRateBars('chart-procs', fi.byProcedureBucket, 'fraud_rate', (v) => `${v}%`, rateColor);
      renderRateBars(
        'chart-amount-dist',
        [...fi.byAmountBucket, ...fi.byDistanceBucket],
        'fraud_rate',
        (v) => `${v}%`,
        rateColor
      );

      renderRateBars('enh-status-bars', ei.byStatus, 'count', (v) => v.toLocaleString(), () => 'linear-gradient(90deg, #0d9488, #38bdf8)');
      renderRateBars('enh-method-bars', ei.byMethod, 'count', (v) => v.toLocaleString(), () => 'linear-gradient(90deg, #3b82f6, #14b8a6)');
      state.insightsLoaded = true;
      loadEnhancedTable();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadEnhancedTable() {
    const params = new URLSearchParams({
      search: document.getElementById('enh-search').value.trim(),
      status: document.getElementById('enh-status').value,
      method: document.getElementById('enh-method').value,
      page: String(state.enhPage),
      pageSize: '15',
    });
    try {
      const { rows, total, page, pageSize, totalPages } = await API.get(`/api/enhanced-claims?${params.toString()}`);
      state.enhPage = page;
      state.enhTotalPages = totalPages;
      const start = total ? (page - 1) * pageSize + 1 : 0;
      const end = Math.min(total, page * pageSize);
      document.getElementById('enh-page-info').textContent = `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`;
      document.getElementById('enh-page-num').textContent = `${page} / ${totalPages}`;
      document.getElementById('enh-prev').disabled = page <= 1;
      document.getElementById('enh-next').disabled = page >= totalPages;

      document.getElementById('enh-table-body').innerHTML = rows.length
        ? rows.map((r) => `
          <tr>
            <td class="cell-main tabular">${escapeHtml(String(r.claim_id).slice(0, 8))}…</td>
            <td class="tabular">${formatDate(r.claim_date)}</td>
            <td>${escapeHtml(r.provider_specialty)}</td>
            <td>${escapeHtml(r.claim_type)}</td>
            <td>${escapeHtml(r.submission_method)}</td>
            <td class="tabular">${formatCurrency(r.patient_income)}</td>
            <td class="tabular" style="font-weight:700">${formatCurrency(r.claim_amount)}</td>
            <td>${badge(r.claim_status)}</td>
          </tr>
        `).join('')
        : '<tr><td colspan="8" class="empty-state">No enhanced claims match.</td></tr>';
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadHealthView() {
    if (!state.healthLoaded) {
      try {
        const data = await API.get('/api/insights/datasets');
        const hi = data.healthInsights;
        renderRateBars('health-smoker-bars', hi.smoker, 'avg_claim', (v) => formatCurrency(v), (v, it) => it.label === 'Smoker' ? '#ef4444' : '#10b981');
        renderRateBars('health-disease-bars', hi.diseases, 'avg_claim', (v) => formatCurrency(v), () => 'linear-gradient(90deg, #0d9488, #3b82f6)');
        state.healthLoaded = true;
      } catch (err) {
        toast(err.message, 'error');
      }
    }
    loadHealthProfilesTable();
    runHealthEstimate();
  }

  async function loadHealthProfilesTable() {
    const params = new URLSearchParams({
      search: document.getElementById('hp-search').value.trim(),
      smoker: document.getElementById('hp-smoker').value,
      page: String(state.hpPage),
      pageSize: '15',
    });
    try {
      const { rows, total, page, pageSize, totalPages } = await API.get(`/api/health-profiles?${params.toString()}`);
      state.hpPage = page;
      state.hpTotalPages = totalPages;
      const start = total ? (page - 1) * pageSize + 1 : 0;
      const end = Math.min(total, page * pageSize);
      document.getElementById('hp-page-info').textContent = `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`;
      document.getElementById('hp-page-num').textContent = `${page} / ${totalPages}`;
      document.getElementById('hp-prev').disabled = page <= 1;
      document.getElementById('hp-next').disabled = page >= totalPages;

      document.getElementById('hp-table-body').innerHTML = rows.length
        ? rows.map((r) => `
          <tr>
            <td><strong>${r.age}</strong> · ${escapeHtml(r.sex)}</td>
            <td class="tabular">${Number(r.bmi).toFixed(1)} / ${r.bloodpressure}</td>
            <td>${escapeHtml(r.hereditary_diseases)}</td>
            <td>${r.smoker ? badge('High', 'badge-no-dot').replace('High', 'Smoker') : badge('Low', 'badge-no-dot').replace('Low', 'No')}</td>
            <td>${r.diabetes ? 'Yes' : 'No'}</td>
            <td>${escapeHtml(r.city)}</td>
            <td>${escapeHtml(r.job_title)}</td>
            <td class="tabular" style="font-weight:700">${formatCurrency(r.claim_cost)}</td>
          </tr>
        `).join('')
        : '<tr><td colspan="8" class="empty-state">No profiles match.</td></tr>';
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function runHealthEstimate() {
    try {
      const { estimate } = await API.post('/api/health-profiles/estimate', {
        age: Number(document.getElementById('est-age').value) || 42,
        bmi: Number(document.getElementById('est-bmi').value) || 28,
        hereditary_diseases: document.getElementById('est-disease').value,
        smoker: document.getElementById('est-smoker').checked,
        diabetes: document.getElementById('est-diabetes').checked,
      });
      const box = document.getElementById('est-result');
      box.innerHTML = `
        <span>Matched ${Number(estimate.matched).toLocaleString()} similar Kaggle member(s)</span>
        <strong style="font-size:1.6rem;color:var(--accent)">${formatCurrency(estimate.avg_cost)}</strong>
        <span style="margin-top:4px">Range: ${formatCurrency(estimate.min_cost)} – ${formatCurrency(estimate.max_cost)}</span>
      `;
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function openClaimDrawer(claimId) {
    const overlay = document.getElementById('drawer-overlay');
    const drawer = document.getElementById('claim-drawer');
    const body = document.getElementById('drawer-body');
    body.innerHTML = '<div class="empty-state">Loading claim assessment…</div>';
    overlay.classList.add('open');
    drawer.classList.add('open');

    try {
      const { claim: c, alerts } = await API.get(`/api/claims/${claimId}`);
      document.getElementById('drawer-claim-number').textContent = c.claim_number;
      document.getElementById('drawer-claim-sub').textContent = `${c.policy_number} · ${c.provider_type} · ${c.provider_specialty}`;

      const alertsHtml = alerts.length
        ? alerts.map((a) => `
            <div class="alert-card ${escapeHtml(a.severity.toLowerCase())}" style="padding:12px 14px">
              <div class="alert-body">
                <div class="alert-meta">${badge(a.severity)} <span>${escapeHtml(a.rule_code)}</span> ${badge(a.status, 'badge-no-dot')}</div>
                <h4>${escapeHtml(a.title)}</h4>
                <p>${escapeHtml(a.description)}</p>
              </div>
            </div>
          `).join('')
        : '<div class="cell-sub">No persisted alerts for this claim.</div>';

      const reviewSection = state.isStaff ? `
        <div class="review-box">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <strong style="font-size:0.92rem">Adjudication &amp; Review</strong>
            ${badge(c.status)}
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="rev-status">Status</label>
              <select id="rev-status" class="select">
                ${['Submitted', 'Under Review', 'Flagged', 'Investigating', 'Approved', 'Denied'].map((s) => `<option value="${s}" ${c.status === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="rev-approved">Approved payout ($)</label>
              <input id="rev-approved" type="number" min="0" step="1" class="input tabular" value="${Math.round(Number(c.approved_amount) || 0)}" />
            </div>
            <div class="field span-2">
              <label for="rev-notes">Reviewer notes</label>
              <textarea id="rev-notes" class="textarea">${escapeHtml(c.reviewer_notes || '')}</textarea>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="rev-save-btn" type="button" class="btn btn-primary btn-sm">Save Decision</button>
            <button id="rev-approve-quick" type="button" class="btn btn-success btn-sm">Approve</button>
            <button id="rev-siu-quick" type="button" class="btn btn-warn btn-sm">Escalate SIU</button>
            ${state.user.role === 'admin' ? '<button id="rev-delete-btn" type="button" class="btn btn-danger btn-sm" style="margin-left:auto">Delete</button>' : ''}
          </div>
        </div>
      ` : '';

      body.innerHTML = `
        <div class="gauge-panel">
          ${renderRadialGauge(c.risk_score, c.risk_level)}
          <div style="display:flex;gap:8px;align-items:center">
            ${truthBadge(c.is_fraudulent)}
            ${badge(c.status)}
            ${c.is_duplicate ? badge('Duplicate ID', 'badge-critical') : ''}
          </div>
          <div class="gauge-rec"><strong>Recommendation:</strong> ${escapeHtml(c.risk_recommendation || 'Standard processing.')}</div>
        </div>

        <div class="detail-grid">
          <div class="detail-box"><span>Claim Amount</span><strong class="tabular">${formatCurrency(c.billed_amount)}</strong></div>
          <div class="detail-box"><span>Approved Payout</span><strong class="tabular">${formatCurrency(c.approved_amount)}</strong></div>
          <div class="detail-box"><span>Provider / Hospital</span><strong>${escapeHtml(c.provider_name)}</strong></div>
          <div class="detail-box"><span>Hospital Fraud Rate</span><strong>${Number(c.provider_flag_rate || 0).toFixed(1)}% (${escapeHtml(c.provider_risk_tier)})</strong></div>
          <div class="detail-box"><span>Service / Admission</span><strong>${escapeHtml(c.claim_type)} · ${escapeHtml(c.admission_type)}</strong></div>
          <div class="detail-box"><span>ICD-10 / CPT</span><strong>${escapeHtml(c.diagnosis_code)} / ${escapeHtml(c.procedure_code)}</strong></div>
          <div class="detail-box"><span>Procedures / Distance</span><strong>${c.num_procedures} proc · ${Math.round(Number(c.distance_miles) || 0)} mi</strong></div>
          <div class="detail-box"><span>LOS / Submitted Late</span><strong>${c.length_of_stay}d · ${c.submitted_late ? 'Late' : 'On time'}</strong></div>
        </div>

        ${c.description ? `<div class="detail-box"><span>Summary</span><p style="margin:4px 0 0;font-size:0.86rem;color:var(--text-secondary)">${escapeHtml(c.description)}</p></div>` : ''}

        <div>
          <h4 style="margin:0 0 10px;font-size:0.94rem">8-Factor Kaggle Risk Breakdown</h4>
          <div class="factor-list">${renderFactorBars(c.risk_factors)}</div>
        </div>

        <div>
          <h4 style="margin:0 0 10px;font-size:0.94rem">Alerts (${alerts.length})</h4>
          <div class="alert-list">${alertsHtml}</div>
        </div>

        ${reviewSection}
      `;

      const saveReview = async (statusOverride, approvedOverride) => {
        const status = statusOverride || document.getElementById('rev-status').value;
        const approved_amount = approvedOverride !== undefined
          ? approvedOverride
          : Number(document.getElementById('rev-approved').value) || 0;
        const reviewer_notes = document.getElementById('rev-notes').value.trim();
        try {
          await API.patch(`/api/claims/${claimId}/review`, { status, approved_amount, reviewer_notes });
          toast(`Updated ${c.claim_number} to ${status}.`, 'success');
          await openClaimDrawer(claimId);
          loadDashboardSummary();
          if (state.currentView === 'claims') loadClaims();
        } catch (err) {
          toast(err.message, 'error');
        }
      };

      document.getElementById('rev-save-btn')?.addEventListener('click', () => saveReview());
      document.getElementById('rev-approve-quick')?.addEventListener('click', () => {
        saveReview('Approved', Math.max(0, Number(c.billed_amount) - Number(c.deductible || 0) - Number(c.copay || 0)));
      });
      document.getElementById('rev-siu-quick')?.addEventListener('click', () => saveReview('Investigating', 0));
      document.getElementById('rev-delete-btn')?.addEventListener('click', async () => {
        if (!confirm(`Delete claim ${c.claim_number}?`)) return;
        try {
          await API.delete(`/api/claims/${claimId}`);
          toast(`Deleted ${c.claim_number}.`, 'success');
          closeDrawer();
          loadDashboardSummary();
          if (state.currentView === 'claims') loadClaims();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    } catch (err) {
      body.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  function closeDrawer() {
    document.getElementById('drawer-overlay').classList.remove('open');
    document.getElementById('claim-drawer').classList.remove('open');
  }

  async function loadProvidersSelect() {
    const { providers } = await API.get('/api/providers?limit=100');
    state.providers = providers;
    document.getElementById('clm-provider').innerHTML = providers.map((p) => `
      <option value="${p.id}">${escapeHtml(p.name)} — ${Number(p.historical_flag_rate).toFixed(1)}% fraud</option>
    `).join('');
  }

  async function loadProvidersTable() {
    const search = document.getElementById('prov-search').value.trim();
    const riskTier = document.getElementById('prov-risk-filter').value;
    try {
      const { providers } = await API.get(`/api/providers?limit=100&search=${encodeURIComponent(search)}&risk_tier=${encodeURIComponent(riskTier)}`);
      document.getElementById('providers-table-body').innerHTML = providers.length
        ? providers.map((p) => `
          <tr>
            <td><div class="cell-main">${escapeHtml(p.name)}</div><div class="cell-sub">${escapeHtml(p.provider_code)}</div></td>
            <td>${escapeHtml(p.provider_type)}</td>
            <td>${escapeHtml(p.specialty)}</td>
            <td>${escapeHtml(p.city)}, ${escapeHtml(p.state || '')}</td>
            <td class="tabular">${p.total_dataset_claims}</td>
            <td class="tabular">${p.fraud_dataset_claims}</td>
            <td class="tabular" style="font-weight:700">${Number(p.historical_flag_rate).toFixed(1)}%</td>
            <td>${badge(p.risk_tier)}</td>
          </tr>
        `).join('')
        : '<tr><td colspan="8" class="empty-state">No providers match.</td></tr>';
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function runSubmitPreview() {
    try {
      const { assessment } = await API.post('/api/risk/simulate', {
        provider_id: Number(document.getElementById('clm-provider').value) || undefined,
        provider_type: document.getElementById('clm-prov-type').value,
        provider_specialty: document.getElementById('clm-specialty').value,
        claim_type: document.getElementById('clm-type').value,
        admission_type: document.getElementById('clm-admission').value,
        billed_amount: Number(document.getElementById('clm-amount').value) || 0,
        num_procedures: Number(document.getElementById('clm-procs').value) || 1,
        distance_miles: Number(document.getElementById('clm-dist').value) || 0,
        length_of_stay: Number(document.getElementById('clm-los').value) || 0,
        submitted_late: document.getElementById('clm-late').checked,
      });
      document.getElementById('submit-gauge').innerHTML = renderRadialGauge(assessment.score, assessment.level);
      document.getElementById('submit-rec').innerHTML = `<strong>Recommendation:</strong> ${escapeHtml(assessment.recommendation)}`;
      document.getElementById('submit-factors').innerHTML = renderFactorBars(assessment.factors);
    } catch {
      // ignore transient preview error
    }
  }

  async function runSimulator() {
    try {
      const { assessment } = await API.post('/api/risk/simulate', {
        provider_type: document.getElementById('sim-prov-type').value,
        provider_specialty: document.getElementById('sim-specialty').value,
        claim_type: document.getElementById('sim-type').value,
        admission_type: document.getElementById('sim-admission').value,
        billed_amount: Number(document.getElementById('sim-amount').value) || 0,
        num_procedures: Number(document.getElementById('sim-procs').value) || 1,
        distance_miles: Number(document.getElementById('sim-dist').value) || 0,
        length_of_stay: Number(document.getElementById('sim-los').value) || 0,
        submitted_late: document.getElementById('sim-late').checked,
        is_duplicate: document.getElementById('sim-dup').checked,
      });
      document.getElementById('sim-gauge').innerHTML = renderRadialGauge(assessment.score, assessment.level);
      document.getElementById('sim-rec').innerHTML = `<strong>Action:</strong> ${escapeHtml(assessment.recommendation)}`;
      document.getElementById('sim-factors').innerHTML = renderFactorBars(assessment.factors);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadAlerts() {
    const status = document.getElementById('alert-status-filter').value;
    const severity = document.getElementById('alert-severity-filter').value;
    const list = document.getElementById('alerts-list');
    try {
      const { alerts } = await API.get(`/api/alerts?status=${encodeURIComponent(status)}&severity=${encodeURIComponent(severity)}`);
      if (!alerts.length) {
        list.innerHTML = '<div class="empty-state">No alerts match this filter.</div>';
        return;
      }
      list.innerHTML = alerts.map((a) => `
        <div class="alert-card ${escapeHtml(a.severity.toLowerCase())}">
          <div class="alert-body">
            <div class="alert-meta">
              ${badge(a.severity)} ${badge(a.status, 'badge-no-dot')} ${truthBadge(a.is_fraudulent)}
              <span><strong>${escapeHtml(a.claim_number)}</strong> · ${formatCompact(a.billed_amount)} · Rule: ${escapeHtml(a.rule_code)}</span>
            </div>
            <h4>${escapeHtml(a.title)}</h4>
            <p>${escapeHtml(a.description)}</p>
          </div>
          <div class="alert-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-open-claim="${a.claim_id}">Open Claim</button>
            ${a.status === 'Open' ? `<button type="button" class="btn btn-warn btn-sm" data-alert-id="${a.id}" data-alert-status="Investigating">Investigate</button>` : ''}
            ${a.status !== 'Resolved' ? `<button type="button" class="btn btn-success btn-sm" data-alert-id="${a.id}" data-alert-status="Resolved">Resolve</button>` : ''}
            ${a.status !== 'Dismissed' ? `<button type="button" class="btn btn-ghost btn-sm" data-alert-id="${a.id}" data-alert-status="Dismissed">Dismiss</button>` : ''}
          </div>
        </div>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadAuditLogs() {
    try {
      const { logs } = await API.get('/api/audit-logs');
      document.getElementById('audit-table-body').innerHTML = logs.map((l) => `
        <tr>
          <td class="tabular" style="white-space:nowrap">${escapeHtml(l.created_at)}</td>
          <td class="cell-main">${escapeHtml(l.user_name)}</td>
          <td>${badge(l.action, 'badge-info badge-no-dot')}</td>
          <td class="cell-sub">${escapeHtml(l.entity_type)} ${l.entity_id ? `· ${escapeHtml(l.entity_id)}` : ''}</td>
          <td>${escapeHtml(l.details)}</td>
        </tr>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function applyPreset(key) {
    if (key === 'low') {
      document.getElementById('clm-prov-type').value = 'Hospital';
      document.getElementById('clm-specialty').value = 'General Practice';
      document.getElementById('clm-type').value = 'Inpatient';
      document.getElementById('clm-admission').value = 'Emergency';
      document.getElementById('clm-amount').value = '280000';
      document.getElementById('clm-procs').value = '4';
      document.getElementById('clm-dist').value = '35';
      document.getElementById('clm-los').value = '5';
      document.getElementById('clm-late').checked = false;
    } else if (key === 'medium') {
      document.getElementById('clm-prov-type').value = 'Urgent Care';
      document.getElementById('clm-specialty').value = 'Neurology';
      document.getElementById('clm-type').value = 'Outpatient';
      document.getElementById('clm-admission').value = 'Urgent';
      document.getElementById('clm-amount').value = '820000';
      document.getElementById('clm-procs').value = '2';
      document.getElementById('clm-dist').value = '210';
      document.getElementById('clm-los').value = '0';
      document.getElementById('clm-late').checked = true;
    } else if (key === 'critical') {
      document.getElementById('clm-prov-type').value = 'Specialist Office';
      document.getElementById('clm-specialty').value = 'Cardiology';
      document.getElementById('clm-type').value = 'Laboratory';
      document.getElementById('clm-admission').value = 'Elective';
      document.getElementById('clm-amount').value = '1150000';
      document.getElementById('clm-procs').value = '9';
      document.getElementById('clm-dist').value = '780';
      document.getElementById('clm-los').value = '0';
      document.getElementById('clm-late').checked = true;
    }
    runSubmitPreview();
  }

  async function logout() {
    try { await API.post('/api/auth/logout', {}); } finally { window.location.href = '/login.html'; }
  }

  async function init() {
    try {
      const { user } = await API.get('/api/auth/me');
      state.user = user;
      state.isStaff = STAFF_ROLES.has(user.role);
    } catch {
      window.location.replace('/login.html');
      return;
    }

    document.getElementById('sidebar-avatar').textContent = getInitials(state.user.full_name);
    document.getElementById('sidebar-user-name').textContent = state.user.full_name;
    document.getElementById('sidebar-user-role').textContent = state.user.role;
    document.getElementById('welcome-heading').textContent = `Welcome back, ${state.user.full_name.split(' ')[0]}`;
    if (!state.isStaff) document.getElementById('staff-nav-section').style.display = 'none';

    document.getElementById('prof-name').value = state.user.full_name;
    document.getElementById('prof-email').value = state.user.email;
    document.getElementById('prof-policy').value = state.user.policy_number || '—';
    document.getElementById('prof-phone').value = state.user.phone || '';
    document.getElementById('prof-dept').value = state.user.department || '';
    document.getElementById('prof-role-badge').textContent = state.user.role;

    document.getElementById('clm-patient').value = state.user.full_name;
    document.getElementById('clm-policy').value = state.user.policy_number || 'XAI956194550';
    document.getElementById('clm-date').value = new Date().toISOString().slice(0, 10);

    await loadProvidersSelect();

    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        switchView(el.getAttribute('data-nav'));
      });
    });

    // Insights sub-tabs
    document.querySelectorAll('[data-insight-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-insight-tab');
        document.querySelectorAll('[data-insight-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        document.getElementById('insight-tab-fraud').style.display = tab === 'fraud' ? 'flex' : 'none';
        document.getElementById('insight-tab-enhanced').style.display = tab === 'enhanced' ? 'flex' : 'none';
      });
    });

    // Delegation for claims & alerts
    document.addEventListener('click', async (e) => {
      const claimRow = e.target.closest('[data-open-claim]');
      if (claimRow) {
        openClaimDrawer(Number(claimRow.getAttribute('data-open-claim')));
        return;
      }
      const alertBtn = e.target.closest('[data-alert-id]');
      if (alertBtn) {
        try {
          await API.patch(`/api/alerts/${alertBtn.getAttribute('data-alert-id')}`, { status: alertBtn.getAttribute('data-alert-status') });
          toast('Alert updated.', 'success');
          loadAlerts();
          loadDashboardSummary();
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    // Global search
    document.getElementById('global-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        document.getElementById('filter-search').value = e.target.value;
        state.claimsPage = 1;
        switchView('claims');
      }
    });

    // Claims filters & pagination
    let timer = null;
    document.getElementById('filter-search').addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.claimsPage = 1; loadClaims(); }, 220);
    });
    ['filter-prov-type', 'filter-specialty', 'filter-risk', 'filter-fraud-label', 'filter-status', 'filter-sort'].forEach((id) => {
      document.getElementById(id).addEventListener('change', () => { state.claimsPage = 1; loadClaims(); });
    });
    document.getElementById('claims-prev').addEventListener('click', () => { if (state.claimsPage > 1) { state.claimsPage -= 1; loadClaims(); } });
    document.getElementById('claims-next').addEventListener('click', () => { if (state.claimsPage < state.claimsTotalPages) { state.claimsPage += 1; loadClaims(); } });

    // Enhanced claims filters & pagination
    document.getElementById('enh-search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.enhPage = 1; loadEnhancedTable(); }, 220); });
    ['enh-status', 'enh-method'].forEach((id) => document.getElementById(id).addEventListener('change', () => { state.enhPage = 1; loadEnhancedTable(); }));
    document.getElementById('enh-prev').addEventListener('click', () => { if (state.enhPage > 1) { state.enhPage -= 1; loadEnhancedTable(); } });
    document.getElementById('enh-next').addEventListener('click', () => { if (state.enhPage < state.enhTotalPages) { state.enhPage += 1; loadEnhancedTable(); } });

    // Health profiles filters & pagination
    document.getElementById('hp-search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.hpPage = 1; loadHealthProfilesTable(); }, 220); });
    document.getElementById('hp-smoker').addEventListener('change', () => { state.hpPage = 1; loadHealthProfilesTable(); });
    document.getElementById('hp-prev').addEventListener('click', () => { if (state.hpPage > 1) { state.hpPage -= 1; loadHealthProfilesTable(); } });
    document.getElementById('hp-next').addEventListener('click', () => { if (state.hpPage < state.hpTotalPages) { state.hpPage += 1; loadHealthProfilesTable(); } });
    document.getElementById('est-run-btn').addEventListener('click', runHealthEstimate);

    // Providers, alerts & audit filters
    document.getElementById('prov-search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(loadProvidersTable, 220); });
    document.getElementById('prov-risk-filter').addEventListener('change', loadProvidersTable);
    document.getElementById('alert-status-filter').addEventListener('change', loadAlerts);
    document.getElementById('alert-severity-filter').addEventListener('change', loadAlerts);
    document.getElementById('refresh-audit-btn').addEventListener('click', loadAuditLogs);

    // Submit claim preview & form
    document.querySelectorAll('[data-preset]').forEach((btn) => btn.addEventListener('click', () => applyPreset(btn.getAttribute('data-preset'))));
    ['clm-provider', 'clm-prov-type', 'clm-specialty', 'clm-type', 'clm-admission', 'clm-amount', 'clm-procs', 'clm-dist', 'clm-los', 'clm-late'].forEach((id) => {
      document.getElementById(id).addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(runSubmitPreview, 180); });
      document.getElementById(id).addEventListener('change', runSubmitPreview);
    });

    document.getElementById('submit-claim-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const alertEl = document.getElementById('submit-alert');
      alertEl.className = 'form-alert';
      const btn = document.getElementById('clm-submit-btn');
      btn.disabled = true;
      try {
        const res = await API.post('/api/claims', {
          patient_name: document.getElementById('clm-patient').value.trim(),
          policy_number: document.getElementById('clm-policy').value.trim(),
          provider_id: Number(document.getElementById('clm-provider').value),
          provider_type: document.getElementById('clm-prov-type').value,
          provider_specialty: document.getElementById('clm-specialty').value,
          claim_type: document.getElementById('clm-type').value,
          admission_type: document.getElementById('clm-admission').value,
          diagnosis_code: document.getElementById('clm-icd').value.trim(),
          procedure_code: document.getElementById('clm-cpt').value.trim(),
          billed_amount: Number(document.getElementById('clm-amount').value),
          num_procedures: Number(document.getElementById('clm-procs').value) || 1,
          distance_miles: Number(document.getElementById('clm-dist').value) || 0,
          length_of_stay: Number(document.getElementById('clm-los').value) || 0,
          service_date: document.getElementById('clm-date').value,
          deductible: Number(document.getElementById('clm-deductible').value) || 0,
          submitted_late: document.getElementById('clm-late').checked,
          description: document.getElementById('clm-desc').value.trim(),
        });
        toast(`Submitted ${res.claim.claim_number} — Risk ${res.assessment.score}/100 (${res.assessment.level})`, 'success');
        loadDashboardSummary();
        switchView('claims');
        openClaimDrawer(res.claim.id);
      } catch (err) {
        alertEl.textContent = err.message;
        alertEl.className = 'form-alert show error';
      } finally {
        btn.disabled = false;
      }
    });

    // Simulator
    document.getElementById('sim-run-btn').addEventListener('click', runSimulator);
    ['sim-prov-type', 'sim-specialty', 'sim-type', 'sim-admission', 'sim-amount', 'sim-procs', 'sim-dist', 'sim-los', 'sim-late', 'sim-dup'].forEach((id) => {
      document.getElementById(id).addEventListener('change', runSimulator);
    });

    // Profile
    document.getElementById('profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const alertEl = document.getElementById('profile-alert');
      alertEl.className = 'form-alert';
      try {
        const { user } = await API.patch('/api/auth/profile', {
          full_name: document.getElementById('prof-name').value.trim(),
          phone: document.getElementById('prof-phone').value.trim(),
          department: document.getElementById('prof-dept').value.trim(),
        });
        state.user = user;
        document.getElementById('sidebar-user-name').textContent = user.full_name;
        document.getElementById('sidebar-avatar').textContent = getInitials(user.full_name);
        alertEl.textContent = 'Profile updated.';
        alertEl.className = 'form-alert show success';
        toast('Profile saved.', 'success');
      } catch (err) {
        alertEl.textContent = err.message;
        alertEl.className = 'form-alert show error';
      }
    });

    document.getElementById('drawer-close').addEventListener('click', closeDrawer);
    document.getElementById('drawer-overlay').addEventListener('click', closeDrawer);
    document.getElementById('mobile-menu-btn').addEventListener('click', () => {
      document.getElementById('sidebar').classList.add('open');
      document.getElementById('sidebar-backdrop').classList.add('open');
    });
    document.getElementById('sidebar-backdrop').addEventListener('click', () => {
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebar-backdrop').classList.remove('open');
    });
    document.getElementById('logout-btn').addEventListener('click', logout);
    document.getElementById('profile-logout-btn').addEventListener('click', logout);

    loadDashboardSummary();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
