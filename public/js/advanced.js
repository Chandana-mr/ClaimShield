/* ClaimShield Advanced Modules: ML Studio, GenAI Studio, ETL Pipeline, AWS/Spring & AI Chatbot */
(function () {
  const API = window.ClaimShieldAPI;
  const { escapeHtml, toast, riskColor } = API;

  let lastGenAiText = '';
  let lastGenAiTitle = 'claimshield-artifact';

  function formatMdBold(text) {
    return escapeHtml(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code style="background:var(--accent-soft);color:var(--accent);padding:1px 5px;border-radius:4px;font-size:0.78rem">$1</code>');
  }

  function activateView(viewName) {
    const meta = {
      ml: ['ML Models', '4 trained supervised fraud detection models (Random Forest, Logistic Regression, Gaussian NB, Ensemble)'],
      genai: ['GenAI Studio', 'Generate SIU briefs, formal letters, executive reports & plain-English explainers'],
      etl: ['ETL Pipeline', 'Extract → Transform → Validate → Load data engineering workflow'],
      cloud: ['AWS & Spring Boot', 'Java 17 Spring Boot microservice, Docker Compose, CloudFormation, Terraform & Lambda'],
    };
    if (!meta[viewName]) return;

    document.querySelectorAll('.view-panel').forEach((el) => el.classList.remove('active'));
    document.getElementById(`view-${viewName}`)?.classList.add('active');
    document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-nav') === viewName));
    document.getElementById('topbar-title').textContent = meta[viewName][0];
    document.getElementById('topbar-subtitle').textContent = meta[viewName][1];
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('sidebar-backdrop')?.classList.remove('open');

    if (viewName === 'ml') loadMlStudio();
    if (viewName === 'genai') loadGenAiHistory();
    if (viewName === 'etl') loadEtlStatus();
    if (viewName === 'cloud') loadPlatformStatus();
  }

  // ==================== ML STUDIO ====================
  async function loadMlStudio() {
    try {
      const m = await API.get('/api/ml/metrics');
      if (!m.available) {
        toast('ML models not trained yet.', 'error');
        return;
      }
      document.getElementById('ml-meta-sub').textContent =
        `4 supervised models trained on ${m.train_rows.toLocaleString()} rows & evaluated on ${m.test_rows.toLocaleString()} unseen holdout claims (${m.feature_count} features, ${m.tree_count} RF trees)`;

      const order = ['ensemble', 'random_forest', 'logistic_regression', 'gaussian_nb'];
      document.getElementById('ml-models-body').innerHTML = order.map((k) => {
        const x = m.metrics[k];
        const isBest = k === 'ensemble';
        return `
          <tr>
            <td><div class="cell-main">${escapeHtml(x.name)} ${isBest ? '<span class="badge badge-low badge-no-dot">Best Acc</span>' : ''}</div></td>
            <td class="tabular" style="font-weight:700;color:var(--accent)">${x.accuracy}%</td>
            <td class="tabular" style="font-weight:700">${x.auc}%</td>
            <td class="tabular">${x.precision}%</td>
            <td class="tabular">${x.recall}%</td>
            <td class="tabular" style="font-weight:700">${x.f1}%</td>
            <td class="tabular">${Math.round(x.threshold * 100)}%</td>
            <td class="cell-sub tabular">${x.tp} / ${x.fp} / ${x.fn} / ${x.tn}</td>
          </tr>
        `;
      }).join('');

      const maxImp = Math.max(...m.feature_importance.map((f) => f.combined_importance), 1);
      document.getElementById('ml-importance-bars').innerHTML = m.feature_importance.slice(0, 8).map((f) => `
        <div class="rate-bar-row">
          <span class="rate-bar-label" title="${escapeHtml(f.label)}">${escapeHtml(f.label)}</span>
          <div class="rate-bar-track"><div class="rate-bar-fill" style="width:${Math.round((f.combined_importance / maxImp) * 100)}%;background:linear-gradient(90deg,#0d9488,#3b82f6)"></div></div>
          <span class="rate-bar-val">${f.combined_importance}%</span>
        </div>
      `).join('');

      runMlPredict();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function runMlPredict() {
    try {
      const res = await API.post('/api/ml/predict', {
        provider_type: document.getElementById('ml-prov-type').value,
        provider_specialty: document.getElementById('ml-specialty').value,
        claim_type: document.getElementById('ml-service').value,
        admission_type: document.getElementById('ml-admission').value,
        billed_amount: Number(document.getElementById('ml-amount').value) || 0,
        num_procedures: Number(document.getElementById('ml-procs').value) || 1,
        distance_miles: Number(document.getElementById('ml-dist').value) || 0,
        length_of_stay: Number(document.getElementById('ml-los').value) || 0,
        submitted_late: document.getElementById('ml-late').checked,
      });
      if (!res.available) return;
      const p = res.probabilities;
      const vColor = riskColor(res.risk_level);
      document.getElementById('ml-verdict-box').innerHTML =
        `<span style="color:${vColor};font-size:1.1rem">${escapeHtml(res.verdict)}</span><br><span style="font-size:0.78rem;color:var(--text-muted);font-weight:500">Ensemble Risk: ${res.risk_level} (Threshold ≥ ${res.threshold_pct}%)</span>`;

      document.getElementById('ml-prob-grid').innerHTML = `
        <div class="ml-prob-box"><strong style="color:${vColor}">${p.ensemble}%</strong><span>Weighted Ensemble</span></div>
        <div class="ml-prob-box"><strong>${p.random_forest}%</strong><span>Random Forest</span></div>
        <div class="ml-prob-box"><strong>${p.logistic_regression}%</strong><span>Logistic Regression</span></div>
        <div class="ml-prob-box"><strong>${p.gaussian_nb}%</strong><span>Gaussian Naive Bayes</span></div>
      `;

      const maxAbs = Math.max(...res.contributions.map((c) => Math.abs(c.impact)), 0.1);
      document.getElementById('ml-contrib-list').innerHTML = res.contributions.map((c) => {
        const pct = Math.max(4, Math.round((Math.abs(c.impact) / maxAbs) * 100));
        const col = c.impact >= 0 ? '#ef4444' : '#10b981';
        return `
          <div class="rate-bar-row">
            <span class="rate-bar-label" title="${escapeHtml(c.label)}">${escapeHtml(c.label)}</span>
            <div class="rate-bar-track"><div class="rate-bar-fill" style="width:${pct}%;background:${col}"></div></div>
            <span class="rate-bar-val" style="color:${col}">${c.impact >= 0 ? '+' : ''}${c.impact}</span>
          </div>
        `;
      }).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== GENAI STUDIO ====================
  async function loadGenAiHistory() {
    try {
      const { artifacts } = await API.get('/api/genai/history');
      const box = document.getElementById('genai-history-list');
      if (!artifacts.length) {
        box.innerHTML = '<div class="empty-state">No generated documents yet.</div>';
        return;
      }
      box.innerHTML = artifacts.map((a, idx) => `
        <div class="alert-card" style="padding:12px 14px;cursor:pointer" data-genai-idx="${idx}">
          <div class="alert-body">
            <div class="alert-meta"><span class="badge badge-info badge-no-dot">${escapeHtml(a.artifact_type)}</span><span>${escapeHtml(a.claim_ref || '')}</span></div>
            <h4>${escapeHtml(a.title)}</h4>
            <p>${escapeHtml(a.provider)} · ${escapeHtml(a.created_at)}</p>
          </div>
        </div>
      `).join('');
      box.querySelectorAll('[data-genai-idx]').forEach((el) => {
        el.addEventListener('click', () => {
          const item = artifacts[Number(el.getAttribute('data-genai-idx'))];
          lastGenAiText = item.content;
          lastGenAiTitle = item.title;
          document.getElementById('genai-out-title').textContent = item.title;
          document.getElementById('genai-output').textContent = item.content;
        });
      });
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function runGenAi() {
    const btn = document.getElementById('genai-run-btn');
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const { artifact } = await API.post('/api/genai/generate', {
        type: document.getElementById('genai-type').value,
        claim_ref: document.getElementById('genai-claim').value.trim(),
        tone: document.getElementById('genai-tone').value,
      });
      lastGenAiText = artifact.content;
      lastGenAiTitle = artifact.title;
      document.getElementById('genai-out-title').textContent = `${artifact.title} (${artifact.provider})`;
      document.getElementById('genai-output').textContent = artifact.content;
      toast('Generated document saved to database.', 'success');
      loadGenAiHistory();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate with ClaimShield GenAI';
    }
  }

  // ==================== ETL PIPELINE ====================
  async function loadEtlStatus() {
    try {
      const { latest, history } = await API.get('/api/etl/status');
      if (!latest) return;

      document.getElementById('etl-summary-strip').innerHTML = `
        <div class="metric-mini"><strong>${latest.extracted_rows.toLocaleString()}</strong><span>Extracted Rows</span></div>
        <div class="metric-mini"><strong>${latest.quality_score}%</strong><span>Data Quality Score</span></div>
        <div class="metric-mini"><strong>${latest.duplicates_flagged}</strong><span>Duplicates Flagged</span></div>
        <div class="metric-mini"><strong>${latest.duration_ms} ms</strong><span>Pipeline Runtime</span></div>
      `;

      document.getElementById('etl-flow').innerHTML = latest.stages.map((s) => `
        <div class="etl-stage">
          <div class="etl-stage-head"><strong>${escapeHtml(s.stage)}</strong><span class="badge badge-low badge-no-dot">${s.duration_ms} ms</span></div>
          <p>${escapeHtml(s.details)}</p>
        </div>
      `).join('');

      document.getElementById('etl-checks-body').innerHTML = latest.checks.map((c) => `
        <tr>
          <td class="cell-main">${escapeHtml(c.name)}</td>
          <td class="tabular">${escapeHtml(c.value)}</td>
          <td><span class="badge badge-${c.severity === 'Pass' ? 'low' : c.severity === 'Warn' ? 'medium' : 'critical'}">${escapeHtml(c.severity)}</span></td>
        </tr>
      `).join('');

      document.getElementById('etl-history-body').innerHTML = history.map((r) => `
        <tr>
          <td class="cell-main tabular">${escapeHtml(r.run_code)}</td>
          <td class="tabular">${r.transformed_rows.toLocaleString()}</td>
          <td class="tabular">${r.duplicates_flagged}</td>
          <td class="tabular" style="font-weight:700;color:var(--accent)">${r.quality_score}%</td>
          <td class="tabular">${r.duration_ms} ms</td>
        </tr>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function runEtlNow() {
    const btn = document.getElementById('etl-run-btn');
    btn.disabled = true;
    btn.textContent = 'Running ETL…';
    try {
      const res = await API.post('/api/etl/run', {});
      toast(`ETL ${res.run_code} completed in ${res.duration_ms} ms (${res.quality_score}% quality).`, 'success');
      loadEtlStatus();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '▶ Run ETL Now';
    }
  }

  // ==================== AWS & SPRING BOOT ====================
  async function loadPlatformStatus() {
    try {
      const data = await API.get('/api/platform/status');
      const sp = data.spring_service;
      const badgeEl = document.getElementById('spring-status-badge');
      badgeEl.className = `badge ${sp.online ? 'badge-low' : 'badge-medium'}`;
      badgeEl.textContent = sp.online ? 'Online (:8080)' : 'Ready (Start via Docker/Maven)';
      document.getElementById('ai-provider-badge').textContent = data.ai_provider;

      document.getElementById('aws-assets-grid').innerHTML = data.aws_assets.map((a) => `
        <div class="aws-card">
          <strong>${escapeHtml(a.name)}</strong>
          <code>${escapeHtml(a.path)}</code>
          <p>${escapeHtml(a.desc)}</p>
        </div>
      `).join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== FLOATING AI CHATBOT ====================
  function appendChatMsg(role, content, citations = [], provider = '') {
    const box = document.getElementById('chat-messages');
    const div = document.createElement('div');
    div.className = `chat-msg ${role}`;
    div.innerHTML = role === 'assistant' ? formatMdBold(content) : escapeHtml(content);

    if (citations && citations.length) {
      const cWrap = document.createElement('div');
      cWrap.className = 'chat-citations';
      citations.forEach((c) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chat-cite-btn';
        b.textContent = c.label;
        if (c.type === 'claim') {
          b.setAttribute('data-open-claim', c.id);
        } else if (c.type === 'nav') {
          b.addEventListener('click', () => {
            if (['ml', 'genai', 'etl', 'cloud'].includes(c.nav)) activateView(c.nav);
            else document.querySelector(`[data-nav="${c.nav}"]`)?.click();
          });
        }
        cWrap.appendChild(b);
      });
      div.appendChild(cWrap);
    }

    if (role === 'assistant' && provider) {
      const meta = document.createElement('div');
      meta.className = 'chat-meta';
      meta.textContent = provider;
      div.appendChild(meta);
    }

    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  function renderSuggestions(list) {
    const wrap = document.getElementById('chat-suggestions');
    const items = (list && list.length) ? list : [
      'Show overall fraud stats',
      'Compare ML models',
      'Check claim CLM-8762',
      'Show ETL status',
      'Tell me about AWS deployment',
    ];
    wrap.innerHTML = items.map((t) => `<button type="button" class="chat-sugg-btn">${escapeHtml(t)}</button>`).join('');
    wrap.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => sendChat(btn.textContent));
    });
  }

  async function loadChatHistory() {
    try {
      const { messages } = await API.get('/api/ai/chat/history');
      const box = document.getElementById('chat-messages');
      box.innerHTML = '';
      if (!messages.length) {
        appendChatMsg('assistant', 'Hi! I am **ClaimShield AI**. Ask me about any claim (`CLM-8762`), our **4 ML models**, **top fraud drivers**, **ETL pipeline**, **health benchmarks**, or **AWS & Spring Boot** deployment!', [], 'ClaimShield-RAG');
      } else {
        messages.forEach((m) => appendChatMsg(m.role, m.content, m.citations, m.provider));
      }
      renderSuggestions();
    } catch { /* user not logged in yet */ }
  }

  async function sendChat(text) {
    const msg = String(text || '').trim();
    if (!msg) return;
    document.getElementById('chat-input').value = '';
    appendChatMsg('user', msg);
    try {
      const res = await API.post('/api/ai/chat', { message: msg });
      appendChatMsg('assistant', res.reply, res.citations, res.provider);
      document.getElementById('chat-provider-label').textContent = res.provider;
      renderSuggestions(res.suggestions);
    } catch (err) {
      appendChatMsg('assistant', `Error: ${err.message}`);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    // Hook new nav buttons in capture phase so dashboard.js doesn't reset to overview
    document.querySelectorAll('[data-nav="ml"], [data-nav="genai"], [data-nav="etl"], [data-nav="cloud"]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        activateView(el.getAttribute('data-nav'));
      }, true);
    });

    document.getElementById('ml-predict-btn')?.addEventListener('click', runMlPredict);
    ['ml-prov-type', 'ml-specialty', 'ml-service', 'ml-admission', 'ml-amount', 'ml-procs', 'ml-dist', 'ml-los', 'ml-late']
      .forEach((id) => document.getElementById(id)?.addEventListener('change', runMlPredict));

    document.getElementById('genai-run-btn')?.addEventListener('click', runGenAi);
    document.getElementById('genai-copy-btn')?.addEventListener('click', async () => {
      if (!lastGenAiText) return;
      await navigator.clipboard.writeText(lastGenAiText);
      toast('Copied to clipboard.', 'success');
    });
    document.getElementById('genai-download-btn')?.addEventListener('click', () => {
      if (!lastGenAiText) return;
      const blob = new Blob([lastGenAiText], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${lastGenAiTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.txt`;
      a.click();
    });

    document.getElementById('etl-run-btn')?.addEventListener('click', runEtlNow);

    // Chat toggle
    const panel = document.getElementById('chat-panel');
    document.getElementById('chat-fab')?.addEventListener('click', () => {
      const opening = !panel.classList.contains('open');
      panel.classList.toggle('open');
      if (opening) loadChatHistory();
    });
    document.getElementById('chat-close-btn')?.addEventListener('click', () => panel.classList.remove('open'));
    document.getElementById('chat-clear-btn')?.addEventListener('click', async () => {
      await API.delete('/api/ai/chat/history');
      loadChatHistory();
      toast('Chat history cleared.', 'info');
    });
    document.getElementById('chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      sendChat(document.getElementById('chat-input').value);
    });
  });
})();
