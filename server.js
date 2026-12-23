'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { getDb, logAudit } = require('./db/database');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  extractToken,
  makeSessionCookie,
  clearSessionCookie,
} = require('./lib/auth');
const { assessClaimRisk, SERVICE_BENCHMARKS } = require('./lib/fraudEngine');
const { predictClaim, getModelSummary } = require('./lib/mlPredictor');
const { runEtlPipeline, getEtlStatus } = require('./etl/pipeline');
const { askChatbot, getChatHistory, clearChatHistory } = require('./lib/chatbot');
const { generateArtifact, getGenAiHistory } = require('./lib/genai');

const PORT = Number(process.env.PORT) || 3456;
const PUBLIC_DIR = path.join(__dirname, 'public');
const STAFF_ROLES = new Set(['admin', 'adjuster', 'investigator']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    policy_number: user.policy_number,
    phone: user.phone || '',
    department: user.department || '',
    status: user.status,
    created_at: user.created_at,
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Request payload too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function getAuthenticatedUser(req, db) {
  const token = extractToken(req);
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload || !payload.sub) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (!user || user.status !== 'Active') return null;
  return user;
}

function parseClaimRow(row) {
  if (!row) return null;
  let riskFactors = [];
  try {
    riskFactors = JSON.parse(row.risk_factors_json || '[]');
  } catch {
    riskFactors = [];
  }
  const { risk_factors_json, ...rest } = row;
  return {
    ...rest,
    submitted_late: Boolean(row.submitted_late),
    is_duplicate: Boolean(row.is_duplicate),
    is_fraudulent: row.is_fraudulent === null || row.is_fraudulent === undefined ? null : Boolean(row.is_fraudulent),
    risk_factors: riskFactors,
  };
}

function nextClaimNumber(db) {
  const candidate = `CLM-U${Math.floor(100000 + Math.random() * 899999)}`;
  if (!db.prepare('SELECT id FROM claims WHERE claim_number = ?').get(candidate)) return candidate;
  return `CLM-U${Date.now().toString().slice(-7)}`;
}

function generatePolicyNumber(db) {
  let candidate = `XAI${Math.floor(100000000 + Math.random() * 899999999)}`;
  while (db.prepare('SELECT id FROM users WHERE policy_number = ?').get(candidate)) {
    candidate = `XAI${Math.floor(100000000 + Math.random() * 899999999)}`;
  }
  return candidate;
}

function serveStatic(req, res, pathname, db) {
  if (pathname === '/' || pathname === '') {
    const user = getAuthenticatedUser(req, db);
    res.writeHead(302, { Location: user ? '/dashboard.html' : '/login.html' });
    res.end();
    return;
  }

  const normalized = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, normalized);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' };
    headers['Cache-Control'] = (ext === '.jpg' || ext === '.png' || ext === '.webp') ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
}

async function handleApi(req, res, url, db) {
  const { pathname, searchParams } = url;
  const method = req.method.toUpperCase();

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { status: 'ok', service: 'ClaimShield', time: new Date().toISOString() });
  }

  if (method === 'GET' && pathname === '/api/benchmarks') {
    return sendJson(res, 200, { benchmarks: SERVICE_BENCHMARKS });
  }

  // Register
  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const fullName = String(body.full_name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const phone = String(body.phone || '').trim();
    const requestedRole = String(body.role || 'policyholder').trim().toLowerCase();
    const role = new Set(['policyholder', 'adjuster', 'investigator']).has(requestedRole) ? requestedRole : 'policyholder';
    let policyNumber = String(body.policy_number || '').trim().toUpperCase();
    const department = String(body.department || '').trim() || (
      role === 'policyholder' ? 'Member — Premier PPO' : role === 'adjuster' ? 'Claims Adjudication' : 'Special Investigations Unit'
    );

    if (fullName.length < 2) return sendJson(res, 400, { error: 'Please enter your full name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: 'Please enter a valid email address.' });
    if (password.length < 8) return sendJson(res, 400, { error: 'Password must be at least 8 characters long.' });
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      return sendJson(res, 409, { error: 'An account with this email already exists.' });
    }
    if (!policyNumber) {
      policyNumber = role === 'policyholder' ? generatePolicyNumber(db) : `CS-STAFF-${Math.floor(100 + Math.random() * 899)}`;
    }

    const result = db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, policy_number, phone, department)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(fullName, email, hashPassword(password), role, policyNumber, phone, department);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
    const token = signToken({ sub: user.id, role: user.role, email: user.email });
    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'USER_REGISTERED',
      entityType: 'User', entityId: user.email, details: `Registered ${user.role} (${user.policy_number}).`,
    });
    return sendJson(res, 201, { user: sanitizeUser(user), token }, { 'Set-Cookie': makeSessionCookie(token) });
  }

  // Login
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!email || !password) return sendJson(res, 400, { error: 'Email and password are required.' });

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, 401, { error: 'Invalid email or password.' });
    }
    const token = signToken({ sub: user.id, role: user.role, email: user.email });
    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'USER_LOGIN',
      entityType: 'Session', entityId: user.email, details: `Signed in as ${user.role}.`,
    });
    return sendJson(res, 200, { user: sanitizeUser(user), token }, { 'Set-Cookie': makeSessionCookie(token) });
  }

  // Logout
  if (method === 'POST' && pathname === '/api/auth/logout') {
    const user = getAuthenticatedUser(req, db);
    if (user) {
      logAudit(db, { userId: user.id, userName: user.full_name, action: 'USER_LOGOUT', entityType: 'Session', entityId: user.email, details: 'Signed out.' });
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  // Protected routes
  const user = getAuthenticatedUser(req, db);
  if (!user) return sendJson(res, 401, { error: 'Authentication required. Please sign in.' });
  const isStaff = STAFF_ROLES.has(user.role);

  if (method === 'GET' && pathname === '/api/auth/me') {
    return sendJson(res, 200, { user: sanitizeUser(user) });
  }

  if (method === 'PATCH' && pathname === '/api/auth/profile') {
    const body = await readJsonBody(req);
    const fullName = String(body.full_name || user.full_name).trim();
    const phone = String(body.phone ?? user.phone ?? '').trim();
    const department = String(body.department ?? user.department ?? '').trim();
    if (fullName.length < 2) return sendJson(res, 400, { error: 'Full name must be at least 2 characters.' });

    db.prepare('UPDATE users SET full_name = ?, phone = ?, department = ? WHERE id = ?').run(fullName, phone, department, user.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    logAudit(db, { userId: user.id, userName: updated.full_name, action: 'PROFILE_UPDATED', entityType: 'User', entityId: updated.email, details: 'Updated account profile.' });
    return sendJson(res, 200, { user: sanitizeUser(updated) });
  }

  // Providers (with search/filter/pagination for 1,000 real Kaggle hospitals)
  if (method === 'GET' && pathname === '/api/providers') {
    const search = (searchParams.get('search') || '').trim();
    const riskTier = (searchParams.get('risk_tier') || '').trim();
    const providerType = (searchParams.get('provider_type') || '').trim();
    const limit = Math.min(200, Math.max(10, Number(searchParams.get('limit')) || 100));
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const offset = (page - 1) * limit;

    const clauses = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      clauses.push('(name LIKE ? OR provider_code LIKE ? OR specialty LIKE ? OR city LIKE ? OR hospital_id LIKE ?)');
      params.push(like, like, like, like, like);
    }
    if (riskTier && riskTier !== 'All') {
      clauses.push('risk_tier = ?');
      params.push(riskTier);
    }
    if (providerType && providerType !== 'All') {
      clauses.push('provider_type = ?');
      params.push(providerType);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS c FROM providers ${whereSql}`).get(...params).c;
    const providers = db.prepare(`
      SELECT *, total_dataset_claims AS claim_count,
             (total_dataset_claims * avg_claim_amount) AS total_billed
      FROM providers
      ${whereSql}
      ORDER BY historical_flag_rate DESC, total_dataset_claims DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    return sendJson(res, 200, { providers, total, page, limit });
  }

  // Dashboard summary over the real Kaggle dataset
  if (method === 'GET' && pathname === '/api/dashboard/summary') {
    const scopeWhere = isStaff ? '' : 'WHERE (c.user_id = ? OR c.policy_number = ?)';
    const scopeParams = isStaff ? [] : [user.id, user.policy_number || ''];

    const kpi = db.prepare(`
      SELECT
        COUNT(*) AS total_claims,
        COALESCE(SUM(c.billed_amount), 0) AS total_billed,
        COALESCE(SUM(c.approved_amount), 0) AS total_approved,
        COALESCE(AVG(c.risk_score), 0) AS avg_risk_score,
        SUM(CASE WHEN c.risk_level IN ('High', 'Critical') THEN 1 ELSE 0 END) AS flagged_claims,
        SUM(CASE WHEN c.is_fraudulent = 1 THEN 1 ELSE 0 END) AS actual_fraud_claims,
        SUM(CASE WHEN c.status = 'Approved' THEN 1 ELSE 0 END) AS approved_claims,
        SUM(CASE WHEN c.status IN ('Submitted', 'Under Review') THEN 1 ELSE 0 END) AS pending_claims,
        SUM(CASE WHEN c.risk_level IN ('High', 'Critical') THEN c.billed_amount ELSE 0 END) AS exposure_amount
      FROM claims c
      ${scopeWhere}
    `).get(...scopeParams);

    const riskDistribution = db.prepare(`
      SELECT c.risk_level, COUNT(*) AS count, COALESCE(SUM(c.billed_amount), 0) AS amount
      FROM claims c
      ${scopeWhere}
      GROUP BY c.risk_level
    `).all(...scopeParams);

    const yearlyTrend = db.prepare(`
      SELECT
        substr(c.service_date, 1, 4) AS year,
        COUNT(*) AS claim_count,
        COALESCE(SUM(c.billed_amount), 0) AS billed_total,
        SUM(CASE WHEN c.is_fraudulent = 1 THEN 1 ELSE 0 END) AS fraud_count,
        SUM(CASE WHEN c.risk_level IN ('High', 'Critical') THEN 1 ELSE 0 END) AS high_risk_count
      FROM claims c
      ${scopeWhere}
      GROUP BY substr(c.service_date, 1, 4)
      ORDER BY year ASC
    `).all(...scopeParams);

    const priorityClaims = db.prepare(`
      SELECT c.*, p.name AS provider_name, p.network_status AS provider_network
      FROM claims c
      JOIN providers p ON p.id = c.provider_id
      ${scopeWhere}
      ORDER BY c.risk_score DESC, c.billed_amount DESC
      LIMIT 8
    `).all(...scopeParams).map(parseClaimRow);

    const topProviders = db.prepare(`
      SELECT id, provider_code, hospital_id, name, provider_type, specialty, network_status, risk_tier,
             historical_flag_rate, total_dataset_claims AS claim_count, fraud_dataset_claims
      FROM providers
      WHERE total_dataset_claims >= 15
      ORDER BY historical_flag_rate DESC, total_dataset_claims DESC
      LIMIT 6
    `).all();

    const enhancedCount = db.prepare('SELECT COUNT(*) AS c FROM enhanced_claims').get().c;
    const healthCount = db.prepare('SELECT COUNT(*) AS c FROM member_health_profiles').get().c;
    const providersCount = db.prepare('SELECT COUNT(*) AS c FROM providers').get().c;
    const openAlertsCount = isStaff
      ? Number(db.prepare(`SELECT COUNT(*) AS count FROM fraud_alerts WHERE status IN ('Open', 'Investigating')`).get()?.count || 0)
      : 0;
    const modelMetrics = db.prepare('SELECT * FROM model_metrics WHERE id = 1').get();

    return sendJson(res, 200, {
      kpi: {
        total_claims: Number(kpi.total_claims || 0),
        total_billed: Number(kpi.total_billed || 0),
        total_approved: Number(kpi.total_approved || 0),
        avg_risk_score: Math.round(Number(kpi.avg_risk_score || 0)),
        flagged_claims: Number(kpi.flagged_claims || 0),
        actual_fraud_claims: Number(kpi.actual_fraud_claims || 0),
        approved_claims: Number(kpi.approved_claims || 0),
        pending_claims: Number(kpi.pending_claims || 0),
        exposure_amount: Number(kpi.exposure_amount || 0),
        open_alerts: openAlertsCount,
      },
      datasets: {
        fraud_claims: Number(kpi.total_claims || 0),
        enhanced_claims: enhancedCount,
        health_profiles: healthCount,
        providers: providersCount,
      },
      modelMetrics,
      riskDistribution,
      yearlyTrend,
      priorityClaims,
      topProviders,
    });
  }

  // Deep Kaggle dataset insights across all 3 CSVs
  if (method === 'GET' && pathname === '/api/insights/datasets') {
    const modelMetrics = db.prepare('SELECT * FROM model_metrics WHERE id = 1').get();

    const byProviderType = db.prepare(`
      SELECT provider_type AS label, COUNT(*) AS total,
             SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) AS fraud,
             ROUND(100.0 * SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) AS fraud_rate
      FROM claims WHERE source_dataset = 'kaggle_fraud'
      GROUP BY provider_type ORDER BY fraud_rate DESC
    `).all();

    const bySpecialty = db.prepare(`
      SELECT provider_specialty AS label, COUNT(*) AS total,
             SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) AS fraud,
             ROUND(100.0 * SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) AS fraud_rate
      FROM claims WHERE source_dataset = 'kaggle_fraud'
      GROUP BY provider_specialty ORDER BY fraud_rate DESC
    `).all();

    const byProcedureBucket = db.prepare(`
      SELECT
        CASE
          WHEN num_procedures >= 8 THEN '8–10 procedures'
          WHEN num_procedures >= 3 THEN '3–7 procedures'
          ELSE '1–2 procedures'
        END AS label,
        COUNT(*) AS total,
        SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) AS fraud,
        ROUND(100.0 * SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) AS fraud_rate
      FROM claims WHERE source_dataset = 'kaggle_fraud'
      GROUP BY label ORDER BY fraud_rate DESC
    `).all();

    const byAmountBucket = db.prepare(`
      SELECT
        CASE
          WHEN billed_amount >= 1500000 THEN '$1.5M – $2.5M'
          WHEN billed_amount >= 500000 THEN '$500K – $1.5M'
          ELSE 'Under $500K'
        END AS label,
        COUNT(*) AS total,
        SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) AS fraud,
        ROUND(100.0 * SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) AS fraud_rate
      FROM claims WHERE source_dataset = 'kaggle_fraud'
      GROUP BY label ORDER BY fraud_rate DESC
    `).all();

    const byDistanceBucket = db.prepare(`
      SELECT
        CASE
          WHEN distance_miles >= 750 THEN '750+ miles'
          WHEN distance_miles >= 500 THEN '500–749 miles'
          WHEN distance_miles >= 250 THEN '250–499 miles'
          ELSE '0–249 miles'
        END AS label,
        COUNT(*) AS total,
        SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) AS fraud,
        ROUND(100.0 * SUM(CASE WHEN is_fraudulent = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) AS fraud_rate
      FROM claims WHERE source_dataset = 'kaggle_fraud'
      GROUP BY label ORDER BY fraud_rate DESC
    `).all();

    const enhancedByStatus = db.prepare(`
      SELECT claim_status AS label, COUNT(*) AS count, ROUND(AVG(claim_amount), 2) AS avg_amount
      FROM enhanced_claims GROUP BY claim_status ORDER BY count DESC
    `).all();

    const enhancedByMethod = db.prepare(`
      SELECT submission_method AS label, COUNT(*) AS count, ROUND(AVG(claim_amount), 2) AS avg_amount
      FROM enhanced_claims GROUP BY submission_method ORDER BY count DESC
    `).all();

    const enhancedByType = db.prepare(`
      SELECT claim_type AS label, COUNT(*) AS count, ROUND(AVG(claim_amount), 2) AS avg_amount
      FROM enhanced_claims GROUP BY claim_type ORDER BY count DESC
    `).all();

    const healthSmokerStats = db.prepare(`
      SELECT
        CASE WHEN smoker = 1 THEN 'Smoker' ELSE 'Non-Smoker' END AS label,
        COUNT(*) AS count,
        ROUND(AVG(claim_cost), 0) AS avg_claim,
        ROUND(AVG(bmi), 1) AS avg_bmi
      FROM member_health_profiles GROUP BY smoker ORDER BY avg_claim DESC
    `).all();

    const healthDiseaseStats = db.prepare(`
      SELECT hereditary_diseases AS label, COUNT(*) AS count,
             ROUND(AVG(claim_cost), 0) AS avg_claim
      FROM member_health_profiles
      GROUP BY hereditary_diseases ORDER BY avg_claim DESC
    `).all();

    const healthDiabetesStats = db.prepare(`
      SELECT
        CASE WHEN diabetes = 1 THEN 'Diabetes' ELSE 'No Diabetes' END AS label,
        COUNT(*) AS count,
        ROUND(AVG(claim_cost), 0) AS avg_claim
      FROM member_health_profiles GROUP BY diabetes ORDER BY avg_claim DESC
    `).all();

    return sendJson(res, 200, {
      modelMetrics,
      fraudInsights: { byProviderType, bySpecialty, byProcedureBucket, byAmountBucket, byDistanceBucket },
      enhancedInsights: { byStatus: enhancedByStatus, byMethod: enhancedByMethod, byType: enhancedByType },
      healthInsights: { smoker: healthSmokerStats, diseases: healthDiseaseStats, diabetes: healthDiabetesStats },
    });
  }

  // Enhanced claims browser (4,500 rows)
  if (method === 'GET' && pathname === '/api/enhanced-claims') {
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(10, Number(searchParams.get('pageSize')) || 20));
    const offset = (page - 1) * pageSize;
    const status = (searchParams.get('status') || '').trim();
    const methodFilter = (searchParams.get('method') || '').trim();
    const search = (searchParams.get('search') || '').trim();

    const clauses = [];
    const params = [];
    if (status && status !== 'All') { clauses.push('claim_status = ?'); params.push(status); }
    if (methodFilter && methodFilter !== 'All') { clauses.push('submission_method = ?'); params.push(methodFilter); }
    if (search) {
      const like = `%${search}%`;
      clauses.push('(claim_id LIKE ? OR provider_specialty LIKE ? OR provider_location LIKE ? OR diagnosis_code LIKE ?)');
      params.push(like, like, like, like);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS c FROM enhanced_claims ${whereSql}`).get(...params).c;
    const rows = db.prepare(`SELECT * FROM enhanced_claims ${whereSql} ORDER BY claim_date DESC LIMIT ? OFFSET ?`).all(...params, pageSize, offset);
    return sendJson(res, 200, { rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
  }

  // Member health profiles browser (15,000 rows)
  if (method === 'GET' && pathname === '/api/health-profiles') {
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(10, Number(searchParams.get('pageSize')) || 20));
    const offset = (page - 1) * pageSize;
    const smoker = (searchParams.get('smoker') || '').trim();
    const disease = (searchParams.get('disease') || '').trim();
    const search = (searchParams.get('search') || '').trim();

    const clauses = [];
    const params = [];
    if (smoker === '1' || smoker === '0') { clauses.push('smoker = ?'); params.push(Number(smoker)); }
    if (disease && disease !== 'All') { clauses.push('hereditary_diseases = ?'); params.push(disease); }
    if (search) {
      const like = `%${search}%`;
      clauses.push('(city LIKE ? OR job_title LIKE ? OR hereditary_diseases LIKE ?)');
      params.push(like, like, like);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS c FROM member_health_profiles ${whereSql}`).get(...params).c;
    const rows = db.prepare(`SELECT * FROM member_health_profiles ${whereSql} ORDER BY claim_cost DESC LIMIT ? OFFSET ?`).all(...params, pageSize, offset);
    return sendJson(res, 200, { rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
  }

  // Estimate expected annual claim cost from real Kaggle cohort (healthinsurance.csv)
  if (method === 'POST' && pathname === '/api/health-profiles/estimate') {
    const body = await readJsonBody(req);
    const age = Number(body.age) || 35;
    const bmi = Number(body.bmi) || 26;
    const smoker = body.smoker ? 1 : 0;
    const diabetes = body.diabetes ? 1 : 0;
    const disease = String(body.hereditary_diseases || 'NoDisease').trim();

    let cohort = db.prepare(`
      SELECT COUNT(*) AS matched, ROUND(AVG(claim_cost), 0) AS avg_cost,
             ROUND(MIN(claim_cost), 0) AS min_cost, ROUND(MAX(claim_cost), 0) AS max_cost
      FROM member_health_profiles
      WHERE smoker = ? AND age BETWEEN ? AND ? AND bmi BETWEEN ? AND ?
            AND (hereditary_diseases = ? OR ? = 'NoDisease')
    `).get(smoker, age - 8, age + 8, bmi - 5, bmi + 5, disease, disease);

    if (!cohort || cohort.matched < 5) {
      cohort = db.prepare(`
        SELECT COUNT(*) AS matched, ROUND(AVG(claim_cost), 0) AS avg_cost,
               ROUND(MIN(claim_cost), 0) AS min_cost, ROUND(MAX(claim_cost), 0) AS max_cost
        FROM member_health_profiles
        WHERE smoker = ? AND diabetes = ?
      `).get(smoker, diabetes);
    }
    return sendJson(res, 200, { estimate: cohort });
  }

  // Simulate Kaggle fraud risk score
  if (method === 'POST' && pathname === '/api/risk/simulate') {
    const body = await readJsonBody(req);
    const provider = body.provider_id
      ? db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(body.provider_id))
      : null;

    const assessment = assessClaimRisk({
      provider_type: body.provider_type || provider?.provider_type || 'Hospital',
      provider_specialty: body.provider_specialty || provider?.specialty || 'General Practice',
      claim_type: body.claim_type || body.service_type || 'Outpatient',
      admission_type: body.admission_type || 'Elective',
      billed_amount: Number(body.billed_amount) || 0,
      num_procedures: Number(body.num_procedures) || 1,
      distance_miles: Number(body.distance_miles) || 0,
      length_of_stay: Number(body.length_of_stay) || 0,
      submitted_late: Boolean(body.submitted_late),
      prior_claims_90d: Number(body.prior_claims_90d) || 0,
      provider_flag_rate: provider ? provider.historical_flag_rate : Number(body.provider_flag_rate || 0),
    }, { provider, isDuplicate: Boolean(body.is_duplicate) });

    return sendJson(res, 200, { assessment });
  }

  // Paginated Claims Registry (20,100 rows)
  if (method === 'GET' && pathname === '/api/claims') {
    const clauses = [];
    const params = [];

    if (!isStaff) {
      clauses.push('(c.user_id = ? OR c.policy_number = ?)');
      params.push(user.id, user.policy_number || '');
    }

    const search = (searchParams.get('search') || '').trim();
    if (search) {
      const like = `%${search}%`;
      clauses.push('(c.claim_number LIKE ? OR c.policy_number LIKE ? OR c.patient_name LIKE ? OR c.diagnosis_code LIKE ? OR c.provider_specialty LIKE ? OR c.hospital_id LIKE ?)');
      params.push(like, like, like, like, like, like);
    }

    const status = (searchParams.get('status') || '').trim();
    if (status && status !== 'All') { clauses.push('c.status = ?'); params.push(status); }

    const riskLevel = (searchParams.get('risk_level') || '').trim();
    if (riskLevel && riskLevel !== 'All') { clauses.push('c.risk_level = ?'); params.push(riskLevel); }

    const claimType = (searchParams.get('claim_type') || '').trim();
    if (claimType && claimType !== 'All') { clauses.push('c.claim_type = ?'); params.push(claimType); }

    const provType = (searchParams.get('provider_type') || '').trim();
    if (provType && provType !== 'All') { clauses.push('c.provider_type = ?'); params.push(provType); }

    const specialty = (searchParams.get('specialty') || '').trim();
    if (specialty && specialty !== 'All') { clauses.push('c.provider_specialty = ?'); params.push(specialty); }

    const fraudLabel = (searchParams.get('fraud_label') || '').trim();
    if (fraudLabel === '1' || fraudLabel === '0') { clauses.push('c.is_fraudulent = ?'); params.push(Number(fraudLabel)); }

    const sortMap = {
      risk_desc: 'c.risk_score DESC, c.billed_amount DESC',
      risk_asc: 'c.risk_score ASC, c.billed_amount ASC',
      newest: 'c.service_date DESC, c.id DESC',
      oldest: 'c.service_date ASC, c.id ASC',
      amount_desc: 'c.billed_amount DESC',
      amount_asc: 'c.billed_amount ASC',
    };
    const orderBy = sortMap[searchParams.get('sort')] || sortMap.risk_desc;
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(10, Number(searchParams.get('pageSize')) || 25));
    const offset = (page - 1) * pageSize;

    const total = db.prepare(`SELECT COUNT(*) AS c FROM claims c ${whereSql}`).get(...params).c;
    const claims = db.prepare(`
      SELECT c.*, p.name AS provider_name, p.provider_code, p.risk_tier AS provider_risk_tier, p.network_status AS provider_network
      FROM claims c
      JOIN providers p ON p.id = c.provider_id
      ${whereSql}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset).map(parseClaimRow);

    return sendJson(res, 200, {
      claims,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  }

  // Create new claim
  if (method === 'POST' && pathname === '/api/claims') {
    const body = await readJsonBody(req);
    let provider = body.provider_id ? db.prepare('SELECT * FROM providers WHERE id = ?').get(Number(body.provider_id)) : null;
    if (!provider) {
      provider = db.prepare('SELECT * FROM providers ORDER BY total_dataset_claims DESC LIMIT 1').get();
    }

    const patientName = String(body.patient_name || user.full_name).trim();
    const policyNumber = String(body.policy_number || user.policy_number || generatePolicyNumber(db)).trim().toUpperCase();
    const providerType = String(body.provider_type || provider.provider_type || 'Hospital').trim();
    const specialty = String(body.provider_specialty || provider.specialty || 'General Practice').trim();
    const claimType = String(body.claim_type || 'Outpatient').trim();
    const admissionType = String(body.admission_type || 'Elective').trim();
    const dischargeType = String(body.discharge_type || 'Home').trim();
    const diagnosisCode = String(body.diagnosis_code || '').trim().toUpperCase();
    const procedureCode = String(body.procedure_code || '').trim().toUpperCase();
    const numProcedures = Math.max(1, Math.round(Number(body.num_procedures) || 1));
    const serviceDate = String(body.service_date || new Date().toISOString().slice(0, 10)).trim();
    const billedAmount = Number(body.billed_amount);
    const deductible = Math.max(0, Number(body.deductible) || 0);
    const copay = Math.max(0, Number(body.copay) || 0);
    const lengthOfStay = Math.max(0, Math.round(Number(body.length_of_stay) || 0));
    const distanceMiles = Math.max(0, Number(body.distance_miles) || 0);
    const submittedLate = body.submitted_late ? 1 : 0;
    const description = String(body.description || '').trim();

    if (!diagnosisCode) return sendJson(res, 400, { error: 'Diagnosis code (ICD-10) is required.' });
    if (!procedureCode) return sendJson(res, 400, { error: 'Procedure code (CPT) is required.' });
    if (!Number.isFinite(billedAmount) || billedAmount <= 0) {
      return sendJson(res, 400, { error: 'Claim amount must be greater than $0.' });
    }

    const priorCount = db.prepare('SELECT COUNT(*) AS c FROM claims WHERE policy_number = ?').get(policyNumber).c;

    const assessment = assessClaimRisk({
      provider_type: providerType,
      provider_specialty: specialty,
      claim_type: claimType,
      admission_type: admissionType,
      billed_amount: billedAmount,
      num_procedures: numProcedures,
      distance_miles: distanceMiles,
      length_of_stay: lengthOfStay,
      submitted_late: Boolean(submittedLate),
      prior_claims_90d: priorCount,
      provider_flag_rate: provider.historical_flag_rate,
    }, { provider, isDuplicate: false });

    const initialStatus = assessment.level === 'Critical'
      ? 'Investigating'
      : assessment.level === 'High'
        ? 'Flagged'
        : assessment.level === 'Medium'
          ? 'Under Review'
          : 'Submitted';
    const assignedTo = assessment.level === 'Critical'
      ? 'Sofia Rodriguez'
      : assessment.level === 'High'
        ? 'Dr. Elena Vance'
        : 'Unassigned';

    const claimNumber = nextClaimNumber(db);
    const result = db.prepare(`
      INSERT INTO claims (
        claim_number, user_id, patient_name, policy_number, provider_id, hospital_id,
        provider_type, provider_specialty, claim_type, admission_type, discharge_type,
        diagnosis_code, procedure_code, num_procedures, service_date, claim_date,
        billed_amount, approved_amount, deductible, copay, length_of_stay,
        prior_claims_90d, distance_miles, submitted_late, is_fraudulent, description,
        status, risk_score, risk_level, risk_recommendation, risk_factors_json,
        assigned_to, source_dataset
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'user')
    `).run(
      claimNumber, user.id, patientName, policyNumber, provider.id, provider.hospital_id,
      providerType, specialty, claimType, admissionType, dischargeType,
      diagnosisCode, procedureCode, numProcedures, serviceDate, new Date().toISOString().slice(0, 10),
      billedAmount, deductible, copay, lengthOfStay,
      priorCount, distanceMiles, submittedLate, description,
      initialStatus, assessment.score, assessment.level, assessment.recommendation,
      JSON.stringify(assessment.factors), assignedTo
    );

    const claimId = Number(result.lastInsertRowid);
    const insertAlert = db.prepare(`
      INSERT INTO fraud_alerts (claim_id, severity, rule_code, title, description, status)
      VALUES (?, ?, ?, ?, ?, 'Open')
    `);
    assessment.alerts.forEach((a) => {
      insertAlert.run(claimId, a.severity, a.rule_code, a.title, a.description);
    });

    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'CLAIM_SUBMITTED',
      entityType: 'Claim', entityId: claimNumber,
      details: `Submitted ${claimType} (${providerType} / ${specialty}, $${Math.round(billedAmount).toLocaleString()}) — scored ${assessment.score}/100 (${assessment.level}).`,
    });

    const created = db.prepare(`
      SELECT c.*, p.name AS provider_name, p.provider_code, p.risk_tier AS provider_risk_tier, p.network_status AS provider_network
      FROM claims c JOIN providers p ON p.id = c.provider_id WHERE c.id = ?
    `).get(claimId);

    return sendJson(res, 201, { claim: parseClaimRow(created), assessment });
  }

  // Claim detail
  const claimDetailMatch = pathname.match(/^\/api\/claims\/(\d+)$/);
  if (method === 'GET' && claimDetailMatch) {
    const claimId = Number(claimDetailMatch[1]);
    const row = db.prepare(`
      SELECT c.*, p.name AS provider_name, p.provider_code, p.specialty AS provider_specialty_dir,
             p.city AS provider_city, p.state AS provider_state, p.risk_tier AS provider_risk_tier,
             p.historical_flag_rate AS provider_flag_rate, p.network_status AS provider_network
      FROM claims c
      JOIN providers p ON p.id = c.provider_id
      WHERE c.id = ?
    `).get(claimId);

    if (!row) return sendJson(res, 404, { error: 'Claim not found.' });
    if (!isStaff && row.user_id !== user.id && row.policy_number !== user.policy_number) {
      return sendJson(res, 403, { error: 'You do not have permission to view this claim.' });
    }
    const alerts = db.prepare('SELECT * FROM fraud_alerts WHERE claim_id = ? ORDER BY created_at DESC').all(claimId);
    return sendJson(res, 200, { claim: parseClaimRow(row), alerts });
  }

  // Delete claim
  if (method === 'DELETE' && claimDetailMatch) {
    const claimId = Number(claimDetailMatch[1]);
    const row = db.prepare('SELECT * FROM claims WHERE id = ?').get(claimId);
    if (!row) return sendJson(res, 404, { error: 'Claim not found.' });
    const canDelete = user.role === 'admin' || (row.user_id === user.id && row.status === 'Submitted');
    if (!canDelete) return sendJson(res, 403, { error: 'Only admins (or owners of Submitted claims) can delete claims.' });

    db.prepare('DELETE FROM claims WHERE id = ?').run(claimId);
    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'CLAIM_DELETED',
      entityType: 'Claim', entityId: row.claim_number, details: `Deleted claim ${row.claim_number}.`,
    });
    return sendJson(res, 200, { ok: true });
  }

  // Review claim (staff only)
  const claimReviewMatch = pathname.match(/^\/api\/claims\/(\d+)\/review$/);
  if (method === 'PATCH' && claimReviewMatch) {
    if (!isStaff) return sendJson(res, 403, { error: 'Staff role required to review claims.' });
    const claimId = Number(claimReviewMatch[1]);
    const existing = db.prepare('SELECT * FROM claims WHERE id = ?').get(claimId);
    if (!existing) return sendJson(res, 404, { error: 'Claim not found.' });

    const body = await readJsonBody(req);
    const allowedStatuses = new Set(['Submitted', 'Under Review', 'Flagged', 'Investigating', 'Approved', 'Denied']);
    const nextStatus = body.status && allowedStatuses.has(body.status) ? body.status : existing.status;
    let approvedAmount = body.approved_amount !== undefined
      ? Math.max(0, Number(body.approved_amount) || 0)
      : existing.approved_amount;
    if (nextStatus === 'Denied') approvedAmount = 0;
    if (nextStatus === 'Approved' && approvedAmount === 0) {
      approvedAmount = Math.max(0, Number(existing.billed_amount) - Number(existing.deductible || 0) - Number(existing.copay || 0));
    }

    const reviewerNotes = body.reviewer_notes !== undefined ? String(body.reviewer_notes).trim() : existing.reviewer_notes;
    db.prepare(`
      UPDATE claims SET status = ?, approved_amount = ?, reviewer_notes = ?, assigned_to = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(nextStatus, approvedAmount, reviewerNotes, user.full_name, claimId);

    if (nextStatus === 'Approved' || nextStatus === 'Denied') {
      db.prepare(`
        UPDATE fraud_alerts SET status = ?, resolved_at = datetime('now'), resolved_by = ?
        WHERE claim_id = ? AND status IN ('Open', 'Investigating')
      `).run(nextStatus === 'Approved' ? 'Dismissed' : 'Resolved', user.full_name, claimId);
    } else if (nextStatus === 'Investigating') {
      db.prepare(`UPDATE fraud_alerts SET status = 'Investigating' WHERE claim_id = ? AND status = 'Open'`).run(claimId);
    }

    logAudit(db, {
      userId: user.id, userName: user.full_name,
      action: `CLAIM_${nextStatus.toUpperCase().replaceAll(' ', '_')}`,
      entityType: 'Claim', entityId: existing.claim_number,
      details: `Updated status to ${nextStatus}. ${reviewerNotes}`,
    });

    const updated = db.prepare(`
      SELECT c.*, p.name AS provider_name, p.provider_code, p.risk_tier AS provider_risk_tier, p.network_status AS provider_network
      FROM claims c JOIN providers p ON p.id = c.provider_id WHERE c.id = ?
    `).get(claimId);
    return sendJson(res, 200, { claim: parseClaimRow(updated) });
  }

  // Alerts (staff only)
  if (method === 'GET' && pathname === '/api/alerts') {
    if (!isStaff) return sendJson(res, 403, { error: 'Staff privileges required.' });
    const statusFilter = (searchParams.get('status') || '').trim();
    const severityFilter = (searchParams.get('severity') || '').trim();
    const clauses = [];
    const params = [];
    if (statusFilter && statusFilter !== 'All') { clauses.push('a.status = ?'); params.push(statusFilter); }
    if (severityFilter && severityFilter !== 'All') { clauses.push('a.severity = ?'); params.push(severityFilter); }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const alerts = db.prepare(`
      SELECT a.*, c.claim_number, c.patient_name, c.billed_amount, c.risk_score, c.is_fraudulent,
             c.status AS claim_status, p.name AS provider_name
      FROM fraud_alerts a
      JOIN claims c ON c.id = a.claim_id
      JOIN providers p ON p.id = c.provider_id
      ${whereSql}
      ORDER BY CASE a.severity WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END, a.created_at DESC
    `).all(...params);
    return sendJson(res, 200, { alerts });
  }

  const alertMatch = pathname.match(/^\/api\/alerts\/(\d+)$/);
  if (method === 'PATCH' && alertMatch) {
    if (!isStaff) return sendJson(res, 403, { error: 'Staff privileges required.' });
    const alertId = Number(alertMatch[1]);
    const existing = db.prepare('SELECT * FROM fraud_alerts WHERE id = ?').get(alertId);
    if (!existing) return sendJson(res, 404, { error: 'Alert not found.' });
    const body = await readJsonBody(req);
    const nextStatus = new Set(['Open', 'Investigating', 'Resolved', 'Dismissed']).has(body.status) ? body.status : existing.status;
    const resolvedAt = (nextStatus === 'Resolved' || nextStatus === 'Dismissed') ? new Date().toISOString() : null;
    db.prepare(`UPDATE fraud_alerts SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?`)
      .run(nextStatus, resolvedAt, resolvedAt ? user.full_name : null, alertId);
    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'ALERT_UPDATED',
      entityType: 'FraudAlert', entityId: `#${alertId}`, details: `${existing.status} -> ${nextStatus}`,
    });
    return sendJson(res, 200, { alert: db.prepare('SELECT * FROM fraud_alerts WHERE id = ?').get(alertId) });
  }

  if (method === 'GET' && pathname === '/api/audit-logs') {
    if (!isStaff) return sendJson(res, 403, { error: 'Staff privileges required.' });
    const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all();
    return sendJson(res, 200, { logs });
  }

  // ===================== ML MODELS =====================
  if (method === 'GET' && pathname === '/api/ml/metrics') {
    return sendJson(res, 200, getModelSummary());
  }

  if (method === 'POST' && pathname === '/api/ml/predict') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, predictClaim(body));
  }

  // ===================== ETL PIPELINE =====================
  if (method === 'GET' && pathname === '/api/etl/status') {
    return sendJson(res, 200, getEtlStatus(db));
  }

  if (method === 'POST' && pathname === '/api/etl/run') {
    if (!isStaff) return sendJson(res, 403, { error: 'Staff privileges required to run ETL.' });
    const result = runEtlPipeline(db, user.full_name);
    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'ETL_RUN_COMPLETED',
      entityType: 'ETL', entityId: result.run_code,
      details: `Processed ${result.transformed_rows.toLocaleString()} rows, quality ${result.quality_score}%, ${result.duplicates_flagged} duplicates flagged.`,
    });
    return sendJson(res, 200, result);
  }

  // ===================== AI CHATBOT =====================
  if (method === 'GET' && pathname === '/api/ai/chat/history') {
    return sendJson(res, 200, { messages: getChatHistory(db, user.id) });
  }

  if (method === 'DELETE' && pathname === '/api/ai/chat/history') {
    clearChatHistory(db, user.id);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/ai/chat') {
    const body = await readJsonBody(req);
    const out = await askChatbot(db, user, body.message);
    return sendJson(res, 200, out);
  }

  // ===================== GENERATIVE AI STUDIO =====================
  if (method === 'GET' && pathname === '/api/genai/history') {
    return sendJson(res, 200, { artifacts: getGenAiHistory(db, user.id) });
  }

  if (method === 'POST' && pathname === '/api/genai/generate') {
    const body = await readJsonBody(req);
    const art = await generateArtifact(db, user, {
      type: body.type,
      claimRef: body.claim_ref,
      tone: body.tone,
    });
    logAudit(db, {
      userId: user.id, userName: user.full_name, action: 'GENAI_GENERATED',
      entityType: 'GenAI', entityId: art.claim_ref,
      details: `Generated ${art.artifact_type} via ${art.provider}.`,
    });
    return sendJson(res, 201, { artifact: art });
  }

  // ===================== PLATFORM (SPRING + AWS STATUS) =====================
  if (method === 'GET' && pathname === '/api/platform/status') {
    const springUrl = process.env.SPRING_SERVICE_URL || 'http://127.0.0.1:8080';
    let springOnline = false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 700);
      const resp = await fetch(`${springUrl}/api/v1/health`, { signal: ctrl.signal });
      clearTimeout(t);
      springOnline = resp.ok;
    } catch { springOnline = false; }

    return sendJson(res, 200, {
      ml: getModelSummary(),
      etl: getEtlStatus(db).latest,
      ai_provider: process.env.OPENAI_API_KEY ? 'OpenAI GPT (RAG)' : process.env.GEMINI_API_KEY ? 'Google Gemini (RAG)' : 'ClaimShield Grounded Local AI',
      spring_service: {
        url: springUrl,
        online: springOnline,
        stack: 'Spring Boot 3.3 · Java 17 · JPA (H2 / RDS PostgreSQL)',
        directory: 'spring-service/',
      },
      aws_assets: [
        { name: 'CloudFormation Stack', path: 'aws/template.yaml', desc: 'VPC, ALB, ECS Fargate, RDS PostgreSQL 16, S3 Data Lake, Bedrock IAM' },
        { name: 'Terraform IaC', path: 'aws/terraform/main.tf', desc: 'ECR repositories, S3 encrypted bucket, ECS cluster' },
        { name: 'Serverless Lambda', path: 'aws/lambda/fraud-scorer.mjs', desc: 'Event-driven claim fraud scorer (SQS / API Gateway / S3)' },
        { name: 'PowerShell Deployer', path: 'aws/deploy.ps1', desc: 'One-command ECR build/push + CloudFormation deploy' },
        { name: 'Docker Compose', path: 'docker-compose.yml', desc: 'Runs Node.js Web/ML/AI + Spring Boot microservice together' },
        { name: 'GitHub Actions CI/CD', path: '.github/workflows/aws-deploy.yml', desc: 'Automated ML training, ETL validation & AWS deploy' },
      ],
    });
  }

  return sendJson(res, 404, { error: `API endpoint not found: ${method} ${pathname}` });
}

function createServer() {
  const db = getDb();
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `localhost:${PORT}`;
      const url = new URL(req.url, `http://${host}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, db);
      } else {
        serveStatic(req, res, url.pathname, db);
      }
    } catch (err) {
      console.error('[ClaimShield Server Error]', err);
      sendJson(res, 500, { error: err.message || 'Internal server error.' });
    }
  });
}

const server = createServer();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`ClaimShield Kaggle-Powered server running at http://127.0.0.1:${PORT}`);
});
